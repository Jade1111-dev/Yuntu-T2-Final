"""Session-scoped and account-scoped travel preferences expose metadata only."""

import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from backend import accounts, main

PROFILE = "/api/account/travel-profile"
STAFF_KEY = "synthetic-profile-review"
CREDENTIALS = {"user_id": "profile-test", "password": "synthetic-test-password"}


class TravelProfileTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "profiles.sqlite"))
        self.enterContext(patch.dict(os.environ, RBCC_STAFF_KEY=STAFF_KEY, RBCC_OFFLINE="1"))
        self.client = self.enterContext(TestClient(main.app))

    def status(self, configured):
        response = self.client.get(PROFILE)
        self.assertEqual(response.json(), {"configured": configured})
        self.assertEqual(response.headers["cache-control"], "no-store")

    def update(self, *, configured=True, **fields):
        response = self.client.post(PROFILE, json=fields)
        self.assertEqual(response.json(), {"configured": configured})
        self.assertEqual(response.headers["cache-control"], "no-store")

    def support(self):
        with closing(main.connect()) as db:
            return accounts.support_for(db, accounts.current(db, self.client))

    def guest_count(self):
        with closing(main.connect()) as db:
            return db.execute("SELECT COUNT(*) FROM guest_support").fetchone()[0]

    def test_requires_session_and_rejects_invalid_fields_without_echo(self):
        self.assertEqual(self.client.get(PROFILE).status_code, 401)
        self.assertEqual(self.client.post(PROFILE, json={"age": 45}).status_code, 401)
        self.client.post("/api/auth/guest").raise_for_status()
        self.status(False)
        for field, values in {
            "age": [0, 121, 50.2, False, "31"],
            "walk_mps": [0.49, 2.01, True, "1.5"],
            "wheelchair": [1, "private-sample"],
            "age_group": ["young"],
            "pregnant": [False],
            "disability": [True],
            "user_id": ["private-sample"],
        }.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    error = self.client.post(PROFILE, json={field: value})
                    self.assertEqual(error.status_code, 422)
                    self.assertNotIn("private-sample", error.text)
        self.assertEqual(self.guest_count(), 0)

    def test_guest_partial_updates_encrypted_age_bands_and_clear(self):
        guest = self.client.post("/api/auth/guest").json()
        self.update(wheelchair=False)
        self.status(True)
        self.update(walk_mps=0.5)
        self.assertEqual(self.support().walk_mps, 0.5)
        self.update(walk_mps=2)
        for ages, band in [
            ((1, 15), "under16"),
            ((16, 24), "young"),
            ((25, 59), "adult"),
            ((60, 120), "senior"),
        ]:
            for age in ages:
                self.update(age=age)
                profile = self.support()
                self.assertEqual((profile.age, profile.age_group), (age, band))
                self.assertEqual(profile.walk_mps, 2)
                self.assertIs(profile.wheelchair, False)
        self.assertEqual(self.client.get("/api/account").json(), guest)
        with closing(main.connect()) as db:
            token, encrypted = db.execute("SELECT token, support FROM guest_support").fetchone()
            self.assertNotEqual(token, self.client.cookies[accounts.COOKIE])
            self.assertNotIn(b"walk_mps", encrypted)
            self.assertNotIn(b"senior", encrypted)
        self.update(age=None, walk_mps=None)
        self.assertEqual(self.support().model_dump(exclude_none=True), {"wheelchair": False})
        self.update(wheelchair=None, configured=False)
        self.status(False)
        self.assertEqual(self.guest_count(), 0)

    def test_guest_sessions_are_isolated_and_revoked_on_switch_logout_and_expiry(self):
        other = self.enterContext(TestClient(main.app))
        other.post("/api/auth/guest").raise_for_status()
        other.post(PROFILE, json={"age": 55}).raise_for_status()
        for operation in ("guest", "register", "login", "logout"):
            self.client.post("/api/auth/guest").raise_for_status()
            self.status(False)
            self.update(age=24)
            self.assertEqual(self.guest_count(), 2)
            self.client.post(f"/api/auth/{operation}", json=CREDENTIALS).raise_for_status()
            self.assertEqual(self.guest_count(), 1)
            if operation != "logout":
                self.status(False)
        with closing(main.connect()) as db, db:
            owner = accounts.current(db, other)
            self.assertEqual(accounts.support_for(db, owner).age, 55)
            db.execute("UPDATE web_sessions SET expires=0 WHERE owner=?", (owner,))
            self.assertIsNone(accounts.support_for(db, owner))
        self.assertEqual(other.get(PROFILE).status_code, 401)
        self.assertEqual(self.guest_count(), 0)

    def test_legacy_profile_survives_login_and_staff_view_stays_compatible(self):
        account = self.client.post("/api/auth/register", json=CREDENTIALS).json()
        self.status(False)
        old = {"age_group": "adult", "pregnant": False, "disability": True, "wheelchair": None}
        with closing(main.connect()) as db, db:
            cipher = Fernet(accounts.key_file(db, "profiles"))
            db.execute(
                "UPDATE passengers SET support=?", (cipher.encrypt(json.dumps(old).encode()),)
            )
        self.status(True)
        self.assertIsNone(self.support().walk_mps)
        self.assertEqual(self.support().indoor_pace(), 68 / 60)
        self.update(walk_mps=1.25, wheelchair=True)
        self.assertEqual(self.support().age_group, "adult")
        self.update(age=71)
        self.client.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.client.post("/api/auth/login", json=CREDENTIALS).json(), account)
        self.status(True)
        self.assertEqual(self.support().walk_mps, 1.25)
        self.assertEqual(self.support().age, 71)
        with closing(main.connect()) as db:
            encrypted = db.execute("SELECT support FROM passengers").fetchone()[0]
            self.assertNotIn(b"walk_mps", encrypted)
        staff = self.client.post("/api/account/staff", json={"key": STAFF_KEY})
        self.assertEqual(staff.json(), old | {"age_group": "senior", "wheelchair": True})
        self.update(age=None, walk_mps=None, wheelchair=None, configured=False)
        self.status(False)
        self.assertIsNone(self.support().indoor_pace())
        self.assertEqual(
            self.support().model_dump(exclude_none=True), {"pregnant": False, "disability": True}
        )

    def test_distinct_account_sessions_can_patch_different_fields(self):
        self.client.post("/api/auth/register", json=CREDENTIALS).raise_for_status()
        other = self.enterContext(TestClient(main.app))
        other.post("/api/auth/login", json=CREDENTIALS).raise_for_status()
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(self.client.post, PROFILE, json={"age": 56})
            b = pool.submit(other.post, PROFILE, json={"walk_mps": 1.35})
            a.result().raise_for_status()
            b.result().raise_for_status()
        profile = self.support()
        self.assertEqual((profile.age, profile.walk_mps), (56, 1.35))

    def test_corrupt_ciphertext_is_not_disclosed_or_overwritten(self):
        self.client.post("/api/auth/guest").raise_for_status()
        self.update(age=28)
        with closing(main.connect()) as db, db:
            db.execute("UPDATE guest_support SET support=?", (b"private-sample",))
        for response in (self.client.get(PROFILE), self.client.post(PROFILE, json={"age": 32})):
            self.assertEqual(response.status_code, 503)
            self.assertNotIn("private-sample", response.text)
        with closing(main.connect()) as db:
            self.assertEqual(
                db.execute("SELECT support FROM guest_support").fetchone()[0], b"private-sample"
            )
