"""Immediate facility requests are separate from future visits and queue reports."""

import unittest

from backend.navigation.intent import parse, urgent


class UrgentIntentTest(unittest.TestCase):
    def test_immediate_restroom_even_when_queuing_or_revisiting(self):
        for text in (
            "我肚子疼，现在想上厕所",
            "我现在就要上厕所",
            "带我去最近的卫生间",
            "找洗手间",
            "厕所在哪？",
            "现在先上厕所，之后再值机",
            "我还在排队，急着上厕所",
            "我在咖啡店，现在想上厕所",
            "我刚才上过厕所了，现在又想去",
            "我内急！",
            "Where is the nearest accessible restroom?",
            "I have to pee",
            "I’m at the coffee shop, find a restroom",
            "I am in the check-in queue and need a bathroom now.",
            "I already went to the restroom, but need to go again.",
        ):
            with self.subTest(text=text):
                self.assertEqual(urgent(text), ("wc", None))

    def test_emergency_care_not_medicine_shopping(self):
        for text in (
            "我伤了需要找医疗处",
            "我在值机排队，突然受伤了，找医疗处",
            "最近的急救站在哪？",
            "我在厕所摔伤了，需要找医疗处",
            "我在餐厅受伤了",
            "Someone is injured in the restroom, find first aid",
            "我需要找医生",
            "I've been injured. Please find first aid.",
            "I need medical help now.",
        ):
            self.assertEqual(urgent(text, "wc"), ("pharmacy", None), text)
        for text in ("我要买药", "药房在哪", "急需去药店", "Find the nearest pharmacy"):
            self.assertIsNone(urgent(text, "pharmacy"), text)
        self.assertEqual(parse("我想买药")[1]["changes"]["add_stops"], [{"kind": "pharmacy"}])

    def test_other_facilities_need_an_immediate_request(self):
        for text, kind in (
            ("现在就要去母婴室", "family"),
            ("我急需喝口水", "water"),
            ("请找最近的特殊旅客服务台", "access"),
            ("手机没电了，急需充电", "charge"),
            ("Where is the nearest information desk?", "info"),
            ("I need a nursing room right now", "family"),
            ("I need drinking water immediately", "water"),
        ):
            self.assertEqual(urgent(text, "wc"), (kind, None), text)
        for text in ("我想去母婴室", "喝水", "想去充电", "请找附近咖啡厅", "I need lunch now"):
            self.assertIsNone(urgent(text, "wc"), text)

    def test_context_only_carries_a_verified_topic(self):
        for text, total in (
            ("我现在就要上", None),
            ("改成15分钟", 15),
            ("停留改为10分钟", 10),
            ("请帮我把停留时间改成十五分钟", 15),
            ("５ 分钟拉不完", -1),
            ("5分钟不够", -1),
            ("五分钟不够，改成一刻钟", 15),
            ("I need to go right now", None),
            ("Make it fifteen minutes.", 15),
            ("Five minutes isn’t enough", -1),
            ("I can't finish in 5 minutes", -1),
            ("5 minutes isn't enough, make it 10 minutes", 10),
        ):
            with self.subTest(text=text):
                self.assertIsNone(urgent(text))
                self.assertIsNone(urgent(text, "food"))
                self.assertEqual(urgent(text, "wc"), ("wc", total))
        self.assertEqual(urgent("停留改为12分钟", "family"), ("family", 12))
        self.assertEqual(urgent("现在需要上厕所，留十分钟", "water"), ("wc", 10))
        self.assertEqual(urgent("I need the restroom for 15 min"), ("wc", 15))

    def test_no_priority_for_other_commands_or_ambiguous_durations(self):
        for text in (
            "取消厕所停留",
            "我不需要去厕所了",
            "我刚去过厕所了",
            "停留改为-5分钟",
            "我想上厕所1.5分钟",
            "去卫生间5到10分钟",
            "改成121分钟",
            "洗手间排队还要10分钟",
            "安检还要等5分钟",
            "登机时间不够",
            "厕所收费吗",
            "急救站有什么规定？",
            "等会再去厕所",
            "十五分钟后去卫生间",
            "先上厕所然后去咖啡厅停留十分钟",
            "取消咖啡，去厕所",
            "No toilets",
            "Don't take me to the bathroom",
            "Cancel the toilet break",
            "Are the restrooms open?",
            "Do I have to wait 5 minutes for the bathroom?",
            "I want to go to the bathroom in five minutes",
            "First use the restroom, then get a coffee",
        ):
            with self.subTest(text=text):
                self.assertIsNone(urgent(text, "wc"))

    def test_planning_after_security_does_not_preempt_the_current_need(self):
        for text, kind in (
            ("我现在想在机场吃个饭，安检后", "food"),
            ("我想过完安检再去厕所", "wc"),
            ("安检后去洗手间", "wc"),
            ("I want lunch after security", "food"),
            ("I need the restroom after security", "wc"),
        ):
            with self.subTest(text=text):
                self.assertIsNone(urgent(text, "wc"))
                self.assertEqual(
                    parse(text),
                    (
                        "simulate_plan",
                        {"changes": {"add_stops": [{"kind": kind, "after_security": True}]}},
                    ),
                )
        self.assertEqual(
            parse("我想先去厕所，安检后去吃饭")[1]["changes"]["add_stops"],
            [{"kind": "wc"}, {"kind": "food", "after_security": True}],
        )
        self.assertEqual(
            parse("我现在想在机场吃个饭")[1]["changes"]["add_stops"], [{"kind": "food"}]
        )


if __name__ == "__main__":
    unittest.main()
