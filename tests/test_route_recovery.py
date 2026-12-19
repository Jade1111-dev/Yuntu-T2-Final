"""Live route receipts must repair stale UI state without trusting a browser itinerary."""

import base64
import copy
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main
from backend.navigation import proposals
from tests.test_proposals import BASE, cursor, duration

TRIP = {
    "gate": "B267", "origin": "3F",
    "start_at": "2027-01-01T08:00:00+08:00", "cutoff_at": "2027-01-01T12:00:00+08:00",
}


def browser(value):
    """JS JSON.stringify emits integers for integral doubles, including negative zero."""
    return json.loads(json.dumps(value), parse_float=lambda raw: (
        int(float(raw)) if float(raw).is_integer() else float(raw)
    ))


class RouteRecovery(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", self.root / "pilot.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def post(self, route, body, status=200, *, stale=False):
        response = self.client.post(BASE + route, json=browser(body))
        self.assertEqual(response.status_code, status, response.text[:180])
        self.assertEqual(response.headers.get("X-Route-Stale"), "1" if stale else None)
        self.assertEqual(response.headers.get("Cache-Control"), "no-store")
        return response.json()

    def test_browser_round_trips_drops_queue_changes_and_followups(self):
        route = self.post("plan", TRIP)
        q = {**TRIP, "start_at": "2027-01-01T00:00:00.000Z", "island": "G", "stops": [], "shops": []}
        spent = duration(route["stages"][:3])
        for index in range(7):
            spent += 1
            data = self.post("recalculate", {
                "trip": q, "progress": cursor(route, spent, delay_s=index),
                "drop": [-98.827648513989 + index, 70.00123456789],
            })
            route = data["result"]
        spent = 0
        for stage in route["stages"]:
            spent += stage["walk_s"]
            if stage["kind"] == "security":
                break
            spent += stage["service_s"]
        progress = cursor(route, spent + 7, delay_s=12)
        preview = self.post("ask", {"trip": q, "progress": progress, "question": "安检还要排队8分钟"})
        current = self.post("recalculate", {
            "trip": q, "progress": progress, "proposal": preview["proposals"][0]["token"],
        })
        route = current["result"]
        self.assertEqual(next(s["service_s"] for s in route["stages"] if s["kind"] == "security"), 487)
        cursor_now = cursor(route, spent + 10, position=stage["path_xz"][-1], delay_s=15)
        request = {"trip": q, "progress": cursor_now}
        self.post("ask", {**request, "question": "还需要多久？"})
        recovered = self.post("recover", {**request, "recovery_token": route["recovery_token"]})
        self.assertEqual(recovered["result"], route)
        self.assertEqual((recovered["spent_s"], recovered["delay_s"]), (spent + 10, 15))

    def test_recover_only_authenticated_stages_and_restore_lost_stop_settings(self):
        q = {**TRIP, "stops": [{"kind": "food", "minutes": 12, "after_security": True}]}
        route = self.post("plan", q)
        progress = cursor(route, 0, position=route["stages"][0]["path_xz"][0], delay_s=30)
        stale = {"trip": TRIP, "progress": progress}
        self.post("ask", {**stale, "question": "去哪里？"}, 409, stale=True)
        self.post("recalculate", stale, 409, stale=True)
        # The recovery response can only contain the original signed server route.
        progress["stages"] = copy.deepcopy(progress["stages"])
        progress["stages"][0]["walk_s"] = 0
        progress["stages"][1]["service_s"] = 0
        restored = self.post("recover", {**stale, "recovery_token": route["recovery_token"]})
        self.assertEqual(restored["result"], route)
        self.assertTrue(restored["trip"]["stops"][0]["after_security"])
        good = {"trip": restored["trip"], "progress": cursor(restored["result"], 1)}
        self.post("ask", {**good, "question": "现在去哪？"})
        start = route["stages"][0]["path_xz"][0]
        self.post("recalculate", {**good, "drop": [start[0] + 1, start[1] - 1]})

    def test_receipt_is_bound_to_session_map_profile_device_and_position(self):
        route = self.post("plan", TRIP)
        token = route["recovery_token"]
        self.assertNotIn(b'"gate":"B267"', base64.urlsafe_b64decode(token))
        request = {"trip": TRIP, "progress": cursor(route, 1), "recovery_token": token}
        invalid = (
            {"recovery_token": token[:-4] + "ABCD"},
            {"recovery_token": "非令牌"},
            {"trip": {**TRIP, "gate": "B268"}},
            {"trip": {**TRIP, "origin": "B1"}},
            {"trip": {**TRIP, "start_at": "2027-01-01T08:01:00+08:00"}},
            {"progress": cursor(route, 1, position=[100, -90])},
            {"progress": cursor(route, route["schedule"]["elapsed_s"] + 1)},
            {"progress": {**request["progress"], "route_sig": "0" * 64}},
        )
        for mutation in invalid:
            self.post("recover", {**request, **mutation}, 409, stale=True)
        with patch.object(proposals, "version", return_value="changed-map"):
            self.post("recover", request, 409, stale=True)
        with patch.object(main.equipment, "held_kind", return_value="wheelchair"):
            self.post("recover", request, 409, stale=True)
        self.client.post("/api/account/travel-profile", json={"walk_mps": .61}).raise_for_status()
        self.post("recover", request, 409, stale=True)
        self.client.post("/api/auth/guest").raise_for_status()
        self.post("recover", request, 409, stale=True)
        self.client.cookies.clear()
        self.post("recover", request, 401)

    def test_worker_restart_keeps_session_but_invalid_candidate_is_distinct(self):
        route = self.post("plan", TRIP)
        query = {"trip": TRIP, "progress": cursor(route, 10)}
        card = self.post("ask", {**query, "question": "想喝咖啡"})["proposals"][0]
        with patch.object(proposals, "_KEY", os.urandom(32)), TestClient(main.create_app()) as worker:
            worker.cookies.update(self.client.cookies)
            self.client = worker
            self.post("ask", {**query, "question": "还剩多久？"})
            self.post("recover", {**query, "recovery_token": route["recovery_token"]})
            self.post("recalculate", {**query, "proposal": card["token"] + "x"}, 409)
            self.post("recalculate", {**query, "proposal": card["token"]})
        if os.name == "posix":
            key = self.root / "pilot.sqlite.keys" / "live-routes"
            self.assertFalse(key.stat().st_mode & 0o077)
