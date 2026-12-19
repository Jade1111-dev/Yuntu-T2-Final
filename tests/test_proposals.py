"""HTTP regressions for offline T2 route previews and Live recalculation."""

import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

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


def duration(stages):
    return sum(s["walk_s"] + s["service_s"] for s in stages)


def cursor(plan, spent, **kwargs):
    return {
        "route_sig": plan["route_sig"],
        "stages": plan["stages"],
        "spent_s": spent,
        "delay_s": 0,
        **kwargs,
    }


class ProposalTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "proposals.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def post(self, route, body, code=200):
        reply = self.client.post(BASE + route, json=body)
        self.assertEqual(reply.status_code, code, reply.text[:250])
        self.assertIn("no-store", reply.headers["cache-control"])
        return reply.json()

    def ask(self, question, trip=TRIP, **kwargs):
        return self.post("ask", {"trip": trip, "question": question, **kwargs})

    def proposal(self, question, **kwargs):
        reply = self.ask(question, **kwargs)
        self.assertTrue(reply.get("proposals"), reply.get("answer"))
        card = next(p for p in reply["proposals"] if p["candidate_id"] == reply["selected"])
        self.assertTrue(card["needs_confirmation"])
        self.assertTrue(card["token"])
        return card

    def update(self, trip=TRIP, code=200, **kwargs):
        return self.post("recalculate", {"trip": trip, **kwargs}, code)

    def test_preview_then_confirm_only_the_selected_alternative(self):
        plan = self.post("plan", TRIP)
        cafe = self.proposal("我想先去买杯咖啡，停留10分钟")
        self.assertEqual(cafe["candidate_id"], "p1")
        self.assertIn("咖啡", cafe["summary"])
        self.assertGreaterEqual(cafe["delta_s"], 600)
        followup = {"candidates": [cafe["token"]], "selected": "p1"}
        shorter = self.proposal("改成五分钟", **followup)
        self.assertEqual(shorter["candidate_id"], "p2")
        self.assertEqual(cafe["delta_s"] - shorter["delta_s"], 300)
        followup["candidates"].append(shorter["token"])
        compared = self.ask("比较方案", **followup)
        self.assertTrue(compared["compared"])
        self.assertEqual(compared["selected"], "p1")
        self.assertEqual(len(compared["proposals"]), 2)
        pending = self.proposal("确认采用", **followup)
        self.assertEqual(pending["candidate_id"], "p1")
        self.assertEqual(self.post("plan", TRIP)["stages"], plan["stages"])

        applied = self.update(proposal=pending["token"])
        stages = applied["result"]["stages"]
        self.assertEqual([s["service_s"] for s in stages if s["kind"] == "cafe"], [600])
        self.assertEqual(duration(stages) - duration(plan["stages"]), cafe["delta_s"])
        self.assertEqual(applied["result"]["schedule"]["margin_s"], cafe["margin_s"])
        undo = self.proposal("取消咖啡", trip=applied["trip"])
        original = self.update(trip=applied["trip"], proposal=undo["token"])
        self.assertEqual(original["result"]["stages"], plan["stages"])
        dismissed = self.ask("取消", **followup)
        self.assertTrue(dismissed["dismissed"])
        self.assertFalse(dismissed.get("proposals"))

    def test_binding_to_guest_trip_and_verified_route(self):
        token = self.proposal("改走直梯")["token"]
        self.update(proposal=token, trip={**TRIP, "buffer_min": 11}, code=409)
        self.update(proposal=token + "x", code=409)
        plan = self.post("plan", TRIP)
        modified = cursor(plan, 1)
        modified["stages"][0]["walk_s"] += 1
        self.update(progress=modified, proposal=token, code=409)
        self.client.cookies.clear()
        self.update(proposal=token, code=401)
        self.client.post("/api/auth/guest").raise_for_status()
        self.update(proposal=token, code=409)

    def test_live_drag_resumes_at_drop_and_preserves_time(self):
        plan = self.post("plan", TRIP)
        first = plan["stages"][0]
        start, end = first["path_xz"][0], first["path_xz"][-1]
        midpoint = [(a + b) / 2 for a, b in zip(start, end)]
        progress = cursor(plan, first["walk_s"] // 2, position=midpoint, delay_s=85)
        # Shift one map unit sideways on the public approach to the entrance.
        drop = [midpoint[0] + 1, midpoint[1]]
        moved = self.update(progress=progress, drop=drop)
        route = moved["result"]
        stages = route["stages"]
        self.assertNotEqual(route["route_sig"], plan["route_sig"])
        self.assertEqual(stages[0]["path_xz"][-1], midpoint)
        self.assertEqual(stages[0]["walk_s"], progress["spent_s"])
        self.assertEqual(stages[1]["path_xz"], [midpoint, drop])
        self.assertEqual(duration(stages[1:2]), 0)
        self.assertEqual(stages[2]["path_xz"][0], drop)
        self.assertEqual(
            (
                datetime.fromisoformat(route["schedule"]["arrival_at"])
                - datetime.fromisoformat(TRIP["start_at"])
            ).total_seconds(),
            duration(stages) + 85,
        )
        # Crossing the initial screening line via a manual drop is forbidden.
        inside = next(s for s in stages if s["kind"] == "checkin")["path_xz"][0]
        self.update(progress=progress, drop=inside, code=422)
        current = cursor(route, progress["spent_s"], delay_s=85)
        card = self.proposal("带我去厕所", trip=moved["trip"], progress=current)
        changed = self.update(trip=moved["trip"], progress=current, proposal=card["token"])
        self.assertEqual(changed["result"]["stages"][:2], stages[:2])
        self.assertIn("wc", [s["kind"] for s in changed["result"]["stages"]])

    def test_after_security_no_repeat_no_retroactive_checkin(self):
        plan = self.post("plan", TRIP)
        stages = plan["stages"]
        index = next(i for i, s in enumerate(stages) if s["kind"] == "security")
        completed = stages[: index + 1]
        current = cursor(plan, duration(completed) + 1)
        card = self.proposal("加一站咖啡，停留10分钟", progress=current)
        changed = self.update(progress=current, proposal=card["token"])
        path = changed["result"]["stages"]
        self.assertEqual(path[: index + 1], completed)
        self.assertEqual(sum(s["kind"] == "security" for s in path), 1)
        self.assertEqual([s["floor"] for s in path if s["kind"] == "cafe"], ["2F"])
        self.assertFalse(self.ask("取消托运", progress=current).get("proposals"))
        arrived = cursor(plan, duration(stages))
        self.assertFalse(self.ask("带我去洗手间", progress=arrived).get("proposals"))

    def test_confirmation_uses_later_position_and_rechecks_passed_controls(self):
        plan = self.post("plan", TRIP)
        start = cursor(plan, 1)
        cafe = self.proposal("加一站咖啡，停留10分钟", progress=start)
        bag = self.proposal("取消托运", progress=start)
        stages = plan["stages"]
        transfer = next(i for i, s in enumerate(stages) if s["next_floor"] == "2F")
        prefix = stages[:transfer + 1]
        moved = cursor(plan, duration(prefix) + 2, delay_s=73)
        self.update(progress=moved, proposal=bag["token"], code=422)
        result = self.update(progress=moved, proposal=cafe["token"])["result"]
        path = result["stages"]
        self.assertEqual(path[:len(prefix)], prefix)
        self.assertEqual([s["floor"] for s in path if s["kind"] == "cafe"], ["2F"])
        self.assertEqual(sum(s["kind"] == "security" for s in path), 1)
        elapsed = datetime.fromisoformat(result["schedule"]["arrival_at"]) - datetime.fromisoformat(TRIP["start_at"])
        self.assertEqual(elapsed.total_seconds(), duration(path) + 73)

    def test_report_wait_only_changes_the_active_queue(self):
        plan = self.post("plan", TRIP)
        stages = plan["stages"]
        index = next(i for i, s in enumerate(stages) if s["kind"] == "security")
        start = duration(stages[:index]) + stages[index]["walk_s"]
        current = cursor(plan, start + 12)
        wait = self.proposal("安检还要排队8分钟", progress=current)
        result = self.update(progress=current, proposal=wait["token"])["result"]
        self.assertEqual(result["stages"][index]["service_s"], 12 + 8 * 60)
        self.assertEqual(result["stages"][:index], stages[:index])
        self.assertFalse(self.ask("跳过这次休息", progress=current).get("proposals"))
        self.assertFalse(self.ask("值机完成了", progress=current).get("proposals"))
        done = self.proposal("我已过安检", progress=current)
        finished = self.update(progress=current, proposal=done["token"])["result"]
        self.assertEqual(finished["stages"][index]["service_s"], 12)
        walking = cursor(plan, start - 1)
        self.assertFalse(self.ask("这一步完成了", progress=walking).get("proposals"))
        self.update(progress=current, finish_stop=True, code=422)

    def test_gate_change_from_the_domestic_pier_to_the_northeast_spur(self):
        plan = self.post("plan", TRIP)
        stages = plan["stages"]
        index = next(i for i, s in enumerate(stages) if s["next_floor"] == "2F")
        current = cursor(plan, duration(stages[:index + 1]) + 30)
        card = self.proposal("登机口改到 B155", progress=current)
        self.assertIn("B155 · 4F", card["summary"])
        self.assertEqual(self.post("plan", TRIP)["stages"], stages)
        changed = self.update(progress=current, proposal=card["token"])
        self.assertEqual(changed["trip"]["gate"], "B155")
        updated = changed["result"]["stages"]
        self.assertEqual(updated[:index + 1], stages[:index + 1])
        self.assertEqual([s["next_floor"] for s in updated if s["next_floor"]], ["2F", "3F", "4F"])
        self.assertEqual(sum(s["kind"] == "security" for s in updated), 1)
        self.assertTrue(updated[-1]["name"].startswith("B155"))
        self.assertFalse(self.ask("登机口改到 A173", progress=current).get("proposals"))

    def test_early_departure_from_a_coffee_stop(self):
        cafe = self.proposal("加一站咖啡，停留10分钟")
        trip = self.update(proposal=cafe["token"])
        route = trip["result"]
        stages = route["stages"]
        index = next(i for i, s in enumerate(stages) if s["kind"] == "cafe")
        arrived = duration(stages[:index]) + stages[index]["walk_s"]
        current = cursor(route, arrived + 60)
        reduced = self.update(trip=trip["trip"], progress=current, finish_stop=True)
        path = reduced["result"]["stages"]
        skip = self.proposal("跳过这次休息", trip=trip["trip"], progress=current)
        through_chat = self.update(trip=trip["trip"], progress=current, proposal=skip["token"])
        self.assertEqual(through_chat["result"]["stages"], path)
        self.assertEqual(path[:index], stages[:index])
        self.assertEqual([s["service_s"] for s in path if s["kind"] == "cafe"], [60])
        self.assertEqual(duration(stages) - duration(path), 540)
        self.assertEqual(path[-1]["kind"], "gate")

    def test_motion_controls_only_in_live(self):
        self.assertFalse(self.ask("先停一下").get("proposals"))
        plan = self.post("plan", TRIP)
        progress = cursor(plan, 5)
        start = datetime.fromisoformat(TRIP["start_at"]).timestamp()
        live = {
            "clock": (start + progress["spent_s"]) * 1000,
            "eta": (start + duration(plan["stages"])) * 1000,
            "stage": plan["stages"][0]["name"],
        }
        for message, action in (("先停一下", "hold"), ("继续赶路", "resume")):
            proposal = self.proposal(message, live=live, progress=progress)
            self.assertEqual(proposal["action"], action)
            # Motion is applied by the client, not as a route mutation.
            self.update(progress=progress, proposal=proposal["token"], code=422)

    def test_local_sources_and_policy_boundary(self):
        floor = self.ask("T2 国内国际候机区分别在几楼？", trip=None)
        self.assertIn("2F", floor["answer"])
        self.assertIn("4F", floor["answer"])
        self.assertIn("演示", floor["answer"])
        source = floor["sources"][0]
        self.assertIn("楼层", source["title"])
        self.assertTrue(source["url"].endswith("baiyun-t2-sources.md"))
        self.assertFalse(floor.get("proposals"))
        wheelchair = self.ask("轮椅怎么通行？", trip=None)
        self.assertIn("直梯", wheelchair["answer"])
        self.assertIn("sources", wheelchair)
        unsupported = self.ask("托运行李限重多少公斤？")
        self.assertIn("核实", unsupported["answer"])
        self.assertNotRegex(unsupported["answer"], r"\d+\s*(?:公斤|kg)")
        self.assertFalse(unsupported.get("sources"))
        self.assertFalse(unsupported.get("proposals"))
