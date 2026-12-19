"""A2. Per-leg shortest paths on a directed, access-controlled graph."""

from collections import defaultdict
from heapq import heappop, heappush
from math import ceil


class Blocked(Exception):
    def __init__(self, station, code="NO_ROUTE"):
        super().__init__(station)
        self.code = code


def closed(env, station, t, until=None):
    station = env.get("lift_ids", {}).get(station, station)
    return station in env["closed"] or any(
        e["station"] == station
        and e.get("status") == "closed"
        and e["start"] < (until if until is not None else t + 1)
        and t < e["end"]
        for e in env["notices"]
    )


class Router:
    def __init__(self, env, profile, flight):
        self.env = env
        self.wheelchair = profile.get("wheelchair", False)
        self.adj = defaultdict(list)
        self.cache = {}
        # M2 caches by endpoint until the graph has time-dependent access.
        # T2 wheelchair routes additionally check lift hours inside path().
        self.timed_access = self.wheelchair or any(n.get("status") == "closed" for n in env["notices"])
        self.searches = 0
        for e in env["edges"]:
            if profile["step_free"] and not e["step_free"]:
                continue
            if self.wheelchair and not e.get("wheelchair"):
                continue
            cond = e["condition"]
            if cond == "assigned_gate" and e["guard"] != flight["gate"]:
                continue
            if cond == ("domestic_only" if flight["international"] else "international_only"):
                continue
            duration = ceil(e["metres"] / profile["speed"] - 1e-9) + e["extra"]
            self.adj[e["src"]].append((e["dst"], duration, e))
            if e["both"]:
                self.adj[e["dst"]].append((e["src"], duration, e))

    def path(self, src, dst, start):
        key = src, dst, start if self.timed_access else None
        if key in self.cache:
            return self.cache[key]
        self.searches += 1
        best, previous = {src: 0}, {}
        heap = [(0, src)]
        while heap:
            cost, u = heappop(heap)
            if cost != best[u]:
                continue
            if u == dst:
                path = []
                while u != src:
                    prev, dt, edge = previous[u]
                    path.append(
                        dict(
                            src=prev,
                            dst=u,
                            duration_s=dt,
                            processing_s=edge.get("processing_s", 0),
                            edge_id=edge["id"],
                            metres=edge["metres"],
                            type=edge["kind"],
                        )
                    )
                    u = prev
                self.cache[key] = path[::-1]
                return self.cache[key]
            for v, dt, edge in self.adj[u]:
                if self.wheelchair and edge["kind"] == "elevator":
                    # Check the lift at the expected ride time, not just trip creation.
                    enter = start + cost
                    exit_at = enter + dt
                    landings = [self.env["facilities"][node] for node in (u, v)]
                    if closed(self.env, u, enter, exit_at) or any(
                        enter < f["opens"] or exit_at > f["closes"] for f in landings
                    ):
                        continue
                guard = edge["guard"]
                leaving = guard and self.env.get("lift_ids", {}).get(src, src) in (
                    guard,
                    self.env["facilities"].get(guard, {}).get("exit_node"),
                )
                if (
                    guard
                    and not leaving
                    and guard != dst
                    and edge["kind"] in ("queue", "service", "immigration", "security")
                ):
                    continue
                if (
                    guard
                    and closed(self.env, guard, start + cost)
                    and not (leaving and edge["kind"] != "elevator")
                ):
                    continue
                if cost + dt < best.get(v, float("inf")):
                    best[v] = cost + dt
                    previous[v] = (u, dt, edge)
                    heappush(heap, (cost + dt, v))
        raise Blocked(dst)
