"""Local entrance guidance follows the confirmed T2 route and Live cursor."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main

BASE = "/api/v2/t2/"
TRIP = {
    "origin": "B1", "gate": "B268",
    "start_at": "2027-01-01T12:00:00+08:00",
    "cutoff_at": "2027-01-01T15:00:00+08:00",
}


class UndergroundAdvisorTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "advisor.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def ask(self, text, **context):
        reply = self.client.post(BASE + "ask", json={"question": text, **context})
        self.assertEqual(reply.status_code, 200, reply.text[:250])
        return reply.json()

    def test_preview_cannot_change_or_locate_a_trip(self):
        info = self.ask("B1 地铁出站怎么走？")
        self.assertTrue(info["local"])
        self.assertIn("示意", info["answer"])
        self.assertIn("地铁连廊", info["answer"])
        self.assertNotIn("S1", info["answer"])
        other = self.ask("B2 停车后怎么走？", trip=TRIP)["answer"]
        self.assertIn("东区或西区", other)
        self.assertIn("入口仍为 B1", other)
        self.assertNotIn("已完成", other)
        marker = self.ask("入楼初检怎么办？", position={"floor": "B2", "x": 1, "z": 1})
        self.assertIn("B2 入口示意", marker["answer"])
        self.assertIn("取回物品", marker["answer"])
        self.assertIn("规划后", self.ask("我该坐哪部电梯？")["answer"])

    def test_match_gate_side_transfer_and_departure_task(self):
        east = {**TRIP, "origin": "B2", "gate": "A145", "step_free": True}
        answer = self.ask("B2 停车后怎么走？", trip=east)["answer"]
        self.assertIn("东区连廊 · 入楼初检", answer)
        self.assertIn("东侧直梯 L2 → 3F", answer)
        self.assertNotIn("1F", answer)
        self.assertIn("值机", answer)
        west = {**TRIP, "stairs": True, "online": True, "bag": False}
        answer = self.ask("我该坐哪部电梯？", trip=west)["answer"]
        self.assertIn("西侧楼梯 T1 → 1F", answer)
        self.assertIn("西侧楼梯 T1 → 3F", answer)
        self.assertIn("国内安检", answer)
        self.assertNotIn("值机", answer)
        self.assertIn("改走直梯", answer)

    def test_signed_progress_excludes_delays_and_completed_steps(self):
        plan = self.client.post(BASE + "plan", json=TRIP).json()
        stages = plan["stages"]
        screen, first, second = stages[:3]
        cursor = {"stages": stages, "route_sig": plan["route_sig"], "delay_s": 600}

        def answer(question, spent):
            return self.ask(question, trip=TRIP, progress={**cursor, "spent_s": spent})["answer"]

        at_screen = answer("入楼初检怎么办？", screen["walk_s"])
        self.assertIn("正在进行入楼初检", at_screen)
        self.assertIn("不能代替出发安检", at_screen)
        end = screen["walk_s"] + screen["service_s"]
        after = answer("我该坐哪部电梯？", end)
        self.assertIn("入楼初检已完成", after)
        self.assertNotIn(screen["name"], after)
        self.assertIn(first["name"], after)
        end += first["walk_s"] + first["service_s"]
        level = answer("B1 地铁出站怎么走？", end)
        self.assertNotIn(first["name"], level)
        self.assertIn(second["name"], level)
        end += second["walk_s"] + second["service_s"]
        self.assertIn("无需返回", answer("B1 入楼初检怎么办？", end))

    def test_preserve_facilities_equipment_gate_and_proposals(self):
        self.assertEqual(self.ask("B1 最近的电梯在哪？", trip=TRIP)["facility"], "电梯")
        self.assertEqual(self.ask("B1 取轮椅怎么走？", trip=TRIP)["kind"], "wheelchair")
        self.assertIn("4F", self.ask("B155 在几楼？", trip=TRIP)["answer"])
        self.assertIn("proposals", self.ask("B1 改走直梯", trip=TRIP))
        urgent = self.ask("B1 我现在就要上厕所，怎么走？", trip=TRIP)
        self.assertEqual(urgent["priority"]["kind"], "wc")
