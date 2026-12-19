"""A4. Search legal orders, service points, optional visits and dwell durations."""

from itertools import combinations
from .tasks import tasks
from .waiting import predict_wait, Missing
from .routing import Blocked, closed

SEARCH_LIMIT = 40000


def stamp(t):
    h, r = divmod(t, 3600)
    m, s = divmod(r, 60)
    return f"{h:02d}:{m:02d}" + (f":{s:02d}" if s else "")


def seconds(hm):
    h, m = map(int, hm.split(":"))
    return h * 3600 + m * 60


def visit(j, router, spec, dst, node, t, start, partial=None):
    """Compute movement, opening, queue and service once for all dwell choices."""
    env = router.env
    flight = j["flight"]
    task = spec["task"]
    a = spec["activity"]
    f = env["facilities"].get(dst)
    label = "On board" if task == "board" else "Gate scan" if task == "scan" else f["name"]
    if spec.get("includes_bag"):
        label += " + Bag drop"
    events = []

    def emit(kind, dt, target, **attributes):
        nonlocal t, node
        if dt or kind == "move":
            events.append(
                dict(
                    kind=kind,
                    task=task,
                    label=label,
                    src=node,
                    dst=target,
                    start=t,
                    end=t + dt,
                    duration_s=dt,
                    **attributes,
                )
            )
        node = target
        t += dt

    if partial:
        return dict(partial), events, t
    moving = t - start
    handling = 0
    for edge in router.path(node, dst, t):
        # Wait on the public side of the final one-way boarding edge. The gate
        # can change while waiting and there is no route back after crossing.
        if task == "scan" and edge["dst"] == dst:
            delay = max(f["opens"], flight["boarding_start"]) - t - edge["duration_s"]
            if delay > 0:
                emit("opening", delay, node)
        # T2 embeds handling in the guarded approach edge. Keep it in the
        # routing cost but place the service *after* the forecast queue.
        handling = edge["processing_s"] if edge["dst"] == dst else 0
        walk = edge["duration_s"] - handling
        moving += walk
        emit(
            "move",
            walk,
            edge["dst"],
            edge_id=edge["edge_id"],
            metres=edge["metres"],
            type=edge["type"],
        )
    arrival = t
    wait = service = 0
    close = 86400
    sample = None
    if task != "board":
        opening, close = f["opens"], f["closes"]
        if task in ("checkin", "bag"):
            opening = max(opening, flight["checkin_open"])
        elif task == "scan":
            opening = max(opening, flight["boarding_start"])
        if a and a["time_window"]:
            opening = max(opening, seconds(a["time_window"]["start"]))
            close = min(close, seconds(a["time_window"]["end"]))
        if t < opening:
            emit("opening", opening - t, node)
        if t >= close:
            raise Blocked(dst, "WINDOW_MISSED" if close < f["closes"] else "CLOSED")
        if closed(env, dst, t):
            raise Blocked(dst, "CLOSED")
        wait = predict_wait(env, dst, t)
        if f["has_queue"]:
            frozen = dst in env.get("queue_s", {})
            slot = 1 if frozen else env["step_s"]
            sample = dict(
                station_id=dst,
                arrival_at=stamp(t),
                sample=stamp(t // slot * slot),
                wait_s=wait,
                method="snapshot" if frozen else "table",
                source="t2_queue" if frozen else "wait_table",
            )
        service = f["processing_min"] * 60 + handling
        if spec.get("includes_bag"):
            # One staffed queue. Allow time to handle the bag at the same desk.
            service += env["facilities"][flight["bag_station"]]["processing_min"] * 60
        emit("queue", wait, node)
        emit("service", service, node)
    step = dict(
        task=task,
        label=label,
        dst=dst,
        deadline=spec["deadline"],
        start=start,
        arrival=arrival,
        move=moving,
        wait=wait,
        service=service,
        stay=0,
        close=close,
        activity_ids=[task] if a else [],
        sample=sample,
    )
    if spec.get("includes_bag"):
        step["includes_bag"] = True
    return step, events, t


def deadlines(step):
    if step["deadline"] and step.get("includes_bag"):
        return ("checkin", "bag")
    return (step["deadline"],) if step["deadline"] else ()


def fits(env, step, end):
    return (
        step["dst"] not in env["closed"]
        and end <= step["close"]
        and not any(
            e["station"] == step["dst"]
            and e.get("status") == "closed"
            and step["arrival"] < e["end"]
            and end > e["start"]
            for e in env["notices"]
        )
    )


def benefit(activity, stay):
    target = activity["duration_min"] * 60
    return activity["priority"] * (1 + min(stay / target, 1) if target else 2)


def finish(j, steps, events, excluded, requests):
    f, p = j["flight"], j["profile"]
    times = {}
    margins = {}
    security = None
    clearance = 0
    utility = 0
    visits = []
    for step in steps:
        task = step["task"]
        times[task] = stamp(step["end"])
        for deadline in deadlines(step):
            times[deadline] = times[task]
            margins[deadline] = f[deadline] - step["end"]
        if task == "security" or (requests.get(task, {}).get("type") == "checkpoint"
                                  and step["sample"]):
            security = step["dst"]
            if p["prefer"] == "time":
                clearance = step["end"]
        for key in step["activity_ids"]:
            a = requests[key]
            stay = step["durations"][key]
            times[key] = stamp(step["end"] - step["stay"] + stay)
            utility += benefit(a, stay)
            visits.append(
                dict(
                    id=key,
                    facility_id=step["dst"],
                    arrival=stamp(step["arrival"]),
                    start=stamp(step["end"] - step["stay"]),
                    end=times[key],
                    duration_s=stay,
                    requested_min=a["duration_min"],
                )
            )
    late = [k for k, v in margins.items() if v < 0]
    gap = max(0, p["buffer"] * 60 - margins["scan"])
    status = "late" if late else ("blocked" if p["strict_buffer"] else "tight") if gap else "ok"
    walk = round(sum(e.get("metres", 0) for e in events), 2)
    delay = sum(e["duration_s"] for e in events if e["kind"] == "queue")
    end = steps[-1]["end"]
    gate_wait = sum(
        e["duration_s"] for e in events if e["task"] == "scan" and e["kind"] == "opening"
    )
    cost = {"walk": walk, "wait": delay, "time": end - gate_wait}[p["prefer"]]
    # M2: prefer earlier clearance when a later opening erases the ETA difference.
    rank = (len(late), sum(-margins[k] for k in late), gap, -utility, cost, end,
            clearance, security or "", walk)
    return dict(
        status=status,
        security=security,
        times=times,
        margins_s=margins,
        meets_buffer=not gap,
        buffer_gap_s=gap,
        walk_m=walk,
        wait_s=delay,
        steps=steps,
        events=events,
        prediction_details=[s["sample"] for s in steps if s["sample"]],
        rank=rank,
        first_late=next(iter(late), None),
        activities=visits,
        excluded_activities=[dict(id=k) for k in sorted(excluded)],
    )


def latest_departure(j, router, pause, scan):
    """M2 final-leg verification, generalized from coffee to the last T2 stop."""
    gate = scan["dst"]
    flight = j["flight"]
    env = router.env
    f = env["facilities"][gate]
    opening = max(flight["boarding_start"], f["opens"])
    latest = flight["scan"] - j["profile"]["buffer"] * 60 - scan["service"]
    earliest = max(j["at_s"], pause["end"])
    slot = env.get("step_s", 300)
    sample = min(latest, f["closes"] - 1, pause["close"] + scan["move"])
    while sample >= max(opening, earliest + scan["move"]):
        try:
            wait = predict_wait(env, gate, sample)
            arrival = min(sample, latest - wait)
            leave = arrival - scan["move"]
            if (leave >= earliest and arrival >= max(opening, sample // slot * slot)
                    and fits(env, pause, leave)):
                path = router.path(pause["dst"], gate, leave)
                actual = leave + sum(e["duration_s"] for e in path)
                if (actual == arrival and actual + predict_wait(env, gate, actual) <= latest
                        and fits(env, dict(scan, arrival=arrival), arrival + wait + scan["service"])):
                    return stamp(leave)
        except (Blocked, Missing):
            pass
        sample = sample // slot * slot - 1
    return None


def latest_departures(j, router, plan, specs):
    """Replay the entire chosen suffix. Only publish a departure we verified."""
    cutoff = j["flight"]["scan"] - j["profile"]["buffer"] * 60
    for i, step in enumerate(plan["steps"]):
        if not step["activity_ids"] or step["task"] in j["done"]:
            continue
        if i == len(plan["steps"]) - 2 and plan["steps"][-1]["task"] == "scan":
            leave_by = latest_departure(j, router, step, plan["steps"][-1])
            if leave_by is not None:
                step["leave_by"] = leave_by
                continue
        limit = min(cutoff, step["close"])
        for leave in range(limit, step["end"] - 1, -60):
            if not fits(router.env, step, leave):
                continue
            t = leave
            pos = step["dst"]
            try:
                for nxt in plan["steps"][i + 1 :]:
                    spec = specs[nxt["task"]]
                    part, _, t = visit(j, router, spec, nxt["dst"], pos, t, t)
                    pos = part["dst"]
                    t += nxt["stay"]
                    limit_s = min((j["flight"][k] for k in deadlines(part)), default=cutoff)
                    if not fits(router.env, part, t) or t > limit_s:
                        raise Blocked(pos)
                    if nxt["task"] == "scan":
                        if t <= cutoff:
                            step["leave_by"] = stamp(leave)
                        break
                if "leave_by" in step:
                    break
            except (Blocked, Missing):
                continue
        step.setdefault("leave_by", stamp(step["end"]))


def optimize(j, router):
    p, env = j["profile"], router.env
    specs = tasks(j, env)
    requests = {a["id"]: a for a in p["activities"]}
    done = set(j["done"])
    partial = j.get("partial")
    locked = j.get("locked")
    past = {k for k, s in specs.items() if s.get("past")}
    optional = [k for k, a in requests.items() if not a["required"] and k not in done | past]
    if partial:
        optional = [k for k in optional if k not in partial["activity_ids"]]
    best = None
    by_security = {}
    possible = {}
    overdue = set()
    errors = set()
    missing = set()
    conflicts = set()
    explored = 0
    attempts = 0

    # At the same time and location, identical remaining tasks have the
    # same possible suffixes. Keep the best prefix per security alternative.
    labels = {}
    budget = SEARCH_LIMIT
    seed = None

    def search(left, node, t, steps, events, excluded, score=(0, 0, 0, 0, 0), security=None):
        nonlocal best, explored, attempts
        if attempts >= budget:
            return
        if not left:
            candidate = finish(j, steps, events, excluded, requests)
            explored += 1
            if best is None or candidate["rank"] < best["rank"]:
                best = candidate
            sec = candidate["security"]
            if sec not in by_security or candidate["rank"] < by_security[sec]["rank"]:
                by_security[sec] = candidate
            for k in requests.keys() - excluded:
                if k not in possible or candidate["rank"] < possible[k]["rank"]:
                    possible[k] = candidate
            return
        state = (frozenset(left), node, t, security)
        if state in labels and labels[state] <= score:
            return
        labels[state] = score
        attempts += 1
        # A prefix can never recover time already spent past a deadline.
        if best and not best["first_late"] and t > j["flight"]["scan"] and "scan" in left:
            overdue.update(requests.keys() - excluded)
            return
        active = partial if partial and partial["task"] in left else None
        ready = [specs[k] for k in specs if k in left and not specs[k]["requires"] & left]
        # Try downstream controls first, then the highest priority visits.
        if active:
            ready = [s for s in ready if s["task"] == active["task"]]
        ready.sort(key=lambda x: -(x["activity"] or {}).get("priority", 11))
        for spec in ready:
            key = spec["task"]
            a = spec["activity"]
            targets = spec["targets"]
            if active:
                targets = [active["dst"]]
            elif locked is not None and a:
                targets = [locked[key]["facility_id"]]
            start = steps[-1]["end"] if steps else (events[0]["start"] if events else t)
            for dst in targets:
                if attempts >= budget:
                    return
                attempts += 1
                try:
                    step, leg, at = visit(j, router, spec, dst, node, t, start, active)
                except Blocked as exc:
                    errors.add(dst)
                    conflicts.add((key, node, dst, exc.code))
                    continue
                except Missing:
                    missing.add(dst)
                    conflicts.add((key, node, dst, "WAIT_UNKNOWN"))
                    continue
                elapsed = active["stay"] if active else 0
                options = [0]
                if a:
                    target = max(elapsed, a["duration_min"] * 60)
                    minimum = max(elapsed, a["min_duration_min"] * 60)
                    # Above the requested duration there is no extra utility.
                    options = [target]
                    if minimum < target:
                        options += [minimum, *range(target - 60, minimum, -60)]
                    if seed:
                        options = [minimum if seed == "minimum" else target]
                    if locked is not None:
                        options = [max(elapsed, locked[key]["duration_s"])]
                    if active and len(active["activity_ids"]) > 1:
                        options = [active["durations"][key]]
                for duration in options:
                    if attempts >= budget:
                        return
                    attempts += 1
                    # A single visit can satisfy multiple explicitly shareable
                    # activities at the same point, with no duplicate service.
                    groups = [{key: duration} if a else {}]
                    if active:
                        groups = [dict(active["durations"])]
                        if groups[0][key] > elapsed:
                            groups[0][key] = duration
                    elif a and a["can_overlap"] and not step["service"] and not step["wait"]:
                        for other in ready:
                            b = other["activity"]
                            if (
                                b
                                and b["can_overlap"]
                                and b["id"] != key
                                and dst in other["targets"]
                                and not b["time_window"]
                                and not a["time_window"]
                            ):
                                if locked is None or locked[b["id"]]["facility_id"] == dst:
                                    groups.append(
                                        {
                                            key: duration,
                                            b["id"]: (
                                                locked[b["id"]]["duration_s"]
                                                if locked is not None
                                                else b["duration_min"] * 60
                                            ),
                                        }
                                    )
                    for durations in groups:
                        stay = max(durations.values(), default=0)
                        end = at + stay - elapsed
                        if not fits(env, step, end):
                            errors.add(dst)
                            code = "STAY_EXCEEDS_WINDOW" if end > step["close"] else "CLOSED"
                            conflicts.add((key, node, dst, code))
                            continue
                        new = dict(
                            step,
                            end=end,
                            stay=stay,
                            durations=durations,
                            activity_ids=list(durations),
                        )
                        if start < t and not active:
                            new["move"] -= sum(
                                e["duration_s"]
                                for e in events
                                if e["start"] >= start and e["kind"] != "move"
                            )
                        extra = []
                        if end > at:
                            extra.append(
                                dict(
                                    kind="stay",
                                    task=key,
                                    src=dst,
                                    dst=dst,
                                    label=step["label"],
                                    start=at,
                                    end=end,
                                    duration_s=end - at,
                                )
                            )
                        late = [max(0, end - j["flight"][k]) for k in deadlines(step)]
                        preference = 0
                        if p["prefer"] == "wait":
                            preference = step["wait"]
                        elif p["prefer"] == "time" and key == "scan":
                            preference = -sum(
                                e["duration_s"] for e in leg if e["kind"] == "opening"
                            )
                        cost = (
                            score[0] + sum(d > 0 for d in late),
                            score[1] + sum(late),
                            score[2] - sum(benefit(requests[k], v) for k, v in durations.items()),
                            score[3] + preference,
                            score[4] + sum(e.get("metres", 0) for e in leg),
                        )
                        search(
                            left - {key} - durations.keys(),
                            dst,
                            end,
                            steps + [new],
                            events + leg + extra,
                            excluded,
                            cost,
                            dst if key == "security" else security,
                        )

    def explore(excluded):
        nonlocal attempts
        attempts += 1
        labels.clear()
        excluded = excluded | past
        search(
            specs.keys() - done - excluded, j["pos"], j["at_s"], j["history"], j["prefix"], excluded
        )

    # Get usable plans early. Trying all lengths of the largest subset first
    # can otherwise spend the whole budget before a smaller combination is seen.
    # A T2 direct corridor has only fixed checkpoints. The minimum and
    # target seeds would duplicate the exact same candidate there.
    flexible = any(a["min_duration_min"] < a["duration_min"] for a in requests.values())
    if locked is None and len(requests) >= 3 and (optional or flexible):
        excluded = set(optional)
        for key in [None, *sorted(optional, key=lambda k: -requests[k]["priority"])]:
            if attempts >= SEARCH_LIMIT // 4:
                break
            trial = excluded - {key}
            for seed in ("minimum", "target"):
                budget = min(attempts + 450, SEARCH_LIMIT // 4)
                explore(trial)
            if best:
                excluded = {x["id"] for x in best["excluded_activities"]}
        seed = None
        budget = SEARCH_LIMIT
    if locked is not None:
        subsets = [set(optional) - locked.keys()]
    else:
        # Include a mandatory-only reference, then enumerate optional subsets.
        subsets = (
            set(group)
            for n in [len(optional), *range(len(optional))]
            for group in combinations(optional, n)
        )
    for excluded in subsets:
        explore(excluded)
        if attempts >= SEARCH_LIMIT:
            break

    limited = attempts >= SEARCH_LIMIT
    if not best:
        return dict(
            status="needs_info" if missing or limited else "blocked",
            reason_codes=["SEARCH_LIMIT"] if limited else sorted(missing or errors),
            conflicts=[
                dict(task=task, src=src, dst=dst, reason=reason)
                for task, src, dst, reason in sorted(conflicts)
            ],
            events=[],
            steps=[],
            alternatives=[],
            activities=[],
            excluded_activities=[],
        )
    best.pop("rank")
    best["alternatives"] = []
    for sec, other in sorted(by_security.items()):
        step = next((s for s in other["steps"] if s["dst"] == sec), None)
        if step:
            best["alternatives"].append(
                dict(
                    security=sec,
                    wait=step["wait"],
                    move=step["move"],
                    end=step["end"],
                    status=other["status"],
                    margins_s=other["margins_s"],
                    activity_ids=[a["id"] for a in other["activities"]],
                )
            )
    for exclusion in best["excluded_activities"]:
        if exclusion["id"] in past:
            exclusion["reason"] = "PAST_STAGE"
            continue
        other = possible.get(exclusion["id"])
        exclusion["reason"] = (
            "SEARCH_LIMIT"
            if limited
            else (
                "DEADLINE"
                if not other and exclusion["id"] in overdue
                else (
                    "NO_FEASIBLE_ROUTE"
                    if not other
                    else (
                        "DEADLINE"
                        if other["first_late"]
                        else "BUFFER" if other["buffer_gap_s"] else "LOWER_UTILITY"
                    )
                )
            )
        )
    best["search"] = dict(evaluated=explored, limited=limited, tasks=len(specs))
    best["reason_codes"] = [best["status"].upper()]
    if limited:
        best["reason_codes"].append("SEARCH_LIMIT")
    if missing:
        best["reason_codes"].append("PARTIAL_QUEUE_DATA")
        best["missing_stations"] = sorted(missing)
    if p["step_free"]:
        best["reason_codes"].append("STEP_FREE")
    if best["status"] == "blocked":
        best["reason_codes"].append("BUFFER_REQUIRED")
    if best["status"] == "ok":
        latest_departures(j, router, best, specs)
    best["search"]["searches"] = router.searches
    return best
