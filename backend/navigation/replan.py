"""Preserve a played T2 route, then join its current position to a new PAJP itinerary."""

import math
from collections import Counter
from datetime import UTC, timedelta, timezone
from itertools import pairwise
from typing import Annotated

from fastapi import HTTPException
from pydantic import Field, model_validator

from algorithms import replanning

from . import paths, t2
from .itinerary import Excluded, Visit, boarding_status, latest_preview
from .models import Data

Point = Annotated[list[float], Field(min_length=2, max_length=2)]
# This order applies only to the public approach. The same 1F or 3F
# can appear again after security, with completely separate corridors.
PUBLIC = {"B2": 0, "B1": 1, "1F": 2, "3F": 3}
FLOORS = PUBLIC.keys() | {"2F", "4F"}
CONTROLS = {"screen", "checkin", "bag", "customs", "border", "security"}
SHOPS = {shop.name: shop for shop in t2.SHOPS}
GUANGZHOU = timezone(timedelta(hours=8))


class Progress(Data):
    stages: list[t2.Stage] = Field(min_length=1, max_length=256)
    spent_s: int = Field(ge=0, le=604800)
    delay_s: int = Field(default=0, ge=0, le=604800)
    position: Point | None = None
    drop: Point | None = None
    queue_s: int | None = Field(default=None, ge=0, le=7200)

    @model_validator(mode="after")
    def check_route(self):
        if self.drop and self.queue_s is not None:
            raise ValueError("请分别调整当前位置与办理时间。")
        for stage in self.stages:
            if (
                stage.floor not in FLOORS or not 1 <= len(stage.path_xz) <= 512
                or not 0 <= stage.walk_s <= 86400 or not 0 <= stage.service_s <= 86400
                or any(len(p) != 2 or max(map(abs, p)) > 500 for p in stage.path_xz)
            ):
                raise ValueError("行程阶段无效。")
        for a, b in pairwise(self.stages):
            if (a.next_floor or a.floor) != b.floor or a.path_xz[-1] != b.path_xz[0]:
                raise ValueError("行程阶段不连续。")
        if self.spent_s > sum(s.walk_s + s.service_s for s in self.stages):
            raise ValueError("当前时间超出行程范围。")
        return self


def _length(path):
    return sum(math.dist(a, b) for a, b in pairwise(path)) / t2.SCALE


def _split(stage, elapsed, position):
    """Interpolate by length, as in motion.ts. Preserve sub-second browser positions."""
    path = stage.path_xz
    per_second = _length(path) * t2.SCALE / stage.walk_s
    left = per_second * elapsed
    for i, (a, b) in enumerate(pairwise(path)):
        length = math.dist(a, b)
        if position is not None:
            # The fractional second can round across a bend. Match the actual
            # segment so that neither side of the split cuts through the corner.
            offset = math.dist(a, position)
            if abs(offset - left) <= max(1.5 * t2.SCALE, per_second) + 1e-7 and abs(
                offset + math.dist(position, b) - length
            ) < 1e-7:
                return [*path[:i + 1], position], [position, *path[i + 1:]]
        elif left < length:
            point = [x + (y - x) * left / length for x, y in zip(a, b)]
            return [*path[:i + 1], point], [point, *path[i + 1:]]
        left -= length
    if position is not None:
        raise HTTPException(422, "当前位置与行程进度不一致，请刷新后重试。")
    return path, path[-1:]


def _history(floor, path, walk, service=0, *, drag=False):
    # A partial walk does not complete its target (e.g. the security queue).
    # A manual location correction takes no time and adds no travelled distance.
    return t2.Stage(
        name="调整位置" if drag else "已走路段", kind="relocate" if drag else "walk", floor=floor,
        desc="已按模拟位置重新定位。" if drag else "已走过的路段与已用时间。",
        path_xz=path, distance_m=0.0 if drag else _length(path), walk_s=walk, service_s=service,
    )


def _pending(stops, prefix):
    # A second explicit request can follow a completed visit. An unrelated
    # change to the route must not send the passenger back there again.
    counts = Counter(s.kind for s in prefix if s.stop_id)
    return [s for s in stops if counts[s.kind] < s.occurrence]


def _paused(prefix, stage):
    """Time already spent at this specific unfinished desk or facility."""
    used = 0
    for s in reversed(prefix):
        if (s.floor, s.name, s.path_xz[-1]) != (stage.floor, stage.name, stage.path_xz[-1]):
            continue
        if s.kind != "walk":
            break
        used += s.service_s
    return used


