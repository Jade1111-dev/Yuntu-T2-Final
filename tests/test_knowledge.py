"""Check the local guide against the exported floor plan and Walk reference index."""

import json
import unittest
from collections import Counter
from pathlib import Path
from typing import get_args

from backend.navigation import agent_tools, knowledge, proposals, t2

# Only these 21 legacy codes are missing from the Walk reference. Their floor
# assignments are part of the illustrative Web layout, not surveyed data.
EXTRA = {
    **{f"A{i}": "1F" for i in range(60, 71)},
    "A144": "3F",
    **{f"A{i}": "4F" for i in (*range(155, 158), *range(162, 168))},
}


class T2Knowledge(unittest.TestCase):
    def answer(self, text, gate=""):
        hits = knowledge.search(text, gate)
        self.assertTrue(hits, text)
        self.assertLessEqual(len(hits), 3)
        self.assertTrue(hits[0]["url"].startswith("https://"))
        return knowledge.local_info(text, hits)

    def test_export_contains_walk_and_legacy_gates(self):
        web, study = knowledge._gates()
        self.assertEqual(len(study), 89)
        self.assertEqual(web, study | EXTRA)
        self.assertEqual(Counter(web.values()), {"1F": 16, "2F": 46, "3F": 31, "4F": 17})
        locations = [p for p in t2.graph()["walk_points"] if p["kind"] == "gate"]
        self.assertEqual(len(locations), 108)

        legacy = Path(__file__).resolve().parents[1] / "frontend/src/indoor/osm.json"
        points = json.loads(legacy.read_text(encoding="utf8"))["gates"]
        old = {
            part if part[0].isalpha() else p["ref"][0] + part
            for p in points
            for part in p["ref"].split(",")
        }
        self.assertEqual(len(old), 70)
        self.assertEqual(old - study.keys(), EXTRA.keys())
        self.assertEqual(old | study.keys(), web.keys())

    def test_lookups_track_every_code_including_shared_labels(self):
        web, study = knowledge._gates()
        for code, floor in web.items():
            with self.subTest(code=code):
                answer = self.answer(f"{code} 这个登机口在几楼？")
                self.assertIn(f"{code} 登机口在 {floor}", answer)
                self.assertIn("未经现场实测", answer)
                self.assertEqual("与 T2 Walk 一致" in answer, code in study)
                self.assertEqual("仅按 Web 演示设置" in answer, code in EXTRA)

    def test_gate_level_does_not_follow_letter(self):
        self.assertIn("B155 登机口在 4F", self.answer("B155"))
        self.assertIn("A50 登机口在 1F", self.answer("A 50 在几层"))
        self.assertIn("B253 登机口在 2F", self.answer("What floor is my gate on?", "B253"))
        for code in ("B255", "B256", "B269", "B270"):
            self.assertIn(f"{code} 登机口在 2F", self.answer(f"Where is gate {code}?"))
        current = self.answer("Ａ１４５ 在 4F 吗？")
        self.assertIn("A145 登机口在 3F", current)
        self.assertNotIn("4F", current)
        pairs = self.answer("B155 和 B156 登机口分别在哪层？")
        self.assertIn("B155 登机口在 4F", pairs)
        self.assertIn("B156 登机口在 3F", pairs)
        self.assertIn("未收录 B998", self.answer("B998 在几楼", "A145"))

    def test_checkin_counters_are_not_gate_positions(self):
        for text in ("白云 T2 值机在几楼？", "What floor is check-in on?", "托运在哪一层？"):
            self.assertIn("3F 出发大厅", self.answer(text), text)
        self.assertIn("13 个值机岛", self.answer("T2 有几个值机岛"))
        self.assertIn("3F", self.answer("H 岛在哪里"))
        self.assertIn("3F", self.answer("H08 在哪一层"))
        self.assertIn("未收录", self.answer("H98 在哪一层"))
        info = self.answer("B253 的旅客在哪层值机？")
        self.assertIn("3F 出发大厅", info)
        self.assertIn("B253 登机口在 2F", info)

    def test_evidence_and_floor_scope(self):
        self.assertIn("国际", knowledge.search("登机流程", "A152")[0]["title"])
        self.assertIn("国内", knowledge.search("登机流程", "B268")[0]["title"])
        self.assertIn("轮椅", knowledge.search("step-free route")[0]["title"])
        self.assertIn("远机位", self.answer("1F 是到达层吗"))
        self.assertIn("中转", self.answer("2F 有什么"))
        self.assertIn("东侧", self.answer("3F 有哪些登机口"))
        self.assertIn("中庭", self.answer("4F 的布局"))
        for text in ("A 和 B 这两层长得那么像吗？", "2F 和 4F 长得一样吗？"):
            comparison = self.answer(text)
            self.assertIn("两侧指廊", comparison)
            self.assertIn("中庭", comparison)
            self.assertNotIn("同一外轮廓", comparison)
        self.assertIn("地铁", self.answer("B1 在哪里？"))
        self.assertIn("停车", self.answer("B2 在哪里？"))

    def test_no_unsupported_policy_or_real_time_answer(self):
        for question in ("托运行李限重多少公斤？", "Can I get a visa?", "H08 值机截止时间？"):
            self.assertEqual(knowledge.search(question), [])
            self.assertIn("核实", knowledge.local_info(question, []))
        self.assertIsNone(knowledge.LIMITS.search("How much time do I have for coffee?"))
        self.assertEqual(knowledge.search("没什么"), [])

    def test_all_exported_amenities_have_stop_types_and_labels(self):
        kinds = {p["kind"] for p in t2.graph()["amenities"]}
        self.assertEqual(kinds, set(get_args(agent_tools.FacilityKind)))
        self.assertEqual(kinds, set(proposals.STOPS))
