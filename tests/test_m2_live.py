"""Integration checks for M2 on the T2 graph, including counterfactual replays."""

import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from algorithms import arrival, handoff, optimizer, replanning, tasks
from algorithms.routing import Blocked, Router
from algorithms.waiting import Missing, predict_wait
from backend import main
from backend.navigation import proposals, replan, t2


def trip(**changes):
    return t2.Trip(**{
        "gate": "B268", "origin": "3F", "start_at": "2027-01-02T13:35:00+08:00",
        "cutoff_at": "2027-01-02T14:45:00+08:00", "buffer_min": 10, **changes,
    })


def duration(stages):
    return sum(s.walk_s + s.service_s for s in stages)


class M2LiveTest(unittest.TestCase):
    def test_real_handoff_charges_queue_before_handling_exactly_once(self):
        raw = []
        solve = handoff.solve

        def capture(request):
            raw.append(solve(request))
            return raw[-1]

        with (
            patch.object(handoff, "solve", side_effect=capture),
            patch.object(tasks, "departure_chain", wraps=tasks.departure_chain) as chain,
            patch.object(optimizer, "latest_departure", wraps=optimizer.latest_departure) as leave,
            patch.object(arrival, "latest_arrival", wraps=arrival.latest_arrival) as latest,
        ):
            normal = replan.build(trip())
            busy = replan.build(trip(traffic="busy"))
        self.assertEqual((chain.call_count, leave.call_count, latest.call_count), (2, 2, 2))
        for plan, answer, queued in zip((normal, busy), raw, (420, 718)):
            ev = plan.schedule.evidence
            self.assertEqual(ev.queue_s, queued)
            self.assertEqual(plan.schedule.plan_version, answer["plan_version"])
            self.assertEqual(ev.tasks, len(answer["steps"]))
            self.assertEqual(ev.searches, answer["search"]["searches"])
            self.assertEqual(ev.candidates, answer["search"]["evaluated"])
            self.assertEqual(ev.candidates, 1)
            self.assertEqual(answer["prediction_method"], "snapshot")
            self.assertEqual(answer["prediction_details"][0]["wait_s"], queued)
            events = answer["events"]
            self.assertEqual(sum(e["kind"] == "queue" for e in events), 1)
            index = next(i for i, e in enumerate(events) if e["kind"] == "queue")
            queue, service = events[index:index + 2]
            self.assertEqual((queue["duration_s"], service["duration_s"]), (queued, 120))
            self.assertEqual(service["start"], queue["end"])
            self.assertEqual(service["kind"], "service")
            self.assertEqual(duration(plan.stages), sum(e["duration_s"] for e in events))
            self.assertEqual(plan.schedule.elapsed_s, duration(plan.stages))
        self.assertEqual(busy.schedule.elapsed_s - normal.schedule.elapsed_s, 298)
        self.assertNotEqual(busy.schedule.plan_version, normal.schedule.plan_version)

    def test_preview_is_optional_and_does_not_change_solver_or_queue(self):
        q = trip(gate="A152", shops=[{"id": "beauty", "minutes": 5}])
        full = t2.plan(q)
        with patch.object(arrival, "latest_arrival") as preview:
            live = t2.plan(q, preview=False)
            preview.assert_not_called()
        self.assertEqual(full.stages, live.stages)
        self.assertEqual(full.schedule.model_dump(exclude={"evidence"}),
                         live.schedule.model_dump(exclude={"evidence"}))
        self.assertEqual(full.schedule.evidence.queue_s, live.schedule.evidence.queue_s)
        self.assertLess(full.schedule.evidence.latest_full_at, full.schedule.evidence.latest_flex_at)
        self.assertIsNone(live.schedule.evidence.latest_full_at)
        self.assertEqual(live.schedule.evidence.checked, 0)

    def test_airport_minutes_witnessed_by_fresh_forward_solves(self):
        planner = proposals.Planner("M2", False, False)
        for traffic, direct in (("default", "13:59"), ("busy", "13:54")):
            q = trip(traffic=traffic, stops=[{"kind": "cafe", "minutes": 5}], pack_min=3)
            plan = planner.build(q)
            e = plan.schedule.evidence
            self.assertLess(e.latest_full_at, e.latest_flex_at)
            self.assertEqual(e.latest_flex_at.strftime("%H:%M"), direct)
            self.assertEqual(plan.schedule.visits[0].duration_s, 480)
            self.assertGreaterEqual(e.checked, 2)
            for time, keep in ((e.latest_full_at, True), (e.latest_flex_at, False)):
                itinerary = q if keep else trip(traffic=traffic)
                at = planner.build(itinerary.model_copy(update={"start_at": time}))
                after = planner.build(itinerary.model_copy(update={"start_at": time + timedelta(minutes=1)}))
                self.assertGreaterEqual(at.schedule.margin_s, q.buffer_min * 60)
                self.assertLess(after.schedule.margin_s, q.buffer_min * 60)

    def test_midnight_and_limited_shop_window(self):
        q = trip(start_at="2027-01-01T22:00:00+08:00", cutoff_at="2027-01-02T00:15:00+08:00")
        latest = t2.plan(q).schedule.evidence.latest_full_at
        self.assertEqual(latest, datetime.fromisoformat("2027-01-01T23:29:00+08:00"))
        # Three minutes to reach a shop, ten minutes inside, two to the gate.
        # The shop closes at 23:00 even though the gate is open past midnight.
        route = [arrival.Leg(180, 600, 7 * 3600, 23 * 3600), arrival.Leg(120)]
        answer = arrival.latest_arrival(route, 15 * 60, 600)
        self.assertEqual(answer["start"], -(60 + 3 + 10) * 60)
        self.assertGreater(answer["checked"], 1)
        night = arrival.Leg(0, 1800, 22 * 3600, 2 * 3600)
        self.assertEqual(night.finish(-300), 1500)
        self.assertEqual(night.finish(5401), 22 * 3600 + 1800)

    def test_gate_change_uses_played_lane_and_never_backdates_arrival(self):
        before = t2.plan(trip())
        target = trip(gate="B242")
        self.assertNotEqual(before.schedule.evidence.queue_s, t2.plan(target).schedule.evidence.queue_s)
        i = next(i for i, s in enumerate(before.stages) if s.kind == "security")
        spent = duration(before.stages[:i + 1]) + 2
        cursor = replan.Progress(stages=before.stages, spent_s=spent, delay_s=120)
        with (
            patch.object(replanning, "checkpoint", wraps=replanning.checkpoint) as observe,
            patch.object(arrival, "latest_arrival") as preview,
        ):
            after = replan.build(target, progress=cursor)
            observe.assert_called_once()
            preview.assert_not_called()
        e = after.schedule.evidence
        self.assertTrue(e.replanned)
        self.assertGreaterEqual(e.preserved, i + 1)
        self.assertEqual(after.stages[:i + 1], before.stages[:i + 1])
        self.assertEqual(e.queue_s, before.schedule.evidence.queue_s)
        self.assertEqual(e.delay_s, 120)
        self.assertEqual(e.remaining_s, duration(after.stages) - spent)
        self.assertEqual(after.schedule.arrival_at,
                         target.start_at + timedelta(seconds=spent + e.delay_s + e.remaining_s))
        self.assertEqual((e.latest_full_at, e.latest_flex_at, e.checked), (None, None, 0))

    def test_a5_observation_distinguishes_committed_from_complete(self):
        plan = replanning.playback([(10, 0), (20, 60), (0, 0), (30, 0)])
        state = replanning.checkpoint(plan, 40, 120)
        self.assertEqual(state["observed_done"], [0])
        self.assertEqual(state["elapsed_s"], 30)
        self.assertEqual(state["active"]["remaining_s"], 120)
        self.assertEqual(state["at_s"], 160)
        self.assertEqual(state["history"][1]["service"], 130)
        self.assertEqual(state["history"][2]["start"], 160)
        self.assertEqual(plan["steps"][1]["service"], 60)
        for observed, remaining in ((-1, None), (121, None), (40, -1), (40, True)):
            with self.assertRaises(ValueError):
                replanning.checkpoint(plan, observed, remaining)

    def test_a2_cache_keeps_closures_and_invalid_wait_cannot_become_zero(self):
        env = dict(edges=[dict(id="edge", src="a", dst="b", kind="service", metres=10, extra=0, both=False,
                               condition=None, guard="b", step_free=True)],
                   closed=[], facilities={"b": {"has_queue": True}}, step_s=300,
                   notices=[dict(station="b", status="warning", start=30, end=70)])
        profile, flight = dict(speed=1, step_free=False), dict(international=False)
        router = Router(env, profile, flight)
        self.assertEqual(router.path("a", "b", 0), router.path("a", "b", 40))
        self.assertEqual(router.searches, 1)
        env["notices"][0]["status"] = "closed"
        router = Router(env, profile, flight)
        router.path("a", "b", 0)
        with self.assertRaises(Blocked):
            router.path("a", "b", 40)
        self.assertEqual(router.searches, 2)
        for value in (None, False, -1, 5.5, float("inf"), float("nan")):
            with self.assertRaises(Missing):
                predict_wait(dict(env, queue_s={"b": value}), "b", 0)