def _interrupted(stage, used):
    partial = _history(stage.floor, stage.path_xz, stage.walk_s, used)
    partial.name = stage.name
    if stage.kind == "security":
        # Even 0 records entry to the checkpoint. The route stays on the public side.
        partial.queue_s = min(used, stage.queue_s or 0)
    return partial


def _resume_security(prefix, previous):
    pauses = [s for s in prefix if s.interrupted_security]
    if not pauses:
        return None
    check = next(s for s in previous if s.kind == "security")
    # The signed checkpoint already excludes all earlier interruptions. Only
    # the time newly committed to history can shorten it on this replan.
    earlier = sum(s.service_s for s in previous if s.interrupted_security)
    used = max(0, sum(s.service_s for s in pauses) - earlier)
    remaining = max(0, check.service_s - used)
    return check.model_copy(update={
        "service_s": remaining,
        "queue_s": None if check.queue_s is None else max(0, check.queue_s - used),
        "desc": f"返回原安检通道继续办理，剩余 {remaining} 秒。",
    })


def _medical(name):
    return "急救" in name or "AED" in name.upper()


def _drop_target(floor, requested):
    """Dragging onto a facility footprint means standing at its public door."""
    x, z = requested
    graph = t2.graph()
    for cx, cz, width, depth in graph["walk_areas"][floor]:
        if abs(cx - x) > width / 2 or abs(cz - z) > depth / 2:
            continue
        # Match the actual entrance exported with this building. Never snap
        # between aisles, to the other side of a checkpoint, or into a void.
        for point in graph["amenities"]:
            if point["floor"] != floor:
                continue
            dx, dz = abs(point["x"] - cx), abs(point["z"] - cz)
            if (dx == 0 and dz == depth / 2 + 1.25) or (dz == 0 and dx == width / 2 + 1.25):
                return [point["x"], point["z"]], point["name"]
    return requested, None


def _played(progress, stops, shops):
    """Return the fixed prefix and any unwalked tail of the interrupted stage."""
    clock = replanning.playback((s.walk_s, s.service_s) for s in progress.stages)
    cursor = replanning.checkpoint(clock, progress.spent_s, progress.queue_s)
    prefix = [progress.stages[i] for i in cursor["observed_done"]]
    seconds = cursor["elapsed_s"]
    if len(prefix) < len(progress.stages):
        stage = progress.stages[len(prefix)]
        if not seconds and stage.next_floor and not stage.walk_s and not progress.drop:
            # A zero-walk connecting stair starts on the landing itself. At the
            # exact arrival instant the passenger can still choose the lift.
            return prefix, None
        tail = None
        if seconds < stage.walk_s:
            if progress.queue_s is not None:
                raise HTTPException(422, "到达办理点后才能调整排队时间。")
            walked, tail = _split(stage, seconds, progress.position)
            if seconds or walked[0] != walked[-1]:
                prefix.append(_history(stage.floor, walked, seconds))
            anchor = walked[-1]
        else:
            anchor = stage.path_xz[-1]
            used = seconds - stage.walk_s
            service = used + cursor["active"]["remaining_s"]
            urgent = next((s for s in _pending(stops.values(), prefix) if s.urgent), None)
            at_target = (urgent and stage.stop_id and urgent.kind == stage.kind
                         and (urgent.kind != "pharmacy" or _medical(stage.name)))
            if (urgent and not at_target and not stage.next_floor and stage.kind != "screen"
                    and not progress.drop and progress.queue_s is None):
                # Only the elapsed portion is history. Retain the name and
                # endpoint to credit it on this and subsequent replans, but
                # never mark an interrupted check as cleared.
                partial = _interrupted(stage, used)
                partial.desc = "已暂停，完成紧急停留后继续。"
                prefix.append(partial)
                return prefix, None
            if stage.stop_id and progress.queue_s is None:
                requested = 60 * stops[stage.kind].minutes if stage.kind in stops else 0
                service = max(used, requested - _paused(prefix, stage))
            elif stage.kind == "shop" and stage.name not in shops and progress.queue_s is None:
                service = used
            if progress.drop and not stage.stop_id and stage.kind != "shop":
                if stage.next_floor:
                    raise HTTPException(422, "正在换层，请到达后再调整位置。")
                if stage.kind in CONTROLS:
                    partial = _interrupted(stage, used)
                    partial.desc = "已暂停，返回原办理点后继续。"
                else:
                    partial = _history(stage.floor, stage.path_xz, stage.walk_s, used)
                prefix.append(partial)
            else:
                updated = stage.model_copy(update={"service_s": used if progress.drop else service})
                if stage.kind == "security" and progress.queue_s is not None:
                    # A report replaces the whole remaining step. It cannot tell
                    # us which seconds are waiting and which are processing.
                    updated.queue_s = None
                    updated.desc = "已按旅客确认的进度更新安检时间。"
                if (stage.stop_id or stage.kind == "shop") and updated.service_s != stage.service_s:
                    minutes, seconds = divmod(updated.service_s, 60)
                    updated.desc = f"停留时长已调整为 {minutes} 分 {seconds} 秒。"
                prefix.append(updated)
                if stage.stop_id and len(prefix) < len(progress.stages):
                    # Keep the agreed way back to the aisle on early departure.
                    tail = progress.stages[len(prefix)].path_xz
        if progress.drop:
            destination, place = _drop_target(stage.floor, progress.drop)
            # At a checkpoint itself the geometry admits both directions. Only
            # a completed procedure unlocks its far side, and it is one-way.
            for control in progress.stages:
                if (control.floor == stage.floor and control.path_xz[-1] == anchor
                        and control.kind in {"screen", "customs", "border", "security"}):
                    direction = 1 if stage.floor in {"B1", "B2"} else -1
                    ahead = (destination[1] - anchor[1]) * direction > 0
                    if control.kind == "security":
                        ahead = paths.zone(stage.floor, *destination) != "public"
                    if ahead != any(s.kind == control.kind for s in prefix):
                        raise HTTPException(422, "不能越过检查点调整位置。")
            paths.validate_drag(stage.floor, anchor, destination)
            moved = _history(stage.floor, [anchor, destination], 0, drag=True)
            if place:
                moved.name = place + "入口"
                moved.desc = "已移至设施入口，可随时继续赶路。"
            prefix.append(moved)
            tail = None
        return prefix, tail
    if progress.drop or progress.queue_s is not None:
        raise HTTPException(422, "已到达登机口，请重新开始行程。")
    return prefix, None


