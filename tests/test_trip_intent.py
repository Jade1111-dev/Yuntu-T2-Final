"""Pre-trip intent drafts with local processing and synthetic model responses."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend import deepseek, main

ENDPOINT = "/api/v2/t2/intent"
COFFEE = {"kind": "cafe", "minutes": 10}
MEAL = {"kind": "food", "minutes": 20}
DUTY = {"id": "general", "minutes": 15}


def completion(data):
    return httpx.Response(
        200,
        request=httpx.Request("POST", deepseek.OPENAI),
        json={"choices": [{"message": {"content": json.dumps(data, ensure_ascii=False)}}]},
    )


class DraftIntentTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "draft.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.upstream = self.enterContext(patch("backend.navigation.trip_intent.httpx.post"))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def edit(self, message, *, clarify=False, **kwargs):
        response = self.client.post(ENDPOINT, json={"message": message, **kwargs})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        data = response.json()
        self.assertEqual(set(data), {"stops", "shops", "source", "message", "needs_clarification"})
        self.assertIs(data["needs_clarification"], clarify, data)
        return data

    def test_before_gate_and_timed_phrases(self):
        for message in (
            "我想先喝杯咖啡，停留10分钟，再去用餐20分钟，最后逛免税店一刻钟",
            "喝咖啡十分钟、吃饭二十分钟和免税店15分钟",
            "coffee for ten minutes, lunch and duty-free shopping",
            "10分钟买杯拿铁，吃个午饭，逛免税店",
        ):
            with self.subTest(message=message):
                draft = self.edit(message, gate="", ai=True)
                self.assertEqual(draft["source"], "local")
                self.assertEqual(draft["stops"], [COFFEE, MEAL])
                self.assertEqual(draft["shops"], [DUTY])
                self.assertIn("国际", draft["message"])
        conditional = self.edit("如果时间够想喝咖啡、逛免税店")
        self.assertEqual(conditional["stops"], [COFFEE])
        self.assertEqual(conditional["shops"], [DUTY])
        self.upstream.assert_not_called()

    def test_edit_preserves_unmentioned_options_and_does_not_add_duplicates(self):
        cafe = {**COFFEE, "id": "2F-cafe", "after_security": True}
        stop = {"kind": "water", "minutes": 4}
        shop = {"id": "tumi", "minutes": 18}
        draft = {"stops": [cafe, stop], "shops": [shop]}
        changed = self.edit("咖啡改成15分钟，再去用餐20分钟", **draft)
        self.assertEqual(changed["stops"], [{**cafe, "minutes": 15}, stop, MEAL])
        self.assertEqual(changed["shops"], [shop])
        self.assertEqual(self.edit("喝咖啡", **draft)["stops"], draft["stops"])
        self.assertEqual(
            self.edit("免税店停留改为半个小时", **draft)["shops"], [{**shop, "minutes": 30}]
        )
        for text in ("不用喝咖啡了", "不再喝咖啡", "取消咖啡", "skip coffee"):
            self.assertEqual(self.edit(text, **draft)["stops"], [stop])
        self.assertEqual(self.edit("把咖啡换成吃饭", **draft)["stops"], [stop, MEAL])
        self.assertEqual(self.edit("不要免税", **draft)["shops"], [])
        self.assertEqual(self.edit("取消咖啡和接水", **draft)["stops"], [])
        self.assertEqual(self.edit("取消午餐和喝咖啡", stops=[MEAL, cafe])["stops"], [])
        self.assertEqual(self.edit("改成5分钟", stops=[cafe])["stops"], [{**cafe, "minutes": 5}])
        self.assertEqual(self.edit("改成5分钟", **draft, clarify=True)["stops"], draft["stops"])
        self.assertEqual(self.edit("直接去登机口", **draft)["stops"], [])
        self.assertEqual(self.edit("直接去登机口", **draft)["shops"], [])

    def test_security_qualifier_and_other_facilities(self):
        sample = self.edit("过了安检想吃点东西，再留 10 分钟买杯咖啡。")
        self.assertEqual(
            sample["stops"], [{**MEAL, "after_security": True}, {**COFFEE, "after_security": True}]
        )
        route = self.client.post(
            "/api/v2/t2/plan",
            json={
                "gate": "B268",
                "origin": "3F",
                "stops": sample["stops"],
                "shops": sample["shops"],
                "start_at": "2027-01-02T08:00:00+08:00",
                "cutoff_at": "2027-01-02T12:00:00+08:00",
            },
        )
        route.raise_for_status()
        stages = [s for s in route.json()["stages"] if s["kind"] in {"security", "food", "cafe"}]
        self.assertEqual([s["kind"] for s in stages], ["security", "food", "cafe"])
        self.assertEqual([s["service_s"] for s in stages[1:]], [1200, 600])
        data = self.edit("先去洗手间，再去母婴室，安检后喝咖啡和给手机充电各10分钟")
        self.assertEqual([s["kind"] for s in data["stops"]], ["wc", "family", "cafe", "charge"])
        self.assertFalse(data["stops"][0].get("after_security", False))
        self.assertTrue(all(s["after_security"] for s in data["stops"][2:]))
        multiple = self.edit("休息室和喝咖啡各一刻钟，便利店，问询台，接水，药房")
        self.assertEqual(
            [s["kind"] for s in multiple["stops"]],
            ["lounge", "cafe", "shop", "info", "water", "pharmacy"],
        )
        self.assertEqual([s["minutes"] for s in multiple["stops"][:2]], [15, 15])

    def test_domestic_mixed_and_duty_only(self):
        only = self.edit("逛免税店", gate="B268", clarify=True)
        self.assertFalse(only["shops"])
        self.assertIn("国内", only["message"])
        mixed = self.edit("吃个饭，再去免税店买香水", gate="B268", shops=[DUTY])
        self.assertEqual(mixed["stops"], [MEAL])
        self.assertEqual(mixed["shops"], [])
        visits = self.edit("免税店买香水10分钟、去 COACH 20分钟", gate="A145")
        self.assertEqual(
            visits["shops"], [{"id": "beauty", "minutes": 10}, {"id": "coach", "minutes": 20}]
        )
        self.assertEqual(
            self.edit("不去 COACH", shops=visits["shops"])["shops"], visits["shops"][:1]
        )

    def test_ambiguous_invalid_or_too_many_changes_preserve_original(self):
        for text in (
            "你好",
            "天气如何",
            "喝咖啡还是吃饭",
            "吃饭，不要取消咖啡，免税店61分钟",
            "吃饭-10分钟",
            "喝咖啡12.5分钟",
            "吃饭121分钟",
            "咖啡5到10分钟",
            "吃饭、咖啡、母婴室、协助服务、药房、休息室、充电",
        ):
            with self.subTest(message=text):
                data = self.edit(text, clarify=True, stops=[COFFEE], shops=[DUTY])
                self.assertEqual((data["stops"], data["shops"]), ([COFFEE], [DUTY]))

    def test_session_schema_and_directory_validation(self):
        for extra in (
            {"message": " "},
            {"message": "a" * 601},
            {"gate": "A999"},
            {"ai": 1},
            {"key": "secret-marker"},
            {"stops": [COFFEE, COFFEE]},
            {"stops": [{**COFFEE, "urgent": True}]},
            {"stops": [{**COFFEE, "id": "secret-marker"}]},
            {"stops": [{**COFFEE, "id": "3F-wc"}]},
            {"shops": [DUTY, DUTY]},
            {"shops": [{"id": "nonexistent", "minutes": 5}]},
        ):
            response = self.client.post(ENDPOINT, json={"message": "吃午饭", **extra})
            self.assertEqual(response.status_code, 422)
            self.assertNotIn("secret-marker", response.text)
        self.client.cookies.clear()
        self.assertEqual(self.client.post(ENDPOINT, json={"message": "咖啡"}).status_code, 401)
        self.upstream.assert_not_called()

    def test_consent_grounding_and_campus_quota(self):
        os.environ.update(
            RBCC_OFFLINE="0",
            RBCC_CAMPUS="1",
            RBCC_CHAT_USER_DAILY_LIMIT="1",
            OPENAI_API_KEY="test-private-key",
        )
        self.edit("喝咖啡", ai=False)
        self.upstream.assert_not_called()
        self.upstream.return_value = completion(
            {"mentions": [{"phrase": "垫吧垫吧", "target": "food"}]}
        )
        message = "安检后垫吧垫吧，停留15分钟"
        cafe = {**COFFEE, "id": "2F-cafe"}
        result = self.edit(message, ai=True, gate="A145", stops=[cafe])
        self.assertEqual(result["source"], "ai")
        self.assertEqual(
            result["stops"], [cafe, {"kind": "food", "minutes": 15, "after_security": True}]
        )
        payload = self.upstream.call_args.kwargs["json"]
        self.assertIs(payload["store"], False)
        self.assertEqual(payload["messages"][-1], {"role": "user", "content": message})
        for key in ("test-private-key", "2F-cafe", "A145"):
            self.assertNotIn(key, json.dumps(payload) + result["message"])
        blocked = self.edit("喝咖啡", ai=True)
        self.assertEqual((blocked["source"], blocked["stops"]), ("local", [COFFEE]))
        self.assertIn("额度", blocked["message"])
        self.upstream.assert_called_once()

    def test_model_cannot_invent_visits_execute_commands_or_leak_text(self):
        os.environ.update(RBCC_OFFLINE="0", DEEPSEEK_API_KEY="secret-marker")
        for output in (
            {"mentions": [{"phrase": "吃饭", "target": "food"}]},
            {"mentions": [{"phrase": "咖啡", "target": "food"}]},
            {"mentions": [{"phrase": "咖啡", "target": "secret-marker"}]},
            {"mentions": [{"phrase": "咖啡", "target": "cafe", "minutes": 80}]},
            {"message": "secret-marker", "gate": "A145", "stops": []},
            "secret-marker",
        ):
            self.upstream.return_value = completion(output)
            data = self.edit("喝咖啡", ai=True, stops=[MEAL])
            self.assertEqual(data["source"], "local")
            self.assertEqual(data["stops"], [MEAL, COFFEE])
            self.assertNotIn("secret-marker", json.dumps(data))
        self.upstream.side_effect = httpx.TimeoutException("secret-marker")
        self.assertEqual(self.edit("不喝咖啡", ai=True, stops=[COFFEE])["stops"], [])
