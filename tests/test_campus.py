"""Check the campus boundary with direct HTTPS peers and fake credentials."""

import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import accounts, campus, main


class CampusBoundary(unittest.TestCase):
    origin = "https://pilot.example.test:8443"

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.code = secrets.token_urlsafe(24)
        self.key = "sk-test-" + secrets.token_urlsafe(24)
        self.enterContext(patch.object(main, "DB", root / "test.sqlite"))
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "RBCC_CAMPUS": "1",
                    "RBCC_CAMPUS_ORIGIN": self.origin,
                    "RBCC_CAMPUS_NETWORKS": "10.42.1.0/24",
                    "RBCC_CAMPUS_CODE": self.code,
                    "OPENAI_API_KEY": self.key,
                },
                clear=True,
            )
        )
        self.app = main.create_app()
        self.web = self.client()

    def client(self, ip="10.42.1.15", url=None):
        return self.enterContext(
            TestClient(
                self.app,
                base_url=url or self.origin,
                headers={"origin": self.origin},
                client=(ip, 53053),
                follow_redirects=False,
            )
        )

    def login(self):
        response = self.web.post(campus.LOGIN, data={"code": self.code})
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "/")
        for value in (
            "__Host-yuntu_access=",
            "HttpOnly",
            "Secure",
            "SameSite=strict",
            "Path=/",
        ):
            self.assertIn(value, response.headers["set-cookie"])

    def test_entry_cookie_private_endpoints_and_logout(self):
        for url in ("/", "/t2"):
            page = self.web.get(url)
            self.assertIn("/campus/enter", page.text)
            self.assertNotIn("data-campus", page.text)
            self.assertEqual(page.headers["cache-control"], "no-store")
        for url in ("/api/account", "/api/v2/t2/graph", "/assets/main.js"):
            self.assertEqual(self.web.get(url).status_code, 401)
        for url in ("/api/auth/guest", "/api/v2/t2/ask", "/api/v2/t2/intent", "/api/v2/t2/ticket/scan"):
            self.assertEqual(self.web.post(url).status_code, 401)
        self.login()
        self.assertIn("data-campus", self.web.get("/").text)
        self.assertEqual(self.web.post("/api/auth/guest").status_code, 200)
        for url in (
            "/",
            "/manifest.webmanifest",
            "/sw.js",
            "/assets/main.js",
            "/api/account",
            "/api/v2/t2/catalog",
        ):
            reply = self.web.get(url)
            self.assertEqual(reply.status_code, 200)
            for value in (self.key, self.code):
                self.assertNotIn(value.encode(), reply.content)
        for url in ("/docs", "/openapi.json", "/redoc"):
            self.assertEqual(self.web.get(url).status_code, 404)
        self.assertEqual(self.web.post("/api/account/staff", json={}).status_code, 404)
        logout = self.web.post("/api/auth/logout")
        self.assertEqual(logout.status_code, 200)
        self.assertNotIn(campus.COOKIE, self.web.cookies)
        self.assertEqual(self.web.get("/api/account").status_code, 401)

    def test_disabled_campus_features_and_request_limits(self):
        self.login()
        self.web.post("/api/auth/guest").raise_for_status()
        path = "/api/v2/t2/intent"
        draft = {"message": "想吃午饭", "ai": True}
        with patch("backend.navigation.trip_intent.httpx.post") as upstream:
            with patch.dict(os.environ, RBCC_CHAT_USER_DAILY_LIMIT="0"):
                catalog = self.web.get("/api/v2/t2/catalog").json()
                self.assertFalse(catalog["assistant_ready"])
                self.assertTrue(catalog["vision_ready"])
                reply = self.web.post(path, json=draft)
                self.assertEqual(reply.json()["source"], "local")
                self.assertNotIn(self.key, reply.text)
            with patch.dict(os.environ, RBCC_TICKET_DAILY_LIMIT="0"):
                catalog = self.web.get("/api/v2/t2/catalog").json()
                self.assertTrue(catalog["assistant_ready"])
                self.assertFalse(catalog["vision_ready"])
            for headers in ({"origin": "null"}, {"host": "other.example.test"}):
                self.assertEqual(self.web.post(path, json=draft, headers=headers).status_code, 403)
            upstream.assert_not_called()

    def test_tls_origin_and_peer(self):
        for other in [
            self.client("10.42.2.1"),
            self.client(url=self.origin.replace("https:", "http:")),
        ]:
            self.assertEqual(
                other.get(
                    "/",
                    headers={
                        "X-Forwarded-For": "10.42.1.15",
                        "X-Forwarded-Proto": "https",
                    },
                ).status_code,
                403,
            )
        self.assertEqual(
            self.web.get("/", headers={"host": "another.example.test"}).status_code, 403
        )
        for origin in ("null", "https://somewhere.example.test"):
            self.assertEqual(
                self.web.post(
                    campus.LOGIN, data={"code": self.code}, headers={"origin": origin}
                ).status_code,
                403,
            )
        self.assertEqual(
            self.web.post(campus.LOGIN, data={"code": "x" * 1025}).status_code, 413
        )
        self.login()
        self.assertEqual(
            self.web.post("/api/auth/guest", headers={"origin": "null"}).status_code,
            403,
        )
        self.assertEqual(
            self.web.post("/api/v2/t2/ask", content=b"0" * 524289).status_code, 413
        )

    def test_invalid_or_expired_and_attempt_limit(self):
        with patch("backend.campus.time.time", return_value=1700000000):
            self.login()
        with patch(
            "backend.campus.time.time", return_value=1700000000 + accounts.LIFETIME
        ):
            self.assertEqual(self.web.get("/api/account").status_code, 401)
        self.web.cookies.clear()
        self.web.cookies.set(campus.COOKIE, campus.Settings.from_env().issue() + "0")
        self.assertEqual(self.web.get("/api/account").status_code, 401)
        for _ in range(10):
            response = self.web.post(campus.LOGIN, data={"code": "wrong-password"})
            self.assertEqual(response.status_code, 403)
            self.assertNotIn("wrong-password", response.text)
        self.assertEqual(
            self.web.post(campus.LOGIN, data={"code": self.code}).status_code, 429
        )

    def test_no_insecure_fallback(self):
        for key, value in (
            ("ORIGIN", "http://pilot.example.test"),
            ("NETWORKS", "0.0.0.0/0"),
            ("CODE", "12345"),
            ("CODE", self.key),
        ):
            with (
                patch.dict(os.environ, {"RBCC_CAMPUS_" + key: value}),
                self.assertRaises(ValueError),
            ):
                main.create_app()
