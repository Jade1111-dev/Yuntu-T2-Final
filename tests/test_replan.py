"""Continuity, mandatory controls and timing on real T2 Live diversions."""

import math
import unittest
from datetime import timedelta
from itertools import pairwise

from fastapi import HTTPException
from pydantic import ValidationError

from backend.navigation import paths, replan, t2


def trip(**changes):
    return t2.Trip(**{
        "gate": "B268", "origin": "3F", "start_at": "2027-01-01T08:00:00+08:00",
        "cutoff_at": "2027-01-01T12:00:00+08:00", **changes,
    })


def stage_of(result, kind):
    return next(s for s in result.stages if s.kind == kind)


def duration(stages):
    return sum(s.walk_s + s.service_s for s in stages)


def reached(result, kind):
    stage = stage_of(result, kind)
    return duration(result.stages[:result.stages.index(stage)]) + stage.walk_s


def cursor(result, spent_s, **kwargs):
    return replan.Progress(stages=result.stages, spent_s=spent_s, **kwargs)


class ReplanTest(unittest.TestCase):
    def check_result(self, q, result, delay=0):
        stages, schedule = result.stages, result.schedule
        for a, b in pairwise(stages):
            self.assertEqual(a.path_xz[-1], b.path_xz[0])
            self.assertEqual(a.next_floor or a.floor, b.floor)
        for kind in ("screen", "security", "gate"):
            self.assertEqual(sum(s.kind == kind for s in stages), 1)
        self.assertTrue(stages[-1].name.startswith(q.gate))
        self.assertEqual(schedule.elapsed_s, duration(stages))
        self.assertEqual(schedule.arrival_at, q.start_at + timedelta(seconds=duration(stages) + delay))
        self.assertEqual(schedule.margin_s, (q.cutoff_at - schedule.arrival_at).total_seconds())
        self.assertEqual(result.distance_m, round(sum(s.distance_m for s in stages), 2))
        cursor(result, schedule.elapsed_s)

    def test_unmodified_result_matches_pajp_and_invalid_cursors_fail(self):
        q = trip()
        plan = replan.build(q)
        self.assertEqual(plan, t2.plan(q))
        with self.assertRaises(ValidationError):
            cursor(plan, duration(plan.stages) + 1)
        with self.assertRaises(ValidationError):
            replan.Progress(stages=plan.stages[::2], spent_s=10)
        for other in (trip(origin="B1"), trip(gate="A152")):
            with self.assertRaises(HTTPException):
                replan.build(other, progress=cursor(plan, 20))
        with self.assertRaises(HTTPException):
            replan.build(q, progress=cursor(plan, 20, position=[1, 1]))

    def test_live_stops_in_requested_order_and_removal_during_service(self):
        original = replan.build(trip())
        q = trip(stops=[{"kind": "cafe", "minutes": 5}, {"kind": "wc", "minutes": 3}])
        updated = replan.build(q, progress=cursor(original, 20))
        self.check_result(q, updated)
        self.assertEqual([s.kind for s in updated.stages if s.stop_id], ["cafe", "wc"])
        self.assertEqual([v.duration_s for v in updated.schedule.visits], [300, 180])
        during = reached(updated, "cafe") + 45
        removed = replan.build(trip(), progress=cursor(updated, during))
        self.check_result(trip(), removed)
        self.assertEqual([(s.kind, s.service_s) for s in removed.stages if s.stop_id], [("cafe", 45)])
        later = replan.build(q, progress=cursor(updated, reached(updated, "wc") + 181))
        self.check_result(q, later)
        self.assertEqual([s.kind for s in later.stages if s.stop_id], ["cafe", "wc"])

    def test_explicit_points_reject_wrong_floor_duplicate_or_illegal_order(self):
        coffee = {"kind": "cafe", "id": "2F-cafe", "minutes": 8}
        toilet = {"kind": "wc", "id": "3F-wc", "minutes": 0}
        q = trip(stops=[toilet, coffee])
        updated = replan.build(q)
        self.check_result(q, updated)
        self.assertEqual([s.stop_id for s in updated.stages if s.stop_id], ["3F-wc", "2F-cafe"])
        for invalid in ([coffee, toilet], [toilet, toilet], [{**coffee, "id": "4F-cafe"}]):
            with self.assertRaises(HTTPException):
                replan.build(trip(stops=invalid))

    def test_drag_marker_is_exact_and_does_not_add_distance_or_double_delay(self):
        q = trip()
        plan = replan.build(q)
        first = plan.stages[0]
        exact = [a + (b - a) * 10.7 / first.walk_s for a, b in zip(first.path_xz[0], first.path_xz[-1])]
        drop = [exact[0] + 1, exact[1]]
        updated = replan.build(q, progress=cursor(plan, 10, position=exact, drop=drop, delay_s=14400))
        self.check_result(q, updated, delay=14400)
        walked, moved, next_leg = updated.stages[:3]
        self.assertEqual((walked.kind, walked.walk_s, walked.path_xz[-1]), ("walk", 10, exact))
        self.assertEqual((moved.kind, moved.walk_s, moved.distance_m), ("relocate", 0, 0))
        self.assertEqual(moved.path_xz, [exact, drop])
        self.assertEqual(next_leg.path_xz[0], drop)
        self.assertEqual(updated.schedule.status, "late")

    def test_drag_allows_subsecond_position_at_legacy_maximum_pace(self):
        q = trip()
        plan = replan.build(q, walk_mps=2)
        first = plan.stages[0]
        exact = [a + (b - a) * 1.99 / first.walk_s for a, b in zip(first.path_xz[0], first.path_xz[-1])]
        updated = replan.build(q, progress=cursor(plan, 1, position=exact, drop=[exact[0]+1, exact[1]]),
                               walk_mps=2)
        self.assertEqual(updated.stages[0].path_xz[-1], exact)

    def test_drag_to_building_uses_its_entrance_without_crossing_security(self):
        q = trip(gate="B267", bag=False)
        plan = replan.build(q)
        at_desk = reached(plan, "checkin") + 5
        for target, entrance in (([-94, 86], [-94, 79.75]), ([-74, -14], [-74, -7.75])):
            updated = replan.build(q, progress=cursor(plan, at_desk, drop=target))
            self.check_result(q, updated)
            relocation = stage_of(updated, "relocate")
            self.assertEqual(relocation.path_xz[-1], entrance)
            self.assertTrue(relocation.name.endswith("入口"))
            self.assertEqual(stage_of(updated, "checkin").service_s, stage_of(plan, "checkin").service_s - 5)
            self.assertEqual(updated.stages[updated.stages.index(relocation)+1].path_xz[0], entrance)
        with self.assertRaises(HTTPException):
            replan.build(q, progress=cursor(plan, reached(plan, "security")+600, drop=[-94, 86]))

    def test_no_drag_across_checkpoint_even_when_standing_on_it(self):
        q = trip()
        plan = replan.build(q)
        for kind in ("screen", "security"):
            stage = stage_of(plan, kind)
            x, z = stage.path_xz[-1]
            start = reached(plan, kind)
            with self.assertRaises(HTTPException):
                replan.build(q, progress=cursor(plan, start + 1, drop=[x, z - 2]))
            with self.assertRaises(HTTPException):
                replan.build(q, progress=cursor(plan, start + stage.service_s, drop=[x, z + 2]))
            moved = replan.build(q, progress=cursor(plan, start + stage.service_s, drop=[x, z - 2]))
            self.check_result(q, moved)

    def test_accessible_rejoin_from_intermediate_landing_and_walk_speed(self):
        plan = replan.build(trip(origin="B1", stairs=True))
        first = stage_of(plan, "stairs")
        self.assertEqual(first.next_floor, "1F")
        spent = reached(plan, "stairs") + first.service_s
        q = trip(origin="B1", stairs=True, step_free=True, stops=[{"kind": "cafe", "minutes": 4}])
        result = replan.build(q, progress=cursor(plan, spent))
        self.check_result(q, result)
        left = result.stages[plan.stages.index(first) + 1:]
        self.assertEqual(left[0].floor, "1F")
        self.assertTrue(all(s.kind == "lift" for s in left if s.next_floor))
        for s in left:
            seconds = sum(math.dist(a, b) for a, b in pairwise(s.path_xz)) / t2.SCALE * 60 / 48
            self.assertLess(abs(s.walk_s - seconds), 1)

    def test_international_gate_change_keeps_current_control_lane(self):
        plan = replan.build(trip(gate="A152", island="K"))
        q = trip(gate="A173", island="Q")
        for kind in ("customs", "border", "security", "gate"):
            result = replan.build(q, progress=cursor(plan, reached(plan, kind)))
            self.check_result(q, result)
            for control in ("checkin", "customs", "border", "security"):
                self.assertEqual(stage_of(plan, control).name, stage_of(result, control).name)
                self.assertEqual(sum(s.kind == control for s in result.stages), 1)

    def test_gate_changes_from_airside_rejoin_without_repeating_controls(self):
        for before, after, levels in (
            ("A50", "A152", ["3F"]),
            ("A173", "A50", ["1F"]),
            ("A152", "A173", ["4F"]),
            ("B50", "B251", ["2F"]),
            ("B251", "B155", ["3F", "4F"]),
            ("B155", "B52", ["3F", "1F"]),
            ("B155", "B167", []),
            ("B156", "B166", []),
        ):
            with self.subTest(before=before, after=after):
                plan = replan.build(trip(gate=before))
                spent = reached(plan, "wait") - 2
                q = trip(gate=after, step_free=True)
                result = replan.build(q, progress=cursor(plan, spent, delay_s=41))
                self.check_result(q, result, delay=41)
                self.assertEqual(result.stages[-1].floor, t2.graph()["gate_floors"][after])
                active = next(i for i, s in enumerate(result.stages) if s.kind == "walk")
                self.assertEqual(duration(result.stages[:active + 1]), spent)
                new = result.stages[active + 1:]
                self.assertEqual([s.next_floor for s in new if s.next_floor], levels)
                region = "international" if before.startswith("A") else "domestic"
                for stage in new:
                    self.assertNotIn(stage.kind, {"screen", "security", "border", "customs", "checkin"})
                    if stage.next_floor:
                        self.assertEqual(stage.kind, "lift")
                    for point in stage.path_xz:
                        self.assertEqual(paths.zone(stage.floor, *point), region)

    def test_changing_gates_twice_allows_reusing_the_same_airside_shaft(self):
        original = replan.build(trip(gate="B251"))
        q = trip(gate="B155", stairs=True)
        first = replan.build(q, progress=cursor(original, reached(original, "wait") - 2))
        second = replan.build(trip(gate="B251"), progress=cursor(first, reached(first, "wait") - 2))
        self.check_result(trip(gate="B251"), second)
        transfers = [(s.kind, s.next_floor) for s in second.stages if s.next_floor]
        self.assertEqual(transfers, [
            ("escalator", "2F"), ("stairs", "3F"), ("stairs", "4F"),
            ("escalator", "3F"), ("escalator", "2F"),
        ])

    def test_remote_gate_and_public_landing_do_not_share_a_route(self):
        plan = replan.build(trip(origin="B1", gate="B50"))
        first = stage_of(plan, "escalator")
        spent = reached(plan, first.kind) + first.service_s
        q = trip(origin="B1", gate="B51", step_free=True)
        result = replan.build(q, progress=cursor(plan, spent))
        self.check_result(q, result)
        self.assertEqual([s.next_floor for s in result.stages if s.next_floor], ["1F", "3F", "1F"])
        for gate, site, kind in (("B51", "1F-lost", "bag"), ("A152", "3F-wc", "wc")):
            current = replan.build(trip(gate=gate))
            request = trip(gate=gate, stops=[{"id": site, "kind": kind, "minutes": 3}])
            with self.assertRaises(HTTPException):
                replan.build(request, progress=cursor(current, reached(current, "wait") - 1))

    def test_no_crossing_between_domestic_and_international_on_the_same_floor(self):
        for before, after in (("B50", "A50"), ("A152", "B156"), ("A173", "B155")):
            plan = replan.build(trip(gate=before))
            with self.assertRaises(HTTPException):
                replan.build(trip(gate=after), progress=cursor(plan, reached(plan, "wait") - 1))

    def test_completed_duty_free_visit_is_not_repeated_after_a_gate_change(self):
        shops = [{"id": "general", "minutes": 5}]
        plan = replan.build(trip(gate="A50", shops=shops))
        q = trip(gate="A173", shops=shops)
        result = replan.build(q, progress=cursor(plan, reached(plan, "wait") - 1))
        self.check_result(q, result)
        self.assertEqual([s.kind for s in result.stages].count("duty"), 1)
        self.assertEqual([v.id for v in result.schedule.visits], ["general"])

    def test_expired_duty_free_diversion_does_not_leave_a_round_trip_to_3f(self):
        plan = replan.build(trip(gate="A50"))
        spent = reached(plan, "wait") - 5
        q = trip(gate="A50", shops=[{"id": "general", "minutes": 4}])
        changed = replan.build(q, progress=cursor(plan, spent))
        self.check_result(q, changed)
        self.assertEqual([s.next_floor for s in changed.stages if s.next_floor], ["1F", "3F", "1F"])
        self.assertEqual([v.id for v in changed.schedule.visits], ["general"])
        late = replan.build(q, progress=cursor(plan, spent, delay_s=14400))
        self.check_result(q, late, delay=14400)
        self.assertEqual([s.next_floor for s in late.stages if s.next_floor], ["1F"])
        self.assertEqual([e.id for e in late.schedule.excluded], ["general"])
        self.assertFalse(late.schedule.visits)

    def test_airside_detour_never_shortcuts_a_pier_or_changes_area(self):
        for gate in ("A50", "A152", "A173", "B251", "B155", "B156"):
            with self.subTest(gate=gate):
                plan = replan.build(trip(gate=gate))
                spent = reached(plan, "security") + stage_of(plan, "security").service_s + 1
                q = trip(gate=gate, stops=[{"kind": "cafe", "minutes": 4}])
                changed = replan.build(q, progress=cursor(plan, spent))
                self.check_result(q, changed)
                self.assertGreaterEqual(changed.distance_m, plan.distance_m)
                self.assertGreaterEqual(changed.schedule.elapsed_s, plan.schedule.elapsed_s + 240)
                cafe = stage_of(changed, "cafe")
                region = "international" if gate.startswith("A") else "domestic"
                self.assertEqual(paths.zone(cafe.floor, *cafe.path_xz[-1]), region)

    def test_baggage_cannot_be_silently_skipped_after_checkin(self):
        plan = replan.build(trip(bag=False))
        q = trip()
        desk = stage_of(plan, "checkin")
        result = replan.build(q, progress=cursor(plan, reached(plan, "checkin") + desk.service_s))
        self.check_result(q, result)
        self.assertEqual(stage_of(result, "checkin"), desk)
        self.assertGreater(stage_of(result, "bag").service_s, 0)
        self.assertLess(reached(result, "bag"), reached(result, "security"))
        with self.assertRaises(HTTPException):
            replan.build(q, progress=cursor(plan, reached(plan, "security") + 1))

    def test_luggage_information_cannot_complete_mandatory_bag_drop(self):
        q = trip(origin="1F", online=True, stops=[{"kind": "bag", "id": "1F-lost", "minutes": 1}])
        original = replan.build(q)
        spent = reached(original, "bag") + 60
        result = replan.build(q, progress=cursor(original, spent))
        self.check_result(q, result)
        self.assertEqual([(s.floor, s.stop_id) for s in result.stages if s.kind == "bag"],
                         [("1F", "1F-lost"), ("3F", None)])

    def test_duty_free_opening_wait_and_deadline_after_hold(self):
        q = trip(gate="A152", start_at="2027-01-01T06:00:00+08:00",
                 shops=[{"id": "coach", "minutes": 5}])
        plan = replan.build(q)
        self.assertGreater(plan.schedule.opening_wait_s, 300)
        late_start = replan.build(q, progress=cursor(plan, 0, delay_s=300))
        self.check_result(q, late_start, delay=300)
        self.assertEqual(late_start.schedule.opening_wait_s, plan.schedule.opening_wait_s - 300)
        self.assertEqual(late_start.schedule.arrival_at, plan.schedule.arrival_at)
        skipped = replan.build(q, progress=cursor(plan, 0, delay_s=6 * 3600))
        self.check_result(q, skipped, delay=6 * 3600)
        self.assertFalse(skipped.schedule.visits)
        self.assertEqual([(e.id, e.reason) for e in skipped.schedule.excluded], [("coach", "DEADLINE")])
        self.assertFalse(any(s.kind in {"duty", "shop"} for s in skipped.stages))
        self.assertEqual(skipped.schedule.status, "late")
