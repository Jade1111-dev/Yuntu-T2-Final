"""Baiyun T2 gate itineraries on the illustrative terminal model.

The only positional handoff is a passenger-selected public entrance. No
geographic coordinate is projected onto the unsurveyed model.
"""

import hmac
import json
import math
from contextlib import closing
from datetime import datetime, timedelta
from functools import lru_cache
from itertools import pairwise
from pathlib import Path
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import AwareDatetime, Field, ValidationError, field_validator

from .. import accounts, deepseek, equipment, usage, vision
from . import advisor, amap, equipment_advice, intent
from .agent_tools import FacilityKind, Gate as GateCode
from .forecast import Scenario, forecast
from .itinerary import Schedule, ShopStop, solve_itinerary
from .models import Data, Edge, Entry, Floor, Gate, Id, Manifest, Node

# One logical area, not inferred storefront coordinates. Point lies on the
# existing post-screening transfer aisle. Units below are original scene units.
ZONE = [37.0, -37.0]
SCALE = 0.4
DIRECTORY = "https://www.baiyunport.com/byairport-web/shops?type=4"
GRAPH = Path(__file__).with_name("t2-graph.json")


class Shop(Data):
    id: Id
    name: str
    category: str
    opens: str = "07:00"
    closes: str = "23:00"


SHOPS = [
    Shop(id="beauty", name="免税香化", category="香水与美妆"),
    Shop(id="tumi", name="TUMI", category="旅行箱包"),
    Shop(id="coach", name="COACH", category="皮具与配饰"),
    Shop(id="mcm", name="MCM", category="箱包"),
    Shop(id="marc", name="MARCJACOBS", category="时尚精品"),
    Shop(id="ferragamo", name="菲拉格慕", category="鞋履与皮具"),
    Shop(id="chloe", name="Chloe", category="时尚精品"),
    Shop(id="boutique", name="免税精品", category="综合精品"),
    Shop(id="general", name="免税烟酒综合", category="综合免税", opens="00:00", closes="24:00"),
]


class Catalog(Data):
    amap_ready: bool
    assistant_ready: bool
    vision_ready: bool
    map_version: str
    source: Literal["training"] = "training"
    directory: str = DIRECTORY
    shops: list[Shop]
    zone_xz: list[float]


class Selection(Data):
    id: Id
    minutes: int = Field(ge=1, le=60)


class Stop(Data):
    kind: FacilityKind
    after_security: bool = False
    urgent: bool = False
    occurrence: int = Field(default=1, ge=1, le=256)
    minutes: int = Field(ge=0, le=120)
    id: str | None = Field(default=None, max_length=100)


class Trip(Data):
    traffic: Literal["default", "busy"] = "default"
    pack_min: Literal[0, 3] = 0
    gate: str = Field(pattern=r"^[AB][0-9]{2,3}(?:,[AB]?[0-9]{2,3})?$")
    origin: Literal["B2", "B1", "1F", "3F"]
    online: bool = False
    bag: bool = True
    step_free: bool = False
    stairs: bool = False
    island: str | None = Field(default=None, pattern=r"^[C-HJ-NPQ]$")
    start_at: AwareDatetime
    cutoff_at: AwareDatetime
    buffer_min: int = Field(default=10, ge=0, le=120)
    shops: list[Selection] = Field(default_factory=list, max_length=5)
    # A full list of discretionary visits must never crowd out immediate needs.
    stops: list[Stop] = Field(default_factory=list, max_length=6 + len(intent.URGENT_KINDS))

    @field_validator("stops")
    @classmethod
    def stop_limits(cls, stops):
        urgent = [s.kind for s in stops if s.urgent]
        if len(stops) - len(urgent) > 6:
            raise ValueError("Too many stops.")
        if not set(urgent) <= intent.URGENT_KINDS or len(urgent) != len(set(urgent)):
            raise ValueError("Invalid immediate stop.")
        return stops

    @field_validator("gate")
    @classmethod
    def shared_stand(cls, value):
        # A boarding pass or a voice request can specify one number of a
        # shared stand. Keep a single canonical gate in signed route state.
        return gate_ref(value) or value

    @field_validator("start_at", "cutoff_at", mode="before")
    @classmethod
    def iso_time(cls, value):
        if isinstance(value, str):
            value = datetime.fromisoformat(value)
        if isinstance(value, datetime) and not 2 <= value.year <= 9998:
            raise ValueError("Time outside supported range.")
        return value


