"""Exercise A3, PAJP and signed Live decisions through the final demo's HTTP API."""

from datetime import datetime, timedelta
from itertools import pairwise
from math import dist
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main
from backend.navigation import forecast


def duration(stages):
    return sum(s["walk_s"] + s["service_s"] for s in stages)


class AlgorithmIntegrationTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "demo.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1", "RBCC_AGENT_ENABLED": "0"}))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()
        self.trip = {
            "origin": "3F", "gate": "B268", "island": "G", "bag": False,
            "online": False, "step_free": False, "buffer_min": 10, "shops": [],
            "start_at": "2026-12-20T13:35:00+08:00", "cutoff_at": "2026-12-20T14:45:00+08:00",
        }
        self.plan = self.post("plan", self.trip)
        stages = self.plan["stages"]
        self.security = next(s for s in stages if s["kind"] == "security")
        self.approach = duration(stages[:stages.index(self.security)])

    def post(self, action, body, status=200):
        reply = self.client.post("/api/v2/t2/" + action, json=body)
        self.assertEqual(reply.status_code, status, reply.text[:350])
        return reply.json()

    @staticmethod
    def at(trip, result, spent, delay=0, position=None):
        return {"trip": trip, "progress": {
            "stages": result["stages"], "route_sig": result["route_sig"],
            "spent_s": spent, "delay_s": delay, "position": position,
        }}

    def test_exact_cutoff_closes_boarding_in_both_schedules(self):
        cutoff = self.plan["schedule"]["arrival_at"]
        q = dict(self.trip, cutoff_at=cutoff, buffer_min=0)
        result = self.post("plan", q)
        self.assertEqual(result["schedule"]["status"], "late")
        self.assertEqual(result["schedule"]["margin_s"], 0)
        route = self.post("recalculate", self.at(q, result, 38))["result"]
        self.assertEqual(route["schedule"]["margin_s"], 0)
        self.assertEqual(route["schedule"]["status"], "late")

    def assert_clock(self, result, spent=0, delay=0):
        elapsed = duration(result["stages"])
        schedule = result["schedule"]
        self.assertEqual(schedule["solver"], "PAJP")
        self.assertEqual(schedule["elapsed_s"], elapsed)
        eta = datetime.fromisoformat(self.trip["start_at"]) + timedelta(seconds=elapsed + delay)
        self.assertEqual(datetime.fromisoformat(schedule["arrival_at"]), eta)
        margin = datetime.fromisoformat(self.trip["cutoff_at"]) - eta
        self.assertEqual(schedule["margin_s"], margin.total_seconds())
        evidence = schedule["evidence"]
        self.assertEqual(evidence["delay_s"], delay)
        self.assertEqual(evidence["remaining_s"], elapsed - spent)
        if spent:
            self.assertTrue(evidence["replanned"])

    def test_model_changes_queue_service_and_eta_once(self):
        trip = {**self.trip, "traffic": "busy"}
        busy = self.post("plan", trip)
        for plan, p50 in [(self.plan, 420), (busy, 718)]:
            self.assert_clock(plan)
            self.assertEqual(plan["schedule"]["evidence"]["queue_s"], p50)
            security = [s for s in plan["stages"] if s["kind"] == "security"]
            self.assertEqual([s["service_s"] for s in security], [120 + p50])
        self.assertEqual(duration(busy["stages"]) - duration(self.plan["stages"]), 298)

        # The same scenario must follow a changed predictor output. A hard-coded
        # busy surcharge or a display-only forecast would fail this control.
        predict = forecast.predict_board
        readings = forecast.forecast("busy")["observations_min"]

        def shifted(station, minute, weekday, horizon, observations):
            p50, p90 = predict(station, minute, weekday, horizon, observations)
            return (p50 + 17 if observations == readings else p50), p90

        with patch.object(forecast, "predict_board", shifted):
            changed = self.post("plan", trip)
        self.assert_clock(changed)
        self.assertEqual(changed["schedule"]["evidence"]["queue_s"], 718 + 17)
        self.assertEqual(changed["schedule"]["margin_s"], busy["schedule"]["margin_s"] - 17)

    def test_online_checkin_preserves_short_lane_baseline(self):
        # D1 starts with a shorter queue. Only the difference between the
        # historical medians transfers, with 60 s of checkpoint handling.
        for scenario, delta in [("default", 0), ("busy", 298)]:
            plan = self.post("plan", {**self.trip, "online": True, "island": None, "traffic": scenario})
            self.assert_clock(plan)
            self.assertFalse(any(s["kind"] == "checkin" for s in plan["stages"]))
            self.assertEqual(plan["schedule"]["evidence"]["queue_s"], 300 + delta)
            security = [s["service_s"] for s in plan["stages"] if s["kind"] == "security"]
            self.assertEqual(security, [360 + delta])

    def test_live_traffic_roundtrip_keeps_position_progress_and_delay(self):
        path = self.security["path_xz"]
        a, b = path[:2]
        first_s = self.security["walk_s"] * dist(a, b) / sum(dist(x, y) for x, y in pairwise(path))
        state = {"trip": self.trip, "result": self.plan}
        for scenario, fraction, delta in [("busy", .5, 298), ("default", .75, 0)]:
            spent = self.approach + round(first_s * fraction)
            position = [x + (y - x) * fraction for x, y in zip(a, b)]
            frame = self.at(**state, spent=spent, delay=11, position=position)
            state = self.post("recalculate", {**frame, "traffic_event": scenario})
            self.assertEqual(state["trip"]["traffic"], scenario)
            result = state["result"]
            self.assert_clock(result, spent, 11)
            self.assertEqual(duration(result["stages"]), duration(self.plan["stages"]) + delta)
            self.assertEqual(result["schedule"]["evidence"]["queue_s"], 420 + delta)
            stages = result["stages"]
            index = next(i for i, s in enumerate(stages) if s["kind"] == "security")
            self.assertEqual(duration(stages[:index]), spent)
            self.assertEqual(stages[index - 1]["path_xz"][-1], position)
            self.assertEqual(stages[index]["path_xz"][0], position)
            self.assertEqual([s["kind"] for s in stages].count("checkin"), 1)

    def test_traffic_locks_at_security_entry(self):
        entry = self.approach + self.security["walk_s"]
        for spent in (entry, entry + 1, entry + self.security["service_s"] + 1):
            with self.subTest(spent=spent):
                frame = self.at(self.trip, self.plan, spent)
                reply = self.post("recalculate", {**frame, "traffic_event": "busy"}, 409)
                self.assertIn("安检", reply["detail"])

    def test_gate_and_coffee_after_busy_traffic(self):
        frame = self.at(self.trip, self.plan, self.approach + 71)
        busy = self.post("recalculate", {**frame, "traffic_event": "busy"})
        stages = busy["result"]["stages"]
        landing = next(i for i, s in enumerate(stages) if s["next_floor"] == "2F")
        spent, delay = duration(stages[:landing + 1]) + 30, 11
        anchor = self.at(**busy, spent=spent, delay=delay)
        switched = self.post("recalculate", {**anchor, "gate_event": "B155"})
        self.assertEqual(switched["trip"]["gate"], "B155")
        self.assertEqual(switched["trip"]["traffic"], "busy")
        self.assertEqual(switched["result"]["stages"][:landing + 1], stages[:landing + 1])
        self.assert_clock(switched["result"], spent, delay)
        frame = self.at(**switched, spent=spent, delay=delay)

        def options(pack):
            offers = self.post("coffee-options", {**frame, "pack_min": pack})["options"]
            self.assertEqual([offer["minutes"] for offer in offers], [20, 5, 0])
            return {offer["minutes"]: offer for offer in offers}

        plain, packed = options(0), options(3)
        for minutes, extra in [(20, 180), (5, 180), (0, 0)]:
            with self.subTest(minutes=minutes):
                offer = packed[minutes]
                self.assertEqual(offer["elapsed_s"], plain[minutes]["elapsed_s"] + extra)
                self.assertEqual(offer["margin_s"], plain[minutes]["margin_s"] - extra)
                chosen = self.post("recalculate", {**frame, "proposal": offer["token"]})
                repeated = self.post("recalculate", self.at(**chosen, spent=spent, delay=delay))
                for response in (chosen, repeated):
                    trip, result = response["trip"], response["result"]
                    self.assert_clock(result, spent, delay)
                    self.assertEqual(trip["pack_min"], extra // 60)
                    self.assertEqual([s["minutes"] for s in trip["stops"]], [minutes] if minutes else [])
                    self.assertEqual(result["schedule"]["evidence"]["queue_s"], 718)
                    for key in ("elapsed_s", "margin_s"):
                        self.assertEqual(result["schedule"][key], offer[key])
                    self.assertEqual(datetime.fromisoformat(result["schedule"]["arrival_at"]),
                                     datetime.fromisoformat(offer["arrival_at"]))
                    cafes = [s["service_s"] for s in result["stages"] if s["kind"] == "cafe"]
                    self.assertEqual(cafes, [60 * minutes + extra] if minutes else [])
                    for kind in ("checkin", "security"):
                        self.assertEqual(sum(s["kind"] == kind for s in result["stages"]), 1)
                if not minutes:
                    self.assertEqual(offer["elapsed_s"], switched["result"]["schedule"]["elapsed_s"])
