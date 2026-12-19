"""Offline commands for the T2 assistant, including local-Q&A fallbacks."""

import unittest

from backend.navigation.intent import parse


class IntentTests(unittest.TestCase):
    def plan(self, message, **changes):
        self.assertEqual(parse(message), ("simulate_plan", {"changes": changes}), message)

    def test_shortcuts_and_natural_requests(self):
        for text in ("我想先去买杯咖啡", "我想喝咖啡", "Grab a coffee", "请帮我加一站咖啡"):
            self.plan(text, add_stops=[{"kind": "cafe"}])
        for text in (
            "带我去最近的咖啡店停留10分钟",
            "加一站咖啡，停留10分钟",
            "我想买杯咖啡，停留十分钟。",
            "Take me to the nearest coffee shop for 10 min.",
            "Add a ten-minute coffee break",
        ):
            self.plan(text, add_stops=[{"kind": "cafe", "minutes": 10}])
        for text in ("带我去厕所", "先上个洗手间", "I need the restroom"):
            self.plan(text, add_stops=[{"kind": "wc"}])

    def test_sequential_visits(self):
        self.plan(
            "我想上厕所，然后去咖啡厅，停留十五分钟",
            add_stops=[
                {"kind": "wc"},
                {"kind": "cafe", "minutes": 15},
            ],
        )
        self.plan(
            "先去母婴室停留20分钟，再去接水两分钟，最后去充电",
            add_stops=[
                {"kind": "family", "minutes": 20},
                {"kind": "water", "minutes": 2},
                {"kind": "charge"},
            ],
        )
        self.plan(
            "Add lunch for half an hour, then a lounge for 20 min",
            add_stops=[
                {"kind": "food", "minutes": 30},
                {"kind": "lounge", "minutes": 20},
            ],
        )
        self.plan("我想去药房和便利店", add_stops=[{"kind": "pharmacy"}, {"kind": "shop"}])

    def test_update_cancel_or_replace(self):
        self.plan("咖啡改成5分钟", add_stops=[{"kind": "cafe", "minutes": 5}])
        self.plan("改为一刻钟", add_stops=[{"kind": "last", "minutes": 15}])
        self.plan("取消停留时间", add_stops=[{"kind": "last", "minutes": 0}])
        self.plan("取消上一个停留", remove_stops=["last"])
        self.plan("取消咖啡", remove_stops=["cafe"])
        self.plan("不喝咖啡了，带我去洗手间", remove_stops=["cafe"], add_stops=[{"kind": "wc"}])
        self.plan("Skip coffee and lunch", remove_stops=["cafe", "food"])
        self.plan("取消所有停留", clear_stops=True)

    def test_shops(self):
        self.plan("带我去免税店", shops=[{"id": "general", "minutes": 10}])
        self.plan(
            "先去 TUMI 逛一刻钟，接着去 COACH 逛5分钟",
            shops=[
                {"id": "tumi", "minutes": 15},
                {"id": "coach", "minutes": 5},
            ],
        )
        self.plan("取消免税店", shops=[])

    def test_conditions(self):
        self.assertEqual(parse("登机口改成Ｂ２５３"), ("simulate_gate_change", {"gate": "B253"}))
        self.assertEqual(
            parse("Change my gate to A152"), ("simulate_gate_change", {"gate": "A152"})
        )
        self.plan("没有托运行李，改到 H 岛，登机口改成B253", bag=False, island="H", gate="B253")
        self.plan("已经在线值机，我有托运行李", bag=True, online=True)
        self.plan("我没值机，自动选择值机岛", island="auto", online=False)
        self.plan("改走直梯", step_free=True, stairs=False)
        self.plan("不走楼梯", step_free=True, stairs=False)
        self.plan("Take the stairs", step_free=False, stairs=True)
        self.plan("改走扶梯", step_free=False, stairs=False)
        self.plan("请预留二十五分钟", buffer_min=25)

    def test_motion_and_current_task(self):
        for text in ("先停一下", "暂停步行", "Please stop walking"):
            self.assertEqual(parse(text), ("set_motion", {"action": "hold"}), text)
        for text in ("继续赶路", "恢复步行", "Resume"):
            self.assertEqual(parse(text), ("set_motion", {"action": "resume"}), text)
        for task, phrases in {
            "current": ("这一步完成了", "我办完了"),
            "break": ("跳过这次休息", "Skip break"),
            "security": ("我已过安检", "I cleared security"),
            "checkin": ("值机完成了", "Check-in done"),
            "bag": ("我已经办好托运", "Bag drop complete"),
        }.items():
            for text in phrases:
                self.assertEqual(parse(text), ("report_progress", {"task": task}), text)
        for text in ("安检还要排队8分钟", "还要等8分钟", "Wait 8 minutes"):
            self.assertEqual(parse(text), ("report_wait", {"minutes": 8}), text)

    def test_proposal_controls(self):
        self.assertEqual(parse("比较方案"), ("compare_plans", {}))
        self.assertEqual(parse("Preview plan"), ("preview_plan", {}))
        self.assertEqual(parse("确认采用这个方案"), ("apply_plan", {}))
        self.assertEqual(parse("Apply this plan"), ("apply_plan", {}))
        self.assertEqual(parse("不应用"), ("dismiss_plan", {}))
        self.assertEqual(parse("保留原路线"), ("dismiss_plan", {}))

    def test_general_questions_stay_with_advisor(self):
        for message in (
            "我想知道咖啡店在哪",
            "我想找咖啡店",
            "附近的咖啡店",
            "还能喝咖啡吗？",
            "咖啡？",
            "找洗手间",
            "先去哪儿？",
            "怎么开始规划？",
            "打车还是地铁？",
            "还剩多少时间",
            "来得及登机吗？",
            "找 H08",
            "我要借轮椅",
            "最近的行李车",
            "归还轮椅",
            "无障碍卫生间",
            "有托运怎么办",
            "我在咖啡店",
            "我已经等了10分钟",
            "我需要改签",
            "确认一下目前的路线",
            "不要确认",
            "不要改到 B253",
            "Don't change my gate to A152",
            "Do not add coffee",
            "取消登机",
            "What if I want coffee?",
            "Find a coffee shop",
            "Can I have coffee",
            "Where is gate A152?",
            "Tell me how to apply this plan",
            "Don't apply",
            "I want to know about coffee",
            "Hello",
        ):
            with self.subTest(message=message):
                self.assertIsNone(parse(message))

    def test_unusable_duration_does_not_request_a_default_visit(self):
        for text in (
            "去咖啡店停留-2分钟",
            "去咖啡店停留1.5分钟",
            "去咖啡店停留5到10分钟",
            "加一站咖啡，停留121分钟",
            "逛免税店0分钟",
            "去 TUMI 逛 61 分钟",
            "Add coffee for 5 or 15 min",
            "改为3小时",
        ):
            self.assertIsNone(parse(text), text)
