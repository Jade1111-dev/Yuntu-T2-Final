"""Export walkable surfaces and map Web waypoints to the pinned GLB model.

The camera uses these triangles only to trace an already planned Live leg.
They do not carry time, POI order, routing costs, or links to other floors.
Regenerate from the project root with python tools/projection.py.
"""

import json
import math
import sys
from pathlib import Path

import shapely as sh

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.navigation.walk import approach, terminal

TARGET = ROOT / "frontend/src/immersive/projection.json"


def mesh(region, crossings=()):
    # Raise clearance a little so rounding model coordinates to 1 mm cannot
    # put a camera inside a post. Do not merge disconnected components.
    surface = sh.union_all([region.polygon, *crossings]).buffer(
        -0.008, join_style="mitre"
    )
    triangles = sh.constrained_delaunay_triangles(sh.set_precision(surface, 0.001))
    coords = sh.get_coordinates(sh.orient_polygons(triangles))
    indices, faces = {}, []
    for tri in coords.reshape(-1, 4, 2):
        for p in tri[:3]:
            key = tuple(round(1000 * x) for x in p)
            faces.append(indices.setdefault(key, len(indices)))
    return dict(points=[int(x) for p in indices for x in p], faces=faces)


def make():
    model = terminal()
    source = json.loads((ROOT / "backend/navigation/t2-graph.json").read_bytes())
    desks, gates, cafes, doors, lifts = {}, {}, {}, {}, {}
    for key, spot in model.spots.items():
        floor = spot["f"]
        x, y, yaw = spot["x"], spot["y"], spot["a"]
        name, kind = spot["n"], spot["t"]
        if kind == "door" and floor == 3:
            doors[name.split()[0]] = x
        if kind == "check" and " 岛 " in name and yaw > 0:
            code = name[0] + name.split()[2]
            if int(code[1:]) < 10:
                continue
            # The original 3.74 m generic approach lands on the queue rails
            # around desks 10 and 11. Place the eye in the staffed lane.
            pose = (round(x - 3.2, 3), y)
            assert model.landside.valid(3, pose), (name, pose)
            desks[code] = [*pose, round(yaw, 4)]
        if kind == "gate":
            approach_xy = tuple(round(x, 3) for x in approach(spot))
            assert model.airside.valid(floor, approach_xy)
            assert source["gate_floors"].get(name, str(floor) + "F") == str(floor) + "F"
            # The final few metres are reserved for the separate Live boarding
            # scan. Keep a clear, straight sight line to the actual sign.
            for setback in (6.5, 5.0, 3.8, 2.5, 1.8, 1.0, 0.5):
                wait = (
                    round(approach_xy[0] - math.sin(yaw) * setback, 3),
                    round(approach_xy[1] + math.cos(yaw) * setback, 3),
                )
                if model.airside.clear(floor, wait, approach_xy):
                    break
            else:
                raise ValueError(name)
            gates[name] = [floor, *approach_xy, yaw, *wait]
        if kind == "shop" and spot.get("store") == "coffee":
            point = tuple(round(v, 3) for v in approach(spot))
            air = model.shops[key]["zone"] == "airside"
            if (model.airside if air else model.landside).valid(floor, point):
                cafes[key] = [floor, *point, yaw, int(air)]
        if kind == "lift":
            lifts[name] = [x, round(y + 3.31, 3)]
    # The model uses paired security poses on either side of each scanner.
    # Join only the selected lanes and only on the cleared side, never let
    # other segments return through the landside to shorten their display.
    lanes = {
        "D1": -93,
        "D2": -111,
        "D3": -120,
        "D4": -129,
        "I1": 121,
        "I2": 130,
        "I3": 139,
        "I4": 152.5,
    }
    strips = [sh.box(x - 0.24, -49.1, x + 0.24, -40.1) for x in lanes.values()]
    for s in strips:
        assert model.mesh._floors[3][0].polygon.covers(s)
    surfaces = {}
    for f in (1, 2, 3, 4):
        for region in model.airside._floors[f]:
            if region.polygon.area < 1:
                continue
            index = (
                str(f)
                if f != 1
                else ("west" if region.polygon.centroid.x < 0 else "east")
            )
            surfaces[index] = mesh(region, strips if f == 3 else ())
    surfaces["hall"] = mesh(model.landside._floors[3][0])
    surfaces["public"] = mesh(
        next(r for r in model.mesh._floors[1] if r.contains((0, 120)))
    )
    return dict(
        surfaces=surfaces,
        doors=doors,
        desks=desks,
        lanes=lanes,
        gates=gates,
        lifts=lifts,
        cafes=cafes,
    )


if __name__ == "__main__":
    data = make()
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    if "--check" in sys.argv:
        if encoded != TARGET.read_text(encoding="utf-8"):
            raise SystemExit("GLB projection is outdated")
    else:
        TARGET.write_text(encoded, encoding="utf-8")
    print(
        f"{len(data['gates'])} boarding gates, {len(data['desks'])} desks, "
        f"{len(data['surfaces'])} walkable surfaces"
    )
