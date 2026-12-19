"""Adapt model_T2's free-roam coordinates to the existing PAJP journey solver."""

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from functools import lru_cache
import hashlib
from itertools import pairwise
import json
from math import cos, dist, sin
from pathlib import Path
from threading import Lock
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field

from .itinerary import Schedule, ShopStop, solve_itinerary
from .models import Data, Edge, Entry, Floor, Gate, Id, Manifest, Node
COMMIT = "358ee06e2b3035b556f1b6c06b95993e8915f1aa"
SHA256 = "1101946b02316d03cc19b3260d2fecda88099163beb3b6777d2b172f00829fc4"
from .walk_belts import BeltRouter

router = APIRouter(prefix="/api/v2/walk", tags=["Baiyun T2"])
WALK_SHA256 = "ef8db7e7d93329ad1faf5c72937867aab9fc16f973dc1afc4670cb3652c37a29"
VERSION = "T2Walk-" + COMMIT[:7]
XY = tuple[float, float]
_lock = Lock()


class WalkRequest(Data):
    floor: int = Field(ge=1, le=4)
    x: float = Field(ge=-1000, le=1000)
    y: float = Field(ge=-1000, le=1000)
    gate: Id = "B253"
    stage: int = Field(default=0, ge=0, le=2)
    minutes_left: int = Field(default=90, ge=0, le=1440)
    seconds_left: int | None = Field(default=None, ge=0, le=86400)
    buffer_min: int = Field(default=10, ge=0, le=120)
    speed: float = Field(default=1.2, ge=0.5, le=2)
    coffee: bool = False
    stops: list[Id] = Field(default_factory=list, max_length=4)
    walkways: bool = False


class Step(Data):
    kind: Literal["check", "sec", "lift", "gate", "shop", "walkway"]
    poi_id: Id | None = None
    name: str
    floor: int
    path_xy: list[XY]
    yaw: float
    to_floor: int | None = None
    exit_xy: XY | None = None
    distance_m: float
    duration_s: int
    service_s: int = 0
    ride_m: float = 0


class WalkPlan(Data):
    version: str = VERSION
    surveyed: Literal[False] = False
    gate: str
    distance_m: float
    steps: list[Step]
    schedule: Schedule


class RemainingGate(Gate):
    # This internal journey may start beyond screening. The map import contract
    # for complete itineraries still requires at least one checkpoint.
    checkpoints: list[Id]


def approach(spot):
    a = spot["a"]
    return spot["x"] - 3.74 * sin(a), spot["y"] + 3.74 * cos(a)


class Terminal:
    def __init__(self):
        try:
            from .walkmesh import WalkMesh
        except ImportError:
            raise HTTPException(503, "请在后端环境安装 requirements.txt 中的 Shapely。") from None
        raw = Path(__file__).with_name("walk.json").read_bytes()
        if hashlib.sha256(raw).hexdigest() != WALK_SHA256:
            raise HTTPException(503, "漫游地图与模型版本不匹配。")
        data = json.loads(raw)
        self.mesh = WalkMesh(data)
        # Policy masks in the pinned model's frame, only for *guided* departures.
        # The viewer permits free entry across both security openings. Do not
        # send a cleared passenger back through those, baggage claim, landside
        # transfer hall or public dining platform as a shorter route to a gate.
        public = {
            "1": [0, 84, 499.5, 235.5, 0],
            "2": [0, 30.5, 447.5, 298.5, 0],
            "3": [-18.5, 265.75, 604.5, 628, 0],
            "4": [-35, 37.5, 569.5, 138.5, 0],
        }
        self.airside = WalkMesh({
            "maps": data["maps"],
            "obstacles": {k: boxes + [public[k]] for k, boxes in data["obstacles"].items()},
        })
        # A public 4F restaurant is served by the dining lift. The other 4F
        # landings are beyond security, even when the model allows free roam.
        # WalkMesh expands each box by the same 25 cm as the viewer.
        limits = {
            "3": [[0, -545.25, 2000, 1000, 0], [784.25, 0, 1000, 2000, 0]],
            "4": [[0, -531.75, 2000, 1000, 0], [750.25, 0, 1000, 2000, 0]],
        }
        self.landside = WalkMesh({
            "maps": {k: data["maps"][k] for k in limits},
            "obstacles": {k: data["obstacles"][k] + limits[k] for k in limits},
        })
        self.belts = BeltRouter(data["spots"])
        self.spots = {f"p{i}": dict(s, id=f"p{i}") for i, s in enumerate(data["spots"])}
        self.shops = json.loads(Path(__file__).with_name("walk_pois.json").read_bytes())
        if self.shops.keys() != {k for k, s in self.spots.items() if s["t"] == "shop"}:
            raise HTTPException(503, "商店目录与模型版本不匹配。")
        self.gates = {s["n"]: s for s in self.spots.values() if s["t"] == "gate"}
        self.lifts = defaultdict(list)
        endpoints = [s for s in self.spots.values() if s["t"] == "lift"]
        for s in endpoints:
            if not any(t["f"] == s["to"] and t["to"] == s["f"] and
                       (t["n"], t["x"], t["y"]) == (s["n"], s["x"], s["y"])
                       for t in endpoints):
                raise HTTPException(503, "电梯上下层落点不匹配。")
            self.lifts[s["f"]].append(s)

    def selections(self, req, gate):
        """Resolve only model-backed poses, products and dwell times."""
        if len(set(req.stops)) != len(req.stops):
            raise HTTPException(422, "同一家店只能加入一次。")
        public, airside = {}, {}
        for key in req.stops:
            info = self.shops.get(key)
            if not info:
                raise HTTPException(422, "找不到所选店铺，请重新选择。")
            if info["zone"] == "public":
                if req.stage == 2:
                    raise HTTPException(422, f"已过安检，无法返回公共区的{info['name']}。")
                public[key] = key
            elif info["zone"] == "airside":
                airside[key] = key
            else:
                raise HTTPException(422, f"{info['name']}在到达区，无法加入出发行程。")
        if req.coffee:
            # Keep the legacy request and schedule id, with the actual pose
            # exposed on the step. Remote gates use their departure level.
            level = gate["f"] if gate["f"] != 1 else (3 if req.gate.startswith("A") else 2)
            cafes = [self.spots[k] for k, info in self.shops.items()
                     if info["zone"] == "airside" and info["category"] == "coffee"
                     and self.spots[k]["f"] == level]
            cafe = min(cafes, key=lambda s: dist(approach(s), approach(gate)))
            if cafe["id"] not in airside:
                if len(req.stops) == 4:
                    raise HTTPException(422, "每次最多添加四个停留点，含咖啡。")
                airside[cafe["id"]] = "coffee"
        return public, airside


