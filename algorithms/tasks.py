"""A1. Flight procedure chain plus a partial order over independent visits."""

from .routing import Blocked


def departure_chain(checkpoints):
    """M2 departure prerequisites, bound to the selected T2 corridor's POIs.

    T2 resolves desk, baggage, border and security order per flight before
    calling PAJP. No example airport's hard-coded lane IDs belong here.
    """
    todo = []
    for i, target in enumerate(checkpoints):
        todo.append(dict(
            task=f"checkpoint_{i}", dst=target,
            requires=[todo[-1]["task"]] if todo else [],
        ))
    return todo


def tasks(j, env):
    p, f = j["profile"], j["flight"]
    controls = {}
    for edge in env["edges"]:
        if edge["kind"] in ("security", "immigration"):
            controls.setdefault(edge["kind"], set()).add(edge["guard"])

    result = {}
    previous = None

    def required(key, targets, deadline=None):
        nonlocal previous
        result[key] = dict(
            task=key,
            targets=sorted(targets),
            requires={previous} if previous else set(),
            deadline=deadline,
            activity=None,
        )
        previous = key

    for stage in f["process"]:
        if stage == "checkin" and not p["online"]:
            required("checkin", [f["checkin_station"]], "checkin")
        elif stage == "bag_drop" and p["bag"]:
            if p.get("counter_bag") and "checkin" in result:
                result["checkin"]["includes_bag"] = True
            else:
                required("bag", [f["bag_station"]], "bag")
        elif stage == "security" and f["requires_security"]:
            lane = j.get("lane")
            required("security", controls["security"] if not lane else controls["security"] & {lane})
        elif stage == "immigration" and f["requires_border"]:
            required("border", controls["immigration"])
        elif stage == "gate":
            required("scan", [f["gate"]], "scan")
        elif stage == "aircraft":
            required("board", [env["gates"][f["gate"]]])

    for a in p["activities"]:
        key = a["id"]
        targets = [
            k
            for k, station in env["stops"].items()
            if station["type"] == a["type"] and (not a.get("facility_id") or k == a["facility_id"])
        ]
        result[key] = dict(task=key, targets=targets, requires=set(), deadline=None, activity=a)
        result["scan"]["requires"].add(key)

    def anchor(other):
        if other == "bag" and result.get("checkin", {}).get("includes_bag"):
            return "checkin"
        if other not in result:
            raise ValueError(f"This flight does not include {other}.")
        return other

    for a in p["activities"]:
        key = a["id"]
        for other in a["after"]:
            result[key]["requires"].add(anchor(other))
        for other in a["before"]:
            result[anchor(other)]["requires"].add(key)
    # A cycle is a contradictory request, even if some of its visits are optional.
    pending = set(result)
    while pending:
        ready = {k for k in pending if not result[k]["requires"] & pending}
        if not ready:
            raise ValueError("Stop order contains a cycle. Check your before and after settings.")
        pending -= ready
    done = set(j["done"])
    for k in done & result.keys():
        for missing in result[k]["requires"] - done:
            visit = result[missing]["activity"]
            if not visit or visit["required"]:
                raise Blocked("PAST_STAGE")
            result[missing]["past"] = True
    return result
