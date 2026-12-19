"""T2 chat before planning, timed answers and provider data boundaries."""

import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend import main

BASE = "/api/v2/t2/"
TRIP = {
    "gate": "B251",
    "origin": "3F",
    "buffer_min": 10,
    "start_at": "2027-01-01T12:00:00+08:00",
    "cutoff_at": "2027-01-01T15:00:00+08:00",
}


def live(eta="14:58", stage="42 号门"):
    def stamp(hhmm):
        return int(datetime.fromisoformat(f"2027-01-01T{hhmm}+08:00").timestamp() * 1000)

    return {"clock": stamp("12:50"), "eta": stamp(eta), "stage": stage}


class AdvisorTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "advisor.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.provider = self.enterContext(patch("backend.navigation.t2.httpx.post"))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def ask(self, text, code=200, **options):
        reply = self.client.post(BASE + "ask", json={"question": text, **options})
        self.assertEqual(reply.status_code, code, reply.text[:250])
        self.assertIn("no-store", reply.headers["cache-control"])
        return reply.json()

    def test_without_a_plan(self):
        self.assertIn("登机截止", self.ask("怎么开始规划？")["answer"])
        self.assertIn("B1", self.ask("打车还是地铁？")["answer"])
        self.assertEqual(self.ask("洗手间在哪？")["facility"], "卫生间")
        self.assertEqual(self.ask("帮我找 H08")["facility"], "H08")
        match = self.ask("最近的行李车", position={"floor": "3F", "x": -85.5, "z": 128})
        self.assertIn("42 号门", match["answer"])
        self.client.cookies.clear()
        self.ask("先去哪儿？", code=401)
        self.provider.assert_not_called()

    def test_live_and_road_context(self):
        early = self.ask("还能喝咖啡吗？", trip=TRIP, live=live("14:20"))
        self.assertEqual(early["facility"], "咖啡")
        self.assertIn("还剩 30 分钟", early["answer"])
        self.assertIn("跳过", self.ask("咖啡？", trip=TRIP, live=live())["answer"])
        late = self.ask("赶得上吗？", trip=TRIP, live=live("15:04"))
        self.assertIn("15:04", late["answer"])
        self.assertIn("联系航司", late["answer"])
        road = self.ask("交通怎么样？", road={"mode": "transit", "duration_s": 601})
        self.assertIn("11 分钟", road["answer"])
        self.ask("到机场", code=422, road={"mode": "transit", "duration_s": 30, "address": "X"})
        self.provider.assert_not_called()

    def test_bounded_official_openai_chat(self):
        os.environ.update(RBCC_OFFLINE="0", OPENAI_API_KEY="local-key", OPENAI_CHAT_MODEL="custom")
        self.assertTrue(self.client.get(BASE + "catalog").json()["assistant_ready"])
        self.assertTrue(self.ask("路线", trip=TRIP)["local"])
        self.provider.assert_not_called()
        self.provider.return_value.json.return_value = {"choices": [{"message": {"content": "OK"}}]}
        self.ask(
            "要多久？",
            share_with_model=True,
            trip=TRIP,
            live=live(stage="secret-address"),
            history=[
                {"question": "在哪里？", "answer": "白云 T2"},
                {"question": "轮椅", "answer": "secret-unit"},
            ],
            position={"floor": "3F", "x": -85.5, "z": 128},
        )
        call = self.provider.call_args
        self.assertEqual(call.args[0], "https://api.openai.com/v1/chat/completions")
        self.assertFalse(call.kwargs["follow_redirects"])
        body = call.kwargs["json"]
        self.assertEqual(body["model"], "custom")
        self.assertNotIn("secret", str(body))
        self.assertNotIn("-85.5", str(body))
        self.assertNotIn("local-key", str(body))
        self.assertIn("14:58", body["messages"][0]["content"])
        self.assertEqual(
            [m["role"] for m in body["messages"]], ["system", "user", "assistant", "user"]
        )
        self.ask("Hi", 422, history=[{"role": "system", "content": "malformed"}])
        self.ask("Hi", 422, history=[{"question": "Hi", "answer": "Ok"}] * 5)

    def test_preplan_model_and_safe_local_fallback(self):
        os.environ.update(RBCC_OFFLINE="0", OPENAI_API_KEY="key")
        self.provider.return_value.json.return_value = {"choices": [{"message": {"content": "Hi"}}]}
        self.assertEqual(self.ask("你好", share_with_model=True), {"answer": "Hi"})
        self.provider.side_effect = httpx.TimeoutException("private-token")
        fallback = self.ask("地铁", share_with_model=True)
        self.assertTrue(fallback["local"])
        self.assertNotIn("private-token", fallback["answer"])
        self.assertIn("B1", fallback["answer"])
        os.environ["RBCC_AGENT_ENABLED"] = "0"
        self.assertFalse(self.client.get(BASE + "catalog").json()["assistant_ready"])


if __name__ == "__main__":
    unittest.main()