def _key(stage):
    if stage.kind in ("checkin", "bag"):
        return "desk"
    if stage.kind in CONTROLS or stage.kind == "duty":
        return stage.kind
    return stage.floor, stage.name


def _transfer(q, floor, target, start, lifts_only, speed):
    """Find a shared airside shaft. Some piers connect only through 3F."""
    kind = "lift" if q.step_free or lifts_only else "stairs" if q.stairs else "escalator"
    area = "international" if q.gate.startswith("A") else "domestic"
    points = {
        (p["floor"], p["group"]): p for p in t2.graph()["walk_points"]
        if p["floor"] in {floor, target} and p["kind"] == kind
        and paths.zone(p["floor"], p["x"], p["z"]) == area
    }
    choices = []
    for (level, group), shaft in points.items():
        landing = points.get((target, group))
        if level != floor or not landing:
            continue
        point = [shaft["x"], shaft["z"]]
        if point != [landing["x"], landing["z"]]:
            continue
        try:
            route = paths.walk(floor, start, point)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            continue
        choices.append((_length(route), group, shaft, route))
    if not choices:
        return None
    _, _, shaft, route = min(choices)
    step = t2.Stage(
        kind=kind, floor=floor, next_floor=target, path_xz=route,
        name=f'{shaft["name"]} → {target}', desc=f"在安检后区域换层，前往 {target}。",
        service_s=round(60 * shaft["minutes"]), walk_s=0, distance_m=0,
    )
    return _leg(step, route, speed)


def _airside(q, source, done, last, lifts_only, speed):
    floor, start = last.next_floor or last.floor, last.path_xz[-1]
    target = source[-1].floor
    # Transfers are not checkpoints. A second gate change can reuse a shaft.
    remaining = [s for s in source if s.next_floor or _key(s) not in done]
    if floor == "3F":
        return remaining
    if not any(s.kind == "shop" for s in remaining):
        pier = [s for s in remaining if s.kind in {"wait", "gate"}]
        if floor == target:
            return pier
        direct = _transfer(q, floor, target, start, lifts_only, speed)
        if direct:
            return [direct, *pier]
    # No common shaft (e.g. B gates on 2F and the east pier on 4F), or a
    # pending duty-free visit. Stay behind security when returning to 3F.
    connector = _transfer(q, floor, "3F", start, lifts_only, speed)
    if not connector:
        raise HTTPException(422, "当前候机区没有可达的换层通道，请联系工作人员。")
    return [connector, *remaining]