class Stage(Data):
    queue_s: int | None = None
    stop_id: str | None = None
    name: str
    desc: str
    kind: str
    floor: str
    next_floor: str | None = None
    path_xz: list[list[float]]
    distance_m: float
    walk_s: int
    service_s: int

    @property
    def interrupted_security(self) -> bool:
        # History steps carry wait already spent, never airside clearance.
        return self.kind == "walk" and self.queue_s is not None


class Cursor(Data):
    # Only the server may set service progress or a new anchor.
    stages: list[Stage] = Field(min_length=1, max_length=256)
    route_sig: str = Field(pattern=r"^[a-f0-9]{64}$")
    spent_s: int = Field(ge=0, le=604800)
    delay_s: int = Field(default=0, ge=0, le=604800)
    position: list[float] | None = Field(default=None, min_length=2, max_length=2)


class Question(Data):
    trip: Trip | None = None
    question: str = Field(min_length=1, max_length=600)
    share_with_model: bool = False
    live: advisor.Live | None = None
    road: advisor.Road | None = None
    history: list[advisor.Turn] = Field(default_factory=list, max_length=4)
    position: equipment_advice.Position | None = None
    flight_number: str | None = Field(default=None, max_length=32)
    progress: Cursor | None = None
    candidates: list[Annotated[str, Field(max_length=8192)]] = Field(default_factory=list, max_length=4)
    selected: str | None = Field(default=None, max_length=64)


class LiveOptions(Data):
    pack_min: Literal[0, 3] = 0
    trip: Trip
    progress: Cursor


class Recalculate(Data):
    traffic_event: Literal["default", "busy"] | None = None
    gate_event: GateCode | None = None
    trip: Trip
    progress: Cursor | None = None
    proposal: str | None = Field(default=None, max_length=8192)
    drop: list[float] | None = Field(default=None, min_length=2, max_length=2)
    finish_stop: bool = False


class Recovery(Data):
    trip: Trip
    progress: Cursor
    recovery_token: str = Field(min_length=1, max_length=256 * 1024)


class Result(Data):
    schedule: Schedule
    map_version: str
    step_free: bool
    distance_m: float
    stages: list[Stage]
    route_sig: str = ""
    recovery_token: str = ""


@lru_cache(maxsize=1)
def graph():
    return json.loads(GRAPH.read_text(encoding="utf-8"))


def version():
    return "T2-" + graph()["source_sha256"][:16]


def gate_ref(value: str) -> str | None:
    gates = graph()["gate_floors"]
    if value in gates:
        return value
    for ref in gates:
        if "," in ref and value in {
            part if part[0].isalpha() else ref[0] + part for part in ref.split(",")
        }:
            return ref
    return None


def xyz(point):
    return [point[0] / SCALE, 0.0, point[1] / SCALE]


def security_timing(baseline_s: int, traffic: Scenario) -> tuple[int, int]:
    """Split the local demo time into handling and queue; transfer only the scenario difference."""
    # A lane includes at least 60 s handling and at most 7 min of baseline queue.
    baseline_queue = max(0, min(7 * 60, baseline_s - 60))
    queue = max(0, baseline_queue + forecast(traffic)["delta_s"])
    return baseline_s - baseline_queue + queue, queue


def security_started(stages: list[Stage], spent_s: int) -> bool:
    elapsed = 0
    for stage in stages:
        elapsed += stage.walk_s
        if stage.interrupted_security:
            return True
        if stage.kind == "security":
            return stage.queue_s is None or elapsed <= spent_s
        elapsed += stage.service_s
    return False


