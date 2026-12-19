"""M2 latest supported airport arrival, using the chosen T2 route snapshot.

T2 supplies an ordered route and frozen forecast, not a time-indexed table.
Replaying it for a new departure does not require another graph search.
Opening waits must still be recomputed at each minute, including overnight.
Times are local seconds relative to the cutoff date's midnight.
"""

from dataclasses import dataclass

DAY = 86400


@dataclass(frozen=True)
class Leg:
    # Travel includes fixed queues and processing before this stop.
    travel_s: int
    stay_s: int = 0
    opens_s: int = 0
    closes_s: int = DAY

    def finish(self, start):
        arrival = start + self.travel_s
        if self.opens_s == 0 and self.closes_s == DAY:
            return arrival + self.stay_s
        midnight = arrival // DAY * DAY
        opening, closing = midnight + self.opens_s, midnight + self.closes_s
        if closing < opening:
            opening -= DAY
        if arrival + self.stay_s > closing:
            opening += DAY
            closing += DAY
        end = max(arrival, opening) + self.stay_s
        return end if end <= closing else None


def latest_arrival(route: list[Leg], cutoff_s: int, buffer_s: int):
    """Return the last verified whole-minute witness within T2's 24h horizon.

    As in M2, search backwards without relying on monotone feasibility.
    The no-wait duration is a safe lower bound even when shops reopen.
    """
    if not route or buffer_s < 0 or any(min(s.travel_s, s.stay_s) < 0 for s in route):
        raise ValueError("Invalid preview route")
    earliest_s = cutoff_s - DAY
    deadline = cutoff_s - max(buffer_s, 1)
    upper = deadline - sum(s.travel_s + s.stay_s for s in route)
    result = dict(start=None, scan=None, checked=0)
    for minute in range(upper // 60, (earliest_s + 59) // 60 - 1, -1):
        start = minute * 60
        result["checked"] += 1
        t = start
        for leg in route:
            t = leg.finish(t)
            if t is None or t > deadline:
                break
        else:
            result.update(start=start, scan=t)
            break
    return result
