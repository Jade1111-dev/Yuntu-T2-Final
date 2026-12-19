"""LAN guest sessions use an isolated cookie, a launch secret and a direct peer."""

import os
import secrets
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import accounts, equipment, main
from backend.navigation import t2

GUEST = "/api/auth/guest"
LOGOUT = "/api/auth/logout"
ACCOUNT = "/api/account"
PROFILE = ACCOUNT + "/travel-profile"
PEER = "192.168.20.22"


class LanAccountsTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.secret = secrets.token_urlsafe(24)
        self.enterContext(patch.object(main, "DB", root / "lan.sqlite"))
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "RBCC_OFFLINE": "1",
                    "RBCC_CAMPUS_CODE": self.secret,
                },
                clear=True,
            )
        )
        self.router = accounts.routes(main.connect, lan=True)
        self.app = FastAPI()
        self.app.include_router(self.router)
        self.app.include_router(t2.routes(main.connect, lan=True))
        self.app.include_router(equipment.routes(main.connect))

        @self.app.middleware("http")
        async def mark_lan(request, call_next):
            request.state.lan = True
            return await call_next(request)

        self.client = self.peer()

    def peer(self, host=PEER, *, secure=False):
        return self.enterContext(
            TestClient(
                self.app,
                client=(host, 52001),
                base_url=("https" if secure else "http") + "://192.168.20.2:8770",
            )
        )

    def test_only_guest_operations_are_registered(self):
        self.assertEqual(
            {(method, route.path) for route in self.router.routes for method in route.methods},
            {
                ("GET", ACCOUNT),
                ("GET", PROFILE),
                ("POST", PROFILE),
                ("POST", GUEST),
                ("POST", LOGOUT),
            },
        )
        for path in (
            "/api/auth/login",
            "/api/auth/register",
            ACCOUNT + "/preferences",
            ACCOUNT + "/staff",
        ):
            self.assertEqual(self.client.post(path, json={}).status_code, 404)
        self.assertIsNone(self.client.get(ACCOUNT).json())
        self.assertEqual(self.client.post(PROFILE, json={"age": 70}).status_code, 401)

    def test_lan_cookies_never_read_rotate_or_clear_a_local_or_campus_session(self):
        # Even with the same test database, cookie namespaces must remain distinct.
        local = self.enterContext(TestClient(main.app))
        local.post(GUEST).raise_for_status()
        standard = local.cookies[accounts.COOKIE]
        unrelated = {
            accounts.COOKIE: standard,
            accounts.LEGACY_COOKIE: standard,
            "__Host-yuntu_access": "untouched",
        }
        for name, value in unrelated.items():
            self.client.cookies.set(name, value)
        self.assertIsNone(self.client.get(ACCOUNT).json())
        response = self.client.post(GUEST)
        self.assertTrue(response.json()["guest"])
        self.assertEqual(len(response.headers.get_list("set-cookie")), 1)
        cookie = response.headers["set-cookie"]
        for value in ("yuntu_lan_session=", "HttpOnly", "SameSite=strict", "Path=/"):
            self.assertIn(value, cookie)
        self.assertNotIn("Secure", cookie)
        self.assertNotIn(self.secret, response.text + cookie)
        token = self.client.cookies[accounts.LAN_COOKIE]
        self.assertNotEqual(token, standard)
        anonymous = self.enterContext(TestClient(main.app))
        anonymous.cookies.set(accounts.LAN_COOKIE, token)
        self.assertIsNone(anonymous.get(ACCOUNT).json())
        self.client.post(LOGOUT).raise_for_status()
        self.assertNotIn(accounts.LAN_COOKIE, self.client.cookies)
        for name, value in unrelated.items():
            self.assertEqual(self.client.cookies[name], value)
        self.assertTrue(local.get(ACCOUNT).json()["guest"])

    def test_token_is_bound_to_direct_ip_and_launch_secret(self):
        self.client.post(GUEST).raise_for_status()
        token = self.client.cookies[accounts.LAN_COOKIE]
        other = self.peer("192.168.20.23")
        other.cookies.set(accounts.LAN_COOKIE, token)
        other.headers.update({"X-Forwarded-For": PEER, "X-Real-IP": PEER})
        self.assertIsNone(other.get(ACCOUNT).json())
        self.assertEqual(other.get(PROFILE).status_code, 401)
        other.post(LOGOUT).raise_for_status()
        self.assertTrue(self.client.get(ACCOUNT).json()["guest"])
        with closing(main.connect()) as db:
            for value in (self.secret, PEER, token):
                self.assertNotIn(value, "\n".join(db.iterdump()))
        with patch.dict(os.environ, RBCC_CAMPUS_CODE=secrets.token_urlsafe(24)):
            self.assertIsNone(self.client.get(ACCOUNT).json())
            self.assertEqual(self.client.get(PROFILE).status_code, 401)

    def test_no_key_or_missing_lan_middleware_fails_closed(self):
        unmarked = FastAPI()
        unmarked.include_router(self.router)
        web = self.enterContext(TestClient(unmarked))
        self.assertEqual(web.post(GUEST).status_code, 403)
        self.assertEqual(self.peer(secure=True).post(GUEST).status_code, 403)
        with patch.dict(os.environ, RBCC_CAMPUS_CODE=""):
            self.assertEqual(self.client.post(GUEST).status_code, 503)
        self.assertNotIn(accounts.LAN_COOKIE, self.client.cookies)

    def test_guest_creation_rate_is_per_direct_source_across_cookie_rotation(self):
        for i in range(10):
            self.client.cookies.clear()
            self.client.headers["X-Forwarded-For"] = f"192.168.20.{i}"
            self.client.post(GUEST).raise_for_status()
        self.assertEqual(self.client.post(GUEST).status_code, 429)
        self.assertTrue(self.client.get(ACCOUNT).json()["guest"])
        self.peer("192.168.20.23").post(GUEST).raise_for_status()

    def test_demo_profile_and_signed_route_expire_with_guest(self):
        self.client.post(GUEST).raise_for_status()
        reply = self.client.post(PROFILE, json={"age": 77, "wheelchair": True})
        self.assertEqual(reply.json(), {"configured": True})
        self.assertEqual(self.client.get(PROFILE).json(), reply.json())
        trip = {
            "origin": "B1",
            "gate": "B268",
            "start_at": "2027-01-02T08:00:00+08:00",
            "cutoff_at": "2027-01-02T12:00:00+08:00",
        }
        route = self.client.post("/api/v2/t2/plan", json=trip).json()
        self.assertTrue(route["step_free"])
        receipt = {
            "trip": trip,
            "recovery_token": route["recovery_token"],
            "progress": {"stages": route["stages"], "route_sig": route["route_sig"], "spent_s": 2},
        }
        path = "/api/v2/t2/recover"
        self.client.post(path, json=receipt).raise_for_status()
        station = next(s["id"] for s in t2.graph()["equipment"] if s["initial"] > 0)
        self.client.post(
            "/api/v2/t2/equipment/pickup", json={"station_id": station}
        ).raise_for_status()
        token = self.client.cookies[accounts.LAN_COOKIE]
        self.client.post(LOGOUT).raise_for_status()
        with closing(main.connect()) as db:
            self.assertIsNone(db.execute("SELECT 1 FROM guest_support").fetchone())
            self.assertIsNone(db.execute("SELECT 1 FROM web_sessions").fetchone())
            self.assertIsNone(
                db.execute("SELECT 1 FROM equipment_units WHERE owner IS NOT NULL").fetchone()
            )
        replay = self.peer()
        replay.cookies.set(accounts.LAN_COOKIE, token)
        self.assertEqual(replay.post(path, json=receipt).status_code, 401)
        self.client.post(GUEST).raise_for_status()
        self.assertEqual(self.client.get(PROFILE).json(), {"configured": False})
        self.assertEqual(self.client.post(path, json=receipt).status_code, 409)