def corridor(q, *, lifts_only=False):
    """Build a directed corridor through mandatory controls with a shopping alternative."""
    data = graph()
    gate_floor = data["gate_floors"].get(q.gate)
    if not gate_floor:
        raise HTTPException(422, "登机口不在当前 T2 模型中。")
    key = f"{q.gate[0]}/{q.origin}/{int(q.step_free)}/{int(q.bag)}/{int(q.online)}"
    # Account-level step-free constraints always take precedence, including
    # when an itinerary was first submitted from a guest session.
    if lifts_only:
        key = f"{q.gate[0]}/{q.origin}/0/{int(q.bag)}/{int(q.online)}/trolley"
    elif q.stairs and not q.step_free:
        key += "/stairs"
    island = q.island
    if not island and (not q.online or q.bag or q.gate.startswith("A")):
        island = data["gate_islands"].get(q.gate)
    if island:
        key += "/" + island
    prefix = data["procedures"].get(f"{key}/{gate_floor}")
    if not prefix:
        # The exported combinations only include islands in the correct area
        # and omit desk selection for online domestic trips without baggage.
        raise HTTPException(422, "所选值机岛不适用于本次行程，请重新选择或使用自动分配。")
    info = data["instructions"]
    landing = info[prefix[-1]["poi"]]["id"]
    pier = data["piers"].get(f"{q.gate}/{landing}")
    if not pier:
        raise HTTPException(422, "登机口不在当前 T2 模型中。")
    steps = [{**s, **info[s["poi"]]} for s in prefix + pier]
    # Keep the checkpoint's actual handling time separate from its
    # historical board estimate. The route solver charges the queue once.
    for step in steps:
        if step["kind"] == "security":
            step["service"], step["queue_s"] = security_timing(step["service"], q.traffic)
    nodes, edges, labels, checkpoints = {}, [], {}, []

    def node(key, floor, pt):
        nodes[key] = Node(floor=floor, xyz_m=xyz(pt))
        return key

    def connect(src, dst, path, label, kind="walk", service=0):
        edge_id = f"e{len(edges)}"
        distance = sum(math.dist(a, b) for a, b in pairwise(path)) / SCALE
        edges.append(Edge(
            id=edge_id, src=src, dst=dst, distance_m=distance,
            extra_s=service - label.get("queue_s", 0),
            via_m=[xyz(point) for point in path[1:-1]], kind=kind,
            step_free=kind not in {"escalator", "stairs"},
        ))
        labels[edge_id] = label

    start = steps[0]
    previous = node("entry", start["f"], start["path"][0])
    for index, step in enumerate(steps[1:], 1):
        path, floor = step["path"], step["f"]
        assert nodes[previous] == Node(floor=floor, xyz_m=xyz(path[0]))
        transfer = step.get("next")
        if len(path) > 1 or (not transfer and step["service"]):
            dest = node(f"p{index}", floor, path[-1])
            connect(previous, dest, path, step, service=0 if transfer else step["service"])
            if q.shops and steps[index - 1]["kind"] == "security":
                # All international departures pass the same airside aisle.
                # Keep the entire onward pier on 3F, including its bends.
                zone = node("duty", floor, ZONE)
                onward = path[2:] if len(path) > 2 and path[2][1] == ZONE[1] else path[1:]
                connect(previous, zone, [*path[:2], ZONE], {
                    "name": "国际出发免税集中区", "kind": "duty",
                    "desc": "通过国际查验后进入免税区。区域示意，具体店面请看现场导视。",
                })
                connect(zone, dest, [ZONE, *onward], step)
            previous = dest
        if transfer:
            dest = node(f"landing{index}", transfer, path[-1])
            kind = "elevator" if step["kind"] == "lift" else step["kind"]
            connect(previous, dest, [path[-1]], step, kind, step["service"])
            previous = dest
        if step["kind"] in {"screen", "checkin", "bag", "customs", "border", "security"}:
            checkpoints.append(previous)
    floors = sorted({n.floor for n in nodes.values()})
    pack = Manifest(
        schema_version=1, airport="CAN", terminal="T2", source="training", frame="glTF-m-Y-up",
        floors=[Floor(id=f, name=f, model_sha256=data["source_sha256"]) for f in floors],
        nodes=nodes, edges=edges,
        entries=[Entry(id="public", name=start["name"], node="entry", transfer_s=0)],
        gates=[Gate(id="scanner", name=q.gate, node=previous, checkpoints=checkpoints)],
    )
    return pack, labels


