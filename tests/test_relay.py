"""Temporary cross-network sharing without a public endpoint, keys or network DNS."""

import io
import os
import secrets
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from backend import main
from deploy import campus, invite, relay


class RelayTest(unittest.TestCase):
    origin = "https://fixture-only.trycloudflare.com"

    def setUp(self):
        self.headers = {"cf-connecting-ip": "192.0.2.99", "x-forwarded-proto": "https", "origin": self.origin}
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.object(main, "DB", self.folder / "relay.sqlite"))
        self.token = secrets.token_hex(16)
        self.values = {
            "RBCC_CAMPUS_ORIGIN": self.origin, "RBCC_CAMPUS_NETWORKS": "127.0.0.1/32",
            "RBCC_CAMPUS_BIND": "127.0.0.1", "RBCC_CAMPUS_CODE": "yt_" + secrets.token_urlsafe(32),
            "RBCC_OFFLINE": "1",
        }

    def client(self, peer="127.0.0.1"):
        campus.apply_settings(self.values, relay_invite=self.token)
        inner = main.create_app()

        async def local_connector(scope, receive, send):
            if scope["type"] == "http":
                scope = {**scope, "scheme": "http"}
            await inner(scope, receive, send)

        return self.enterContext(TestClient(
            local_connector, base_url=self.origin, headers=self.headers, client=(peer, 53123)
        ))

    def test_only_temporary_origin_and_loopback_with_full_link(self):
        path = "/" + self.token
        self.assertEqual(self.client("10.4.168.56").get(path).status_code, 403)
        web = self.client()
        for bad in ({"host": "example.com"}, {"x-forwarded-proto": "http"},
                    {"cf-connecting-ip": "10.0.0.4,10.0.0.1"}):
            self.assertEqual(web.get(path, headers=bad).status_code, 403)
        self.assertEqual(web.get("/").status_code, 404)
        self.assertEqual(web.get(path[:-1]).status_code, 404)
        self.assertEqual(web.get("/api/v2/t2/catalog").status_code, 401)
        page = web.get(path)
        self.assertEqual(page.status_code, 200)
        self.assertIn("data-lan", page.text)
        self.assertIn("no-store", page.headers["cache-control"])
        self.assertIn("noindex", page.headers["x-robots-tag"])
        self.assertIn("Secure", page.headers["set-cookie"])
        self.assertNotIn(self.values["RBCC_CAMPUS_CODE"], page.text)
        self.assertEqual(web.post("/api/auth/guest", headers={"origin": "https://other.invalid"}).status_code, 403)
        guest = web.post("/api/auth/guest", json={})
        self.assertTrue(guest.json()["guest"])
        self.assertIn("Secure", guest.headers["set-cookie"])
        web.headers["cf-connecting-ip"] = "2001:db8::4"
        self.assertEqual(web.get("/api/account").json(), guest.json())
        for name in ("auth/login", "account/staff", "v2/t2/ticket/scan"):
            self.assertEqual(web.post("/api/" + name, json={}).status_code, 404)
        self.assertEqual(web.post("/api/auth/logout", json={}).status_code, 200)
        self.assertFalse(web.cookies)

    def test_no_shared_loopback_limit_or_forwarded_for_override(self):
        web = self.client()
        web.get("/" + self.token).raise_for_status()
        for i in range(10):
            web.post("/api/auth/guest", json={}, headers={"x-forwarded-for": f"10.4.160.{i}"}).raise_for_status()
        self.assertEqual(web.post("/api/auth/guest", json={}).status_code, 429)
        web.headers["cf-connecting-ip"] = "192.0.2.77"
        web.post("/api/auth/guest", json={}).raise_for_status()

    def test_no_wildcard_origin_mixed_modes_or_config_file_opt_in(self):
        for change in (
            {"RBCC_CAMPUS_ORIGIN": self.origin + ".example.com"}, {"RBCC_CAMPUS_BIND": "0.0.0.0"},
            {"RBCC_CAMPUS_NETWORKS": "127.0.0.0/8"}, {"RBCC_TLS_CERT": "other"},
            {"RBCC_RELAY_INVITE": self.token},
        ):
            with self.assertRaises(campus.ConfigurationError):
                campus.apply_settings({**self.values, **change}, relay_invite=self.token)
        with self.assertRaises(campus.ConfigurationError):
            campus.apply_settings(self.values, relay_invite="12345678")
        with self.assertRaises(campus.ConfigurationError):
            campus.apply_settings(self.values, relay_invite=self.token, mac_lan_invite="abc34def")

    def test_invite_contains_only_guest_link_and_relevant_instructions(self):
        target = self.folder / "share.html"
        link = self.origin + "/" + self.token
        with patch.object(invite, "_qr_svg", return_value="<svg></svg>") as qr:
            invite.write_invite(target, link, lan=True, relay=True)
            qr.assert_called_once_with(link)
        page = target.read_text()
        self.assertEqual(page.count(link), 1)
        self.assertIn("Cloudflare", page)
        self.assertIn("流量", page)
        self.assertNotRegex(page, "同一校园网|口令|未加密|安装")
        for invalid in (link + "?", link[:-1], self.origin + ".example/" + self.token):
            with self.assertRaises(ValueError):
                invite.write_invite(target, invalid, lan=True, relay=True)

    def test_only_registered_link_and_no_inherited_credentials(self):
        child = Mock()
        child.poll.return_value = None
        child.stdout = io.BytesIO(f"INF | {self.origin} |\nINF Registered tunnel connection\n".encode())
        os.environ.update(OPENAI_API_KEY="secret", RBCC_CAMPUS_CODE="private", TUNNEL_TOKEN="token")
        with (
            patch.object(subprocess, "Popen", return_value=child) as launch,
            relay.tunnel("cloudflared", 18482, timeout=2) as (origin, process),
        ):
            self.assertEqual(origin, self.origin)
            self.assertIs(child, process)
            self.assertLessEqual(set(launch.call_args.kwargs["env"]), {"HOME", "PATH", "LC_ALL"})
            self.assertIn("http://127.0.0.1:18482", launch.call_args.args[0])
            self.assertNotIn(self.token, str(launch.call_args))
        child.terminate.assert_called_once()
        child.wait.assert_called_once()

    def test_connection_signal_works_without_exact_log_line(self):
        child = Mock(pid=43219)
        child.poll.return_value = None
        child.stdout = io.BytesIO(f"INF | {self.origin} |\n".encode())

        def launch(args, **_kwargs):
            self.assertEqual(args[args.index("--protocol") + 1], "auto")
            file = Path(args[args.index("--pidfile") + 1])
            file.write_text(str(child.pid))
            return child

        with (
            patch.object(subprocess, "Popen", side_effect=launch),
            relay.tunnel("cloudflared", 18482, timeout=1) as (origin, process),
        ):
            self.assertEqual(origin, self.origin)
            self.assertIs(process, child)
        child.terminate.assert_called_once()

    def test_early_failures_explain_stage_without_leaking_logs(self):
        for log, expected in [
            ("quick tunnel provisioning failed with status 429", "HTTP 429"),
            ("error: lookup api.trycloudflare.com: no such host", "无法解析"),
            ("x509: certificate signed by unknown authority", "证书"),
            (f"INF | {self.origin} |\nERR failed to dial QUIC: i/o timeout", "已获取临时网址"),
            ("flag provided but not defined", "启动参数"),
            ("unknown error", "退出（2）"),
        ]:
            child = Mock()
            child.poll.return_value = 2
            child.stdout = io.BytesIO((log + " sensitive-value\n").encode())
            with (
                patch.object(subprocess, "Popen", return_value=child),
                self.assertRaisesRegex(relay.Unavailable, expected) as caught,
                relay.tunnel("cloudflared", 18482, timeout=1),
            ):
                self.fail("must not serve a failed tunnel")
            self.assertNotIn("sensitive-value", str(caught.exception))
            self.assertNotIn(self.origin, str(caught.exception))

    def test_no_invite_if_registration_fails_and_kill_stuck_connector(self):
        child = Mock()
        child.poll.return_value = None
        child.stdout = io.BytesIO(f"INF | {self.origin} |\n".encode())
        child.wait.side_effect = [subprocess.TimeoutExpired("relay", 4), 0]
        with (
            patch.object(subprocess, "Popen", return_value=child),
            self.assertRaises(campus.ConfigurationError),
            relay.tunnel("cloudflared", 18482, timeout=0.12),
        ):
            self.fail("URL alone must not show the QR code")
        child.kill.assert_called_once()

    def test_pinggy_https_invitation_preserves_guest_and_checks_origin(self):
        self.origin = "https://fixture-only.a.pinggy.link"
        self.values["RBCC_CAMPUS_ORIGIN"] = self.origin
        self.headers = {"x-forwarded-for": "203.0.113.7:8537", "x-forwarded-proto": "https", "origin": self.origin}
        path = "/" + self.token
        self.assertEqual(self.client("192.0.2.7").get(path).status_code, 403)
        web = self.client()
        self.assertEqual(web.get(path, headers={"x-forwarded-proto": "http"}).status_code, 403)
        self.assertEqual(web.get(path, headers={"x-forwarded-for": "unknown"}).status_code, 403)
        self.assertEqual(web.get(path, headers={"host": "other.a.pinggy.link"}).status_code, 403)
        self.assertEqual(web.get("/api/v2/t2/catalog").status_code, 401)
        web.get(path).raise_for_status()
        guest = web.post("/api/auth/guest", json={})
        self.assertTrue(guest.json()["guest"])
        self.assertIn("Secure", guest.headers["set-cookie"])
        web.headers["x-forwarded-for"] = "10.0.0.5, [2001:db8::1]:3847"
        self.assertEqual(web.get("/api/account").json(), guest.json())
        target = self.folder / "pinggy.html"
        with patch.object(invite, "_qr_svg", return_value="<svg></svg>"):
            invite.write_invite(target, self.origin + path, lan=True, relay=True)
        self.assertIn("Pinggy", target.read_text())
        self.assertNotIn("Cloudflare", target.read_text())
        for bad in (self.origin + ".example", self.origin + ":443", "https://example.com@x.pinggy.link"):
            with self.assertRaises(ValueError):
                invite.write_invite(target, bad + path, lan=True, relay=True)

    def test_pinggy_child_gets_only_loopback_port_after_cloudflare_failure(self):
        origin = "https://fixture-test.a.pinggy-free.link"
        process = Mock()
        process.poll.return_value = None
        process.stdout = io.BytesIO(f"YUNTU_PINGGY {origin}\n".encode())
        os.environ["OPENAI_API_KEY"] = "never-pass-this"
        with (
            patch.object(relay, "connector", side_effect=relay.Unavailable("test failure")) as primary,
            patch.object(relay, "_ensure_pinggy"),
            patch.object(subprocess, "Popen", return_value=process) as launch,
            relay.public_link(self.folder, 19461) as (url, child),
        ):
            self.assertEqual(url, origin)
            self.assertIs(child, process)
            self.assertEqual(launch.call_args.args[0][-1], "19461")
            self.assertNotIn("never-pass-this", str(launch.call_args))
            primary.assert_called_once_with(self.folder)
        process.terminate.assert_called_once()

    def test_cloudflare_success_skips_pinggy(self):
        process = Mock()
        process.poll.return_value = None
        process.stdout = io.BytesIO(f"INF | {self.origin} |\nINF Registered tunnel connection\n".encode())
        with (
            patch.object(relay, "_ensure_pinggy") as backup,
            patch.object(relay, "connector", return_value="cloudflared") as primary,
            patch.object(subprocess, "Popen", return_value=process),
            relay.public_link(self.folder, 19461) as (url, child),
        ):
            primary.assert_called_once_with(self.folder)
            backup.assert_not_called()
            self.assertIs(child, process)
            self.assertEqual(url, self.origin)
        process.terminate.assert_called_once()
