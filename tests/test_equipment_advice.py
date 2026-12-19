"""The map, offline equipment answers and trip routing share live session inventory."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main

BASE = "/api/v2/t2/"
CHAIR = "wheelchair-B1--66-74"
CART = "trolley-B1--15-3"
HERE = {"floor": "B1", "x": -66, "z": 74}
AIRSIDE = {"floor": "2F", "x": 23, "z": 18}
TRIP = {
    "gate": "B251", "origin": "B1", "stairs": True,
    "start_at": "2026-12-18T10:00:00+08:00", "cutoff_at": "2026-12-18T12:30:00+08:00",
}


class EquipmentAdviceTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "advice.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.provider = self.enterContext(patch("backend.navigation.t2.httpx.post"))
        self.client = self.guest()

    def tearDown(self):
        self.provider.assert_not_called()

    def guest(self):
        client = self.enterContext(TestClient(main.app))
        client.post("/api/auth/guest").raise_for_status()
        return client

    def post(self, action, code=200, client=None, **payload):
        response = (client or self.client).post(BASE + action, json=payload)
        self.assertEqual(response.status_code, code, response.text[:250])
        self.assertIn("no-store", response.headers["cache-control"])
        return response.json()

    def ask(self, text, *, share=False, **options):
        return self.post("ask", trip=TRIP, question=text, share_with_model=share, **options)["answer"]

    def test_authentication_and_malformed_position(self):
        for position in [HERE | {"floor": "5F"}, HERE | {"x": 500}, HERE | {"z": "74"}]:
            with self.subTest(position=position):
                self.post("equipment/nearest", 422, position=position, kind="wheelchair")
                self.post("ask", 422, trip=TRIP, position=position, question="轮椅", share_with_model=False)
        self.post("equipment/nearest", 422, position=HERE, kind="unknown")
        self.client.cookies.clear()
        self.post("equipment/nearest", 401, position=HERE, kind="wheelchair")
        self.post("ask", 401, trip=TRIP, position=HERE, question="取行李车", share_with_model=False)

    def test_local_questions_agree_with_the_map_even_with_a_provider_configured(self):
        cart = {"floor": "B1", "x": -15, "z": 3}
        for point, kind, station, text in [
            (HERE, "wheelchair", CHAIR, "请问附近哪里可以借轮椅？"),
            (cart, "trolley", CART, "Where can I get a luggage cart?"),
        ]:
            result = self.post("equipment/nearest", position=point, kind=kind)
            self.assertEqual(result["station_id"], station)
            self.assertEqual((result["distance_m"], result["available"]), (0, 3))
            self.assertFalse(result["returning"])
            self.assertEqual(self.ask(text, position=point), result["answer"])
            with patch.dict(os.environ, {"RBCC_OFFLINE": "0", "DEEPSEEK_API_KEY": "test-only"}):
                self.assertEqual(self.ask(text, position=point), result["answer"])
                self.assertEqual(self.ask(text, share=True, position=point), result["answer"])
        self.assertIn("分别", self.ask("哪里有行李车和轮椅？", position=HERE))
        self.assertIn("没有待归还", self.ask("哪里可以还车？", position=HERE))
        blocked = self.post("equipment/nearest", position=AIRSIDE, kind="trolley")
        self.assertNotIn("station_id", blocked)
        self.assertIn("安检前", blocked["answer"])

    def test_empty_station_redirects_pickup_but_still_accepts_returns(self):
        for remaining in (2, 1, 0):
            borrower = self.guest()
            held = self.post("equipment/pickup", client=borrower, station_id=CHAIR)["held"]
            suggestion = self.post("equipment/nearest", position=HERE, kind="wheelchair")
            if remaining:
                self.assertEqual((suggestion["station_id"], suggestion["available"]), (CHAIR, remaining))
        self.assertNotEqual(suggestion["station_id"], CHAIR)
        self.assertGreater(suggestion["available"], 0)
        self.assertIn("直梯", suggestion["via"])
        self.assertEqual(self.ask("我想借轮椅", position=HERE), suggestion["answer"])
        back = self.post("equipment/nearest", client=borrower, position=HERE, kind="wheelchair")
        self.assertTrue(back["returning"])
        self.assertEqual((back["station_id"], back["available"]), (CHAIR, 0))
        self.assertEqual(self.ask("归还轮椅", client=borrower, position=HERE), back["answer"])
        self.post("equipment/return", client=borrower, station_id=CHAIR, loan_id=held["loan_id"])
        again = self.post("equipment/nearest", position=HERE, kind="wheelchair")
        self.assertEqual((again["station_id"], again["available"]), (CHAIR, 1))

    def test_return_uses_last_position_unless_a_new_position_is_given(self):
        first = self.post("plan", **TRIP)["stages"][0]
        x, z = first["path_xz"][0]
        at_entry = self.post(
            "equipment/nearest", position={"floor": first["floor"], "x": x, "z": z}, kind="wheelchair",
        )
        self.assertEqual(self.ask("哪里有轮椅？"), at_entry["answer"])
        held = self.post("equipment/pickup", station_id=CHAIR)["held"]
        self.post("equipment/move", loan_id=held["loan_id"], **AIRSIDE)
        reply = self.ask("我在哪里还车？")
        self.assertIn("2F", reply)
        self.assertIn("可归还", reply)
        self.assertNotIn(held["loan_id"], reply)
        self.assertIn("B1", self.ask("我在哪里还车？", position=HERE))
        self.assertIn("先归还", self.ask("帮我找个行李车", position=HERE))

    def test_control_bay_accepts_a_cart_and_immediately_becomes_a_pickup_option(self):
        stock = self.client.get(BASE + "equipment").json()["stations"]
        self.assertEqual(sum(s["available"] for s in stock if s["kind"] == "trolley"), 48)
        self.assertEqual(sum(s["available"] for s in stock if s["kind"] == "wheelchair"), 42)
        held = self.post("equipment/pickup", station_id=CART)["held"]
        for side, z in ((-1, -32), (1, -12)):
            for lane in (22, 57, 92, 124):
                position = {"floor": "3F", "x": side * lane, "z": z}
                result = self.post("equipment/nearest", position=position, kind="trolley")
                self.assertTrue(result["returning"])
                self.assertEqual(result["available"], 0)
                self.assertLessEqual(result["distance_m"], 40)
        dock = result["station_id"]
        self.post("equipment/return", station_id=dock, loan_id=held["loan_id"])
        next_pickup = self.post("equipment/nearest", position=position, kind="trolley")
        self.assertEqual((next_pickup["station_id"], next_pickup["available"]), (dock, 1))

    def test_only_the_borrower_uses_lifts_until_return(self):
        def transfers(client):
            route = self.post("plan", client=client, **TRIP)
            kinds = {s["kind"] for s in route["stages"] if s["next_floor"]}
            return route["step_free"], kinds

        other = self.guest()
        baseline = (False, {"stairs"})
        self.assertEqual(transfers(self.client), baseline)
        for station in (CHAIR, CART):
            with self.subTest(station=station):
                held = self.post("equipment/pickup", station_id=station)["held"]
                self.assertEqual(transfers(self.client), (True, {"lift"}))
                route = self.post("plan", **TRIP)
                self.assertEqual(
                    any("无障碍通道" in s["name"] for s in route["stages"]),
                    station == CHAIR,
                )
                self.assertEqual(transfers(other), baseline)
                self.post("equipment/return", station_id=station, loan_id=held["loan_id"])
                self.assertEqual(transfers(self.client), baseline)