def walking_speed(step_free: bool, walk_mps: float | None = None) -> float:
    """Resolve metres per second without adding private data to the trip."""
    return walk_mps if walk_mps is not None else (48 if step_free else 68) / 60


def plan(q: Trip, *, lifts_only=False, walk_mps: float | None = None, preview: bool = True) -> Result:
    if q.shops and not q.gate.startswith("A"):
        raise HTTPException(422, "国内出发路线无法进入国际出发免税区。")
    directory = {shop.id: shop for shop in SHOPS}
    stops = []
    for item in q.shops:
        shop = directory.get(item.id)
        if not shop:
            raise HTTPException(422, "未找到这家免税店。")
        stops.append(ShopStop(
            id=item.id, name=shop.name, node="duty", duration_min=item.minutes,
            opens=shop.opens, closes=shop.closes,
        ))
    pack, labels = corridor(q, lifts_only=lifts_only)
    leg, schedule = solve_itinerary(
        pack, version(), pack.entries[0], pack.gates[0], q.step_free,
        walking_speed(q.step_free, walk_mps), start=q.start_at, cutoff=q.cutoff_at,
        buffer_min=q.buffer_min, stops=stops, preview=preview, exclusive_cutoff=True,
        queue_s={e.dst: labels[e.id]["queue_s"] for e in pack.edges if labels[e.id].get("queue_s")},
    )
    stages = []
    for segment in leg.segments:
        label = labels[segment.edge_id]
        path = [[round(x * SCALE, 4), round(z * SCALE, 4)] for x, _, z in segment.points_m]
        if segment.kind != "walk":
            if stages and stages[-1].kind == label["kind"] and stages[-1].next_floor is None:
                stages[-1].service_s = segment.duration_s
                stages[-1].next_floor = segment.to_floor
                continue
            service = segment.duration_s
        else:
            service = 0 if label.get("next") else label.get("service", 0)
        stages.append(Stage(
            name=label["name"], desc=label["desc"], kind=label["kind"], floor=segment.from_floor,
            next_floor=segment.to_floor if segment.kind != "walk" else None,
            path_xz=path, distance_m=segment.distance_m,
            walk_s=segment.duration_s - service, service_s=service, queue_s=label.get("queue_s"),
        ))
        if label["kind"] == "duty":
            for visit in schedule.visits:
                wait = int((visit.start_at - visit.arrival_at).total_seconds())
                stages.append(Stage(
                    name=visit.name, desc=f"免税集中区内停留 {visit.duration_s // 60} 分钟。" +
                    (f"预计等候开店 {math.ceil(wait/60)} 分钟。" if wait else ""),
                    kind="shop", floor="3F", path_xz=[ZONE], distance_m=0.0,
                    walk_s=0, service_s=wait + visit.duration_s,
                ))
    if sum(s.walk_s + s.service_s for s in stages) != schedule.elapsed_s:
        raise HTTPException(500, "路线时间不一致，无法生成行程。")
    return Result(
        schedule=schedule, map_version=version(), step_free=q.step_free,
        distance_m=leg.distance_m, stages=stages,
    )


