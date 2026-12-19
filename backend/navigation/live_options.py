"""Local flight events and coffee comparisons on a signed, in-progress T2 route."""

from datetime import timedelta

from fastapi import HTTPException
from pydantic import ValidationError

from . import proposals
from .agent_tools import Changes
from .t2 import Cursor, Trip, graph


def check_open(trip: Trip, progress: Cursor | None):
    if not progress or progress.spent_s >= sum(s.walk_s + s.service_s for s in progress.stages):
        raise HTTPException(422, "请在 Live 室内行程中操作。")
    now = trip.start_at + timedelta(seconds=progress.spent_s + progress.delay_s)
    if now >= trip.cutoff_at:
        raise HTTPException(409, "已过模拟登机截止时间，请联系航司工作人员。")


def gate_change(planner, trip, progress, gate):
    check_open(trip, progress)
    changed = proposals.change(trip, Changes(gate=gate))
    if changed.gate == trip.gate:
        raise HTTPException(409, "当前已是这个登机口，无需再次换口。")
    elapsed = 0
    for stage in progress.stages:
        elapsed += stage.walk_s
        if elapsed > progress.spent_s:
            break
        if stage.kind in ("checkin", "bag"):
            # Do not relabel the completed (or active) desk as the default
            # island of the new gate in the journey header.
            changed.island = trip.island or graph()["gate_islands"].get(trip.gate)
            break
        elapsed += stage.service_s
    # Rejoin the existing signed path, including completed controls and breaks.
    return changed, planner.build(changed, progress)


def _anchor(progress):
    # Delay is intentionally absent. The passenger can take time to decide
    # while remaining at this precise location on the same versioned route.
    return [progress.route_sig, progress.spent_s, progress.position]


def coffee_options(planner, trip, progress, pack_min=0):
    check_open(trip, progress)
    options = []
    coffee = next((stop for stop in trip.stops if stop.kind == "cafe"), None)
    for index, minutes in enumerate((20, 5, 0), 1):
        edit = (Changes(add_stops=[{"kind": "cafe", "minutes": minutes,
                                   "after_security": coffee.after_security if coffee else True}])
                if minutes else Changes(remove_stops=["cafe"]))
        try:
            changed = proposals.change(trip, edit)
            changed.pack_min = pack_min if minutes else 0
            plan = planner.build(changed, progress)
        except ValidationError:
            options.append({"minutes": minutes, "error": "停留点已满，请先调整行程。"})
            continue
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            options.append({"minutes": minutes, "error": exc.detail})
            continue
        schedule = plan.schedule
        candidate = {
            "action": "route", "candidate_id": f"p{index}",
            "summary": f"咖啡 {minutes} 分钟" if minutes else "跳过咖啡",
            "fields": {"stops": changed.model_dump(mode="json")["stops"],
                       "pack_min": changed.pack_min},
            "coffee_anchor": _anchor(progress), "elapsed_s": schedule.elapsed_s,
        }
        elapsed = approach = 0
        for stage in plan.stages:
            elapsed += stage.walk_s
            if stage.kind == "cafe" and elapsed + stage.service_s > progress.spent_s:
                approach = max(0, elapsed - progress.spent_s)
                break
            elapsed += stage.service_s
        options.append({
            "approach_s": approach,
            "minutes": minutes, "token": planner.encode(trip, candidate),
            "elapsed_s": schedule.elapsed_s, "arrival_at": schedule.arrival_at,
            "margin_s": schedule.margin_s,
        })
    return {"options": options}


def validate_choice(trip, progress, candidate, result):
    check_open(trip, progress)
    if (candidate["coffee_anchor"] != _anchor(progress)
            or result.schedule.elapsed_s != candidate["elapsed_s"]):
        raise HTTPException(409, "位置或路线已变化，请重新比较咖啡方案。")
    if result.schedule.margin_s <= 0:
        raise HTTPException(409, "此方案已赶不上模拟截止，请重新比较。")
