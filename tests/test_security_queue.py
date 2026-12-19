"""The checkpoint in the committed route owns its timing, including on Live resumes."""

from unittest import TestCase
from unittest.mock import patch

from backend.navigation import forecast, replan, t2


def security(result):
    return next(s for s in result.stages if s.kind == "security")


def entry(result):
    stage = security(result)
    return stage.walk_s + sum(s.walk_s + s.service_s for s in result.stages[:result.stages.index(stage)])


class SecurityQueueTest(TestCase):
    def setUp(self):
        self.trip = t2.Trip(
            origin="3F", gate="B268", island="G", bag=False,
            start_at="2027-01-02T13:35:00+08:00", cutoff_at="2027-01-02T15:45:00+08:00",
        )
        self.plan = replan.build(self.trip)
        self.urgent = self.trip.model_copy(update={"stops": [t2.Stop(kind="wc", minutes=5, urgent=True)]})

    def assert_timing(self, result, service, queue):
        check = security(result)
        self.assertEqual((check.service_s, check.queue_s), (service, queue))
        self.assertEqual(result.schedule.evidence.queue_s, queue or 0)
        self.assertEqual(result.schedule.elapsed_s, sum(s.walk_s + s.service_s for s in result.stages))

    def test_common_shift_in_external_predictions_does_not_shift_local_baselines(self):
        predict = forecast.predict_board

        def shifted(*args):
            p50, p90 = predict(*args)
            return p50 + 17, p90 + 17

        with patch.object(forecast, "predict_board", shifted):
            for traffic, delta in (("default", 0), ("busy", 298)):
                q = self.trip.model_copy(update={"traffic": traffic})
                self.assert_timing(replan.build(q), 540 + delta, 420 + delta)
                short = q.model_copy(update={"online": True, "island": None})
                self.assert_timing(replan.build(short), 360 + delta, 300 + delta)

    def test_report_replaces_the_remaining_total_without_readding_handling(self):
        for left in (0, 90, 480):
            progress = replan.Progress(stages=self.plan.stages, spent_s=entry(self.plan) + 12, queue_s=left)
            reported = replan.build(self.trip, progress=progress)
            self.assert_timing(reported, 12 + left, None)
            continued = replan.Progress(stages=reported.stages, spent_s=progress.spent_s + 1)
            self.assert_timing(replan.build(self.trip, progress=continued), 12 + left, None)

    def test_paused_queue_consumes_wait_before_handling_and_only_once(self):
        for spent in (0, 120, 420, 512):
            progress = replan.Progress(stages=self.plan.stages, spent_s=entry(self.plan) + spent)
            paused = replan.build(self.urgent, progress=progress)
            self.assertTrue(t2.security_started(paused.stages, progress.spent_s))
            self.assert_timing(paused, 540 - spent, max(0, 420 - spent))
            again = replan.Progress(stages=paused.stages, spent_s=progress.spent_s + 10)
            self.assert_timing(replan.build(self.urgent, progress=again), 540 - spent, max(0, 420 - spent))

    def test_pause_respects_a_previous_manual_report(self):
        report = replan.Progress(stages=self.plan.stages, spent_s=entry(self.plan) + 12, queue_s=90)
        revised = replan.build(self.trip, progress=report)
        progress = replan.Progress(stages=revised.stages, spent_s=report.spent_s + 20)
        paused = replan.build(self.urgent, progress=progress)
        self.assert_timing(paused, 70, None)
        self.assertTrue(t2.security_started(paused.stages, progress.spent_s))

    def test_repeated_interruptions_keep_the_same_lane_and_credit_each_pause_once(self):
        plan = self.plan
        for occurrence in (1, 2):
            progress = replan.Progress(stages=plan.stages, spent_s=entry(plan) + 100)
            wc = t2.Stop(kind="wc", minutes=5, urgent=True, occurrence=occurrence)
            q = self.trip.model_copy(update={"stops": [wc], "island": None, "online": True})
            plan = replan.build(q, progress=progress)
            self.assertEqual(security(plan).name, security(self.plan).name)
            self.assert_timing(plan, 540 - 100 * occurrence, 420 - 100 * occurrence)

    def test_traffic_updates_after_customs_keep_the_entered_lane(self):
        q = self.trip.model_copy(update={"gate": "A50", "island": None})
        plan = replan.build(q)
        spent = entry(plan) - 5
        self.assertFalse(t2.security_started(plan.stages, spent))
        for traffic, delta in (("busy", 298), ("default", 0)):
            progress = replan.Progress(stages=plan.stages, spent_s=spent)
            plan = replan.build(q.model_copy(update={"traffic": traffic}), progress=progress)
            self.assertEqual(security(plan).name, "国际安检 I1")
            self.assert_timing(plan, 360 + delta, 300 + delta)
