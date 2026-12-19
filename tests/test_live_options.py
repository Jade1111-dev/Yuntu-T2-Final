"""Repeatable offline gate-change and coffee comparisons, via signed HTTP progress."""

import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main


class LiveOptionsTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "live.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()
        self.trip = {
            "gate": "B268", "origin": "3F", "bag": False, "island": "G",
            "start_at": "2026-12-20T13:35:00+08:00", "cutoff_at": "2026-12-20T14:45:00+08:00",
        }
        self.plan = self.post("plan", self.trip)
        self.pos = self.frame(self.trip, self.plan)

    def post(self, endpoint, body, status=200):
        response = self.client.post("/api/v2/t2/" + endpoint, json=body)
        self.assertEqual(response.status_code, status, response.text[:350])
        return response.json()

    @staticmethod
    def frame(trip, result, spent=1692, delay=0):
        return {"trip": trip, "progress": {
            "route_sig": result["route_sig"], "stages": result["stages"],
            "spent_s": spent, "delay_s": delay,
        }}

    def test_gate_and_delayed_break(self):
        new = self.post("recalculate", {**self.pos, "gate_event": "B155"})
        self.assertEqual(new["trip"]["island"], "G")
        stages = new["result"]["stages"]
        self.assertEqual([s["next_floor"] for s in stages if s["next_floor"]], ["2F", "3F", "4F"])
        self.assertEqual(sum(s["kind"] == "security" for s in stages), 1)
        at_new = self.frame(**new)
        initial = self.post("coffee-options", at_new)["options"]
        self.assertEqual([p["minutes"] for p in initial], [20, 5, 0])
        self.assertEqual(initial[0]["margin_s"], 608)
        saved = self.post("recalculate", {**at_new, "proposal": initial[0]["token"]})
        waiting = self.frame(**saved, delay=900)
        options = self.post("coffee-options", waiting)["options"]
        self.assertEqual([p["margin_s"] for p in options], [-292, 608, 920])
        self.post("recalculate", {**waiting, "proposal": options[0]["token"]}, 409)
        # A few seconds reading the comparison must not invalidate a stationary
        # traveler. The ETA is refreshed when the decision is applied.
        for index, margin in [(1, 604), (2, 916)]:
            updated = self.post("recalculate", {
                **self.frame(**saved, delay=904), "proposal": options[index]["token"],
            })
            self.assertEqual(updated["trip"]["gate"], "B155")
            self.assertEqual(updated["result"]["schedule"]["margin_s"], margin)
            self.assertEqual([s["minutes"] for s in updated["trip"]["stops"]], [5] if index == 1 else [])

    def test_reject_invalid_and_outdated_actions(self):
        self.post("recalculate", {**self.pos, "gate_event": "A145"}, 422)
        self.post("recalculate", {**self.pos, "gate_event": "B268"}, 409)
        self.post("recalculate", {**self.pos, "gate_event": "B155", "finish_stop": True}, 422)
        self.post("recalculate", {"trip": self.trip, "gate_event": "B155"}, 422)
        token = self.post("coffee-options", self.pos)["options"][1]["token"]
        new = self.post("recalculate", {**self.pos, "gate_event": "B155"})
        self.post("recalculate", {**self.frame(**new), "proposal": token}, 409)
        moved = self.frame(self.trip, self.plan, spent=1693)
        self.post("recalculate", {**moved, "proposal": token}, 409)
        closed = self.frame(self.trip, self.plan, delay=4200-1692)
        self.post("recalculate", {**closed, "proposal": token}, 409)
        self.post("recalculate", {**closed, "gate_event": "B155"}, 409)
        self.post("coffee-options", closed, 409)
        tampered = self.frame(self.trip, self.plan)
        tampered["progress"]["stages"][0]["walk_s"] += 1
        self.post("coffee-options", tampered, 409)

    def test_gate_event_keeps_preference_and_completed_controls(self):
        before = self.post("coffee-options", self.pos)["options"][1]
        cafe = self.post("recalculate", {**self.pos, "proposal": before["token"]})
        new = self.post("recalculate", {**self.frame(**cafe), "gate_event": "B155"})
        self.assertEqual(new["trip"]["stops"], cafe["trip"]["stops"])
        self.assertEqual(sum(s["kind"] == "cafe" for s in new["result"]["stages"]), 1)
        self.assertEqual(new["result"]["stages"][:6], self.plan["stages"][:6])
        self.post("recalculate", {**self.frame(**new), "gate_event": "B155"}, 409)
