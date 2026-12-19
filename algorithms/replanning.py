"""A5. Preserve finished work and split an active stay at the observed time."""


def completed(steps):
    done = []
    for step in steps:
        done.extend(step.get("activity_ids") or [step["task"]])
        if step.get("includes_bag"):
            done.append("bag")
    return done


def playback(stages):
    """Map ordered (walking seconds, service seconds) to the A5 event clock.

    A stage index identifies an occurrence, including repeat visits to one POI.
    T2 allows replacement of a remaining duration on any stationary stage.
    Geometry remains with the caller so it can split a walk at the exact pose.
    """
    events, steps = [], []
    start = 0
    for index, (walk, service) in enumerate(stages):
        arrival, end = start + walk, start + walk + service
        events.append(dict(task=index, kind="move", src=index, dst=index + 1,
                           start=start, end=arrival, duration_s=walk))
        if service:
            events.append(dict(task=index, kind="service", src=index + 1, dst=index + 1,
                               start=arrival, end=end, duration_s=service))
        steps.append(dict(task=index, start=start, end=end, service=service, stay=0))
        start = end
    return dict(events=events, steps=steps)


def checkpoint(plan, now, remaining_s=None):
    events = plan["events"]
    if not events or not events[0]["start"] <= now <= events[-1]["end"]:
        raise ValueError("observation outside plan")
    if remaining_s is not None and (type(remaining_s) is not int or remaining_s < 0):
        raise ValueError("invalid remaining time")
    # A committed service end may lie after the observation. Only the
    # physically completed stages may be used to advance the playback cursor.
    observed = [s for s in plan["steps"] if s["end"] <= now]
    current = next((e for e in events if e["start"] <= now < e["end"]), None)
    cut = now
    partial = active = None
    if current:
        kind = current["kind"]
        task = current["task"]
        step = next(s for s in plan["steps"] if s["task"] == task)
        if kind == "move" and current["start"] < now:
            cut = current["end"]
        if kind in ("queue", "service"):
            cut = step["end"] - step["stay"]
        if kind == "stay" or (kind in ("queue", "service") and step["stay"]):
            partial = dict(step, stay=max(0, cut - (step["end"] - step["stay"])))
    prefix = [e for e in events if e["end"] <= cut]
    if current and kind in ("stay", "rest", "opening") and current["start"] < now:
        prefix.append(dict(current, end=now, duration_s=now - current["start"]))
    history = [s for s in plan["steps"] if s["end"] <= cut]
    if current and kind in ("queue", "service"):
        left = current["end"] - now if remaining_s is None else remaining_s
        active = dict(task=task, kind=kind, remaining_s=left)
        delta = left - (current["end"] - now)
        if delta:
            for i, e in enumerate(prefix):
                if e is current:
                    prefix[i] = dict(e, end=e["end"] + delta, duration_s=e["duration_s"] + delta)
                elif e["start"] >= current["end"]:
                    prefix[i] = dict(e, start=e["start"] + delta, end=e["end"] + delta)
            key = "wait" if kind == "queue" else "service"
            if partial:
                partial[key] += delta
            else:
                i = next(i for i, s in enumerate(history) if s is step)
                history[i] = dict(step, end=cut + delta, **{key: step[key] + delta})
                for k in range(i + 1, len(history)):
                    s = history[k]
                    history[k] = dict(s, start=s["start"] + delta, end=s["end"] + delta)
            cut += delta
    return dict(
        observed_at=now,
        observed_done=completed(observed),
        elapsed_s=now - (observed[-1]["end"] if observed else events[0]["start"]),
        prefix=[e for e in prefix if e["kind"] == "move" or e["duration_s"] > 0],
        history=history,
        at_s=cut,
        pos=prefix[-1]["dst"] if prefix else events[0]["src"],
        active=active,
        done=completed(history),
        partial=partial,
        rest_elapsed=sum(e["duration_s"] for e in prefix if e["kind"] == "rest"),
    )
