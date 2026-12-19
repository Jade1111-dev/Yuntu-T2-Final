"""Session isolation, persistence and concurrent use of the shared T2 equipment pool."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import equipment, main
from backend.navigation.t2 import graph

API = "/api/v2/t2/equipment"
CHAIR = "wheelchair-B2--62-77"
OTHER = "wheelchair-2F-23-18"
CART = "trolley-3F--78.5-118"
POSITION = {"floor": "3F", "x": 22.25, "z": -32}


def available(state, station):
    return next(s["available"] for s in state["stations"] if s["id"] == station)


class EquipmentTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "stock.sqlite"))
        self.client = self.guest()

    def guest(self):
        client = self.enterContext(TestClient(main.app))
        client.post("/api/auth/guest").raise_for_status()
        return client

    def stock(self, client=None):
        res = (client or self.client).get(API).raise_for_status()
        self.assertEqual(res.headers["cache-control"], "no-store")
        return res.json()

    def post(self, action, code=200, client=None, **fields):
        res = (client or self.client).post(f"{API}/{action}", json=fields)
        self.assertEqual(res.status_code, code, res.text[:150])
        if code != 200:
            self.assertRegex(res.json()["detail"], r"[\u4e00-\u9fff]")
        return res.json()

    def test_authentication_and_no_personal_fields(self):
        self.client.cookies.clear()
        self.assertEqual(self.client.get(API).status_code, 401)
        self.post("pickup", 401, station_id=CHAIR)
        self.post("move", 401, loan_id="expired", **POSITION)
        self.post("return", 401, loan_id="expired", station_id=CHAIR)
        self.client.post("/api/auth/guest").raise_for_status()
        self.post("pickup", 422, station_id=CHAIR, owner="someone")
        self.post("pickup", 422, station_id="unknown")
        self.assertIsNone(self.stock()["held"])

    def test_move_refresh_return_to_another_station_and_hide_the_borrower(self):
        initial = self.stock()
        self.assertEqual(initial, {
            "stations": [s | {"available": s["initial"]} for s in graph()["equipment"]], "held": None,
        })
        state = self.post("pickup", station_id=CHAIR)
        unit = state["held"]
        self.assertEqual(set(unit), {"id", "loan_id", "station_id", "kind", "floor", "x", "z"})
        self.assertEqual((unit["station_id"], unit["floor"], unit["kind"]), (CHAIR, "B2", "wheelchair"))
        self.assertEqual(available(state, CHAIR), 2)
        self.post("pickup", 409, station_id=CART)
        self.post("return", 422, station_id=CART, loan_id=unit["loan_id"])
        self.assertEqual(self.post("move", loan_id=unit["loan_id"], **POSITION), {"ok": True})
        self.assertEqual(self.stock()["held"], unit | POSITION)

        other = self.guest()
        self.assertEqual(self.stock(other), state | {"held": None})
        self.post("move", 409, client=other, loan_id=unit["loan_id"], **POSITION)
        self.post("return", 409, client=other, station_id=OTHER, loan_id=unit["loan_id"])
        self.assertEqual(self.stock()["held"], unit | POSITION)
        final = self.post("return", station_id=OTHER, loan_id=unit["loan_id"])
        self.assertIsNone(final["held"])
        self.assertEqual((available(final, CHAIR), available(final, OTHER)), (2, 4))
        self.assertEqual(self.stock(other), final)

    def test_reused_unit_rejects_old_loan(self):
        first = self.post("pickup", station_id=CART)["held"]
        self.post("return", station_id=CART, loan_id=first["loan_id"])
        second = self.post("pickup", station_id=CART)["held"]
        self.assertEqual(first["id"], second["id"])
        self.assertNotEqual(first["loan_id"], second["loan_id"])
        self.post("move", 409, loan_id=first["loan_id"], **POSITION)
        self.post("return", 409, station_id=CART, loan_id=first["loan_id"])
        self.assertEqual(self.stock()["held"], second)

    def test_polygon_boundary_and_security(self):
        cart = self.post("pickup", station_id=CART)["held"]
        self.post("move", loan_id=cart["loan_id"], floor="B2", x=135.005, z=0)
        self.post("move", loan_id=cart["loan_id"], **POSITION)
        secure = [
            {"floor": "2F", "x": 23, "z": 18}, {"floor": "4F", "x": 23, "z": 18},
            POSITION | {"z": -32.01},
            {"floor": "1F", "x": -18, "z": -40}, {"floor": "1F", "x": 19, "z": -40},
            {"floor": "4F", "x": 146, "z": -100},
            {"floor": "3F", "x": 166, "z": 25},
        ]
        for point in secure + [
            POSITION | {"floor": "5F"}, POSITION | {"x": "0"}, POSITION | {"x": True},
            POSITION | {"z": 5000}, {"floor": "B2", "x": 134, "z": -44},
        ]:
            with self.subTest(point=point):
                self.post("move", 422, loan_id=cart["loan_id"], **point)
        self.assertEqual(self.stock()["held"], cart | POSITION)
        self.post("return", station_id=CART, loan_id=cart["loan_id"])
        chair = self.post("pickup", station_id=CHAIR)["held"]
        for point in secure:
            self.post("move", loan_id=chair["loan_id"], **point)
        for floor, x, z in [("2F", 33, 0), ("2F", -33, 0), ("2F", 0, 45),
                            ("4F", 0, 0), ("4F", 800, 200)]:
            self.post("move", 422, loan_id=chair["loan_id"], floor=floor, x=x, z=z)

    def test_new_airside_banks_preserve_legacy_loans_and_returns(self):
        self.enterContext(patch.object(main, "DB", main.DB.with_name("legacy.sqlite")))
        stations = graph()["equipment"]
        with patch.dict(graph(), equipment=stations[:-2]):
            self.client.post("/api/auth/guest").raise_for_status()
            chair = self.post("pickup", station_id=CHAIR)["held"]
            self.post("return", station_id=OTHER, loan_id=chair["loan_id"])
            cart = self.post("pickup", station_id=CART)["held"]
        current = self.stock()
        self.assertEqual(current["held"], cart)
        self.assertEqual((available(current, CHAIR), available(current, OTHER)), (2, 4))
        for site in stations[-2:]:
            self.assertEqual((site["floor"], site["kind"]), ("3F", "wheelchair"))
            self.assertEqual(available(current, site["id"]), 3)
        self.assertEqual(current, self.stock())

    def test_last_session_logout_and_switch_release_at_pickup_station(self):
        credentials = {"user_id": "test-traveller", "password": "test-credential"}
        self.client.post("/api/auth/register", json=credentials).raise_for_status()
        other = self.guest()
        other.post("/api/auth/login", json=credentials).raise_for_status()
        chair = self.post("pickup", station_id=CHAIR)["held"]
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.stock(other)["held"], chair)
        other.post("/api/auth/guest").raise_for_status()
        self.assertIsNone(self.stock(other)["held"])
        self.assertEqual(available(self.stock(other), CHAIR), 3)
        other.post("/api/auth/login", json=credentials).raise_for_status()
        self.assertIsNone(self.stock(other)["held"])
        self.post("pickup", client=other, station_id=CART)
        other.post("/api/auth/logout").raise_for_status()
        self.assertEqual(available(self.stock(self.guest()), CART), 3)

    def test_expiry_releases_location_and_routing_preference(self):
        unit = self.post("pickup", station_id=CHAIR)["held"]
        self.post("move", loan_id=unit["loan_id"], **POSITION)
        with closing(main.connect()) as db, db:
            owner, = db.execute("SELECT owner FROM web_sessions").fetchone()
            self.assertEqual(equipment.held_kind(db, owner), "wheelchair")
            db.execute("UPDATE web_sessions SET expires=0")
            self.assertIsNone(equipment.held_kind(db, owner))
            self.assertEqual(available(equipment.snapshot(db, owner), CHAIR), 3)
            self.assertEqual(db.execute(
                "SELECT owner,loan_id,floor,x,z FROM equipment_units WHERE id=?", (unit["id"],)
            ).fetchone(), (None,) * 5)
        self.assertEqual(self.client.get(API).status_code, 401)

    def test_concurrent_claims_never_overdraw_stock_or_duplicate_a_loan(self):
        clients = [self.client] + [self.guest() for _ in range(3)]

        def claim(client):
            return client.post(API + "/pickup", json={"station_id": CHAIR})

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(claim, clients))
            self.assertCountEqual([r.status_code for r in results], [200, 200, 200, 409])
            self.assertEqual(len({r.json()["held"]["id"] for r in results if r.is_success}), 3)
            self.assertEqual(available(self.stock(), CHAIR), 0)
            client = self.guest()
            claims = [pool.submit(client.post, API + "/pickup", json={"station_id": s})
                      for s in (CART, OTHER)]
            self.assertCountEqual([c.result().status_code for c in claims], [200, 409])
