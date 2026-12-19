"""Same-floor connectors in the illustrative T2 scene's (x, z) coordinates.

The itinerary owns all changes of floor and passage through controls. This
module only connects points within one accessible part of one floor. A named
checkpoint can terminate either adjacent leg, never a shortcut through it.
"""

from functools import lru_cache
from heapq import heappop, heappush
from itertools import pairwise
from math import ceil, dist, isfinite
from typing import Literal

from fastapi import HTTPException

Point = tuple[float, float]
LINK_RADIUS = 40  # scene units, 100 metres
# Axis and coordinate of each boundary in zone(). A straight segment need
# only be sampled once in each cell of this grid, even at oblique crossings.
DIVIDERS = {
    "1F": ((1, -34), (0, 0)),
    "3F": ((1, -69), (1, -32), (0, 0), (0, 154)),
    "4F": ((0, 140), (1, -65)),
}


def zone(floor: str, x: float, z: float) -> Literal["public", "domestic", "international"]:
    """The 3F security checkpoint itself is still on the public side."""
    if floor == "1F" and z <= -34:
        return "domestic" if x < 0 else "international"
    if floor == "2F":
        return "domestic"
    if floor == "3F" and (z < -32 or x >= 154):
        return "domestic" if x < 0 or z <= -69 else "international"
    if floor == "4F":
        return "domestic" if x >= 140 and z <= -65 else "international"
    return "public"


def _crosses_zone(floor, a, b):
    # Both ends may belong to the same zone while the chord cuts across
    # another concourse. Check interior intervals only: a control may be
    # an endpoint of a leg on either side.
    cuts = [0, 1]
    for axis, coord in DIVIDERS.get(floor, ()):
        lo, hi = a[axis], b[axis]
        if lo < coord < hi or hi < coord < lo:
            cuts.append((coord - lo) / (hi - lo))
    if len(cuts) == 2:
        return False
    previous = None
    for left, right in pairwise(sorted(cuts)):
        if left == right:
            continue
        t = (left + right) / 2
        current = zone(floor, a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))
        if previous and previous != current:
            return True
        previous = current
    return False


def _point(position) -> Point:
    if (isinstance(position, (list, tuple)) and len(position) == 2 and
            all(type(n) in (int, float) and -1000 < n < 1000 and isfinite(n) for n in position)):
        return tuple(position)
    raise HTTPException(422, "位置无效，请在楼层图内选择步行区域。")


def _cross(a, b, p):
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


