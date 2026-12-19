"""Walking estimates use the same equipment and lift coordinates as the web map."""

import unittest
from unittest.mock import patch

from backend.navigation.equipment_search import nearest, zone
from backend.navigation.t2 import graph


def point(floor, x, z):
    return {"floor": floor, "x": x, "z": z}


class EquipmentSearch(unittest.TestCase):
    def setUp(self):
        self.stations = [dict(site, available=1) for site in graph()["equipment"]]

    def test_every_station_is_its_own_nearest_and_search_does_not_mutate_stock(self):
        self.assertEqual(len(self.stations), 38)
        for site in self.stations:
            with self.subTest(site=site["id"]):
                self.assertEqual(
                    nearest(self.stations, site["kind"], site),
                    {
                        "station_id": site["id"],
                        "distance_m": 0,
                        "via": "同层",
                    },
                )
                self.assertEqual(site["available"], 1)

    def test_empty_station_is_only_valid_for_returns(self):
        site = dict(self.stations[0], available=0)
        self.assertIsNone(nearest([site], site["kind"], site))
        self.assertEqual(nearest([site], site["kind"], site, returning=True)["distance_m"], 0)
        self.assertIsNone(nearest([], "wheelchair", site))

    def test_public_lift_can_beat_farther_same_floor_after_stock_runs_out(self):
        here = point("B1", -66, 74)
        for site in self.stations:
            if site["floor"] == "B1" and site["x"] < 0:
                site["available"] = 0
        # Walking to L1 and away from L1 on 3F costs 20 + 12 scene units.
        answer = nearest(self.stations, "wheelchair", here)
        self.assertEqual(answer["via"], "经 L1 直梯至 3F")
        self.assertEqual(answer["distance_m"], round(32 / 0.4))
        self.assertEqual(answer, nearest(self.stations[::-1], "wheelchair", here))

    def test_lift_penalty_and_disconnected_landings(self):
        here = point("1F", 54, 82)
        there = dict(point("B1", 54, 82), id="up", kind="wheelchair", available=1)
        near = dict(there, floor="1F", x=42, id="near")
        self.assertEqual(nearest([there, near], "wheelchair", here)["station_id"], "near")
        self.assertEqual(nearest([there], "wheelchair", here)["via"], "经 L2 直梯至 B1")
        partial = [p for p in graph()["equipment_lifts"] if p["id"] in ("L11F", "L2B1")]
        with patch.dict(graph(), equipment_lifts=partial):
            self.assertIsNone(nearest([there], "wheelchair", here))

    def test_security_boundaries_and_airside_lifts(self):
        self.assertEqual(zone("3F", 0, -32), "public")
        self.assertEqual(zone("3F", 0, -32.1), "international")
        public = [p for p in self.stations if zone(p["floor"], p["x"], p["z"]) == "public"]
        secure = [p for p in self.stations if p not in public]
        self.assertIsNone(nearest(secure, "wheelchair", point("3F", -18, -32)))
        for x, level, groups in [(-18, "2F", "L[34]"), (19, "4F", "L[56]")]:
            for floor in ("1F", "3F"):
                with self.subTest(floor=floor, x=x):
                    here = point(floor, x, -40)
                    self.assertIsNone(nearest(public, "wheelchair", here, returning=True))
                    self.assertIsNone(nearest(self.stations, "trolley", here))
                    target = [p for p in secure if p["floor"] == level]
                    answer = nearest(target, "wheelchair", here)
                    self.assertRegex(answer["via"], f"经 {groups} 直梯至 {level}")
                    opposite = [p for p in secure if zone(p["floor"], p["x"], p["z"])
                                != zone(floor, x, -40)]
                    self.assertIsNone(nearest(opposite, "wheelchair", here))

    def test_northeast_domestic_spur_and_east_international_pier(self):
        self.assertEqual(zone("3F", 166, 25), "international")
        self.assertEqual(zone("3F", 166, -100), "domestic")
        self.assertEqual(zone("4F", 146, -100), "domestic")
        self.assertEqual(zone("1F", -18, -33), "public")
        here = point("4F", 146, -100)
        bank = nearest(self.stations, "wheelchair", here)
        self.assertRegex(bank["via"], "经 L[78] 直梯至 3F")
        # If the nearby 3F bank runs out, change lifts on the same secure side.
        other = [s for s in self.stations if s["floor"] in ("2F", "4F")]
        backup = nearest(other, "wheelchair", here)
        self.assertRegex(backup["via"], "经 L[78] 直梯至 3F，再经 L[34] 直梯至 2F")
        self.assertGreater(backup["distance_m"], bank["distance_m"])
        self.assertIsNone(nearest(self.stations, "trolley", point("3F", 166, 25)))

    def test_walk_uses_a_real_opening_in_each_public_barrier(self):
        for floor, x, start, stop, detour in [
            ("B2", -80, 48, 52, 16),  # via the west entrance at -96
            ("B1", 12, -14, -12, 12),
            ("1F", 14, 98, 102, 14),
            ("3F", -90, 96, 108, 4.5),  # via door 42
            ("3F", 0, 1, 10, 10),  # via the split at ±10
            ("3F", 0, 12, 68, 9.5),  # around J, never through the belt
        ]:
            with self.subTest(floor=floor, x=x, z=start):
                station = dict(point(floor, x, stop), id="test", kind="wheelchair", available=1)
                answer = nearest([station], "wheelchair", point(floor, x, start))
                self.assertEqual(answer["distance_m"], round((stop - start + 2 * detour) / 0.4))
