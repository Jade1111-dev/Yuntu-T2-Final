"""Passenger-initiated Guangzhou searches and scheduled routes, without persistence."""

import re
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import closing
from datetime import datetime, timedelta, timezone
from itertools import pairwise
from math import asin, cos, radians, sin, sqrt
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import AwareDatetime, Field, field_validator

from .. import accounts
from . import amap
from .models import Data, Drive, Geo, OutdoorLeg

PLACES = "https://restapi.amap.com/v5/place/text"
ENDPOINTS = {
    "driving": amap.ENDPOINT,
    "walking": "https://restapi.amap.com/v3/direction/walking",
    "transit": "https://restapi.amap.com/v3/direction/transit/integrated",
}
CHINA = timezone(timedelta(hours=8))
MAX_SNAP_M = 500  # The same upper bound as the surveyed entrance contract.
MAX_WALK_M = 2000
Mode = Literal["driving", "walking", "transit"]
Travel = Literal["taxi", "driving", "transit", "walking"]
Scope = Literal["origin", "t2", "metro"]
TARGETS = {
    "t2": "广州白云国际机场T2航站楼出发层",
    "parking": "广州白云国际机场T2航站楼停车场",
    "metro": "机场北地铁站",
}
# (Amap mode, target POI, indoor handoff). Walking and taxi share one search.
HANDOFFS = {
    "taxi": ("driving", "t2", "3F"),
    "driving": ("driving", "parking", "B2"),
    "transit": ("transit", "metro", "B1"),
    "walking": ("walking", "t2", "3F"),
}
# Shared across requests so concurrent passengers cannot multiply provider threads.
_POOL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="amap")


