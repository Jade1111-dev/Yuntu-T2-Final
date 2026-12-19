"""End-to-end checks for the temporary Mac invitation, without a listening socket."""

import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend import accounts, campus, main


class LanBoundary(unittest.TestCase):
    origin = "http://10.4.161.18:8771"
    entry = "/dk6c92fk"
    catalog = "/api/v2/t2/catalog"

    def setUp(self):
        db = Path(self.enterContext(tempfile.TemporaryDirectory())) / "lan.sqlite"
        self.enterContext(patch.object(main, "DB", db))
        self.code = "yt_" + secrets.token_urlsafe(32)
        self.key = "sk-synthetic-" + secrets.token_urlsafe(24)
        self.enterContext(patch.dict(os.environ, {
            "RBCC_CAMPUS": "1", "RBCC_LAN": "1", "RBCC_CAMPUS_ORIGIN": self.origin,
            "RBCC_CAMPUS_BIND": "10.4.161.18", "RBCC_CAMPUS_NETWORKS": "10.4.160.0/22",
            "RBCC_CAMPUS_CODE": self.code, "RBCC_LAN_INVITE": self.entry[1:],
            "RBCC_CHAT_USER_DAILY_LIMIT": "1", "OPENAI_API_KEY": self.key, "RBCC_OFFLINE": "0",
        }, clear=True))
        self.app = main.create_app()
        self.web = self.client()

    def client(self, ip="10.4.163.241"):
        return self.enterContext(TestClient(
            self.app, base_url=self.origin, headers={"origin": self.origin},
            client=(ip, 53123), follow_redirects=False,
        ))

    def check_private(self, response):
        for secret in (self.key, self.code):
            self.assertNotIn(secret, str(response.headers))
            self.assertNotIn(secret.encode(), response.content)

    def join(self):
        page = self.web.get(self.entry)
        self.assertEqual(page.status_code, 200)
        self.check_private(page)
        self.assertIn("data-campus data-lan", page.text)
        self.assertNotIn("manifest.webmanifest", page.text)
        self.assertIn(campus.LAN_COOKIE, page.cookies)
        self.assertIn("HttpOnly", page.headers["set-cookie"])
        self.assertNotIn("Secure", page.headers["set-cookie"])
        guest = self.web.post("/api/auth/guest", json={})
        self.assertTrue(guest.json()["guest"])
        self.assertIn(accounts.LAN_COOKIE, guest.cookies)
        self.check_private(guest)

    def test_invitation_and_guest_only_surface(self):
        for path in ("/", "/dk6c92f3"):
            response = self.web.get(path)
            self.assertEqual(response.status_code, 404)
            self.assertIn("重新扫码", response.text)
            self.assertNotIn(self.entry, response.text)
            self.assertFalse(response.cookies)
        self.assertEqual(self.web.get(self.catalog).status_code, 401)
        self.assertEqual(self.web.post("/api/auth/guest", json={}).status_code, 401)
        self.join()
        self.check_private(self.web.get("/assets/main.js"))
        response = self.web.get(self.catalog)
        self.check_private(response)
        options = response.json()
        self.assertTrue(options["assistant_ready"])
        self.assertFalse(options["vision_ready"] or options["amap_ready"])
        for path in ("/.env", "/openapi.json", "/sw.js", "/manifest.webmanifest", "/docs"):
            self.assertEqual(self.web.get(path).status_code, 404, path)
        for path in ("/api/auth/register", "/api/auth/login", "/api/account/staff",
                     "/api/account/preferences", "/api/v2/t2/ticket/scan", "/campus/enter"):
            self.assertEqual(self.web.post(path, json={}).status_code, 404, path)
        self.assertEqual(self.web.post("/api/auth/logout", json={}).status_code, 200)
        self.assertFalse(self.web.cookies)
        self.assertEqual(self.web.get(self.catalog).status_code, 401)
        self.join()

    def test_direct_network_origin_and_replay(self):
        outside = self.client("10.4.164.1")
        self.assertEqual(outside.get(self.entry, headers={"X-Forwarded-For": "10.4.161.4"}).status_code, 403)
        self.assertEqual(self.web.get(self.entry, headers={"host": "other.invalid:8771"}).status_code, 403)
        self.join()
        bad = self.web.post("/api/auth/guest", json={}, headers={"Origin": "https://other.invalid"})
        self.assertEqual(bad.status_code, 403)
        other = self.client("10.4.160.1")
        other.cookies.update(self.web.cookies)
        self.assertEqual(other.get(self.catalog).status_code, 401)
        self.assertEqual(other.get(self.entry).status_code, 200)
        self.assertEqual(other.post("/api/v2/t2/intent", json={"message": "咖啡"}).status_code, 401)
        os.environ.update(RBCC_LAN_INVITE="h9x6kd5c", RBCC_CAMPUS_CODE="yt_" + secrets.token_urlsafe(32))
        self.app = main.create_app()
        restarted = self.client()
        restarted.cookies.update(self.web.cookies)
        self.assertEqual(restarted.get(self.entry).status_code, 404)
        self.assertEqual(restarted.get(self.catalog).status_code, 401)
        self.assertEqual(restarted.get("/h9x6kd5c").status_code, 200)
        self.assertEqual(restarted.post("/api/v2/t2/intent", json={"message": "咖啡"}).status_code, 401)

    def test_server_key_and_budget_survive_guest_reentry(self):
        self.join()
        upstream = httpx.Response(200, request=httpx.Request("POST", "https://model.invalid"),
                                  json={"choices": [{"message": {
                                      "content": '{"mentions":[{"phrase":"咖啡","target":"cafe"}]}'
                                  }}]})
        with patch("backend.navigation.trip_intent.httpx.post", return_value=upstream) as send:
            for expected in ("ai", "local"):
                reply = self.web.post("/api/v2/t2/intent", json={"message": "买杯咖啡", "ai": True})
                self.check_private(reply)
                self.assertEqual(reply.json()["source"], expected)
                if expected == "ai":
                    self.web.post("/api/auth/logout", json={})
                    self.join()
            send.assert_called_once()
            self.assertEqual(send.call_args.kwargs["headers"]["Authorization"], "Bearer " + self.key)

    def test_unsafe_or_mixed_config_fails_closed(self):
        for values in (
            {"RBCC_CAMPUS": "0"}, {"RBCC_LAN": "true"}, {"RBCC_CAMPUS_NETWORKS": "10.4.160.0/21"},
            {"RBCC_CAMPUS_NETWORKS": "203.0.113.0/24"}, {"RBCC_CAMPUS_BIND": "0.0.0.0"},
            {"RBCC_CAMPUS_ORIGIN": "http://10.4.161.18:8443"}, {"RBCC_CAMPUS_ORIGIN": "http://test.invalid"},
            {"RBCC_LAN_INVITE": "bad/path"}, {"RBCC_TLS_KEY": "private.key"}, {"RBCC_LAN": "0"},
            {"RBCC_CAMPUS_CODE": self.key},
        ):
            with self.subTest(setting=list(values)), patch.dict(os.environ, values), self.assertRaises(ValueError):
                main.create_app()
