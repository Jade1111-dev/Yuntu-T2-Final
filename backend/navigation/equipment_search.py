"""Estimate walking access to equipment on the illustrative T2 model."""

from itertools import pairwise, product
from math import dist, inf, isfinite

from fastapi import HTTPException

from .paths import walk, zone


def _barriers(data: dict) -> dict:
    # (z, permitted x positions), in increasing z. These are the main openings
    # from indoor/plan.ts and terminal.ts, not a survey of every obstruction.
    splits = data["equipment_splits"]
    aisles = [19 * (i + 0.5) for i in range(-7, 7)]
    shops = [-122, -92, -62, -33, 0, 33, 62, 92, 122]
    return {
        "B2": [(50, [-96, 96])],
        "B1": [(-13, [0]), (32, shops)],
        "1F": [(32, shops), (100, [0])],
        "3F": [
            (5, [-x for x in splits] + splits),
            (20, aisles),
            (58, aisles),
            (86, [-112, -64, 0, 64, 112]),
            (101, data["equipment_doors"]),
        ],
    }


def _walk(a: dict, b: dict, barriers: dict) -> float:
    """Shortest rectilinear estimate crossing each intervening row once."""
    if a["z"] > b["z"]:
        a, b = b, a
    costs = {a["x"]: 0.0}
    for z, openings in barriers[a["floor"]]:
        if a["z"] < z < b["z"]:
            # From a counter, first join its own aisle, not the opposite side
            # of the same island. No equipment is placed inside an island.
            if a["floor"] == "3F" and z in (20, 58):
                for point in (a, b):
                    if 20 <= point["z"] <= 58:
                        openings = [min(openings, key=lambda x: abs(x - point["x"]))]
            costs = {
                x: min(cost + abs(x - start) for start, cost in costs.items()) for x in openings
            }
    return b["z"] - a["z"] + min(cost + abs(b["x"] - x) for x, cost in costs.items())


def _connections(lifts, floor, target):
    if floor == target:
        yield ()
        return

    def banks(a, b):
        return [((a, group), (b, group)) for level, group in lifts
                if level == a and (b, group) in lifts]

    direct = banks(floor, target)
    if direct:
        for pair in direct:
            yield (pair,)
    elif "3F" not in (floor, target):
        # The domestic northeast spur uses a separate bank from the domestic
        # 1F and 2F gates. Its only interchange with those banks is on 3F.
        yield from product(banks(floor, "3F"), banks("3F", target))


def nearest(
    stations: list[dict], kind: str, position: dict, returning: bool = False
) -> dict | None:
    """Choose one reachable station, including empty ones only for returns."""
    from .t2 import SCALE, graph

    floor = position["floor"]
    region = zone(floor, position["x"], position["z"])
    if kind not in ("wheelchair", "trolley") or (kind == "trolley" and region != "public"):
        return None
    data = graph()
    barriers = _barriers(data)
    distances = {}

    def metres(a, b):
        if region == "public":
            return _walk(a, b, barriers) / SCALE
        # The secure piers wrap around open atriums and other security areas.
        # Reuse the detour graph rather than estimating through those gaps.
        key = a["floor"], (a["x"], a["z"]), (b["x"], b["z"])
        if key not in distances:
            try:
                route = walk(*key)
                distances[key] = sum(dist(p, q) for p, q in pairwise(route)) / SCALE
            except HTTPException as exc:
                if exc.status_code != 422:
                    raise
                distances[key] = inf
        return distances[key]

    lifts = {
        (p["floor"], p["group"]): p
        for p in data["equipment_lifts"]
        if zone(p["floor"], p["x"], p["z"]) == region
    }
    # Rank with a lift time allowance at 48 m/min. Only actual walking legs
    # contribute to the displayed distance.
    transfer = (1.5 if region == "public" else 1.4) * 48
    options = []
    for station in stations:
        if station["kind"] != kind or (not returning and station["available"] <= 0):
            continue
        target = station["floor"]
        if zone(target, station["x"], station["z"]) != region:
            continue
        for legs in _connections(lifts, floor, target):
            start, distance, directions = position, 0.0, []
            for origin, landing in legs:
                distance += metres(start, lifts[origin])
                start = lifts[landing]
                directions.append(f"经 {landing[1]} 直梯至 {landing[0]}")
            distance += metres(start, station)
            if isfinite(distance):
                via = "，再".join(directions) or "同层"
                cost = distance + len(legs) * transfer
                options.append((cost, len(legs), station["id"], via, distance))
    if not options:
        return None
    _, _, station_id, via, distance = min(options)
    return {"station_id": station_id, "distance_m": round(distance), "via": via}
