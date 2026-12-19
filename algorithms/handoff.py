"""Single public solver entry point. No storage, networking or user interface."""

import hashlib
import json
import math

from .optimizer import optimize, stamp
from .replanning import completed
from .routing import Blocked, Router
from .waiting import Missing


def validate(j, prediction):
    """M2 request and observation checks, with T2's local-day rollover."""
    if not isinstance(j.get("profile"), dict) or not isinstance(j.get("flight"), dict):
        raise Missing("profile_or_flight")
    if not all(isinstance(j[k], list) for k in ("history", "prefix", "done")):
        raise Missing("progress_history")
    if not all(isinstance(v, dict) for v in j["history"] + j["prefix"]):
        raise Missing("progress_record")
    if not all(isinstance(v, str) for v in j["done"]):
        raise Missing("done")
    p = j["profile"]
    speed = p.get("speed")
    if type(speed) not in (int, float) or not 0.5 <= speed <= 2 or not math.isfinite(speed):
        raise Missing("position_or_speed")
    if type(p.get("buffer")) is not int or not 0 <= p["buffer"] <= 120:
        raise Missing("buffer")
    if type(p.get("step_free")) is not bool or p.get("prefer") not in ("time", "walk", "wait"):
        raise Missing("preference")
    if (prediction.get("method", "table") not in ("table", "snapshot")
            or prediction.get("risk_policy", "off") != "off"):
        raise Missing("unsupported_prediction")
    t = j.get("at_s")
    observed = j.get("observed_at", t)
    as_of = prediction.get("as_of", observed)
    if (any(type(x) is not int for x in (t, observed, as_of))
            or not -1 <= as_of <= observed <= t < 2 * 86400 or observed < 0):
        raise Missing("time_boundary")
    if j["done"] != completed(j["history"]) or len(j["done"]) != len(set(j["done"])):
        raise Missing("progress_history")
    last = 0
    for step in j["history"]:
        if (type(step["end"]) is not int or type(step["start"]) is not int
                or not last <= step["start"] <= step["end"] <= t):
            raise Missing("history_time")
        if step["task"] == "scan" and step["dst"] != j["flight"]["gate"]:
            raise Missing("gate_during_scan")
        last = step["end"]
    if j.get("active") is not None:
        active = j["active"]
        if not isinstance(active, dict) or active.get("kind") not in ("queue", "service"):
            raise Missing("active")
        if type(active.get("remaining_s")) is not int or active["remaining_s"] < 0:
            raise Missing("remaining_time")
        if active.get("task") not in j["done"] and not j.get("partial"):
            raise Missing("unconfirmed_progress")


def solve(request_data):
    req = request_data if isinstance(request_data, dict) else {}
    j = dict(req["journey"]) if isinstance(req.get("journey"), dict) else {}
    prediction = req.get("prediction", {})
    for key in ("done", "history", "prefix"):
        j.setdefault(key, [])
    meta = {k: req.get(k) for k in ("journey_id", "revision", "data_version")}
    meta["prediction_method"] = "table"
    meta["as_of"] = j.get("observed_at", j.get("at_s"))
    meta["risk_policy"] = "off"
    meta["source"] = req.get("source", "fixture")
    meta["date"] = j.get("day")
    meta["timezone"] = j.get("timezone")
    try:
        if any(meta[k] is None for k in ("journey_id", "revision", "data_version")):
            raise Missing("request_version")
        if not isinstance(prediction, dict) or not isinstance(req.get("airport"), dict):
            raise Missing("prediction_or_airport")
        validate(j, prediction)
        meta["prediction_method"] = prediction.get("method", "table")
        meta["as_of"] = prediction.get("as_of", meta["as_of"])
        meta["deadlines"] = {
            task: stamp(j["flight"][task])
            for task in ("checkin", "bag", "scan")
            if task in j["flight"]
        }
        if not isinstance(j.get("pos"), str) or not j["pos"]:
            raise Missing("position_or_speed")
        if j["pos"] not in {
            v for edge in req["airport"]["edges"] for v in (edge["src"], edge["dst"])
        }:
            raise Missing("unknown_position")
        if ("board" in j["done"] and j["mode"] == "live"
                and j["history"][-1]["end"] <= j.get("observed_at", j["at_s"])):
            result = dict(status="boarded", events=j["prefix"], steps=j["history"])
        else:
            result = optimize(j, Router(req["airport"], j["profile"], j["flight"]))
    except (Missing, Blocked, KeyError) as exc:
        result = dict(
            status="blocked" if isinstance(exc, Blocked) else "needs_info",
            reason_codes=[str(exc)],
            events=[],
            steps=[],
            alternatives=[],
        )
    result.update(meta)
    for key, default in dict(
        times={},
        margins_s={},
        activities=[],
        excluded_activities=[],
        reason_codes=[],
        prediction_details=[],
        alternatives=[],
        walk_m=0,
    ).items():
        result.setdefault(key, default)
    result["next_action"] = next(
        ({k: s[k] for k in ("task", "dst")} for s in result["steps"]
         if s["end"] > j.get("observed_at", j["at_s"])),
        None,
    )
    if result["status"] in ("blocked", "needs_info", "late"):
        result["next_action"] = None
    if result["status"] == "blocked" and "NO_ROUTE" not in result["reason_codes"] and any(
        c["reason"] == "NO_ROUTE" for c in result.get("conflicts", [])
    ):
        result["reason_codes"].append("NO_ROUTE")
    profile = j["profile"] if isinstance(j.get("profile"), dict) else {}
    result["plan_version"] = hashlib.sha256(
        json.dumps([result, {k: v for k, v in profile.items() if k != "wheelchair"}],
                   sort_keys=True).encode()
    ).hexdigest()[:16]
    return result