def _remaining(q, base, prefix, lifts_only, previous, speed):
    """Keep completed procedures even if the preferred desk, gate or transfer changes."""
    if not prefix:
        return list(base.stages)
    last = prefix[-1]
    floor = last.next_floor or last.floor
    done = {_key(s) for s in prefix if not s.stop_id}
    split = next(i for i, s in enumerate(base.stages) if s.kind == "security") + 1
    source, air = base.stages[:split], base.stages[split:]
    desks = [s for s in prefix if not s.stop_id and s.kind in ("checkin", "bag")]
    extra_bag = q.bag and desks and not any(s.kind == "bag" or "托运" in s.name for s in desks)
    needs_desk = not desks and any(s.kind in ("checkin", "bag") for s in source)
    if (extra_bag or needs_desk) and ("security" in done or "customs" in done):
        raise HTTPException(422, "已通过查验，不能返回值机区办理业务。")
    if "security" in done:
        return _airside(q, air, done, last, lifts_only, speed)
    if floor == "1F" and not any(s.floor == floor for s in source):
        # Already changed floors once. Board a new direct lift here, not at B1/B2.
        transfer = q.model_copy(update={"origin": "1F"})
        landing = t2.plan(transfer, lifts_only=lifts_only, walk_mps=speed, preview=False).stages
        source = [next(s for s in landing if s.next_floor), *source]
    remaining = [s for s in source if PUBLIC[s.floor] >= PUBLIC[floor] and _key(s) not in done]
    # Once in a lane, stay in it until security is cleared, even on a gate change.
    resumed = _resume_security(prefix, previous)
    if resumed:
        remaining = [resumed if s.kind == "security" else s for s in remaining]
    elif "customs" in done:
        lane = {s.kind: s for s in previous if s.kind in {"border", "security"}}
        # The passenger cannot switch lanes here, but may still change traffic.
        check = lane["security"]
        point = next((p for p in t2.graph()["walk_points"] if p["kind"] == "security"
                      and p["floor"] == check.floor and [p["x"], p["z"]] == check.path_xz[-1]), None)
        if point is None:
            raise HTTPException(422, "未找到已进入的安检通道，请重新规划。")
        service, queue = t2.security_timing(point["minutes"] * 60, q.traffic)
        lane["security"] = check.model_copy(update={"service_s": service, "queue_s": queue})
        remaining = [lane.get(s.kind, s) for s in remaining]
    if extra_bag:
        # A passenger who checked in without a bag now needs a separate drop-off.
        counters = [p for p in t2.graph()["walk_points"]
                    if p["kind"] == "bag" and p["group"] == desks[-1].name[0]]
        if not counters:
            raise HTTPException(422, "当前值机岛没有可用的托运柜台，请联系工作人员。")
        desk = min(counters, key=lambda p: math.dist(last.path_xz[-1], [p["x"], p["z"]]))
        remaining.insert(0, t2.Stage(
            name=desk["name"], desc="完成值机后补办行李托运。", floor="3F", kind="bag",
            path_xz=[[desk["x"], desk["z"]]], distance_m=0, walk_s=0, service_s=desk["minutes"] * 60,
        ))
    return remaining + air


def _leg(stage, path, speed):
    distance = _length(path)
    # Graph vertices may be JSON integers. Validate to get canonical doubles
    # before the route is signed and sent through the browser.
    return t2.Stage.model_validate({
        **stage.model_dump(),
        "path_xz": path, "distance_m": distance,
        "walk_s": math.ceil(distance / speed - 1e-9),
    })


def _join(stages, start, speed, tail=None):
    for i, stage in enumerate(stages):
        target = stage.path_xz[-1]
        if stage.path_xz[0] != start:
            path = tail if tail and tail[-1] == target else paths.walk(stage.floor, start, target)
            stages[i] = _leg(stage, path, speed)
        start, tail = target, None


def _turns(path, via):
    """Project an entrance onto each original aisle, retaining bends and endpoints."""
    if len(path) == 1:
        yield 0, path[0]
    for cut, (a, b) in enumerate(pairwise(path), 1):
        dx, dz = b[0] - a[0], b[1] - a[1]
        length2 = dx * dx + dz * dz
        dot = dx * (via[0] - a[0]) + dz * (via[1] - a[1])
        if dot <= 0:
            yield cut, a
        elif dot >= length2:
            yield cut, b
        else:
            yield cut, [a[0] + dx * dot / length2, a[1] + dz * dot / length2]


