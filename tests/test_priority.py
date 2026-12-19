"""A nearby urgent stop must outrank a pending meal, including in online mode."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main
from backend.navigation import advisor, t2


class ImmediateNeeds(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "pilot.sqlite"))
        self.enterContext(
            patch.dict(os.environ, {"OPENAI_API_KEY": "unit-test"}, clear=True)
        )
        self.chat = self.enterContext(patch("backend.navigation.agent.run"))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()
        self.trip = {
            "gate": "B267",
            "origin": "3F",
            "bag": False,
            "start_at": "2027-05-20T11:00+08:00",
            "cutoff_at": "2027-05-20T13:17+08:00",
        }
        self.plan = self.post("plan", self.trip)
        self.stages = self.plan["stages"]
        self.desk = next(s for s in self.stages if s["kind"] == "checkin")
        self.assertIn("G10", self.desk["name"])
        self.before = sum(
            s["walk_s"] + s["service_s"]
            for s in self.stages[: self.stages.index(self.desk)]
        )
        self.elapsed = self.before + 37
        self.tokens = {}

    def post(self, route, args):
        response = self.client.post("/api/v2/t2/" + route, json=args)
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()

    def cursor(self, offset=0):
        return {
            "stages": self.stages,
            "route_sig": self.plan["route_sig"],
            "spent_s": self.elapsed + offset,
            "delay_s": 120,
        }

    def ask(self, text):
        reply = self.post(
            "ask",
            dict(
                trip=self.trip,
                progress=self.cursor(),
                question=text,
                share_with_model=True,
                # A stale open facilities map cannot override the indoor red dot.
                position={"floor": "2F", "x": -20, "z": -26.25},
                live={
                    "clock": 1810782840000,
                    "eta": 1810787220000,
                    "stage": "3F · G10 人工值机",
                },
                **self.tokens,
            ),
        )
        self.assertTrue(reply.get("proposals"), reply["answer"])
        card = next(
            item
            for item in reply["proposals"]
            if item["candidate_id"] == reply["selected"]
        )
        self.tokens = {
            "candidates": [p["token"] for p in reply["proposals"]],
            "selected": reply["selected"],
        }
        return reply, card

    def confirm(self, card, offset=0):
        return self.post(
            "recalculate",
            {
                "trip": self.trip,
                "progress": self.cursor(offset),
                "proposal": card["token"],
            },
        )

    def test_b267_red_dot_interrupts_before_checkin_preserves_meal_and_delay(self):
        self.ask("我现在想在机场吃个饭，安检后")
        for text, minutes in [
            ("我肚子疼，现在想上厕所", 5),
            ("5分钟拉不完", 15),
            ("我现在就要上厕所", 15),
            ("停留改为10分钟", 10),
        ]:
            answer, card = self.ask(text)
            info = card["priority"]
            self.assertEqual(answer["priority"], info)
            self.assertEqual(sum("priority" in p for p in answer["proposals"]), 1)
            self.assertEqual(info["id"], "3F-wc")
            self.assertEqual(info["minutes"], minutes)
            self.assertLess(info["distance_m"], 100)
            self.assertIn("3F 无障碍卫生间", answer["answer"])
            self.assertIn("3F 无障碍卫生间", card["stages"][0])
            self.assertNotIn("安检排队", answer["answer"])
            self.assertTrue(card["needs_confirmation"])
        self.chat.assert_not_called()
        # The dot has walked three seconds more since the preview.
        applied = self.confirm(card, 3)
        after = applied["result"]["stages"]
        tasks = [s["kind"] for s in after]
        self.assertEqual(tasks.count("wc"), 1)
        self.assertLess(tasks.index("wc"), tasks.index("checkin"))
        self.assertLess(tasks.index("security"), tasks.index("food"))
        wc = after[tasks.index("wc")]
        self.assertEqual(wc["service_s"], 600)
        self.assertEqual(wc["path_xz"][-1], [-94, 79.75])
        self.assertEqual(wc["path_xz"][0], after[tasks.index("wc") - 1]["path_xz"][-1])
        self.assertAlmostEqual(wc["path_xz"][0][0], -112 + 88.8 * 40 / 196)
        self.assertEqual(
            after[tasks.index("checkin")]["service_s"], self.desk["service_s"]
        )
        self.assertEqual(after[tasks.index("security")]["service_s"], 540)
        self.assertEqual(applied["trip"]["stops"][1]["minutes"], 20)
        self.assertTrue(applied["trip"]["stops"][1]["after_security"])
        self.assertEqual(
            applied["result"]["schedule"]["margin_s"],
            137 * 60 - 120 - sum(s["walk_s"] + s["service_s"] for s in after),
        )

    def test_injury_priority_local_not_a_drugstore_or_claim_of_dispatch(self):
        self.ask("我现在想在机场吃个饭，安检后")
        answer, card = self.ask("我伤了需要找医疗处")
        self.chat.assert_not_called()
        self.assertIn("120", answer["answer"])
        self.assertIn("工作人员", answer["answer"])
        self.assertNotIn("已呼叫", answer["answer"])
        self.assertIn("急救", card["priority"]["name"])
        self.assertEqual(card["priority"]["floor"], "3F")
        future = self.confirm(card)["result"]["stages"]
        kinds = [s["kind"] for s in future]
        self.assertLess(kinds.index("pharmacy"), kinds.index("checkin"))
        self.assertIn("food", kinds)

    def test_location_only_and_cloud_current_task(self):
        answer = self.post(
            "ask",
            {
                "question": "最近的卫生间在哪里",
                "share_with_model": True,
                "position": {"floor": "3F", "x": -94, "z": 79.75},
            },
        )
        self.assertEqual(answer["priority"]["id"], "3F-wc")
        self.assertEqual(answer["priority"]["walk_s"], 0)
        self.assertNotIn("proposals", answer)
        self.chat.assert_not_called()
        query = t2.Question(
            trip=self.trip,
            question="现在在排队吗？",
            progress=self.cursor(),
            live={
                "clock": 1810782840000,
                "eta": 1810787220000,
                "stage": "3F · G10 人工值机",
            },
        )
        status = advisor.summary(query, t2.plan(query.trip))
        self.assertEqual(status["current_stage"], "前往 G10 人工值机 途中")

    def test_arrived_with_road_only_looks_up_a_facility_near_gate(self):
        last = self.stages[-1]
        x, z = last["path_xz"][-1]
        answer = self.post(
            "ask",
            {
                "question": "我现在就要上厕所",
                "trip": self.trip,
                "share_with_model": True,
                "position": {"floor": last["floor"], "x": x, "z": z},
                "road": {"mode": "taxi", "duration_s": 600},
                "live": {
                    "clock": 1810787220000,
                    "eta": 1810787220000,
                    "stage": "已到达登机口",
                },
            },
        )
        self.assertEqual(answer["priority"]["floor"], "2F")
        self.assertNotIn("proposals", answer)
        self.chat.assert_not_called()

    def test_urgent_help_does_not_wait_for_chat_rate_limit(self):
        url = "/api/v2/t2/ask"
        for _ in range(10):
            self.client.post(url, json={"question": "航站楼"}).raise_for_status()
        self.assertEqual(
            self.client.post(url, json={"question": "航站楼"}).status_code, 429
        )
        reply, card = self.ask("我在卫生间摔伤了，需要找医疗处")
        self.assertEqual(card["priority"]["kind"], "pharmacy")
        self.assertIn("120", reply["answer"])
        self.chat.assert_not_called()

    def test_full_list_keeps_space_for_immediate_needs(self):
        stops = [
            {"kind": kind, "minutes": 10}
            for kind in ["food", "cafe", "water", "charge", "shop", "family"]
        ]
        self.assertEqual(
            len(
                t2.Trip(
                    **self.trip,
                    stops=stops
                    + [
                        {"kind": "wc", "urgent": True, "minutes": 10},
                        {"kind": "pharmacy", "urgent": True, "minutes": 15},
                    ],
                ).stops
            ),
            8,
        )
        with self.assertRaises(ValueError):
            t2.Trip(**self.trip, stops=stops + [{"kind": "lounge", "minutes": 10}])

    def test_short_connection_does_not_recommend_skipping_urgent_care(self):
        from datetime import datetime

        eta = (
            int(datetime.fromisoformat(self.trip["cutoff_at"]).timestamp() * 1000)
            - 120000
        )
        _, card = self.ask("我受伤了，需要找医疗处")
        updated = self.confirm(card)
        answer = self.post(
            "ask",
            {
                "question": "来得及登机吗？",
                "trip": updated["trip"],
                "progress": {
                    "stages": updated["result"]["stages"],
                    "route_sig": updated["result"]["route_sig"],
                    "spent_s": self.elapsed,
                    "delay_s": 120,
                },
                "live": {
                    "clock": 1810782840000,
                    "eta": eta,
                    "stage": "3F · 医疗急救 · AED",
                },
            },
        )
        self.assertIn("紧急需求", answer["answer"])
        self.assertNotIn("跳过", answer["answer"])
