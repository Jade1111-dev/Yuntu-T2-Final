"""Arrival-time lookup on the wait forecast visible to this plan."""

from .routing import Blocked, closed


class Missing(Exception):
    pass


def predict_wait(env, station, arrival):
    if closed(env, station, arrival):
        raise Blocked(station)
    if not env["facilities"][station]["has_queue"]:
        return 0
    # T2 supplies an A3 forecast frozen at request time. Do not consult
    # realised future waits or add a second peak adjustment to that forecast.
    if station in env.get("queue_s", {}):
        value = env["queue_s"][station]
    else:
        slot = arrival // env["step_s"] * env["step_s"]
        value = env.get("table", {}).get(station, {}).get(slot)
    if type(value) not in (int, float) or not 0 <= value < float("inf"):
        raise Missing(station)
    if int(value) != value:
        raise Missing(station)
    return int(value)