def nearest(floor: str, start: list, stop: t2.Stop, *, region=None) -> tuple[dict, list] | None:
    """Closest reachable entrance now. Straight lines are only lower bounds."""
    if not region and any(p["floor"] == floor and p["kind"] == "screen"
                          and [p["x"], p["z"]] == start for p in t2.graph()["walk_points"]):
        # Without a signed route we cannot infer completion at an entrance.
        return None
    region = region or paths.zone(floor, *start)
    candidates = []
    for p in t2.graph()["amenities"]:
        if p["floor"] != floor or p["kind"] != stop.kind:
            continue
        if stop.urgent and stop.kind == "pharmacy" and not _medical(p["name"]):
            continue
        if not stop.urgent and stop.id and stop.id != p["id"]:
            continue
        via = [p["x"], p["z"]]
        if paths.zone(floor, *via) == region:
            candidates.append((math.dist(start, via), p["id"], via, p))
    best = None
    for bound, code, via, point in sorted(candidates):
        if best and bound > best[0]:
            break
        try:
            route = paths.walk(floor, start, via)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            continue
        key = (_length(route) * t2.SCALE, code)
        if not best or key < best[:2]:
            best = (*key, point, route)
    return best[2:] if best else None


def _visit(point, stop, path, speed):
    visit = t2.Stage(
        stop_id=point["id"], kind=point["kind"], name=point["name"], floor=point["floor"],
        desc=f"在此停留 {stop.minutes} 分钟。", path_xz=path, walk_s=0,
        service_s=stop.minutes * 60, distance_m=0,
    )
    return _leg(visit, path, speed)


def _other_floor(q, floor, start, stop, speed, region, lifts_only):
    """An airside pier may lack a facility. Use only its own bank of shafts."""
    targets = {
        p["floor"] for p in t2.graph()["amenities"] if p["kind"] == stop.kind
        and p["floor"] != floor and paths.zone(p["floor"], p["x"], p["z"]) == region
        and (stop.urgent or not stop.id or stop.id == p["id"])
    }
    best = None
    for target in sorted(targets):
        direct = _transfer(q, floor, target, start, lifts_only, speed)
        if direct:
            outbound = [direct]
        elif "3F" not in (floor, target):
            to_hub = _transfer(q, floor, "3F", start, lifts_only, speed)
            onward = to_hub and _transfer(q, "3F", target, to_hub.path_xz[-1], lifts_only, speed)
            if not onward:
                continue
            outbound = [to_hub, onward]
        else:
            continue
        found = nearest(target, outbound[-1].path_xz[-1], stop, region=region)
        if not found:
            continue
        point, route = found
        visit = _visit(point, stop, route, speed)
        eta = sum(s.walk_s + s.service_s for s in outbound) + visit.walk_s
        if best and eta >= best[0]:
            continue
        back = []
        current = visit.path_xz[-1]
        for leg in reversed(outbound):
            step = _transfer(q, leg.next_floor, leg.floor, current, lifts_only, speed)
            if not step:
                break
            back.append(step)
            current = step.path_xz[-1]
        else:
            best = eta, [*outbound, visit, *back], len(outbound) + 1
    return best[1:] if best else None


def _resume(stages, index, speed, detour, advance):
    """Return to the uncompleted task, leaving the next request after the visit."""
    stage = stages[index]
    path = paths.walk(stage.floor, detour[-1].path_xz[-1], stage.path_xz[-1])
    stages[index:index + 1] = [*detour, _leg(stage, path, speed)]
    return index + advance