class Search(Data):
    query: str = Field(min_length=1, max_length=80)
    scope: Scope = "origin"
    share_with_amap: Literal[True]

    @field_validator("query", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("share_with_amap", mode="before")
    @classmethod
    def explicit_consent(cls, value):
        if value is not True:
            raise ValueError("Explicit consent required.")
        return value


class Place(Data):
    id: str
    name: str
    address: str
    location: Geo


class Results(Data):
    places: list[Place]


class Departure(Drive):
    departure_at: AwareDatetime | None = None

    @field_validator("departure_at", mode="before")
    @classmethod
    def local_departure(cls, value):
        if isinstance(value, str):
            value = datetime.fromisoformat(value)
        if isinstance(value, datetime) and not 2 <= value.year <= 9998:
            raise ValueError("Departure outside supported range.")
        return value


class Directions(Departure):
    mode: Mode
    destination: Geo


class Compare(Departure):
    international: bool


class Step(Data):
    mode: Mode
    instruction: str
    distance_m: int | None
    duration_s: int | None
    polyline: list[Geo]


class AccessRoute(OutdoorLeg):
    mode: Mode
    departure_at: datetime
    arrival_at: datetime
    steps: list[Step]


class Option(AccessRoute):
    travel: Travel
    destination: Place
    entry: Literal["3F", "B1", "B2"]


class Comparison(Data):
    options: list[Option]
    unavailable: list[Travel]
    walking_allowed: bool


def _point(pair):
    lng, lat = pair.split(",")
    return Geo(lng=float(lng), lat=float(lat))


def _label(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Empty label.")
    return value.strip()


def _matches(scope, name, kind):
    if scope == "origin":
        return True
    name = re.sub(r"\s", "", name.upper())
    if re.search(r"T[13](?!\d)|[一三13]号航站楼|机场[南东]", name):
        return False
    if scope == "metro":
        # Exclude the adjacent intercity station 白云机场北站 and airport roads.
        return name.startswith("机场北") and ("地铁" in name or "地铁" in kind)
    return (
        bool(re.search(r"T2(?!\d)|[二2]号航站楼", name))
        and ("航站楼" in name or "白云机场" in name or "白云国际机场" in name)
        and not re.search(r"到达|抵达|停车|店|接机|地铁|公交|城际|安检|值机|登机|免税|餐厅|贵宾", name)
        and bool(re.search(r"出发|落客|下客|送机|航站楼$|\d+号门", name))
    )


def _places(query):
    data = amap.fetch(PLACES, {
        "keywords": query.query, "region": "广州市", "city_limit": "true", "page_size": 25,
    })
    pois = data.get("pois")
    if not isinstance(pois, list):
        raise HTTPException(502, "Amap returned incomplete place data.")
    found = {}
    usable = False
    for item in pois:
        try:
            place = Place(
                id=_label(item["id"]), name=_label(item["name"]),
                address=item.get("address") or "", location=_point(item["location"]),
            )
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        usable = True
        if _matches(query.scope, place.name, str(item.get("type", ""))):
            found.setdefault(place.id, place)
    if pois and not usable:
        raise HTTPException(502, "Amap returned incomplete place data.")
    places = list(found.values())
    if query.scope == "t2":
        places.sort(key=lambda p: not re.search(r"出发|落客|送机", p.name))
    return Results(places=places)


def _destination(target, international):
    # Public place search lets a passenger choose. For automatic handoff we
    # require an identifiable entrance/lot, not a generic terminal centroid.
    scope = "origin" if target == "parking" else target
    result = _places(Search(query=TARGETS[target], scope=scope, share_with_amap=True))
    matches = []
    for place in result.places:
        name = re.sub(r"\s", "", place.name.upper())
        label = name + " " + re.sub(r"\s", "", place.address.upper())
        if re.search(r"T[13](?!\d)|[一三13]号航站楼|暂停开放|已关闭|施工中", label):
            continue
        if target == "metro":
            if not re.search(r"城际|停车|公交|高速|巴士", name):
                matches.append(("出口" in name or "口)" in name, place))
            continue
        # 国际机场 is the airport's name, not a designation for international flights.
        area = label.replace("国际机场", "")
        if re.search("国内" if international else "国际|港澳台", area):
            continue
        if target == "parking":
            if (re.search(r"T2(?!\d)|[二2]号航站楼", label)
                    and re.search(r"停车[场楼库区]|车库", name)
                    and not re.search(r"出口|专用|网约车|出租车|巴士|大巴|充电|代泊|酒店|接送", name)):
                matches.append(("入口" not in name, place))
        else:
            door = "48" if international else "42"
            doors = re.findall(r"(\d+)号门", name)
            if doors and doors != [door]:
                continue
            if not doors and not re.search("出发|落客|下客|送机", name):
                continue
            explicit = re.search("国际|港澳台" if international else "国内", area)
            matches.append((0 if doors else 1 if explicit else 2, place))
    if not matches:
        raise HTTPException(422, "未找到符合出发区域的 T2 目的地。")
    return min(matches, key=lambda pair: pair[0])[1]


def _quantity(value):
    """Amap commonly uses [] for an unavailable optional field."""
    if value in (None, "", []):
        return None
    if not re.fullmatch("[0-9]{1,9}", str(value)):
        raise ValueError("Invalid distance or duration.")
    return int(value)


def _extend(points, more):
    for point in more:
        if not points or point != points[-1]:
            points.append(point)


def _step(mode, item):
    if mode == "transit":
        line = _label(item["name"])
        start = _label(item["departure_stop"]["name"])
        end = _label(item["arrival_stop"]["name"])
        instruction = f"乘坐{line}，从{start}上车，在{end}下车"
    else:
        instruction = _label(item["instruction"])
    points = []
    _extend(points, (_point(pair) for pair in item["polyline"].rstrip(";").split(";")))
    distance = _quantity(item.get("step_distance", item.get("distance")))
    if len(points) < 2 and distance != 0:
        raise ValueError("Incomplete step geometry.")
    cost = item.get("cost") or {}
    return Step(
        mode=mode, instruction=instruction, distance_m=distance,
        duration_s=_quantity(cost.get("duration", item.get("duration"))),
        polyline=points,
    )


def _transit_steps(path):
    # v3 buslines are alternative vehicles for one segment, not successive rides.
    alerts = path.get("emergency") or []
    if isinstance(alerts, dict):
        alerts = [alerts]
    if any(str(alert.get("linetype")) == "1" for alert in alerts):
        raise ValueError("Disrupted service.")
    steps = []
    for segment in path["segments"]:
        railway = segment.get("railway") or {}
        if any(railway.values()) or segment.get("taxi"):
            raise ValueError("Unsupported transfer.")
        walk = segment.get("walking") or {}
        lines = (segment.get("bus") or {}).get("buslines") or []
        legs = walk.get("steps") or []
        if not legs and walk and _quantity(walk.get("distance")) != 0:
            raise ValueError("Missing walk.")
        if not legs and not lines and not walk:
            raise ValueError("Empty segment.")
        steps.extend(_step("walking", leg) for leg in legs)
        if lines:
            steps.append(_step("transit", lines[0]))
    if not any(step.mode == "transit" for step in steps):
        raise ValueError("No transit leg.")
    return steps


def separation_m(a, b):
    # Guard against routes snapped to a nearby road or the wrong terminal.
    dlat, dlng = radians(b.lat - a.lat), radians(b.lng - a.lng)
    h = sin(dlat / 2) ** 2 + cos(radians(a.lat)) * cos(radians(b.lat)) * sin(dlng / 2) ** 2
    return 12742000 * asin(min(1, sqrt(h)))


class _WalkTooFar(HTTPException):
    def __init__(self):
        super().__init__(422, "步行距离超过 2 公里，请选择其他出行方式。")


def _route(query, path, departure):
    if query.mode == "transit":
        steps = _transit_steps(path)
    else:
        steps = [_step(query.mode, item) for item in path["steps"]]
    points = []
    for step in steps:
        if points and separation_m(points[-1], step.polyline[0]) > MAX_SNAP_M:
            raise ValueError("Discontinuous route.")
        _extend(points, step.polyline)
    duration = _quantity((path["cost"] if query.mode == "driving" else path)["duration"])
    distance = _quantity(path.get("distance"))
    # v3 may only provide per-leg distances. Never substitute route.distance,
    # which is the walking distance between the end points.
    if query.mode == "transit" and distance is None and all(s.distance_m is not None for s in steps):
        distance = sum(s.distance_m for s in steps)
    if not distance or not duration or duration > 7 * 86400 or len(points) < 2:
        raise ValueError("Incomplete route.")
    if (
        separation_m(query.origin, points[0]) > MAX_SNAP_M
        or separation_m(query.destination, points[-1]) > MAX_SNAP_M
    ):
        raise ValueError("Route outside requested endpoints.")
    return AccessRoute(
        mode=query.mode, distance_m=distance, duration_s=duration, departure_at=departure,
        arrival_at=departure + timedelta(seconds=duration), steps=steps, polyline=points,
    )


def _directions(query):
    departure = (query.departure_at or datetime.now(CHINA)).astimezone(CHINA).replace(microsecond=0)
    params = {"origin": amap.coordinate(query.origin), "destination": amap.coordinate(query.destination)}
    if params["origin"] == params["destination"]:
        raise HTTPException(422, "Choose two different points.")
    if query.mode == "driving":
        params["show_fields"] = "cost,polyline"
    elif query.mode == "walking":
        if separation_m(query.origin, query.destination) > MAX_WALK_M:
            raise _WalkTooFar()
    elif query.mode == "transit":
        params.update(city="广州市", cityd="广州市", extensions="all",
                      date=departure.strftime("%Y-%m-%d"), time=departure.strftime("%H:%M"))
    data = amap.fetch(ENDPOINTS[query.mode], params)
    route = data.get("route")
    key = "transits" if query.mode == "transit" else "paths"
    if not isinstance(route, dict) or not isinstance(route.get(key), list):
        raise HTTPException(502, "Amap returned incomplete directions.")
    paths = route[key]
    if not paths:
        raise HTTPException(422, "No route found. Try different points or another travel mode.")
    best = None
    too_far = False
    for path in paths:
        try:
            candidate = _route(query, path, departure)
        except (KeyError, TypeError, ValueError, AttributeError, IndexError):
            continue
        if query.mode == "walking" and max(
            candidate.distance_m,
            sum(step.distance_m or 0 for step in candidate.steps),
            sum(separation_m(a, b) for a, b in pairwise(candidate.polyline)),
        ) > MAX_WALK_M:
            too_far = True
            continue
        if best is None or candidate.duration_s < best.duration_s:
            best = candidate
    if best:
        return best
    if too_far:
        raise _WalkTooFar()
    raise HTTPException(502, "No complete route available. Try another travel mode.")


def _batch(futures):
    """Bound each phase, including time waiting for a worker. Keep successful siblings."""
    done, pending = wait(futures.values(), timeout=9)
    for task in pending:
        task.cancel()
    results, errors = {}, {}
    for name, task in futures.items():
        if task not in done:
            errors[name] = HTTPException(504, "高德响应超时。")
            continue
        try:
            results[name] = task.result()
        except HTTPException as exc:
            errors[name] = exc
    return results, errors


def _compare(query):
    # Capture one clock for all modes before any search, including slow or failed calls.
    departure = query.departure_at or datetime.now(CHINA)
    destinations, lookup_errors = _batch({
        name: _POOL.submit(_destination, name, query.international) for name in TARGETS
    })
    walking_allowed = "t2" in destinations and (
        separation_m(query.origin, destinations["t2"].location) <= MAX_WALK_M
    )
    jobs = {}
    for travel, (mode, target, _) in HANDOFFS.items():
        if target not in destinations or (travel == "walking" and not walking_allowed):
            continue
        directions = Directions(
            origin=query.origin, crs=query.crs, share_with_amap=query.share_with_amap,
            mode=mode, destination=destinations[target].location, departure_at=departure,
        )
        jobs[travel] = _POOL.submit(_directions, directions)
    routes, errors = _batch(jobs)
    if not routes:
        codes = {e.status_code for e in (*lookup_errors.values(), *errors.values())}
        for code, detail in (
            (503, "高德地图尚未启用。"), (429, "高德配额暂时不足，请稍后重试。"),
            (504, "高德响应超时，请稍后重试。"), (502, "高德未返回完整路线，请稍后重试。"),
        ):
            if code in codes:
                raise HTTPException(code, detail)
        raise HTTPException(422, "暂时没有可用的 T2 路线，请尝试更换起点。")
    if isinstance(errors.get("walking"), _WalkTooFar):
        walking_allowed = False
    options = []
    unavailable = []
    for travel, (_, target, entry) in HANDOFFS.items():
        if travel in routes:
            options.append(Option(
                **routes[travel].model_dump(), travel=travel,
                destination=destinations[target], entry=entry,
            ))
        elif travel != "walking" or walking_allowed:
            unavailable.append(travel)
    options.sort(key=lambda option: option.duration_s)
    return Comparison(options=options, unavailable=unavailable, walking_allowed=walking_allowed)


def routes(connect):
    api = APIRouter(prefix="/api/v2/access", tags=["Navigation"])

    def authorize(request, operation):
        with closing(connect()) as db:
            if not accounts.current(db, request):
                raise HTTPException(401, "Please sign in again.")
            accounts.limit(db, request, operation)

    @api.post("/places")
    def places(request: Request, query: Search) -> Results:
        authorize(request, "amap-places")
        return _places(query)

    @api.post("/route")
    def route(request: Request, query: Directions) -> AccessRoute:
        authorize(request, "amap-directions")
        return _directions(query)

    @api.post("/compare")
    def compare(request: Request, query: Compare) -> Comparison:
        authorize(request, "amap-compare")
        return _compare(query)

    return api