@lru_cache(maxsize=1)
def terminal():
    return Terminal()


class Graph:
    """Directed edges between interactive poses. Floor changes use paired lifts.

    A walking segment never spans a lift or the viewer's security transition.
    Each leg has its own transfer nodes so that it cannot bypass an activity.
    """

    def __init__(self, model, *, speed=1.2, walkways=False):
        self.model = model
        self.mesh = model.mesh
        self.speed = speed
        self.walkways = walkways
        self.nodes = {}
        self.edges = []
        self.actions = {}

    def add(self, key, floor, xy, **action):
        self.nodes[key] = Node(floor=f"F{floor}", xyz_m=[xy[0], 0, xy[1]])
        self.actions[key] = action
        return key

    def pose(self, key):
        node = self.nodes[key]
        return int(node.floor[1:]), (node.xyz_m[0], node.xyz_m[2])

    def edge(self, src, dst, path=(), delay=0, kind="walk"):
        metres = sum(dist(a, b) for a, b in pairwise(path))
        self.edges.append(Edge(
            id=f"e{len(self.edges)}", src=src, dst=dst, kind=kind, step_free=True,
            distance_m=metres, via_m=[[x, 0, y] for x, y in path[1:-1]],
            extra_s=delay or int(not metres),
        ))

    def walk(self, src, dst, path):
        self.edge(src, dst, path, self.actions[dst].get("delay", 0))
        if self.walkways and self.mesh is self.model.airside:
            self.model.belts.connect(self, src, dst, path, self.speed)

    def connect(self, start, end):
        # Search by lift changes, then let PAJP compare the feasible walks and
        # elevator choices. 1F has three separate components, not a single hall.
        goal_floor, goal = self.pose(end)
        frontier = [start]
        used = set()
        while frontier:
            found = False
            for src in frontier:
                floor, here = self.pose(src)
                if floor == goal_floor and (path := self.mesh.path(floor, here, goal)):
                    self.walk(src, end, path)
                    found = True
            if found:
                return
            next_level = {}
            for src in frontier:
                floor, here = self.pose(src)
                for lift in self.model.lifts[floor]:
                    name = lift["n"]
                    if name in used:
                        continue
                    xy = (lift["x"], lift["y"] + 3.31)
                    path = self.mesh.path(floor, here, xy)
                    if not path:
                        continue
                    if name not in next_level:
                        dst = lift["to"]
                        key = f"lift{len(self.nodes)}"
                        self.add(key, floor, xy, kind="lift", name=name, yaw=lift["a"],
                                 exit_xy=xy, to_floor=dst, poi_id=lift["id"])
                        out = self.add(key + "out", dst, xy)
                        self.edge(key, out, delay=45, kind="elevator")
                        next_level[name] = (key, out)
                    self.walk(src, next_level[name][0], path)
            used.update(next_level)
            frontier = [out for _, out in next_level.values()]
        raise HTTPException(422, "当前位置与目标没有连通步道。请用楼层地图选择可达落点。")

    def connect_visits(self, start, end, selected, before=None):
        """Allow PAJP to compare all valid visit orders and optional subsets."""
        stops = []
        for key, visit_id in selected.items():
            spot = self.model.spots[key]
            info = self.model.shops[key]
            self.add(key, spot["f"], approach(spot), kind="shop", name=info["name"],
                     yaw=spot["a"], poi_id=key)
            stops.append(ShopStop(
                id=visit_id, node=key, name=info["name"], duration_min=info["minutes"],
                before_checkpoint=before, visit_only=True,
            ))
        for src in (start, *selected):
            for dst in (*selected, end):
                if src != dst:
                    self.connect(src, dst)
        return stops

    def steps(self, legs, schedule):
        dwell = {visit.node: visit.duration_s for visit in schedule.visits}
        for leg in legs.segments:
            action = self.actions[leg.dst]
            if not action:  # Exit pose after security or an elevator ride.
                continue
            params = action.copy()
            check = params.pop("delay", 0)
            service = params.pop("service_s", check)
            if action["kind"] == "sec":
                service = 360
            elif action["kind"] == "lift":
                service = 45
            elif action["kind"] == "shop":
                service = dwell[leg.dst]
            yield Step(
                **params, floor=int(leg.from_floor[1:]),
                path_xy=[(x, y) for x, _, y in leg.points_m],
                distance_m=leg.distance_m, duration_s=leg.duration_s - check + service,
                service_s=service,
            )