def _urgent(q, stages, stop, speed, index, prefix, lifts_only):
    """Divert from the live cursor, never a future point after a queue."""
    done = {s.kind for s in prefix if not s.stop_id}
    region = "public"
    if "security" in done:
        region = "international" if q.gate.startswith("A") else "domestic"
    elif "customs" in done:
        raise HTTPException(422, "正在查验通道内，不能越过检查点。请立即向现场工作人员求助。")
    while index < len(stages):
        stage = stages[index]
        floor, start = stage.floor, stage.path_xz[0]
        if stage.kind == "screen" and start == stage.path_xz[-1]:
            # A subsecond marker can reach the scanner before the rounded
            # clock. Its endpoint admits both sides, but service is pending.
            index += 1
            continue
        found = nearest(floor, start, stop, region=region)
        if found:
            point, route = found
            detour, advance = [_visit(point, stop, route, speed)], 1
        elif region == "public" and (stage.kind in {"door", "screen"} or stage.next_floor):
            # Never clear a desk or security to reach a facility.
            index += 1
            continue
        elif region != "public":
            if stage.next_floor and nearest(stage.next_floor, stage.path_xz[-1], stop, region=region):
                index += 1
                continue
            other = _other_floor(q, floor, start, stop, speed, region, lifts_only)
            if not other:
                break
            detour, advance = other
        else:
            break
        return _resume(stages, index, speed, detour, advance)
    label = {"wc": "卫生间", "pharmacy": "急救点或 AED"}.get(stop.kind, "该类设施")
    raise HTTPException(422, f"当前区域没有可达的{label}，不能绕过查验。请立即向现场工作人员求助。")


def _insert(q, stages, stop, speed, earliest, start_index, lifts_only):
    """Branch off a reachable aisle and return to it, preserving the original pier."""
    points = [
        p for p in t2.graph()["amenities"]
        if p["kind"] == stop.kind and (stop.id is None or p["id"] == stop.id)
    ]
    candidates = []
    for index, stage in enumerate(stages):
        if index < start_index:
            continue
        if not (stage.next_floor or stage.kind in {
            "checkin", "bag", "customs", "security", "wait", "gate",
        } or stage.stop_id):
            continue
        if stage.kind == "security" and stage.path_xz[-1][0] > 0:
            continue  # International: the public side ends at customs, not security.
        region = paths.zone(stage.floor, *stage.path_xz[-1])
        if stop.after_security and region == "public":
            continue
        # Public requests can be fulfilled before joining a queue. Once
        # airside, compare the entire onward trip. Selecting the first 3F
        # cafe could take a west-pier passenger to the opposite concourse.
        priority = index if region == "public" else len(stages)
        for point in points:
            if point["floor"] != stage.floor or paths.zone(stage.floor, point["x"], point["z"]) != region:
                continue
            via = [point["x"], point["z"]]
            for cut, turn in _turns(stage.path_xz, via):
                # Straight-line lower bound; only route candidates that could still win.
                rank = (priority if earliest else 0, math.dist(turn, via), index, point["id"], cut)
                candidates.append((rank, point, turn, via))
    best = None
    for bound, point, turn, via in sorted(candidates):
        if best and bound >= best[0]:
            break
        rank, _, index, code, cut = bound
        stage = stages[index]
        try:
            detour = paths.walk(stage.floor, turn, via)
        except HTTPException as exc:
            if exc.status_code != 422:
                raise
            continue
        key = (rank, _length(detour) * t2.SCALE, index, code, cut)
        if not best or key < best[0]:
            best = key, point, detour
    if not best:
        # Some boarding floors (notably 3F A gates) have no dining. Only
        # after exhausting the original route, branch at a secure landing
        # and return on the same side of security. Never change a named POI.
        region = "international" if q.gate.startswith("A") else "domestic"
        for index, stage in enumerate(stages[start_index:], start_index):
            if not (stage.next_floor or stage.kind in {"wait", "gate"}):
                continue
            if paths.zone(stage.floor, *stage.path_xz[-1]) != region:
                continue
            other = _other_floor(q, stage.floor, stage.path_xz[0], stop, speed, region, lifts_only)
            if other:
                return _resume(stages, index, speed, *other)
        raise HTTPException(422, "剩余路线没有可达的该类设施，请选择其他站点或取消此停留。")
    (_, _, index, code, cut), point, detour = best
    path = stages[index].path_xz
    left, right = path[:cut], path[cut:]
    before = [*left, *(detour[1:] if left and left[-1] == detour[0] else detour)]
    after = [*reversed(detour), *(right[1:] if right and right[0] == detour[0] else right)]
    stages[index:index + 1] = [_visit(point, stop, before, speed), _leg(stages[index], after, speed)]
    return index + 1


def _opening_wait(shop, arrival, duration):
    if shop.opens == "00:00" and shop.closes == "24:00":
        return 0

    def clock(value):
        hour, minute = map(int, value.split(":"))
        return hour * 3600 + minute * 60

    local = arrival.astimezone(GUANGZHOU)
    seconds = local.hour * 3600 + local.minute * 60 + local.second
    opening = clock(shop.opens)
    if seconds + duration > clock(shop.closes):
        opening += 86400
    return max(0, opening - seconds)


