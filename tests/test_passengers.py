"""Passenger session separation and support data privacy."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import accounts, main


class PassengerTest(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(main, "DB", Path(root) / "trip.sqlite"))
        self.enterContext(
            patch.dict(os.environ, RBCC_STAFF_KEY="demo-test-review-key", RBCC_OFFLINE="1")
        )
        self.client = self.enterContext(TestClient(main.app))
        self.credentials = {"user_id": "demo-user", "password": "example pass 123"}
        self.support = {
            "wheelchair": True,
            "disability": None,
            "pregnant": False,
            "age_group": "senior",
        }

    def register(self):
        result = self.client.post(
            "/api/auth/register",
            json={
                **self.credentials,
                "support": self.support,
                "preferences": {"prefer": "walk", "gender": "other", "frequency": "first"},
            },
        )
        self.assertEqual(result.status_code, 200)
        self.assertNotIn("support", result.json())
        self.assertIn("HttpOnly", result.headers["set-cookie"])
        return result.json()

    def test_existing_session_survives_rename_until_logout(self):
        registered = self.register()
        token = self.client.cookies["yuntu_session"]
        self.client.cookies.clear()
        self.client.cookies.set(accounts.LEGACY_COOKIE, token, domain="testserver.local")
        self.assertEqual(self.client.get("/api/account").json(), registered)
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertNotIn(accounts.LEGACY_COOKIE, self.client.cookies)
        self.assertIsNone(self.client.get("/api/account").json())
        self.client.post("/api/auth/login", json=self.credentials).raise_for_status()
        self.assertIn("yuntu_session", self.client.cookies)
        self.assertNotIn(accounts.LEGACY_COOKIE, self.client.cookies)

    def test_login_support_and_owner_isolation(self):
        user = self.register()
        self.assertEqual(user["prefer"], "walk")
        for data in (user, self.client.get("/api/account").json()):
            for private in ("pregnant", "disability", "age_group", "wheelchair", "_access"):
                self.assertNotIn(private, json.dumps(data))
        with main.connect() as db:
            profile = db.execute("SELECT verifier,support FROM passengers").fetchone()
            self.assertNotIn(b"example pass", profile[0])
            self.assertNotIn(b"senior", profile[1])
        self.assertEqual(
            self.client.post("/api/account/staff", json={"key": "wrong"}).status_code, 403
        )
        staff = self.client.post("/api/account/staff", json={"key": "demo-test-review-key"})
        self.assertEqual(staff.json(), self.support)
        self.assertEqual(staff.headers["cache-control"], "no-store")
        self.assertEqual(self.client.get("/api/account").json()["frequency"], "first")
        self.client.post("/api/auth/logout")
        self.assertIsNone(self.client.get("/api/account").json())
        self.client.post("/api/auth/guest")
        self.assertEqual(
            self.client.post(
                "/api/account/staff", json={"key": "demo-test-review-key"}
            ).status_code,
            403,
        )
        denied = self.client.post(
            "/api/auth/login", json={**self.credentials, "password": "fake test password"}
        )
        self.assertEqual(denied.status_code, 401)
        user = self.client.post("/api/auth/login", json=self.credentials).json()
        self.assertEqual(user["user_id"], self.credentials["user_id"])

    def test_invalid_registration_does_not_echo_details(self):
        res = self.client.post(
            "/api/auth/register",
            json={**self.credentials, "support": {"disability": "sensitive sample input"}},
        )
        self.assertEqual(res.status_code, 422)
        self.assertNotIn("sensitive", res.text)
        self.assertNotIn("example pass", res.text)