class _Floor:
    """A visibility graph over the exported centre lines and fixture corners."""

    def __init__(self, floor, data):
        self.floor = floor
        rings = [data["floor_outlines"][floor], *data["floor_holes"][floor]]
        self.edges = [
            (min(x, u), max(x, u), min(z, v), max(z, v), (x, z), (u, v))
            for ring in rings for (x, z), (u, v) in pairwise(ring)
        ]
        self.blocks = []
        self.guides = set()
        self.screen = None
        self.checkpoints = {}
        self.lanes = data["walk_lanes"]
        for box in data["walk_areas"][floor]:
            self._block(*box)
        for p in data["walk_points"]:
            if p["floor"] != floor:
                continue
            x, z, kind = p["x"], p["z"], p["kind"]
            if kind in ("stairs", "lift", "escalator"):
                depth = 6 if kind == "lift" else 10
                self._block(x, z + (1 if z > 0 else -1) * (depth / 2 + .3),
                            7.9 if kind == "lift" else 6, depth - .6)
            if kind in ("screen", "security", "customs", "border"):
                lane = f"lane{x}"
                if kind == "screen":
                    self.screen = z
                    zones = ("outside", "hall")
                elif kind == "customs":
                    zones = ("hall", lane + "C")
                elif kind == "border":
                    zones = (lane + "C", lane + "B")
                else:
                    zones = (lane + "B", "international") if x > 0 else ("hall", "domestic")
                self.checkpoints[x, z] = zones
                for side in (-1, 1):
                    depth = 7.4 if kind in ("screen", "security") else 3.8
                    self._block(x + side * 3.55, z, 3.5, depth, corners=False)
                    # Keep a turning point at the outside of the baggage scanner.
                    # Its inside edge leads to a checkpoint, not another corridor.
                    for d in (-1, 1):
                        self.guides.add((x + side * 5.5, z + d * (depth / 2 + .3)))
                    self.guides.add((x, z + side * (depth / 2 + 1)))
        # 1F and 3F contain both a public hall and secure boarding piers.
        if floor in data["walk_aisles"]:
            self._public(data)
        for a, b in data["walk_corridors"][floor]:
            # Split the longest piers so a passenger between shop fronts
            # can reconnect even when neither end of the pier is visible.
            n = max(1, ceil(dist(a, b) / LINK_RADIUS))
            for i in range(n + 1):
                self.guides.add(tuple(u + (v - u) * i / n for u, v in zip(a, b)))

    def _block(self, x, z, width, depth, corners=True):
        left, right = x - width / 2, x + width / 2
        top, bottom = z - depth / 2, z + depth / 2
        self.blocks.append((left, right, top, bottom))
        if corners:
            self.guides.update((u, v) for u in (left - .5, right + .5)
                               for v in (top - .5, bottom + .5))

    def _rail(self, z, openings, radius):
        left = -150
        for x in sorted(openings) + [150 + radius]:
            right = x - radius
            self._block((left + right) / 2, z, right - left, .35, corners=False)
            if x <= 150:
                self.guides.update((x, z + d) for d in (-3, 3))
            left = x + radius

    def _public(self, data):
        # Structural dimensions correspond to architecture.ts and mobility.ts.
        # Keep model-derived kiosk entrances, banks and lanes as the anchors.
        aisle = data["walk_aisles"][self.floor]
        self.guides.update((x, aisle) for x in (-112, -54, 0, 54, 112))
        if self.floor == "B2":
            for side in (-1, 1):
                for z in (-25, 8, 36):
                    self._block(side * 46.5, z, 85, 11)
                    # Preserve the accessible parking bay next to the footpath.
                    self._block(side * 118.5, z, 25, 11)
                for z in (-34, 46):
                    for x in (8, 41, 72, 122):
                        self._block(side * x, z, 2.4, 2.4)
        elif self.floor in ("B1", "1F"):
            self.guides.update([(0, 19), (0, 43), (0, 95)])
            for side in (-1, 1):
                for x in (32, 62, 92):
                    self._block(side * x, 26, 1.8, 1.8, corners=False)
                    self._block(side * x, 50.4, 8, 4.5)
                for x in (31, 58, 88, 110):
                    if self.floor != "B1" or side < 0 or x < 88:
                        self._block(side * x, 8.5, 12, 4.7)
        else:
            self._rail(111, data["equipment_doors"], 4)
            self._rail(5, [s * x for s in (-1, 1) for x in data["equipment_splits"]], 4)
            self._block(0, -19, 27, 9)  # Sky Stage
            for x in data["walk_islands"]:
                self._block(x, 40.5, 9, 42, corners=False)
                for side in (-1, 1):
                    gap = x + side * 9.5
                    self.guides.update([(gap, 11), (gap, aisle)])
                    # Each bank has three desks per queue. Enter through the
                    # side opening rather than cutting across the queue belts.
                    for z in range(21, 58, 9):
                        self._block(x + side * 5.5, z, 2.8, .24, corners=False)
                        if z < 57:
                            self.guides.add((gap, z + 4.5))
            for side in (-1, 1):
                self.guides.add((side * 112, 95))
                self.guides.add((side * 134, 0))
                for x in self.lanes:
                    cx = side * x
                    self.guides.update([(cx, 0), (cx, -37)])
                    for offset in (-5.9, 5.9):
                        self._block(cx + offset, -18.5, .3, 27, corners=False)

    def _inside(self, point):
        x, z = point
        if any(l <= x <= r and t <= z <= b for l, r, t, b in self.blocks):
            return False
        # Odd/even ray crossings preserve the large cut-outs between piers.
        inside = False
        for _, right, top, bottom, a, b in self.edges:
            if top <= z < bottom and x < right and (_cross(a, b, point) > 0) == (a[1] < b[1]):
                inside = not inside
        return inside

    def zones(self, point):
        x, z = point
        if not self._inside(point):
            return ()
        if point in self.checkpoints:
            return self.checkpoints[point]
        region = zone(self.floor, x, z)
        if region != "public":
            if x == 0 and (self.floor == "1F" or self.floor == "3F" and z > -69):
                return ()
            return (region,)
        # Exclude the tracks, arrivals-only baggage hall and vehicle lanes.
        if (self.floor == "B1" and z < -30.5 or self.floor == "1F" and not 0 < z < 119
                or self.floor == "3F" and z > 129):
            return ()
        if z == self.screen:
            return ()
        if (z < self.screen) == (self.floor in ("B1", "B2")):
            return ("outside",)
        if self.floor == "3F":
            if z == -32:
                return ()
            if (x > 13.5 and z <= -12) or (x >= 0 and z <= -14.5):
                for lane in self.lanes:
                    if abs(x - lane) < 5.75 and z not in (-12, -22):
                        return (f"lane{lane}" + ("C" if z > -22 else "B"),)
                return ()
        return ("hall",)

    def clear(self, a, b):
        # Segment/AABB separating axes: x, z, then the segment normal.
        x, z = a
        dx, dz = b[0] - x, b[1] - z
        x0, x1 = sorted((x, b[0]))
        z0, z1 = sorted((z, b[1]))
        for left, right, top, bottom in self.blocks:
            if x1 < left or right < x0 or bottom < z0 or z1 < top:
                continue
            if abs(dx * (top + bottom - 2 * z) - dz * (left + right - 2 * x)) <= (
                    abs(dx) * (bottom - top) + abs(dz) * (right - left)):
                return False
        for left, right, top, bottom, c, d in self.edges:
            if x1 < left or right < x0 or bottom < z0 or z1 < top:
                continue
            if _cross(a, b, c) * _cross(a, b, d) <= 0 and _cross(c, d, a) * _cross(c, d, b) <= 0:
                return False
        return not _crosses_zone(self.floor, a, b)


