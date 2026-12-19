"""Only synthetic peers, anonymous accounts and mocked upstream responses."""

import json
import os
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import main, usage


class CampusBudgetTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"RBCC_CAMPUS": "1"}, clear=True))
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "pilot.sqlite"
        self.clock = self.enterContext(patch.object(usage, "time"))
        self.clock.return_value = int(datetime.fromisoformat("2027-01-01T10:00+08:00").timestamp())

    def connect(self):
        return sqlite3.connect(self.path)

    def budget(self, owner="guest-abc", address="192.0.2.45"):
        request = SimpleNamespace(client=SimpleNamespace(host=address))
        return usage.Budget(self.connect, owner, request)

    def test_competing_connections_share_one_atomic_daily_limit(self):
        os.environ["RBCC_CHAT_DAILY_LIMIT"] = "4"

        def attempt(n):
            try:
                usage.reserve("chat", self.budget(f"test-owner-{n}"))
                return True
            except usage.Blocked as exc:
                self.assertGreater(exc.retry_after, 60)
                return False

        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(sum(pool.map(attempt, range(18))), 4)
        with closing(self.connect()) as db:
            self.assertEqual(
                db.execute("SELECT SUM(calls) FROM model_usage WHERE period='day'").fetchone(),
                (4,),
            )

    def test_guest_address_and_registered_identity_survive_new_sessions(self):
        os.environ["RBCC_CHAT_USER_DAILY_LIMIT"] = "1"
        usage.reserve("chat", self.budget("guest-first"))
        with self.assertRaises(usage.Blocked):
            usage.reserve("chat", self.budget("guest-second"))
        usage.reserve("chat", self.budget("guest-third", "192.0.2.48"))
        usage.reserve("chat", self.budget("account-test-owner"))
        with self.assertRaises(usage.Blocked):
            usage.reserve("chat", self.budget("account-test-owner", "192.0.2.48"))
        for marker in (b"192.0.2.", b"account-test-owner", b"guest-first"):
            self.assertNotIn(marker, self.path.read_bytes())

    def test_daily_reset_keeps_rolling_minute_across_china_midnight(self):
        os.environ.update(RBCC_TICKET_DAILY_LIMIT="1", RBCC_TICKET_USER_MINUTE_LIMIT="1")
        midnight = int(datetime.fromisoformat("2027-01-02T00:00+08:00").timestamp())
        self.clock.return_value = midnight - 7
        usage.reserve("ticket", self.budget())
        with self.assertRaises(usage.Blocked) as day:
            usage.reserve("ticket", self.budget())
        self.assertEqual(day.exception.retry_after, 7)
        self.clock.return_value += 9
        with self.assertRaises(usage.Blocked) as burst:
            usage.reserve("ticket", self.budget())
        self.assertEqual(burst.exception.retry_after, 51)
        self.clock.return_value += 51
        usage.reserve("ticket", self.budget())
        usage.reserve("chat", self.budget())

    def test_no_unlimited_fallback_when_config_or_storage_breaks(self):
        for raw in ("-1", "bad", "0", ""):
            with (
                patch.dict(os.environ, RBCC_CHAT_DAILY_LIMIT=raw),
                self.assertRaises(usage.Blocked),
            ):
                usage.reserve("chat", self.budget())
        with self.assertRaises(usage.Blocked):
            usage.reserve("chat", None)
        with patch.object(self, "connect", side_effect=sqlite3.OperationalError("internal")):
            with self.assertRaises(usage.Blocked) as failed:
                usage.reserve("chat", self.budget())
            self.assertNotIn("internal", str(failed.exception))
        with patch.dict(os.environ, RBCC_CAMPUS="0", RBCC_CHAT_DAILY_LIMIT="0"):
            usage.reserve("chat", None)
            usage.reserve("ticket", None)


class CampusUpstreamTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", self.root / "pilot.sqlite"))
        self.enterContext(
            patch.dict(os.environ, {"RBCC_CAMPUS": "1", "OPENAI_API_KEY": "mock-only"}, clear=True)
        )
        self.chat = self.enterContext(patch.object(httpx, "post"))
        self.vision = self.enterContext(
            patch.object(httpx.AsyncClient, "post", new_callable=AsyncMock)
        )
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def ask(self, text="你好", **fields):
        body = {"question": text, "share_with_model": True, **fields}
        return self.client.post("/api/v2/t2/ask", json=body).raise_for_status().json()

    def upload(self, image=b"\xff\xd8\xff" + b"synthetic-image-data"):
        return self.client.post(
            "/api/v2/t2/ticket/scan",
            headers={"X-Share-With-OpenAI": "true"},
            files={"file": ("ticket.jpg", image, "image/jpeg")},
        )

    def upstream(self, *args, **kwargs):
        # A second writer can enter while the model is answering.
        with closing(sqlite3.connect(main.DB, timeout=0)) as db:
            db.execute("BEGIN IMMEDIATE")
        return httpx.Response(502, request=httpx.Request("POST", args[0]))

    def test_tool_round_counts_each_completion_and_discards_partial_work(self):
        os.environ["RBCC_CHAT_DAILY_LIMIT"] = "1"
        self.assertTrue(self.ask(share_with_model=False)["local"])
        self.chat.assert_not_called()
        self.chat.return_value.json.return_value = {
            "choices": [
                {
                    "message": {
                        "tool_calls": [
                            {
                                "id": "a",
                                "type": "function",
                                "function": {
                                    "name": "simulate_gate_change",
                                    "arguments": json.dumps({"gate": "B252"}),
                                },
                            }
                        ]
                    }
                }
            ]
        }
        result = self.ask(
            "登机口改到 B253",
            trip={
                "gate": "B251",
                "origin": "3F",
                "start_at": "2027-01-03T11:00:00+08:00",
                "cutoff_at": "2027-01-03T13:00:00+08:00",
            },
        )
        self.assertTrue(result["local"])
        self.assertIn("本地助手", result["answer"])
        self.assertEqual(len(result["proposals"]), 1)
        self.assertIn("B253", result["proposals"][0]["summary"])
        self.assertIn("额度", self.ask()["answer"])
        self.chat.assert_called_once()

    def test_failures_charge_once_invalid_uploads_never_charge(self):
        os.environ.update(RBCC_CHAT_DAILY_LIMIT="1", RBCC_TICKET_USER_DAILY_LIMIT="1")
        self.chat.side_effect = self.upstream
        self.vision.side_effect = self.upstream
        self.assertTrue(self.ask()["local"])
        self.assertIn("额度", self.ask()["answer"])
        self.chat.assert_called_once()
        self.assertEqual(self.upload(b"not-image").status_code, 415)
        self.vision.assert_not_awaited()
        self.assertEqual(self.upload().status_code, 502)
        self.client.post("/api/auth/guest").raise_for_status()
        exhausted = self.upload()
        self.assertEqual(exhausted.status_code, 429)
        self.assertGreater(int(exhausted.headers["retry-after"]), 0)
        self.assertIn("手动填写", exhausted.json()["detail"])
        self.vision.assert_awaited_once()

    def test_missing_quota_secret_blocks_dispatch_without_exposing_details(self):
        with patch.object(usage.accounts, "key_file", side_effect=HTTPException(503, "internal")):
            fallback = self.ask()
            ticket = self.upload()
        self.assertTrue(fallback["local"])
        self.assertIn("本地助手", fallback["answer"])
        self.assertEqual(ticket.status_code, 503)
        self.assertNotIn("internal", str(fallback) + ticket.text)
        self.chat.assert_not_called()
        self.vision.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
