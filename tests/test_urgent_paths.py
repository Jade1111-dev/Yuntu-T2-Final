"""Immediate indoor diversions on the exported T2 geometry."""

import math
import unittest
from datetime import timedelta

from fastapi import HTTPException

from backend.navigation import paths, proposals, replan, t2
from tests.test_replan import cursor, duration, reached, stage_of, trip

WC = {"kind": "wc", "urgent": True, "minutes": 5}
AID = {"kind": "pharmacy", "urgent": True, "minutes": 15}
MEAL = {"kind": "food", "after_security": True, "minutes": 25}


class UrgentPathsTest(unittest.TestCase):
    def test_moving_g10_preview_and_confirmation_detour_before_meal(self):
        planner = proposals.Planner("test-owner", False, False)
        q = trip(gate="B267", stops=[MEAL])
        original = planner.build(q)
        desk = stage_of(original, "checkin")
        self.assertTrue(desk.name.startswith("G10"))
        start = reached(original, "checkin") - desk.walk_s
        token = planner.encode(q, {"fields": {"stops": [WC, MEAL]}})
        for seconds in (35, 44):
            # Use a fractional position rather than the rounded clock.
            x, z = desk.path_xz[0]
            marker = [x + desk.distance_m * t2.SCALE * (seconds + .4) / desk.walk_s, z]
            spent = start + seconds
            progress = t2.Cursor(
                stages=original.stages, route_sig=original.route_sig, spent_s=spent,
                position=marker, delay_s=28,
            )
            proposals.validate(planner.owner, q, progress)
            new, result = planner.calculate(q, progress, planner.decode(q, token))
            wc = stage_of(result, "wc")
            self.assertEqual(wc.stop_id, "3F-wc")
            self.assertEqual(wc.path_xz, paths.walk("3F", marker, [-94, 79.75]))
            self.assertEqual(reached(result, "wc") - wc.walk_s, spent)
            self.assertEqual([s.kind for s in result.stages if s.kind in {
                "wc", "checkin", "security", "food", "gate",
            }], ["wc", "checkin", "security", "food", "gate"])
            self.assertEqual(stage_of(result, "food").service_s, 1500)
            self.assertEqual(result.schedule.arrival_at,
                             q.start_at + timedelta(seconds=duration(result.stages) + 28))
            proposals.validate(planner.owner, new, t2.Cursor(
                stages=result.stages, route_sig=result.route_sig, spent_s=spent,
            ))
            cursor(result, spent)  # validate the entire chain of endpoints

    def test_nearest_by_walk_not_chord_and_no_ordinary_pharmacy(self):
        start = [-120, 8]
        self.assertLess(math.dist(start, [-94, 79.75]), math.dist(start, [-39, -7.75]))
        point, route = replan.nearest("3F", start, t2.Stop(**WC))
        self.assertEqual(point["id"], "3F-plaza-39")
        self.assertLess(replan._length(route), replan._length(paths.walk("3F", start, [-94, 79.75])))
        point, route = replan.nearest("1F", [-47, 39.75], t2.Stop(**AID))
        self.assertEqual(point["id"], "1F-medical")
        self.assertGreater(replan._length(route), 0)
        self.assertIsNone(replan.nearest("3F", [57, -16], t2.Stop(**WC)))

    def test_interrupt_queue_and_resume_only_unfinished_seconds(self):
        original = replan.build(trip(gate="B267"))
        for kind in ("checkin", "security"):
            with self.subTest(kind=kind):
                spent = reached(original, kind) + 37
                stage = stage_of(original, kind)
                q = trip(gate="B267", stops=[WC])
                result = replan.build(q, progress=cursor(original, spent))
                wc = stage_of(result, "wc")
                self.assertEqual(wc.path_xz[0], stage.path_xz[-1])
                self.assertEqual(reached(result, "wc") - wc.walk_s, spent)
                self.assertEqual(paths.zone(wc.floor, *wc.path_xz[-1]), "public")
                later = replan.build(q, progress=cursor(result, spent + 1))
                for r in (result, later):
                    remaining = [s for s in r.stages if s.kind == kind]
                    self.assertEqual([s.service_s for s in remaining], [stage.service_s - 37])
                    self.assertEqual(remaining[0].path_xz[-1], stage.path_xz[-1])
                    self.assertGreater(reached(r, kind), reached(r, "wc"))
                    cursor(r, spent)

    def test_meal_already_underway_receives_time_credit(self):
        original = replan.build(trip(gate="B267", stops=[MEAL]))
        q = trip(gate="B267", stops=[WC, MEAL])
        spent = reached(original, "food") + 92
        result = replan.build(q, progress=cursor(original, spent))
        self.assertEqual(reached(result, "wc") - stage_of(result, "wc").walk_s, spent)
        meal = stage_of(result, "food")
        self.assertEqual(meal.stop_id, stage_of(original, "food").stop_id)
        self.assertEqual(meal.service_s, 1500 - 92)
        self.assertGreater(reached(result, "food"), reached(result, "wc"))

    def test_entrance_and_active_lift_are_not_skipped(self):
        q = trip(origin="B1", step_free=True, stops=[WC])
        result = replan.build(q)
        self.assertEqual([s.kind for s in result.stages[:3]], ["screen", "wc", "lift"])
        self.assertEqual(stage_of(result, "wc").floor, "B1")
        original = replan.build(trip(origin="B1", step_free=True))
        marker = stage_of(original, "screen").path_xz[-1]
        progress = cursor(original, reached(original, "screen") - 1, position=marker)
        at_scanner = replan.build(q, progress=progress)
        self.assertLess(reached(at_scanner, "screen"), reached(at_scanner, "wc"))
        self.assertIsNone(replan.nearest("B1", marker, t2.Stop(**WC)))
        lift = stage_of(original, "lift")
        spent = reached(original, "lift") + 1
        result = replan.build(q, progress=cursor(original, spent))
        wc = stage_of(result, "wc")
        self.assertEqual((wc.floor, wc.path_xz[0]), (lift.next_floor, lift.path_xz[-1]))
        self.assertEqual(reached(result, "wc") - wc.walk_s, spent - 1 + lift.service_s)

    def test_closed_international_lane_and_same_area_airside_transfer(self):
        original = replan.build(trip(gate="A152"))
        q = trip(gate="A152", stops=[AID])
        for kind in ("border", "security"):
            with self.assertRaises(HTTPException) as error:
                replan.build(q, progress=cursor(original, reached(original, kind) + 1))
            self.assertIn("工作人员", error.exception.detail)
        for gate, area in (("A152", "international"), ("B155", "domestic")):
            original = replan.build(trip(gate=gate, step_free=True))
            spent = reached(original, "wait") - 2
            request = trip(gate=gate, step_free=True, stops=[AID])
            result = replan.build(request, progress=cursor(original, spent))
            self.assertEqual(sum(s.kind == "security" for s in result.stages), 1)
            self.assertTrue(all(s.kind == "lift" for s in result.stages if s.next_floor))
            aid = stage_of(result, "pharmacy")
            self.assertIn("急救", aid.name)
            self.assertEqual(paths.zone(aid.floor, *aid.path_xz[-1]), area)
            cursor(result, spent)

    def test_explicit_repeat_but_no_repeat_on_unrelated_change(self):
        q = trip(stops=[WC])
        first = replan.build(q)
        during = reached(first, "wc") + 12
        longer = trip(stops=[{**WC, "minutes": 10}])
        result = replan.build(longer, progress=cursor(first, during))
        self.assertEqual([s.service_s for s in result.stages if s.stop_id], [600])
        spent = reached(first, "wc") + 307
        same = replan.build(q, progress=cursor(first, spent))
        self.assertEqual(sum(s.kind == "wc" for s in same.stages), 1)
        another = trip(stops=[{**WC, "occurrence": 2}])
        second = replan.build(another, progress=cursor(first, spent))
        visits = [s for s in second.stages if s.kind == "wc"]
        self.assertEqual(len(visits), 2)
        end = duration(second.stages[:second.stages.index(visits[1]) + 1])
        later = replan.build(another, progress=cursor(second, end + 1))
        self.assertEqual(sum(s.kind == "wc" for s in later.stages), 2)

    def test_explicit_after_security_restricts_an_ordinary_stop(self):
        original = replan.build(trip())
        progress = cursor(original, reached(original, "checkin") - 50)
        q = trip(stops=[{"kind": "wc", "minutes": 5, "after_security": True}])
        result = replan.build(q, progress=progress)
        self.assertGreater(reached(result, "wc"), reached(result, "security"))
        wc = stage_of(result, "wc")
        self.assertEqual(paths.zone(wc.floor, *wc.path_xz[-1]), "domestic")