class M2AssistantTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "arrival.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest").raise_for_status()

    def ask(self, text, **options):
        result = self.client.post("/api/v2/t2/ask", json={"question": text, **options})
        return result.raise_for_status().json()

    def test_entry_answer_uses_local_route_even_if_chat_is_enabled(self):
        q = trip(stops=[{"kind": "cafe", "minutes": 5}], pack_min=3).model_dump(mode="json")
        with (
            patch("backend.navigation.agent.run") as agent,
            patch("backend.navigation.t2.deepseek.config", return_value=True),
        ):
            answer = self.ask("我最晚几点到机场？", trip=q, share_with_model=True)
            agent.assert_not_called()
        self.assertTrue(answer["local"])
        self.assertIn("13:49", answer["answer"])
        self.assertIn("13:59", answer["answer"])
        self.assertIn("值机和托运截止", answer["answer"])
        self.assertIn("最晚入楼", self.ask("最迟何时到白云机场？")["answer"])
        self.assertIn("最晚 13:54", self.ask(
            "最晚何时进楼？", trip=trip(traffic="busy").model_dump(mode="json"),
        )["answer"])

    def test_live_chat_does_not_prescribe_a_retroactive_arrival(self):
        q = trip().model_dump(mode="json")
        plan = self.client.post("/api/v2/t2/plan", json=q).raise_for_status().json()
        cursor = dict(stages=plan["stages"], route_sig=plan["route_sig"], spent_s=100, delay_s=90)
        reply = self.ask("最晚几点进入航站楼？", trip=q, progress=cursor)["answer"]
        self.assertIn("行程已启动", reply)
        self.assertIn("14:12", reply)
        self.assertNotIn("13:59", reply)

    def test_road_time_and_cafe_questions_keep_their_existing_handlers(self):
        q = trip().model_dump(mode="json")
        road = self.ask("预计几点到机场？", trip=q, road=dict(mode="taxi", duration_s=601))
        self.assertIn("11 分钟", road["answer"])
        cafe = self.ask("到机场后最晚几点离开咖啡店？", trip=q)
        self.assertEqual(cafe.get("facility"), "咖啡")
        self.assertNotIn("最晚入楼", cafe["answer"])


if __name__ == "__main__":
    unittest.main()