@router.post("/plan")
def plan(req: WalkRequest) -> WalkPlan:
    with _lock:
        model = terminal()
    spot = model.gates.get(req.gate)
    if not spot:
        raise HTTPException(422, "该登机口不在当前模型中。")
    if not model.mesh.valid(req.floor, (req.x, req.y)):
        raise HTTPException(422, "当前位置不可行走，请起身或在楼层地图重新定位。")
    public, airside = model.selections(req, spot)
    g = Graph(model, speed=req.speed, walkways=req.walkways)
    pos = g.add("start", req.floor, (req.x, req.y))
    entry = Entry(id="origin", name="当前位置", node=pos, transfer_s=0)
    checkpoints = []
    stops = []
    if req.stage < 2:
        g.mesh = model.landside
        if not g.mesh.valid(*g.pose(pos)):
            raise HTTPException(422, "请先在 3F 出发入口或 4F 公共餐饮层开始办理出发手续。")
    if req.stage == 0:
        check = g.add("check", 3, (-35.65, 131.95), kind="check", name="H 岛自助值机",
                      yaw=0, delay=120, poi_id="p667")
        g.connect(pos, check)
        checkpoints.append(check)
        pos = check
    if req.stage <= 1:
        intl = req.gate.startswith("A")
        x = 139 if intl else -111
        exit_xy = (x, -49)
        sec = g.add("screen", 3, (x, -40.2 if intl else -40.3), kind="sec",
                    name="国际联检" if intl else "国内安检", yaw=0, exit_xy=exit_xy,
                    poi_id="p925" if intl else "p914")
        stops.extend(g.connect_visits(pos, sec, public, before=sec))
        checkpoints.append(sec)
        pos = g.add("cleared", 3, exit_xy)
        # This is the viewer's E confirmation, never a straight walking line.
        g.edge(sec, pos, delay=360)
    g.mesh = model.airside
    if not g.mesh.valid(*g.pose(pos)):
        raise HTTPException(422, "当前在公共区。请用登机牌回到安检后区域，再开启指引。")
    dest = g.add("gate", spot["f"], approach(spot), kind="gate", name=req.gate,
                 yaw=spot["a"], poi_id=spot["id"])
    stops.extend(g.connect_visits(pos, dest, airside))
    gate = RemainingGate(id=req.gate, name=req.gate, node=dest, checkpoints=checkpoints)
    pack = Manifest(
        schema_version=1, airport="CAN", terminal="T2", source="training", frame="glTF-m-Y-up",
        floors=[Floor(id=f"F{k}", name=f"{k}F", model_sha256=SHA256) for k in range(1, 5)],
        nodes=g.nodes, edges=g.edges, entries=[entry], gates=[gate],
    )
    start = datetime.now(UTC).replace(microsecond=0)
    remaining = req.seconds_left if req.seconds_left is not None else req.minutes_left * 60
    leg, schedule = solve_itinerary(
        pack, VERSION, entry, gate, True, req.speed, start=start,
        cutoff=start + timedelta(seconds=remaining), buffer_min=req.buffer_min, stops=stops,
    )
    return WalkPlan(gate=req.gate, steps=list(g.steps(leg, schedule)), schedule=schedule,
                    distance_m=leg.distance_m)
