"""Exercise the T2 tool protocol with synthetic completions. No network or credentials."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

import httpx
from fastapi.testclient import TestClient

from backend import deepseek, main
from backend.navigation import agent, agent_tools, t2

CONFIG = (deepseek.OPENAI, "test-model", "private-key")
GUIDE = [{"title": "T2 出发指南", "excerpt": "入楼初检后仍要接受旅客安检。"}]


def tool(uid, name, **args):
    return {
        "type": "function",
        "id": uid,
        "function": {"name": name, "arguments": json.dumps(args)},
    }


def reply(*calls, text=None):
    message = {"content": text, "tool_calls": list(calls)}
    return httpx.Response(
        200,
        json={"choices": [{"message": message}]},
        request=httpx.Request("POST", deepseek.OPENAI),
    )


class AgentTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.trip = t2.Trip(
            gate="B251",
            origin="3F",
            bag=False,
            step_free=True,
            start_at="2026-12-21T10:22:00+08:00",
            cutoff_at="2026-12-21T12:45:00+08:00",
        )
        cls.result = t2.plan(cls.trip)

    def setUp(self):
        self.session = Mock()
        self.session.context.return_value = {
            "selected": "p1",
            "candidates": [{"candidate_id": "p1", "profile": {"user_id": "private-user"}}],
        }
        self.session.call.return_value = {
            "candidate_id": "p2",
            "margin_s": 900,
            "route_sig": "private-signature",
            "summary": "咖啡 10 分钟",
            "stages": ["H11 低位值机"],
            "position": [-85.5, 124.5],
        }
        self.post = self.enterContext(patch.object(httpx, "post"))
        self.search = self.enterContext(patch.object(agent_tools, "retrieve", return_value=GUIDE))

    def ask(self, *responses, text="能喝杯咖啡吗？"):
        self.post.side_effect = responses
        q = t2.Question(
            question=text,
            trip=self.trip,
            flight_number="CZ123",
            position={"floor": "3F", "x": -85.5, "z": 124.5},
            share_with_model=True,
            candidates=["private-token"],
        )
        return agent.run(q, self.result, CONFIG, self.session)

    def outputs(self):
        messages = self.post.call_args.kwargs["json"]["messages"]
        return {
            m["tool_call_id"]: json.loads(m["content"]) for m in messages if m["role"] == "tool"
        }

    def test_simple_question_has_sources_and_no_side_effects(self):
        self.assertEqual(self.ask(reply(text="请预留排队时间。")), "请预留排队时间。")
        self.search.assert_called_once_with("能喝杯咖啡吗？", "B251")
        body = self.post.call_args.kwargs["json"]
        self.assertFalse(body["store"])
        self.assertFalse(self.post.call_args.kwargs["follow_redirects"])
        self.assertIn("T2 出发指南", body["messages"][0]["content"])
        self.assertEqual({t["function"]["name"] for t in body["tools"]}, set(agent_tools.REGISTRY))
        self.assertNotIn("$ref", str(body["tools"]))
        self.session.call.assert_not_called()

    def test_native_lookups_use_current_model_and_cite_policy(self):
        self.ask(
            reply(
                tool("a", "get_journey_context"),
                tool("b", "list_flights"),
                tool("c", "get_flight_info", flight="CZ123"),
                tool("d", "get_facility_info", type="cafe", floor="2F"),
                tool("e", "search_airport_policy", query="安检"),
                tool("f", "get_flight_info", flight="ZZ999"),
            ),
            reply(text="请查看指引。"),
        )
        results = self.outputs()
        self.assertEqual(results["a"]["alternatives"]["selected"], "p1")
        self.assertEqual(results["b"]["flights"][0]["flight"], "CZ123")
        self.assertEqual(results["c"]["gate"], "B251")
        self.assertEqual(results["c"]["gate_floor"], "2F")
        self.assertEqual(results["a"]["journey"]["gate_floor"], "2F")
        self.assertIn("2F-cafe", results["d"]["stations"])
        self.assertEqual(results["e"]["sources"], GUIDE)
        self.assertIn("error", results["f"])
        self.search.assert_called_with("安检", "B251")
        self.session.cite.assert_called_once_with(GUIDE)
        self.session.call.assert_not_called()
        self.assertEqual(len(self.post.call_args_list[0].kwargs["json"]["messages"]), 2)

    def test_compare_and_select_only_require_confirmation(self):
        changes = {"add_stops": [{"kind": "cafe", "minutes": 10}]}
        answer = self.ask(
            reply(tool("1", "simulate_plan", changes=changes, base="formal")),
            reply(tool("2", "compare_plans")),
            reply(tool("3", "preview_plan", candidate_id="p2")),
            reply(tool("4", "apply_plan", candidate_id="p2")),
            reply(text="已经应用。"),
        )
        self.assertEqual(
            self.session.call.call_args_list,
            [
                call("simulate_plan", {"changes": changes, "base": "formal"}),
                call("compare_plans", {}),
                call("preview_plan", {"candidate_id": "p2"}),
                call("apply_plan", {"candidate_id": "p2"}),
            ],
        )
        self.assertIn("界面确认", answer)
        self.assertNotIn("已经应用", answer)
        self.assertTrue(self.outputs()["4"]["needs_confirmation"])
        self.assertEqual(self.trip.stops, [])
        for request in self.post.call_args_list:
            history = str(request.kwargs["json"]["messages"])
            for forbidden in ("private-", "-85.5", "124.5", "path_xz", "低位值机", "无障碍通道"):
                self.assertNotIn(forbidden, history)

    def test_profile_and_live_actions_are_only_proposals(self):
        answer = self.ask(
            reply(
                tool("1", "update_profile", changes={"bag": True, "buffer_min": 15}),
                tool("2", "report_wait", minutes=4),
                tool("3", "report_progress", task="security"),
                tool("4", "simulate_gate_change", gate="B253"),
                tool("5", "set_motion", action="hold"),
            ),
            reply(text="Please review."),
            text="Show me options",
        )
        self.assertIn("confirm", answer)
        self.assertEqual(self.session.call.call_count, 5)
        self.assertTrue(all(value["needs_confirmation"] for value in self.outputs().values()))

    def test_untrusted_arguments_and_unknown_tools_never_dispatch(self):
        self.ask(
            reply(
                tool("a", "report_wait", minutes=True),
                tool("b", "commit_plan"),
                tool("c", "simulate_plan", changes={"add_stops": [{"kind": "wc", "minutes": 121}]}),
                tool("d", "apply_plan", candidate_id="p1", confirmed=True),
            ),
            reply(text="请核实时间。"),
        )
        self.assertTrue(all("error" in entry for entry in self.outputs().values()))
        self.session.call.assert_not_called()

    def test_malformed_batch_and_protocol_are_never_executed(self):
        valid = tool("a", "report_wait", minutes=4)
        for invalid in (reply(valid, {"id": "bad"}), reply(valid, text="<｜｜DSML｜｜ calls>")):
            self.assertEqual(self.ask(invalid, reply(text="安全回复")), "安全回复")
        self.session.call.assert_not_called()
        with self.assertRaises(ValueError):
            self.ask(reply(text="<tool_calls>"), reply(text="<tool_calls>"))

    def test_last_round_disallows_more_operations(self):
        self.ask(
            *[reply(tool(str(i), "get_journey_context")) for i in range(agent.MAX_ROUNDS - 1)],
            reply(text="请核对登机口。"),
        )
        self.assertEqual(self.post.call_args.kwargs["json"]["tool_choice"], "none")
        with self.assertRaises(ValueError):
            self.ask(
                reply(*(tool(str(i), "get_journey_context") for i in range(agent.MAX_CALLS + 1)))
            )

    def test_no_consent_or_expired_budget(self):
        with self.assertRaises(ValueError):
            agent.run(t2.Question(question="Hi"), None, CONFIG, self.session)
        with (
            patch.object(agent, "monotonic", side_effect=[0, agent.TIME_BUDGET + 1]),
            self.assertRaises(ValueError),
        ):
            self.ask()
        self.post.assert_not_called()


class AgentFlowTest(unittest.TestCase):
    """No mocks below the model HTTP boundary: use the real solver, guest, tokens and API."""

    def setUp(self):
        self.trip = {
            "gate": "B251",
            "origin": "3F",
            "start_at": "2026-12-21T10:22:00+08:00",
            "cutoff_at": "2026-12-21T12:45:00+08:00",
        }
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(main, "DB", Path(temp) / "agent.sqlite"))
        self.enterContext(patch.dict(os.environ, {"DEEPSEEK_API_KEY": "mock-key"}, clear=True))
        self.provider = self.enterContext(patch.object(httpx, "post"))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def endpoint(self, path, body, expected=200):
        result = self.client.post("/api/v2/t2/" + path, json=body)
        self.assertEqual(result.status_code, expected, result.text[:150])
        return result.json()

    def ask(self, question, *responses, **options):
        self.provider.side_effect = responses
        request = {"question": question, "trip": self.trip, "share_with_model": True, **options}
        return self.endpoint("ask", request)

    def test_draft_recall_confirm_and_reject_tampering(self):
        question = "加一站咖啡，停留 8 分钟。"
        draft = self.ask(
            question,
            reply(
                tool("s", "simulate_plan", changes={"add_stops": [{"kind": "cafe", "minutes": 8}]})
            ),
            reply(text="可以顺路停留。"),
        )
        self.assertNotIn("local", draft)
        token = draft["proposals"][0]["token"]
        self.assertIn("界面确认", draft["answer"])
        recall = self.ask(
            "再说一下刚才的方案，我想用它。",
            reply(tool("a", "get_journey_context")),
            reply(tool("b", "apply_plan", candidate_id=draft["selected"])),
            reply(text="咖啡停留 8 分钟。"),
            history=[{"question": question, "answer": draft["answer"]}],
            candidates=[token],
            selected=draft["selected"],
        )
        self.assertNotIn("local", recall)
        self.assertEqual(recall["selected"], draft["selected"])
        body = self.provider.call_args.kwargs["json"]
        self.assertEqual(body["thinking"]["type"], "disabled")
        history = body["messages"]
        self.assertEqual(history[1]["content"], question)
        context = next(json.loads(m["content"]) for m in history if m.get("tool_call_id") == "a")
        self.assertIn("咖啡 8 分钟", context["alternatives"]["candidates"][0]["summary"])
        self.assertNotIn(token, str(history))
        self.assertNotIn("path_xz", str(history))
        self.assertNotIn("result", recall)
        self.assertNotIn("cafe", [s["kind"] for s in self.endpoint("plan", self.trip)["stages"]])
        signed = recall["proposals"][0]["token"]
        confirm = {"trip": self.trip, "proposal": signed}
        self.endpoint("recalculate", {**confirm, "proposal": signed + "0"}, 409)
        self.endpoint("recalculate", {**confirm, "trip": {**self.trip, "gate": "B253"}}, 409)
        accepted = self.endpoint("recalculate", confirm)
        visits = [s for s in accepted["result"]["stages"] if s["kind"] == "cafe"]
        self.assertEqual([s["service_s"] for s in visits], [480])
        self.assertEqual(accepted["trip"]["gate"], self.trip["gate"])
        self.client.post("/api/auth/guest").raise_for_status()
        self.endpoint("recalculate", confirm, 409)

    def test_selected_gate_floor_matches_model_tools_and_applied_route(self):
        self.trip["gate"] = "B156"
        draft = self.ask(
            "帮我改到 B155",
            reply(tool("ticket", "get_flight_info"),
                  tool("gate", "get_facility_info", station="B155", type="gate"),
                  tool("route", "simulate_gate_change", gate="B155")),
            reply(text="请核对换层路线。"),
        )
        tools = {m["tool_call_id"]: json.loads(m["content"])
                 for m in self.provider.call_args.kwargs["json"]["messages"] if m.get("tool_call_id")}
        self.assertEqual(tools["ticket"]["gate_floor"], "3F")
        self.assertEqual(tools["gate"]["stations"]["gateB155"]["floor"], "4F")
        proposal = draft["proposals"][0]
        self.assertIn("4F B155", proposal["stages"][-1])
        response = self.endpoint("recalculate", {"trip": self.trip, "proposal": proposal["token"]})
        self.assertEqual(response["result"]["stages"][-1]["floor"], "4F")

    def test_policy_sources_and_dismiss_without_touching_trip(self):
        result = self.ask(
            "初检可以代替安检吗？",
            reply(tool("p", "search_airport_policy", query="国内出发流程")),
            reply(text="不能，两项都需要。"),
        )
        sources = result["sources"]
        self.assertTrue(any("初检" in s["title"] for s in sources))
        self.assertTrue(any("国内出发" in s["title"] for s in sources))
        self.assertTrue(all(s["url"].startswith("https://") for s in sources))
        draft = self.ask(
            "登机口改到 B253。",
            reply(tool("g", "simulate_gate_change", gate="B253")),
            reply(text="可以查看换口预览。"),
        )
        dismissed = self.ask(
            "放弃试算。",
            reply(tool("d", "dismiss_plan")),
            reply(text="已放弃试算。"),
            candidates=[draft["proposals"][0]["token"]],
        )
        self.assertTrue(dismissed["dismissed"])
        self.assertNotIn("proposals", dismissed)
        self.assertEqual(dismissed["answer"], "已放弃试算。")

    def test_timeout_discards_partial_turn_before_local_recovery(self):
        recovered = self.ask(
            "登机口改到 B253",
            reply(tool("w", "simulate_gate_change", gate="B252")),
            httpx.ReadTimeout("private-error"),
        )
        self.assertTrue(recovered["local"])
        self.assertNotIn("private-error", str(recovered))
        self.assertEqual(len(recovered["proposals"]), 1)
        card = recovered["proposals"][0]
        self.assertIn("B253", card["summary"])
        changed = self.endpoint("recalculate", {"trip": self.trip, "proposal": card["token"]})
        self.assertEqual(changed["trip"]["gate"], "B253")


if __name__ == "__main__":
    unittest.main()