@lru_cache(maxsize=6)
def _floor(floor):
    from .t2 import graph

    data = graph()
    if floor not in data["floor_outlines"]:
        raise HTTPException(422, "请选择有效楼层。")
    return _Floor(floor, data)


@lru_cache(maxsize=32)
def _nodes(floor, zone):
    scene = _floor(floor)
    return sorted(p for p in scene.guides if zone in scene.zones(p))


@lru_cache(maxsize=2048)
def _links(floor, zone, node):
    # Only expand reached static waypoints. Passenger locations are not cached.
    scene = _floor(floor)
    return [
        (q, length) for q in _nodes(floor, zone)
        if q != node and (length := dist(node, q)) <= LINK_RADIUS
        and scene.clear(node, q)
    ]


def walk(floor: str, start: list[float], end: list[float]) -> list[list[float]]:
    """Connect both endpoints by a walkable polyline, without changing zones."""
    a, b = _point(start), _point(end)
    scene = _floor(floor)
    origin, destination = scene.zones(a), scene.zones(b)
    if not origin or not destination:
        raise HTTPException(422, "位置不在可步行区域，请避开墙体、柜台和车道。")
    zone = next((s for s in origin if s in destination), None)
    if zone is None:
        raise HTTPException(422, "不能跨越入楼初检、联检或安检区域，请按路线完成相应手续。")
    if scene.clear(a, b):
        return [list(a), list(b)]

    # A* with temporary links at each end. This also handles an arbitrary point
    # between two planned steps, without snapping the passenger to a corridor.
    nodes = _nodes(floor, zone)
    costs, previous = {a: 0}, {}
    queue = [(dist(a, b), 0, a)]
    while queue:
        _, cost, p = heappop(queue)
        if cost > costs[p]:
            continue
        if p == b or scene.clear(p, b):
            path = [list(b)]
            while p != a:
                path.append(list(p))
                p = previous[p]
            return [list(a), *reversed(path)]
        if p == a:
            neighbours = [(q, dist(p, q)) for q in nodes if scene.clear(p, q)]
        else:
            neighbours = _links(floor, zone, p)
        for q, length in neighbours:
            candidate = cost + length
            if candidate < costs.get(q, float("inf")):
                previous[q], costs[q] = p, candidate
                heappush(queue, (candidate + dist(q, b), candidate, q))
    raise HTTPException(422, "当前位置与目标之间没有可通行的步行路线，请另选落点。")


def validate_drag(floor: str, start: list[float], end: list[float]) -> None:
    """Allow repositioning within a connected area, never onto a control."""
    a, b = _point(start), _point(end)
    scene = _floor(floor)
    if a != b and b in scene.checkpoints:
        raise HTTPException(422, "请在检查点前停下，按路线完成核验。")
    walk(floor, start, end)
