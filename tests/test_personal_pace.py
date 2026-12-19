"""Server-side pace, route continuity and private profile boundaries."""

import base64
import json
import math
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main
from backend.navigation import advisor, proposals, replan, t2
from tests.test_proposals import BASE, cursor, duration
from tests.test_replan import trip

TRIP = {
    "gate": "B267", "origin": "3F",
    "start_at": "2027-01-01T08:00:00+08:00", "cutoff_at": "2027-01-01T12:00:00+08:00",
}


class PersonalPace(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "pace.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def profile(self, **fields):
        self.client.post("/api/account/travel-profile", json=fields).raise_for_status()

    def post(self, endpoint, body, status=200):
        response = self.client.post(BASE + endpoint, json=body)
        self.assertEqual(response.status_code, status, response.text[:250])
        if status == 200:
            self.assertNotIn("walk_mps", response.text)
            self.assertNotIn("wheelchair", response.text)
            self.assertNotIn('"age"', response.text)
            self.assertNotIn("age_group", response.text)
        return response.json()

    def check_speed(self, plan, speed):
        for stage in plan["stages"]:
            if stage["kind"] not in {"walk", "relocate"}:
                self.assertEqual(stage["walk_s"], math.ceil(stage["distance_m"] / speed - 1e-9),
                                 stage["name"])
        self.assertEqual(plan["schedule"]["elapsed_s"], duration(plan["stages"]))

    def test_age_bands_change_walking_time_without_selecting_lifts(self):
        q = {**TRIP, "origin": "B1"}
        original = self.post("plan", q)
        self.check_speed(original, 68 / 60)
        for age, pace in ((15, 57), (16, 72), (25, 68), (60, 54)):
            with self.subTest(age=age):
                self.profile(age=age)
                plan = self.post("plan", q)
                self.check_speed(plan, pace / 60)
                self.assertFalse(plan["step_free"])
                self.assertEqual([(s["path_xz"], s["service_s"]) for s in plan["stages"]],
                                 [(s["path_xz"], s["service_s"]) for s in original["stages"]])
        self.profile(age=None)
        self.assertEqual(self.post("plan", q), original)

    def test_explicit_pace_overrides_estimate_until_cleared(self):
        q = {**TRIP, "origin": "B1"}
        self.profile(age=81)
        for wheelchair in (False, True):
            self.profile(wheelchair=wheelchair, walk_mps=None)
            default = self.post("plan", q)
            self.check_speed(default, 48 / 60 if wheelchair else 54 / 60)
            self.assertEqual(default["step_free"], wheelchair)
            for speed in (0.5, 2.0):
                self.profile(walk_mps=speed)
                plan = self.post("plan", q)
                self.check_speed(plan, speed)
                self.assertEqual([(s["path_xz"], s["service_s"]) for s in plan["stages"]],
                                 [(s["path_xz"], s["service_s"]) for s in default["stages"]])
                self.assertEqual({s["kind"] for s in plan["stages"] if s["next_floor"]},
                                 {"lift" if wheelchair else "escalator"})
        self.post("plan", {**q, "walk_mps": 1.5}, 422)

    def test_live_drag_then_coffee_preview_and_confirmation_keep_pace_private(self):
        self.profile(age=73, walk_mps=.73123)
        self.check_drag_and_confirmation(.73123)
        self.profile(age=73, walk_mps=None)
        self.check_drag_and_confirmation(54 / 60)

    def check_drag_and_confirmation(self, speed):
        original = self.post("plan", TRIP)
        desk = next(s for s in original["stages"] if s["kind"] == "checkin")
        spent = duration(original["stages"][:original["stages"].index(desk)]) + 5
        moved = self.post("recalculate", {
            "trip": TRIP, "progress": cursor(original, spent), "drop": [-98, 70],
        })["result"]
        self.check_speed(moved, speed)
        request = {"trip": TRIP, "progress": cursor(moved, spent), "question": "我想喝咖啡，停留10分钟"}
        card = self.post("ask", request)["proposals"][0]
        opaque = base64.urlsafe_b64decode(card["token"].split(".")[0]).decode()
        summary = advisor.summary(t2.Question(**request), t2.Result.model_validate_json(json.dumps(moved)))
        for private in ("walk_mps", "0.73123", "age_group", "senior", "wheelchair", '"age"'):
            self.assertNotIn(private, opaque + json.dumps(summary))
        applied = self.post("recalculate", {
            "trip": TRIP, "progress": cursor(moved, spent + 3, delay_s=25), "proposal": card["token"],
        })
        self.assertNotIn("walk_mps", applied["trip"])
        self.check_speed(applied["result"], speed)
        result = applied["result"]
        self.assertEqual([s["service_s"] for s in result["stages"] if s["kind"] == "cafe"], [600])
        self.assertEqual(datetime.fromisoformat(result["schedule"]["arrival_at"]),
                         datetime.fromisoformat(TRIP["start_at"]) + timedelta(seconds=duration(result["stages"]) + 25))

    def test_stale_profile_rejects_candidates_and_live_cursors(self):
        for change in ({"age": 73}, {"walk_mps": 1.4}, {"wheelchair": True}, {"walk_mps": None}):
            old = self.post("plan", TRIP)
            card = self.post("ask", {"trip": TRIP, "question": "我想喝咖啡"})["proposals"][0]
            self.profile(**change)
            self.post("recalculate", {"trip": TRIP, "proposal": card["token"]}, 409)
            self.post("recalculate", {"trip": TRIP, "progress": cursor(old, 2)}, 409)
            self.post("ask", {"trip": TRIP, "progress": cursor(old, 2), "question": "还要多久"}, 409)

    def test_urgent_lookup_with_and_without_live_position(self):
        self.profile(walk_mps=.63, wheelchair=True)
        query = {"question": "最近的卫生间在哪里", "position": {"floor": "3F", "x": -94, "z": 70}}
        point = self.post("ask", query)["priority"]
        self.assertEqual(point["walk_s"], math.ceil(9.75 / t2.SCALE / .63))
        q = {**TRIP, "gate": "B155"}
        plan = self.post("plan", q)
        spent = duration(plan["stages"][:-1]) - 3
        live = {"trip": q, "progress": cursor(plan, spent)}
        response = self.post("ask", {**live, "question": "我受伤了，急需急救"})
        applied = self.post("recalculate", {**live, "proposal": response["proposals"][0]["token"]})
        self.check_speed(applied["result"], .63)
        stages = applied["result"]["stages"]
        self.assertTrue(all(s["kind"] == "lift" for s in stages if s["next_floor"]))
        active = next(i for i, s in enumerate(stages) if s["kind"] == "walk")
        aid = next(i for i, s in enumerate(stages) if s["kind"] == "pharmacy")
        self.assertEqual(response["priority"]["walk_s"], sum(s["walk_s"] for s in stages[active+1:aid+1]))

    def test_duty_free_feasibility_uses_the_passenger_speed(self):
        q = {**TRIP, "gate": "A145", "cutoff_at": "2027-01-01T09:00:00+08:00",
             "shops": [{"id": "general", "minutes": 8}]}
        for speed in (.5, 2.0):
            self.profile(walk_mps=speed)
            plan = self.post("plan", q)
            self.check_speed(plan, speed)
            self.assertEqual([s["service_s"] for s in plan["stages"] if s["kind"] == "shop"],
                             [] if speed == .5 else [480])

    def test_cafe_meal_and_duty_free_across_departure_floors(self):
        stops = [{"kind": "cafe", "minutes": 5}, {"kind": "food", "minutes": 10, "after_security": True}]
        for gate in ("B267", "B50", "B155", "B156", "A145", "A50", "A173"):
            shops = [{"id": "general", "minutes": 5}] if gate.startswith("A") else []
            for origin, chair in (("3F", False), ("B1", True)):
                with self.subTest(gate=gate, origin=origin):
                    q = trip(gate=gate, origin=origin, stops=stops, shops=shops)
                    planner = proposals.Planner("test", chair, False, walk_mps=.83)
                    result = planner.build(q)
                    self.check_speed(result.model_dump(), .83)
                    kinds = [s.kind for s in result.stages]
                    self.assertLess(kinds.index("cafe"), kinds.index("food"))
                    self.assertLess(kinds.index("security"), kinds.index("food"))
                    self.assertEqual(kinds.count("shop"), len(shops))
                    self.assertEqual(kinds.count("security"), 1)
                    self.assertEqual(result.stages[-1].floor, t2.graph()["gate_floors"][gate])
                    self.assertTrue(all(s.kind == "lift" for s in result.stages if chair and s.next_floor))
                    if gate == "A145":
                        self.assertEqual(next(s.floor for s in result.stages if s.kind == "food"), "4F")
                    planner.validate(q, t2.Cursor(stages=result.stages, route_sig=result.route_sig, spent_s=0))
                    replan.Progress(stages=result.stages, spent_s=0)
