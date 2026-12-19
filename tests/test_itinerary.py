"""Exercise the v2 adapter against real PAJP searches, without model files or API keys."""

import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from algorithms import handoff
from backend.navigation.itinerary import ShopStop, solve_itinerary
from backend.navigation.models import Edge, Manifest


def edge(src, dst, metres=10, **kwargs):
    return Edge(
        id=f"{src}_{dst}", src=src, dst=dst, distance_m=metres,
        kind=kwargs.pop("kind", "walk"), step_free=kwargs.pop("step_free", True), **kwargs,
    )


def shop(key="a", minutes=5, **kwargs):
    return ShopStop(
        id=key, node=kwargs.pop("node", key), name=key.upper(), duration_min=minutes, **kwargs
    )


class ItineraryTest(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)  # 08:00 in Guangzhou
        self.pack = Manifest(
            schema_version=1, airport="TEST", terminal="T", source="training",
            frame="glTF-m-Y-up", floors=[dict(id="F", name="Floor", model_sha256="0" * 64)],
            nodes={
                name: dict(floor="F", xyz_m=[x, 0, 0])
                for x, name in enumerate(["door", "desk", "screen", "a", "b", "gate", "other"])
            },
            edges=[
                edge("door", "desk"),
                edge("screen", "desk", both=True, via_m=[[1.7, 0, 0], [1.3, 0, 0]]),
                edge("screen", "gate"),
                edge("screen", "a"), edge("a", "gate"),
                edge("screen", "b", 20), edge("b", "gate", 20), edge("a", "b"),
            ],
            entries=[dict(id="E", node="door", name="Entry", transfer_s=0)],
            gates=[
                dict(id="G", node="gate", name="Gate", checkpoints=["desk", "screen"]),
                dict(id="H", node="other", name="Other", checkpoints=["desk"]),
            ],
        )

    def plan(self, *stops, cutoff_s=None, step_free=False, **kwargs):
        cutoff = self.start + timedelta(seconds=cutoff_s) if cutoff_s is not None else None
        return solve_itinerary(
            self.pack, "test", self.pack.entries[0], self.pack.gates[0], step_free,
            kwargs.pop("speed", 1), start=self.start, cutoff=cutoff, stops=stops, **kwargs,
        )

    def rejected(self, *args, **kwargs):
        with self.assertRaises(HTTPException) as error:
            self.plan(*args, **kwargs)
        self.assertEqual(error.exception.status_code, 422)

    def test_original_solver_without_stops_and_reverse_geometry(self):
        with patch.object(handoff, "solve", wraps=handoff.solve) as solve:
            indoor, schedule = self.plan()
        solve.assert_called_once()
        self.assertEqual(schedule.solver, "PAJP")
        self.assertEqual(schedule.status, "ok")
        self.assertIsNone(schedule.margin_s)
        self.assertEqual([s.dst for s in indoor.segments], ["desk", "screen", "gate"])
        self.assertEqual([p[0] for p in indoor.segments[1].points_m], [1, 1.3, 1.7, 2])
        self.assertTrue(all(s.kind == "walk" for s in indoor.segments))
        self.assertEqual(indoor.duration_s, schedule.elapsed_s)
        self.assertEqual(schedule.arrival_at, self.start + timedelta(seconds=30))
        self.assertFalse(schedule.search_limited)
        self.assertEqual(self.plan()[1].plan_version, schedule.plan_version)

    def test_guards_prevent_shortcuts_even_via_reverse_edge(self):
        self.pack.edges += [
            edge("door", "screen", 1), edge("other", "door", 1, both=True),
            edge("other", "desk", 1), edge("desk", "gate", 1), edge("gate", "screen", 1),
            edge("gate", "a", 1),
        ]
        indoor, _ = self.plan(shop(required=True))
        self.assertEqual([s.dst for s in indoor.segments], ["desk", "screen", "a", "gate"])
        self.pack.edges[0].open = False
        self.rejected()

    def test_closures_and_step_free(self):
        self.pack.edges[1].open = False
        self.pack.edges.append(edge("desk", "screen", kind="stairs", step_free=False))
        self.assertEqual(self.plan()[0].segments[1].kind, "stairs")
        self.rejected(step_free=True)
        self.pack.edges.append(edge("desk", "a", 4, kind="elevator", extra_s=40))
        self.pack.edges.append(edge("a", "screen", 5))
        indoor, _ = self.plan(step_free=True, speed=0.5)
        self.assertEqual(indoor.segments[1].duration_s, 48)
        self.assertEqual(indoor.distance_m, 29)

    def test_required_and_optional_reordered_and_time_accounted(self):
        indoor, schedule = self.plan(shop("b", required=True), shop("a"), cutoff_s=700)
        self.assertEqual([v.id for v in schedule.visits], ["a", "b"])
        self.assertEqual([v.required for v in schedule.visits], [False, True])
        self.assertEqual(indoor.duration_s, 60)
        self.assertEqual(schedule.dwell_s, 600)
        self.assertEqual(schedule.elapsed_s, 660)
        self.assertEqual(schedule.margin_s, 40)
        self.assertEqual(schedule.arrival_at, self.start + timedelta(seconds=660))
        self.assertFalse(schedule.excluded)

    def test_same_waypoint_independent_windows_no_overlap(self):
        _, schedule = self.plan(
            shop("board", node="a", opens="08:07", closes="08:12"),
            shop("scan", node="a", closes="08:06"),
            cutoff_s=730,
        )
        self.assertEqual([v.id for v in schedule.visits], ["scan", "board"])
        first, second = schedule.visits
        self.assertEqual(first.end_at, second.arrival_at)
        self.assertEqual(second.start_at, self.start + timedelta(minutes=7))
        self.assertEqual(schedule.opening_wait_s, 90)
        self.assertEqual(schedule.elapsed_s, 730)
        self.assertEqual(schedule.margin_s, 0)

    def test_budget_buffer_and_late_reporting(self):
        for cutoff, buffer, reason in [(339, 0, "DEADLINE"), (399, 1, "BUFFER")]:
            with self.subTest(cutoff=cutoff):
                indoor, schedule = self.plan(shop(), cutoff_s=cutoff, buffer_min=buffer)
                self.assertEqual(schedule.excluded[0].reason, reason)
                self.assertEqual(schedule.elapsed_s, indoor.duration_s)
                self.assertFalse(schedule.visits)
        _, tight = self.plan(shop(required=True), cutoff_s=399, buffer_min=1)
        self.assertEqual((tight.status, tight.margin_s), ("tight", 59))
        _, late = self.plan(shop(required=True), cutoff_s=339)
        self.assertEqual((late.status, late.margin_s), ("late", -1))
        _, passed = self.plan(cutoff_s=-10)
        self.assertEqual((passed.status, passed.margin_s), ("late", -40))

    def test_previous_day_cutoff_and_five_stores_at_one_waypoint(self):
        self.start = datetime.fromisoformat("2026-01-02T00:00:10+08:00")
        stops = [shop(f"s{i}", minutes=1, node="a") for i in range(5)]
        _, late = self.plan(*stops, cutoff_s=-60, buffer_min=1)
        self.assertEqual((late.status, late.margin_s), ("late", -90))
        self.assertFalse(late.visits)
        self.assertEqual([s.reason for s in late.excluded], ["DEADLINE"] * 5)
        _, exact = self.plan(*stops, cutoff_s=400, buffer_min=1)
        self.assertEqual((len(exact.visits), exact.margin_s), (5, 60))
        self.assertFalse(exact.search_limited)
        _, limited = self.plan(*stops, cutoff_s=399, buffer_min=1)
        self.assertEqual((len(limited.visits), limited.margin_s), (4, 119))

    def test_no_optional_shopping_during_mandatory_wait_when_late_or_tight(self):
        for cutoff, reason in [(60, "DEADLINE"), (1510, "BUFFER")]:
            with self.subTest(cutoff=cutoff):
                _, schedule = self.plan(
                    shop(required=True, opens="08:20"), shop("b", node="a"),
                    cutoff_s=cutoff, buffer_min=1,
                )
                self.assertEqual([s.id for s in schedule.visits], ["a"])
                self.assertEqual(schedule.excluded[0].reason, reason)
                self.assertEqual(schedule.dwell_s, 300)
                self.assertEqual(schedule.opening_wait_s, 1170)

    def test_closed_unreachable_and_overrunning_stops(self):
        self.pack.edges[5].open = False  # b still reachable via a
        self.pack.edges[7].open = False
        _, schedule = self.plan(shop("a", open=False), shop("b"))
        self.assertEqual(
            [(s.id, s.reason) for s in schedule.excluded],
            [("a", "CLOSED"), ("b", "NO_FEASIBLE_ROUTE")],
        )
        self.rejected(shop(open=False, required=True))
        self.rejected(shop("b", required=True))
        self.rejected(shop(closes="08:05", required=True))
        self.assertFalse(self.plan(shop(closes="08:05"))[1].visits)

    def test_midnight_and_utc_offsets(self):
        self.start = datetime.fromisoformat("2026-01-01T23:59:30+08:00")
        _, schedule = self.plan(shop(opens="22:00", closes="00:05"), cutoff_s=340)
        self.assertEqual(schedule.margin_s, 0)
        self.assertEqual(schedule.arrival_at, datetime.fromisoformat("2026-01-02T00:05:10+08:00"))
        _, next_day = self.plan(shop(opens="00:01", closes="08:00"), cutoff_s=400)
        self.assertEqual(next_day.opening_wait_s, 60)
        self.assertEqual(next_day.margin_s, 0)
        self.start += timedelta(minutes=1)
        _, already_open = self.plan(shop(opens="22:00", closes="00:10"), cutoff_s=340)
        self.assertEqual(already_open.margin_s, 0)

    def test_split_across_daily_windows_when_one_visit_fits_before_closing(self):
        self.start = datetime.fromisoformat("2026-01-01T22:54:30+08:00")
        _, schedule = self.plan(
            shop("a", opens="07:00", closes="23:00"),
            shop("b", node="a", opens="07:00", closes="23:00"),
            cutoff_s=8 * 3600 + 12 * 60, buffer_min=1,
        )
        self.assertEqual(len(schedule.visits), 2)
        self.assertEqual(schedule.visits[0].end_at, datetime.fromisoformat("2026-01-01T23:00:00+08:00"))
        self.assertEqual(schedule.visits[1].start_at, datetime.fromisoformat("2026-01-02T07:00:00+08:00"))
        self.assertEqual(schedule.opening_wait_s, 8 * 3600)
        self.assertEqual(schedule.margin_s, 80)

    def test_delayed_arrival_and_next_opening_keep_buffer_rules(self):
        self.start = datetime.fromisoformat("2026-01-01T22:54:45+08:00")
        stop = shop(opens="07:00", closes="23:00")
        _, schedule = self.plan(stop, cutoff_s=8*3600+11*60, buffer_min=1)
        self.assertFalse(schedule.visits)
        self.assertEqual(schedule.excluded[0].reason, "BUFFER")
        _, required = self.plan(stop.model_copy(update={"required":True}), cutoff_s=8*3600+11*60, buffer_min=1)
        self.assertEqual(required.status, "tight")
        self.assertEqual(required.visits[0].start_at, datetime.fromisoformat("2026-01-02T07:00:00+08:00"))

    def test_bounds_and_invalid_selections(self):
        self.rejected(shop(), shop())
        self.rejected(shop(node="missing"))
        self.rejected(shop(node="screen"))
        self.rejected(*(shop(str(i), node="a") for i in range(6)))
        self.rejected(cutoff_s=86401)
        self.rejected(buffer_min=121)
        self.rejected(speed=float("nan"))
        self.start = self.start.replace(tzinfo=None)
        self.rejected()
        for invalid in (dict(opens="24:00"), dict(closes="25:01"), dict(minutes=0)):
            with self.assertRaises(ValidationError):
                shop(**invalid)