def routes(connect, *, lan=False):
    from . import agent, knowledge, live_options, priority, proposals, trip_intent

    api = APIRouter(prefix="/api/v2/t2", tags=["Baiyun T2"])

    @api.get("/catalog")
    def catalog() -> Catalog:
        return Catalog(
            amap_ready=not lan and amap.configured(),
            assistant_ready=usage.enabled("chat") and bool(deepseek.config()),
            vision_ready=not lan and usage.enabled("ticket") and bool(vision.api_key()),
            map_version=version(), shops=SHOPS, zone_xz=ZONE,
        )

    @api.get("/graph")
    def download():
        return FileResponse(GRAPH, filename="t2-graph.json")

    def planner(request, *, asking=False, immediate=False, has_trip=True):
        with closing(connect()) as db:
            owner = accounts.current(db, request)
            if not owner:
                raise HTTPException(401, "请刷新页面，重新进入行程。")
            if asking:
                # Ten ordinary messages must not block an urgent local lookup.
                accounts.limit(db, request, "t2-immediate" if immediate else "t2-assistant")
            support = accounts.support_for(db, owner)
            carrying = equipment.held_kind(db, owner)
            # Keep only an installation key on disk. The per-session key
            # survives worker restarts but is revoked on logout or expiry.
            # Pre-trip facility lookups cannot create or resume a route.
            # Keep them available even when key storage is unavailable.
            route_options = {}
            if has_trip:
                root = accounts.key_file(db, "live-routes", create=True)
                if len(root) < 32:
                    raise HTTPException(503, "暂时无法验证行程，请稍后重试。")
                route_options["secret"] = hmac.digest(root, accounts.digest(request).encode(), "sha256")
        profile_wheelchair = bool(support and support.wheelchair)
        return proposals.Planner(
            owner, assisted=profile_wheelchair or carrying == "wheelchair", trolley=carrying == "trolley",
            walk_mps=support.indoor_pace() if support else None,
            profile_wheelchair=profile_wheelchair,
            **route_options,
        )

    @api.post("/intent", response_model_exclude_unset=True)
    def preflight(request: Request, query: trip_intent.Draft) -> trip_intent.Suggestion:
        with closing(connect()) as db:
            owner = accounts.current(db, request)
            if not owner:
                raise HTTPException(401, "请刷新页面，重新进入行程。")
            if query.ai:
                accounts.limit(db, request, "t2-assistant")
        return trip_intent.suggest(query, usage.Budget(connect, owner, request))

    @api.post("/plan")
    def itinerary(request: Request, query: Trip) -> Result:
        session = planner(request)
        return session.seal(query, session.build(query))

    @api.post("/recover")
    def recover(request: Request, query: Recovery):
        return planner(request).recover(query)

    @api.post("/coffee-options")
    def compare_coffee(request: Request, query: LiveOptions):
        session = planner(request)
        session.validate(query.trip, query.progress)
        return live_options.coffee_options(session, query.trip, query.progress, query.pack_min)

    @api.post("/recalculate")
    def recalculate(request: Request, query: Recalculate):
        # One atomic snapshot taken on confirmation, never the position from the model turn.
        session = planner(request)
        trip, cursor = query.trip, query.progress
        session.validate(trip, cursor)
        if query.drop and (not cursor or query.proposal or query.finish_stop):
            raise HTTPException(422, "请在 Live 室内行走时拖动位置。")
        try:
            if query.traffic_event is not None:
                if query.gate_event or query.drop or query.proposal or query.finish_stop:
                    raise HTTPException(422, "请单独切换安检客流。")
                if cursor:
                    live_options.check_open(trip, cursor)
                    if security_started(cursor.stages, cursor.spent_s):
                        raise HTTPException(409, "已进入安检，保留本次实际进度。")
                trip = trip.model_copy(update={"traffic": query.traffic_event})
                result = session.build(trip, cursor)
            elif query.gate_event:
                if query.proposal or query.drop or query.finish_stop:
                    raise HTTPException(422, "请分开提交换口和行程选择。")
                trip, result = live_options.gate_change(session, trip, cursor, query.gate_event)
            elif query.proposal:
                candidate = session.decode(trip, query.proposal)
                if candidate["action"] != "route":
                    raise HTTPException(422, "停留和继续步行无需修改路线。")
                trip, result = session.calculate(trip, cursor, candidate)
                if "coffee_anchor" in candidate:
                    live_options.validate_choice(trip, cursor, candidate, result)
            elif cursor:
                queue_s = None
                if query.finish_stop:
                    index = proposals.service(cursor)[1]
                    stage = cursor.stages[index]
                    if not stage.stop_id and stage.kind != "shop":
                        raise HTTPException(422, "只能提前结束可选停留。")
                    queue_s = 0
                result = session.build(trip, cursor, drop=query.drop, queue_s=queue_s)
            else:
                raise HTTPException(422, "缺少待确认的方案或当前位置。")
        except ValidationError:
            raise HTTPException(422, "行程进度无效，请重新规划。") from None
        return {"result": session.seal(trip, result), "trip": trip}

    def recommend(request: Request, position, **kwargs):
        with closing(connect()) as db, db:
            owner = accounts.current(db, request)
            if not owner:
                raise HTTPException(401, "请刷新页面，重新进入行程。")
            return equipment_advice.advise(db, owner, position, **kwargs)

    @api.post("/equipment/nearest")
    def nearest(request: Request, query: equipment_advice.Lookup) -> dict:
        return recommend(request, query.position, kind=query.kind)

    @api.post("/ask")
    def ask(request: Request, query: Question) -> dict:
        if not query.question.strip():
            raise HTTPException(422, "请先输入问题。")
        passenger = planner(request, asking=True, immediate=bool(intent.urgent(query.question)),
                            has_trip=query.trip is not None)
        passenger.validate(query.trip, query.progress)
        if query.trip:
            baseline = query.trip.model_copy(update={"stops": []}) if query.progress else query.trip
            result = passenger.build(baseline)
            if query.progress:
                # Keep the confirmed path; another simulation could move completed visits.
                result.stages = query.progress.stages
                seconds = sum(stage.walk_s + stage.service_s for stage in result.stages)
                result.schedule.arrival_at = query.trip.start_at + timedelta(
                    seconds=seconds + query.progress.delay_s)
        else:
            result = None
        session = proposals.Session(query, passenger, result)
        urgent = priority.respond(session)
        if urgent:
            return urgent
        hits = knowledge.search(query.question, query.trip.gate if query.trip else "")
        operation = intent.parse(query.question)
        if knowledge.LIMITS.search(query.question) and not operation:
            return {"answer": knowledge.local_info(query.question, []), "local": True}
        if equipment_advice.is_equipment_question(query.question):
            if not query.position and not result and hits:
                return {"answer": hits[0]["excerpt"] + " 选择起点后可查询附近库存。",
                        "sources": hits, "local": True}
            entry = None
            if result:
                first = result.stages[0]
                x, z = first.path_xz[0]
                entry = equipment_advice.Position(floor=first.floor, x=x, z=z)
            answer = recommend(request, query.position, question=query.question, entry=entry)
            return {**answer, "local": True, **({"sources": hits} if hits else {})}

        if not operation and (entry_answer := advisor.arrival_answer(query, result)):
            return {"answer": entry_answer, "local": True, **session.response()}
        if not operation and (directions := advisor.underground_answer(query, result)):
            session.cite(hits)
            return {"answer": directions, "local": True, **session.response()}
        target = advisor.facility(query.question)
        action = {"facility": target} if target else {}
        config = deepseek.config() if query.share_with_model else None
        session.cite(hits)
        notice = ""
        after_security = operation and any(
            item.get("after_security")
            for item in operation[1].get("changes", {}).get("add_stops", [])
        )
        if config and not after_security:
            try:
                budget = usage.Budget(connect, passenger.owner, request)
                answer = agent.run(query, result, config, session, budget=budget)
                if not operation or session.changed or session.error:
                    return {"answer": answer, **action, **session.response()}
            except (usage.Blocked, httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as exc:
                if isinstance(exc, usage.Blocked):
                    notice = f"{exc}，已切换到本地助手。\n"
                # Discard any incomplete provider turn, never apply its partial actions.
                session = proposals.Session(query, passenger, result)
                session.cite(hits)
        if operation:
            session.call(*operation)
            answer = session.reply()
        else:
            answer = (knowledge.local_info(query.question, hits)
                      or advisor.local_answer(query, result, target))
        return {"answer": notice + answer, "local": True, **action, **session.response()}

    return api
