"""T2's strict cutoff, replayed stops and latest-entry witnesses."""

import unittest
from datetime import timedelta

from backend.navigation import advisor, replan, t2


def trip(**changes):
    return t2.Trip(**{
        "gate": "A152", "origin": "3F", "start_at": "2027-01-02T13:35:00+08:00",
        "cutoff_at": "2027-01-02T16:00:00+08:00", "buffer_min": 0, **changes,
    })


class DeadlineEdges(unittest.TestCase):
    def test_optional_visit_must_finish_before_cutoff_even_with_no_buffer(self):
        q = trip(shops=[{"id": "beauty", "minutes": 5}])
        eta = t2.plan(q).schedule.arrival_at
        for margin, buffer, kept in ((0, 0, False), (1, 0, True), (600, 10, True), (599, 10, False)):
            with self.subTest(margin=margin, buffer=buffer):
                q.cutoff_at, q.buffer_min = eta + timedelta(seconds=margin), buffer
                schedule = t2.plan(q).schedule
                self.assertEqual(bool(schedule.visits), kept)
                self.assertEqual(schedule.status, "ok")
                self.assertEqual(schedule.margin_s, (q.cutoff_at - schedule.arrival_at).total_seconds())
                if not kept:
                    self.assertEqual(schedule.excluded[0].reason, "BUFFER" if buffer else "DEADLINE")

    def test_delay_that_consumes_last_second_drops_optional_visit(self):
        q = trip(shops=[{"id": "beauty", "minutes": 5}])
        plan = t2.plan(q)
        q.cutoff_at = plan.schedule.arrival_at + timedelta(seconds=30)
        for delay in (29, 30):
            cursor = replan.Progress(stages=plan.stages, spent_s=0, delay_s=delay)
            result = replan.build(q, progress=cursor).schedule
            self.assertEqual(bool(result.visits), delay == 29)
            self.assertGreater(result.margin_s, 0)
            self.assertTrue(result.evidence.replanned)
            self.assertIsNone(result.evidence.latest_flex_at)

    def test_unavoidable_exact_cutoff_is_late_in_plan_and_advisor(self):
        for buffer in (0, 10):
            q = trip(buffer_min=buffer)
            q.cutoff_at = t2.plan(q).schedule.arrival_at
            result = t2.plan(q)
            self.assertEqual((result.schedule.status, result.schedule.margin_s), ("late", 0))
            question = t2.Question(question="还赶得上吗？", trip=q)
            self.assertEqual(advisor.summary(question, result)["status"], "late")
            self.assertIn("联系航司", advisor.local_answer(question, result, None))
            # The last ten minutes before a strict cutoff cannot fit ten minutes of coffee.
            q.cutoff_at += timedelta(minutes=10)
            self.assertNotIn("若停留", advisor.local_answer(question, result, "咖啡"))

    def test_latest_whole_minute_respects_strict_cutoff_across_midnight(self):
        q = trip(start_at="2027-01-01T23:35:00+08:00", cutoff_at="2027-01-02T01:00:00+08:00")
        q.cutoff_at = t2.plan(q).schedule.arrival_at
        e = t2.plan(q).schedule.evidence
        self.assertEqual(e.latest_full_at, q.start_at - timedelta(minutes=1))
        q.start_at = e.latest_full_at
        self.assertEqual(t2.plan(q).schedule.margin_s, 60)

    def test_flexible_entry_preserves_urgent_visits_and_travel(self):
        urgent = {"kind": "pharmacy", "minutes": 10, "urgent": True}
        q = trip(gate="B268", cutoff_at="2027-01-02T14:45:00+08:00", buffer_min=10, stops=[urgent])
        required = replan.build(q).schedule
        self.assertTrue(required.visits[0].required)
        self.assertEqual(required.evidence.latest_full_at, required.evidence.latest_flex_at)
        mixed = trip(gate=q.gate, cutoff_at=q.cutoff_at, buffer_min=10,
                     stops=[urgent, {"kind": "cafe", "minutes": 5}])
        evidence = replan.build(mixed).schedule.evidence
        self.assertLess(evidence.latest_full_at, evidence.latest_flex_at)
        self.assertEqual(evidence.latest_flex_at, required.evidence.latest_full_at)
        q.start_at = evidence.latest_flex_at
        self.assertGreaterEqual(replan.build(q).schedule.margin_s, 600)
        q.start_at += timedelta(minutes=1)
        self.assertLess(replan.build(q).schedule.margin_s, 600)

    def test_mixed_duty_free_and_urgent_stop_preserve_only_mandatory_route(self):
        urgent = {"kind": "pharmacy", "minutes": 10, "urgent": True}
        q = trip(buffer_min=10, shops=[{"id": "beauty", "minutes": 5}],
                 stops=[urgent, {"kind": "cafe", "minutes": 5}])
        result = replan.build(q)
        e = result.schedule.evidence
        question = t2.Question(question="最晚几点入楼？", trip=q)
        self.assertIn("保留紧急停留", advisor.arrival_answer(question, result))
        direct = trip(buffer_min=10, stops=[urgent])
        self.assertEqual(e.latest_flex_at, replan.build(direct).schedule.evidence.latest_full_at)
        direct.start_at = e.latest_flex_at
        self.assertGreaterEqual(replan.build(direct).schedule.margin_s, 600)


if __name__ == "__main__":
    unittest.main()