def _retime_shops(q, prefix, stages, delay):
    """PAJP chose the visits on the base route. Recheck them after a diversion or hold."""
    selections = {item.id: item.minutes * 60 for item in q.shops}
    if not selections:
        return []
    elapsed = delay + sum(s.walk_s + s.service_s for s in prefix)
    deadline = (q.cutoff_at.astimezone(UTC) - q.start_at.astimezone(UTC)).total_seconds()
    gate_eta = elapsed + sum(
        s.walk_s + (s.service_s if s.stop_id or s.kind != "shop" else 0) for s in stages
    )
    kept, excluded = [], []
    for stage in stages:
        elapsed += stage.walk_s
        if stage.kind == "shop" and not stage.stop_id:
            shop = SHOPS[stage.name]
            duration = max(0, selections[shop.id] - _paused(prefix, stage))
            wait = _opening_wait(shop, q.start_at.astimezone(UTC) + timedelta(seconds=elapsed), duration)
            projected = gate_eta + wait + duration
            status = boarding_status(math.floor(deadline - projected), q.buffer_min)
            if status != "ok":
                reason = "DEADLINE" if status == "late" else "BUFFER"
                excluded.append(Excluded(id=shop.id, reason=reason))
                continue
            gate_eta = projected
            desc = f"免税集中区内停留 {duration // 60} 分钟。"
            if wait:
                desc += f"预计等候开店 {math.ceil(wait / 60)} 分钟。"
            stage = stage.model_copy(update={"service_s": duration + wait, "desc": desc})
        elapsed += stage.service_s
        kept.append(stage)
    stages[:] = kept
    return excluded


def _schedule(q, base, stages, progress, excluded):
    """Keep playback duration separate from wall time spent standing still."""
    spent = progress.spent_s if progress else 0
    delay = progress.delay_s if progress else 0
    elapsed = wait = preserved = 0
    visits = []
    urgent = {s.kind for s in q.stops if s.urgent}
    start = q.start_at.astimezone(UTC)
    for stage in stages:
        elapsed += stage.walk_s
        if stage.stop_id or stage.kind == "shop":
            arrival = start + timedelta(seconds=elapsed + (delay if elapsed >= spent else 0))
            if stage.stop_id:
                code, node, opening = stage.kind, "amenity", 0
            else:
                code, node = SHOPS[stage.name].id, "duty"
                selected = next((s for s in q.shops if s.id == code), None)
                opening = max(0, stage.service_s - selected.minutes * 60) if selected else 0
            wait += opening
            visits.append(Visit(
                id=code, node=node, name=stage.name, required=node == "amenity" and code in urgent,
                arrival_at=arrival, start_at=arrival + timedelta(seconds=opening),
                end_at=arrival + timedelta(seconds=stage.service_s),
                duration_s=stage.service_s - opening,
            ))
        elapsed += stage.service_s
        if progress and elapsed <= spent:
            preserved += 1
    arrival = start + timedelta(seconds=elapsed + delay)
    margin = math.floor((q.cutoff_at - arrival).total_seconds())
    visited = {v.id for v in visits if v.node == "duty"}
    omitted = {e.id: e for e in base.schedule.excluded + excluded}
    skipped = [omitted.get(s.id, Excluded(id=s.id, reason="NO_FEASIBLE_ROUTE"))
               for s in q.shops if s.id not in visited]
    evidence = base.schedule.evidence.model_copy(update={
        "replanned": progress is not None, "preserved": preserved,
        "remaining_s": elapsed - spent, "delay_s": delay,
    })
    if progress:
        # A gate change may select a different lane in the new base route.
        # Preserve the forecast attached to the lane actually entered.
        security = next((s for s in stages if s.kind == "security"), None)
        # With a manual total the route no longer contains a modelled queue.
        evidence.queue_s = (security.queue_s or 0) if security else 0
        # A5 keeps the observed prefix. Never offer a retroactive airport
        # arrival as an option after the traveller has already started walking.
        evidence.latest_full_at = evidence.latest_flex_at = None
        evidence.checked = 0
    elif skipped:
        evidence.latest_full_at = None
    else:
        # Re-evaluate actual detours, dwell times and opening hours after
        # coffee or other POIs were spliced into the base route.
        evidence.latest_full_at, extra = latest_preview(
            start, q.cutoff_at, q.buffer_min, elapsed, visits, {s.id: s for s in t2.SHOPS},
        )
        evidence.checked += extra
    schedule = base.schedule.model_copy(update={
        "visits": visits, "dwell_s": sum(v.duration_s for v in visits), "opening_wait_s": wait,
        "excluded": skipped, "evidence": evidence,
        "arrival_at": arrival, "elapsed_s": elapsed, "margin_s": margin,
        "status": boarding_status(margin, q.buffer_min),
    })
    return base.model_copy(update={
        "stages": stages, "schedule": schedule,
        "distance_m": round(sum(s.distance_m for s in stages), 2),
    })


