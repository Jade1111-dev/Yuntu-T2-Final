"""Exercise T2 playback against the bundled corridors, account API and real PAJP solver."""

import os
import tempfile
import unittest
from datetime import datetime, timedelta
from itertools import pairwise
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from algorithms import handoff
from backend import main
from backend.navigation import t2

BASE = "/api/v2/t2/"
BEAUTY = {"id": "beauty", "minutes": 5}
GENERAL = {"id": "general", "minutes": 5}


class T2Test(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "t2.sqlite"))
        self.enterContext(patch.dict(os.environ, {"RBCC_OFFLINE": "1"}, clear=True))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest", json={}).raise_for_status()
        self.query = {
            "gate": "A60", "origin": "3F", "buffer_min": 10,
            "start_at": "2026-02-03T08:00:00+08:00", "cutoff_at": "2026-02-03T11:00:00+08:00",
        }

    def plan(self, code=200, **changes):
        query = self.query | changes
        res = self.client.post(BASE + "plan", json=query)
        self.assertEqual(res.status_code, code, res.text[:200])
        self.assertIn("no-store", res.headers["cache-control"])
        self.assertNotIn("wheelchair", res.text)
        data = res.json()
        if code == 200:
            self.check_playback(query, data)
        return data

    def check_playback(self, query, data):
        stages, schedule = data["stages"], data["schedule"]
        self.assertEqual(schedule["solver"], "PAJP")
        self.assertEqual(stages[0]["floor"], query["origin"])
        kinds = [s["kind"] for s in stages]
        self.assertEqual(kinds.count("screen"), 1)
        self.assertEqual(kinds.count("security"), 1)
        check = kinds.index("screen")
        self.assertGreater(stages[check]["service_s"], 0)
        for kind in ["checkin", "bag", "security", "border", "customs"]:
            if kind in kinds:
                self.assertLess(check, kinds.index(kind))
        if data["step_free"]:
            self.assertTrue(all(s["kind"] == "lift" for s in stages if s["next_floor"]))
        self.assertEqual(stages[-1]["kind"], "gate")
        self.assertIn(t2.gate_ref(query["gate"]), stages[-1]["name"])
        self.assertAlmostEqual(sum(s["distance_m"] for s in stages), data["distance_m"], delta=0.01)
        for a, b in pairwise(stages):
            self.assertEqual(a["path_xz"][-1], b["path_xz"][0])
            self.assertEqual(a["next_floor"] or a["floor"], b["floor"])

        # Rebuild the playback clock independently. Waiting for opening belongs
        # to the shop's stage and must not shift subsequent visits twice.
        start = clock = datetime.fromisoformat(query["start_at"])
        visits = schedule["visits"]
        self.assertEqual(sum(s["kind"] == "shop" for s in stages), len(visits))
        index = dwell = waiting = 0
        for stage in stages:
            self.assertGreaterEqual(stage["walk_s"], 0)
            self.assertGreaterEqual(stage["service_s"], 0)
            clock += timedelta(seconds=stage["walk_s"])
            end = clock + timedelta(seconds=stage["service_s"])
            if stage["kind"] == "shop":
                visit = visits[index]
                index += 1
                self.assertEqual(stage["name"], visit["name"])
                self.assertEqual(clock, datetime.fromisoformat(visit["arrival_at"]))
                began = datetime.fromisoformat(visit["start_at"])
                self.assertLessEqual(clock, began)
                self.assertEqual(end, datetime.fromisoformat(visit["end_at"]))
                self.assertEqual((end - began).total_seconds(), visit["duration_s"])
                dwell += visit["duration_s"]
                waiting += (began - clock).total_seconds()
            clock = end
        self.assertEqual(dwell, schedule["dwell_s"])
        self.assertEqual(waiting, schedule["opening_wait_s"])
        self.assertEqual(clock, datetime.fromisoformat(schedule["arrival_at"]))
        self.assertEqual((clock - start).total_seconds(), schedule["elapsed_s"])
        cutoff = datetime.fromisoformat(query["cutoff_at"])
        self.assertEqual((cutoff - clock).total_seconds(), schedule["margin_s"])

    def test_session_required_before_search(self):
        self.client.cookies.clear()
        with patch.object(handoff, "solve") as solve:
            self.plan(401)
            solve.assert_not_called()

    def test_public_catalog_graph_and_plan_agree(self):
        with patch.object(handoff, "solve", wraps=handoff.solve) as solve:
            route = self.plan()
            solve.assert_called_once()
        self.client.cookies.clear()
        catalog = self.client.get(BASE + "catalog").raise_for_status().json()
        graph = self.client.get(BASE + "graph").raise_for_status().json()
        self.assertEqual(catalog["source"], "training")
        self.assertFalse(catalog["amap_ready"])
        self.assertEqual(catalog["map_version"], "T2-" + graph["source_sha256"][:16])
        self.assertEqual(route["map_version"], catalog["map_version"])
        shops = {s["id"]: (s["opens"], s["closes"]) for s in catalog["shops"]}
        self.assertEqual(len(shops), len(catalog["shops"]))
        self.assertEqual(shops["general"], ("00:00", "24:00"))
        self.assertEqual(shops["beauty"], ("07:00", "23:00"))

    def test_assistant_only_receives_server_computed_indoor_summary(self):
        self.client.post("/api/auth/register", json={
            "user_id": "route-passenger", "password": "not-a-real-credential",
            "support": {"wheelchair": True, "age_group": "senior"},
        }).raise_for_status()
        payload = {"trip": self.query, "question": "How much time do I have?"}
        with patch("backend.navigation.t2.httpx.post") as post:
            for consent in (1, "true"):
                self.assertEqual(self.client.post(
                    BASE+"ask", json={**payload, "share_with_model": consent},
                ).status_code, 422)
            for consent in (False, True):
                payload["share_with_model"] = consent
                local = self.client.post(BASE+"ask", json=payload).raise_for_status().json()
                self.assertTrue(local["local"])
                self.assertIn("A60", local["answer"])
            self.assertEqual(self.client.post(
                BASE+"ask", json={**payload, "coordinates": [1, 2]},
            ).status_code, 422)
            post.assert_not_called()
            post.return_value.json.return_value = {
                "choices": [{"message": {"content": "An answer."}}],
            }
            with patch.dict(os.environ, {"RBCC_OFFLINE": "0", "DEEPSEEK_API_KEY": "test-token"}):
                response = self.client.post(BASE+"ask", json=payload)
            self.assertEqual(response.json(), {"answer": "An answer."})
            messages = post.call_args.kwargs["json"]["messages"]
            self.assertEqual(messages[1]["content"], payload["question"])
            context = messages[0]["content"]
            self.assertIn("A60", context)
            self.assertIn("gate_arrival", context)
            for secret in [
                "route-passenger", "senior", "wheelchair", "step_free", "test-token", "path_xz",
                "低位值机", "无障碍通道",
            ]:
                self.assertNotIn(secret, context)

    def test_invalid_trip_and_selection_fields(self):
        too_many = ("tumi", "coach", "mcm", "marc", "chloe", "general")
        for changes in (
            {"origin": "2F"}, {"gate": "C01"}, {"gate": "A999"}, {"step_free": 1},
            {"stairs": 1}, {"island": "I"}, {"island": "O"}, {"island": "K01"},
            {"island": "J"}, {"gate": "B251", "island": "K"},
            {"gate": "B251", "online": True, "bag": False, "island": "H"},
            {"online": "false"}, {"bag": None}, {"buffer_min": -1}, {"buffer_min": 121},
            {"start_at": "2026-02-03T08:00:00"}, {"cutoff_at": 0}, {"speed": 10},
            {"cutoff_at": "2026-02-04T08:00:01+08:00"},
            {"shops": [BEAUTY, BEAUTY]}, {"shops": [BEAUTY | {"id": "unknown"}]},
            {"shops": [BEAUTY | {"opens": "00:00"}]}, {"shops": [BEAUTY | {"node": "gate"}]},
            {"shops": [BEAUTY | {"id": i} for i in too_many]},
        ):
            with self.subTest(changes=changes):
                self.plan(422, **changes)
        for stamp in ("0001-01-01T00:00:00+08:00", "9999-12-31T23:59:59+00:00"):
            with self.subTest(stamp=stamp):
                self.plan(422, start_at=stamp, cutoff_at=stamp)
        for minutes in (0, 61, True, "5"):
            with self.subTest(minutes=minutes):
                self.plan(422, shops=[BEAUTY | {"minutes": minutes}])

    def test_representative_gates_origins_and_controls(self):
        for gate, origin, online, bag, step_free in (
            ("A60", "3F", True, False, False),
            ("A144", "B1", False, True, True),
            ("A173", "1F", False, False, False),
            ("B171", "3F", True, False, False),
            ("B255,B256", "B1", False, True, False),
            ("B269,270", "1F", True, True, True),
            ("B279", "B1", False, False, True),
            ("B251", "B2", False, True, False),
            ("A152", "B2", True, False, True),
        ):
            with self.subTest(gate=gate):
                data = self.plan(
                    gate=gate, origin=origin, online=online, bag=bag, step_free=step_free,
                )
                kinds = [s["kind"] for s in data["stages"]]
                self.assertEqual(data["step_free"], step_free)
                self.assertEqual(kinds.count("security"), 1)
                self.assertNotIn("duty", kinds)
                if step_free:
                    self.assertIn("lift", kinds)
                    self.assertNotIn("escalator", kinds)
                if gate.startswith("A"):
                    self.assertLess(kinds.index("customs"), kinds.index("border"))
                    self.assertLess(kinds.index("border"), kinds.index("security"))
                else:
                    self.assertNotIn("customs", kinds)
                    self.assertNotIn("border", kinds)
                    if online:
                        self.assertNotIn("checkin", kinds)
                        self.assertEqual("bag" in kinds, bag)

    def test_gate_groups_drive_the_default_checkin_island(self):
        graph = self.client.get(BASE + "graph").raise_for_status().json()
        # A combined stand such as B255,B256 is one routing destination.
        gates = {key.split("/")[0] for key in graph["piers"]}
        self.assertEqual(len(gates), 108)
        self.assertEqual(set(graph["gate_floors"]), gates)
        self.assertEqual(set(graph["gate_islands"]), gates)
        # Adding new gates must not silently reassign the existing check-in desks.
        for gate, island in {"B268": "G", "B251": "C", "A152": "N", "A60": "K"}.items():
            self.assertEqual(graph["gate_islands"][gate], island)
        for gate, island in graph["gate_islands"].items():
            with self.subTest(gate=gate, island=island):
                self.assertIn(island, "KLMNPQ" if gate.startswith("A") else "CDEFGHJ")
                stages = self.plan(gate=gate)["stages"]
                self.assertEqual(stages[-1]["floor"], graph["gate_floors"][gate])
                desk = next(s for s in stages if s["kind"] == "checkin")
                self.assertTrue(desk["name"].startswith(island), desk["name"])

    def test_mixed_gate_floors_and_shared_stands(self):
        for floor, gates in {
            "1F": ["A50", "A51", "A60", "B50", "B51", "B52"],
            "2F": ["B168", "B256", "B270"],
            "3F": ["A135", "A144", "A152", "B156", "B166"],
            "4F": ["A168", "A173", "B155", "B167"],
        }.items():
            for gate in gates:
                with self.subTest(floor=floor, gate=gate):
                    stages = self.plan(gate=gate, step_free=True)["stages"]
                    self.assertEqual(stages[-1]["floor"], floor)
                    transfers = [s["next_floor"] for s in stages if s["next_floor"]]
                    self.assertEqual(transfers, [] if floor == "3F" else [floor])
                    self.assertEqual(any(s["kind"] == "border" for s in stages), gate.startswith("A"))
        for single, combined in [("B256", "B255,B256"), ("B270", "B269,270")]:
            self.assertEqual(self.plan(gate=single), self.plan(gate=combined))

    def test_international_duty_route_preserves_the_onward_pier(self):
        for gate, floor in [("A50", "1F"), ("A152", "3F"), ("A173", "4F")]:
            with self.subTest(gate=gate):
                direct = self.plan(gate=gate)["stages"]
                via = self.plan(gate=gate, shops=[GENERAL])["stages"]
                kinds = [s["kind"] for s in via]
                first = kinds.index("security") + 1
                self.assertEqual(kinds[first:first + 2], ["duty", "shop"])
                self.assertEqual(via[first]["path_xz"][-1], t2.ZONE)
                self.assertEqual(via[first + 2]["path_xz"][0], t2.ZONE)
                self.assertEqual(via[first + 2]["path_xz"][1:], direct[first]["path_xz"][2:])
                self.assertEqual(via[first + 3:], direct[first + 1:])
                self.assertEqual(via[-1]["floor"], floor)

    def test_gate_assignment_respects_overrides_and_baggage(self):
        def desks(gate="B268", **options):
            stages = self.plan(gate=gate, **options)["stages"]
            return [(s["kind"], s["name"][0]) for s in stages if s["kind"] in ("checkin", "bag")]

        self.assertEqual(desks(bag=False), [("checkin", "G")])
        self.assertEqual(desks(island="H", step_free=True), [("checkin", "H")])
        self.assertEqual(desks(online=True, bag=False), [])
        self.assertEqual(desks(online=True, bag=True), [("bag", "G")])
        self.assertEqual(desks(online=True, bag=True, island="C"), [("bag", "C")])
        # Online international passengers still visit the desk for document checks.
        self.assertEqual(desks("A60", online=True, bag=False), [("checkin", "K")])

    def test_all_islands_route_through_the_requested_area(self):
        for gate, islands in [("B251", "CDEFGHJ"), ("A152", "KLMNPQ")]:
            counters = set()
            for island in islands:
                with self.subTest(gate=gate, island=island):
                    stages = self.plan(gate=gate, island=island, bag=True)["stages"]
                    kinds = [s["kind"] for s in stages]
                    desk = kinds.index("checkin")
                    self.assertIn(island, stages[desk]["name"])
                    counters.add(tuple(stages[desk]["path_xz"][-1]))
                    screening = kinds.index("security")
                    distance = sum(s["distance_m"] for s in stages[desk + 1:screening + 1])
                    # The previous hall's longest counter-to-security walk was 220 m.
                    self.assertGreater(distance, 220)
            self.assertEqual(len(counters), len(islands))

    def test_stairs_are_optional_and_never_override_step_free(self):
        for origin in ("3F", "1F", "B1", "B2"):
            with self.subTest(origin=origin):
                route = self.plan(origin=origin, gate="B253", stairs=True, island="H")
                kinds = [s["kind"] for s in route["stages"] if s["next_floor"]]
                self.assertIn("stairs", kinds)
                self.assertNotIn("escalator", kinds)
                accessible = self.plan(origin=origin, gate="B253", stairs=True, step_free=True)
                self.assertTrue(accessible["step_free"])
        self.assertEqual(self.plan(island=None), self.plan())

    def test_domestic_gate_cannot_route_through_international_shops(self):
        self.plan(422, gate="B171", shops=[GENERAL])

    def test_registered_accessibility_and_shared_zone(self):
        self.client.post("/api/auth/register", json={
            "user_id": "t2traveler", "password": "example-pass-123", "support": {"wheelchair": True},
        }).raise_for_status()
        shops = [BEAUTY, {"id": "coach", "minutes": 2}, GENERAL]
        route = self.plan(origin="B1", gate="A144", step_free=False, stairs=True, shops=shops)
        self.assertTrue(route["step_free"])
        kinds = [s["kind"] for s in route["stages"]]
        self.assertNotIn("escalator", kinds)
        self.assertIn("lift", kinds)
        self.assertEqual(kinds.count("duty"), 1)
        self.assertLess(kinds.index("security"), kinds.index("duty"))
        self.assertLess(kinds.index("duty"), kinds.index("shop"))
        zone = self.client.get(BASE + "catalog").json()["zone_xz"]
        for stage in route["stages"]:
            if stage["kind"] == "shop":
                self.assertEqual((stage["floor"], stage["path_xz"]), ("3F", [zone]))
        self.assertCountEqual(
            [(v["id"], v["duration_s"]) for v in route["schedule"]["visits"]],
            [(s["id"], s["minutes"] * 60) for s in shops],
        )

    def test_guangzhou_opening_wait_and_overnight_shop(self):
        early = self.plan(start_at="2026-02-02T22:00:00Z", shops=[BEAUTY])["schedule"]
        self.assertGreater(early["opening_wait_s"], 0)
        self.assertEqual(
            datetime.fromisoformat(early["visits"][0]["start_at"]),
            datetime.fromisoformat("2026-02-03T07:00:00+08:00"),
        )
        night = self.plan(
            start_at="2026-02-03T23:10:00+08:00", cutoff_at="2026-02-04T01:00:00+08:00",
            shops=[BEAUTY, GENERAL],
        )["schedule"]
        self.assertEqual([v["id"] for v in night["visits"]], ["general"])
        self.assertEqual([e["id"] for e in night["excluded"]], ["beauty"])
        self.assertEqual(night["opening_wait_s"], 0)

    def test_start_before_closing_but_reach_shop_after_closing(self):
        schedule = self.plan(
            start_at="2026-02-02T22:50:00+08:00", cutoff_at="2026-02-03T08:10:00+08:00",
            shops=[BEAUTY],
        )["schedule"]
        self.assertEqual([v["id"] for v in schedule["visits"]], ["beauty"])
        visit = schedule["visits"][0]
        self.assertGreater(
            datetime.fromisoformat(visit["arrival_at"]), datetime.fromisoformat("2026-02-02T23:00:00+08:00"),
        )
        self.assertEqual(
            datetime.fromisoformat(visit["start_at"]), datetime.fromisoformat("2026-02-03T07:00:00+08:00"),
        )
        self.assertGreaterEqual(schedule["margin_s"], 600)

    def test_short_airport_window_includes_entrance_and_international_checks(self):
        for minute, status in [(30, "late"), (45, "tight")]:
            with self.subTest(minutes=minute):
                trip = self.plan(
                    gate="A152", origin="3F", bag=True, shops=[BEAUTY],
                    start_at="2026-12-18T11:00:00+08:00",
                    cutoff_at=f"2026-12-18T11:{minute}:00+08:00",
                )
                schedule = trip["schedule"]
                self.assertEqual(schedule["status"], status)
                self.assertEqual(schedule["visits"], [])
                self.assertEqual(schedule["margin_s"], minute * 60 - schedule["elapsed_s"])
                # The first leg starts at drop-off and ends at the door.
                entrance, screening = trip["stages"][:2]
                self.assertEqual(entrance["name"], "48 号门")
                self.assertGreater(entrance["distance_m"], 0)
                self.assertEqual(screening["kind"], "screen")
                self.assertIn("48", screening["name"])

    def test_previous_day_cutoff_remains_late(self):
        late = self.plan(
            start_at="2026-02-03T00:00:10+08:00", cutoff_at="2026-02-02T23:59:10+08:00",
            shops=[GENERAL],
        )["schedule"]
        self.assertEqual(late["status"], "late")
        self.assertEqual(late["margin_s"], -60 - late["elapsed_s"])
        self.assertFalse(late["visits"])
        self.assertEqual(late["excluded"], [{"id": "general", "reason": "DEADLINE"}])

    def test_gate_buffer_boundary_to_the_second(self):
        full = self.plan(shops=[GENERAL])["schedule"]
        cutoff = datetime.fromisoformat(full["arrival_at"]) + timedelta(minutes=10)
        exact = self.plan(shops=[GENERAL], cutoff_at=cutoff.isoformat())["schedule"]
        self.assertEqual((exact["margin_s"], len(exact["visits"])), (600, 1))
        sooner = self.plan(shops=[GENERAL], cutoff_at=(cutoff - timedelta(seconds=1)).isoformat())
        self.assertEqual(sooner["schedule"]["excluded"], [{"id": "general", "reason": "BUFFER"}])
        self.assertNotIn("shop", [s["kind"] for s in sooner["stages"]])
        self.assertGreaterEqual(sooner["schedule"]["margin_s"], 600)
        direct = datetime.fromisoformat(sooner["schedule"]["arrival_at"])
        tight = self.plan(cutoff_at=(direct + timedelta(seconds=599)).isoformat())["schedule"]
        self.assertEqual((tight["status"], tight["margin_s"]), ("tight", 599))