def build(q: t2.Trip, *, lifts_only=False, progress: Progress | None = None,
          walk_mps: float | None = None) -> t2.Result:
    speed = t2.walking_speed(q.step_free, walk_mps)
    base = t2.plan(q, lifts_only=lifts_only, walk_mps=speed, preview=progress is None)
    if not progress and not q.stops:
        return base
    stops = {stop.kind: stop for stop in q.stops}
    if len(stops) != len(q.stops):
        raise HTTPException(422, "同一类停留只能选择一次。")
    prefix, tail, previous = [], None, []
    if progress:
        previous = progress.stages
        if (previous[0].floor != q.origin or previous[-1].kind != "gate"
                or any(s.kind == "customs" for s in previous) != q.gate.startswith("A")):
            raise HTTPException(422, "途中不能切换起点或出发区域，请重新规划。")
        shops = {shop.name for shop in t2.SHOPS if any(s.id == shop.id for s in q.shops)}
        prefix, tail = _played(progress, stops, shops)
        if previous[-1].name != base.stages[-1].name:
            prefix = [_history(s.floor, s.path_xz, s.walk_s, s.service_s)
                      if s.kind in ("wait", "gate") else s for s in prefix]
    pending = _pending(q.stops, prefix)

    def onward(plan, requested=pending):
        stages = _remaining(q, plan, prefix, lifts_only, previous, speed)
        if prefix:
            _join(stages, prefix[-1].path_xz[-1], speed, tail)
        index = 0
        for stop in sorted(requested, key=lambda s: not s.urgent):
            if stop.urgent:
                index = _urgent(q, stages, stop, speed, index, prefix, lifts_only)
                continue
            # Resume an interrupted stay at the same entrance.
            prior = next((s for s in previous if s.stop_id and s.kind == stop.kind
                          and _paused(prefix, s)), None)
            if prior and not stop.id:
                stop = stop.model_copy(update={"id": prior.stop_id})
            index = _insert(q, stages, stop, speed, bool(progress) or len(q.stops) > 1, index, lifts_only)
        for i, stage in enumerate(stages):
            if stage.kind == "security":
                continue  # Its wait and handling are resumed together in _remaining.
            if (stage.stop_id or stage.kind in CONTROLS) and (used := _paused(prefix, stage)):
                remaining = max(0, stage.service_s - used)
                stages[i] = stage.model_copy(update={
                    "service_s": remaining, "desc": f"继续办理或停留，剩余 {remaining} 秒。",
                })
        return stages

    stages = onward(base)
    excluded = _retime_shops(q, prefix, stages, progress.delay_s if progress else 0)
    if excluded and not any(s.kind == "shop" and not s.stop_id for s in stages):
        # If a hold invalidated the last visit, also remove any lift rides
        # added solely to reach duty free from another boarding floor.
        stages = onward(t2.plan(q.model_copy(update={"shops": []}), lifts_only=lifts_only,
                                walk_mps=speed, preview=False))
    if len(prefix) + len(stages) > 256:
        raise HTTPException(422, "调整次数过多，请重新开始行程。")
    result = _schedule(q, base, prefix + stages, progress, excluded)
    urgent = [s for s in pending if s.urgent]
    if not progress and urgent:
        # The base PAJP route has no amenity detours. Its direct entry time
        # cannot be offered when an immediate need must still be served.
        evidence = result.schedule.evidence
        if len(urgent) == len(pending) and not q.shops:
            evidence.latest_flex_at = evidence.latest_full_at
        else:
            direct = base
            if q.shops:
                direct = t2.plan(q.model_copy(update={"shops": []}), lifts_only=lifts_only,
                                 walk_mps=speed, preview=False)
            required = onward(direct, urgent)
            elapsed = sum(s.walk_s + s.service_s for s in required)
            evidence.latest_flex_at, checked = latest_preview(
                q.start_at, q.cutoff_at, q.buffer_min, elapsed, [], {},
            )
            evidence.checked += checked
    return result
