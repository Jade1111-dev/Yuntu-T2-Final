"""Regression checks for live T2 positions and same-floor detours."""

import math
import unittest
from itertools import pairwise

from fastapi import HTTPException

from backend.navigation import paths, t2


class T2PathsTest(unittest.TestCase):
    def route(self, floor, a, b):
        route = paths.walk(floor, a, b)
        self.assertEqual((route[0], route[-1]), (a, b))
        scene = paths._floor(floor)
        for p, q in pairwise(route):
            self.assertTrue(scene.clear(p, q), (floor, p, q))
        return route

    def rejected(self, floor, start, end):
        with self.assertRaises(HTTPException) as error:
            paths.validate_drag(floor, start, end)
        self.assertEqual(error.exception.status_code, 422)
        self.assertTrue(error.exception.detail)

    def test_all_optional_entrances_are_reachable(self):
        starts = {
            "B2": [-96, 50], "B1": [0, -13], "1F": [0, 100],
            "3F": [-54, 82], "2F": [-18, -40], "4F": [19, -40],
        }
        points = t2.graph()["amenities"]
        self.assertEqual({p["floor"] for p in points}, set(starts))
        self.assertEqual(len({p["id"] for p in points}), len(points))
        self.assertEqual(len(points), sum(map(len, t2.graph()["walk_areas"].values())))
        for p in points:
            with self.subTest(id=p["id"]):
                self.assertGreater(p["minutes"], 0)
                floor, point = p["floor"], [p["x"], p["z"]]
                region = paths.zone(floor, *point)
                start = starts[floor] if region == "public" else self.landing(floor, region)
                self.route(floor, start, point)

    def landing(self, floor, region):
        return next(
            [p["x"], p["z"]] for p in t2.graph()["equipment_lifts"]
            if p["floor"] == floor and paths.zone(floor, p["x"], p["z"]) == region
        )

    def test_counter_queue_and_split_rail(self):
        path = self.route("3F", [-5.7, 22.5], [5.7, 25.5])
        self.assertTrue(any(z < 20 or z > 61.5 for _, z in path))
        path = self.route("3F", [-54, 82], [-22, -32])
        for (x, z), (u, v) in pairwise(path):
            if z > 5 >= v:
                at = x + (u - x) * (5 - z) / (v - z)
                self.assertTrue(any(abs(abs(at) - gap) < 4 for gap in t2.graph()["equipment_splits"]))
                break
        else:
            self.fail("Route did not cross the split rail")

    def test_every_boarding_gate_is_reachable_from_its_airside_bank(self):
        by_floor = set()
        for p in t2.graph()["walk_points"]:
            if p["kind"] != "gate":
                continue
            with self.subTest(gate=p["id"]):
                floor, end = p["floor"], [p["x"], p["z"]]
                region = "international" if p["id"].startswith("gateA") else "domestic"
                by_floor.add((floor, region))
                self.assertEqual(paths.zone(floor, *end), region)
                self.route(floor, self.landing(floor, region), end)
        self.assertEqual(by_floor, {
            ("1F", "domestic"), ("1F", "international"), ("2F", "domestic"),
            ("3F", "domestic"), ("3F", "international"),
            ("4F", "domestic"), ("4F", "international"),
        })

    def test_voids_are_not_shortcuts_or_drop_points(self):
        for floor, start, holes in [
            ("2F", [-18, -40], [[-30, 0], [30, 0], [0, 45]]),
            ("4F", [19, -40], [[0, 0]]),
        ]:
            for hole in holes:
                with self.subTest(floor=floor, hole=hole):
                    self.rejected(floor, start, hole)
            self.assertFalse(paths._floor(floor).clear(start, [23, 18]))
            self.assertGreater(len(self.route(floor, start, [23, 18])), 2)

    def test_mixed_floors_observe_both_immigration_and_security_boundaries(self):
        for floor in ("1F", "3F", "4F"):
            domestic = self.landing(floor, "domestic")
            international = self.landing(floor, "international")
            self.rejected(floor, domestic, international)
            if floor != "4F":
                self.rejected(floor, [-54, 82], domestic)
                self.rejected(floor, international, [54, 82])
        # The domestic northeast spur is reached around the north edge of
        # the international departure area, never by crossing the latter.
        self.assertFalse(paths._floor("3F").clear([-18, -40], [146, -100]))
        path = self.route("3F", [-18, -40], [146, -100])
        for (x, z), (u, v) in pairwise(path):
            if x < 0 <= u:
                self.assertLessEqual(z - x * (v - z) / (u - x), -69)

    def test_controls_are_endpoints_not_shortcuts(self):
        for a, b in pairwise([[67, 128], [67, 111], [67, 101], [22, -12],
                              [22, -22], [22, -32], [37, -37], [19, -40]]):
            self.route("3F", a, b)
        paths.validate_drag("3F", [-22, -32], [-18, -40])
        paths.validate_drag("3F", [-94, 79.75], [74, -7.75])
        for floor, a, b in (
            ("B2", [-96, -23], [-96, 63]), ("B1", [0, -29], [0, 0]),
            ("1F", [0, 118], [0, 63]), ("3F", [-124, 128], [-112, 70]),
            ("3F", [-22, 0], [-22, -37]), ("3F", [22, 0], [22, -18]),
            ("3F", [22, -17], [57, -17]), ("3F", [22, -17], [22, -27]),
            ("3F", [-18, -40], [19, -40]), ("3F", [-22, 0], [-22, -32]),
        ):
            with self.subTest(floor=floor, a=a, b=b):
                self.rejected(floor, a, b)
        with self.assertRaises(HTTPException):
            paths.walk("3F", [22, 0], [22, -32])

    def test_invalid_location_or_drop_inside_fixture(self):
        for b in ([math.nan, 20], [0, math.inf], ["x", 4], [], [0, 30], [-54, 85],
                  [0, 5], [50, 111], [0, 135], [-112, 800]):
            self.rejected("3F", [-112, 70], b)
        self.rejected("B1", [0, -29], [0, -38])
        self.rejected("1F", [0, 63], [-112, -14])
        self.rejected("B2", [96, -23], [64, -25])
        self.rejected("9F", [0, 0], [0, 0])

    def test_existing_procedure_segments_remain_walkable(self):
        graph = t2.graph()
        seen = set()
        for group in ("procedures", "piers"):
            for steps in graph[group].values():
                for step in steps:
                    floor = graph["instructions"][step["poi"]]["f"]
                    for a, b in pairwise(step["path"]):
                        key = floor, tuple(a), tuple(b)
                        if key not in seen:
                            seen.add(key)
                            scene = paths._floor(floor)
                            self.assertTrue(scene.clear(a, b), key)
                            self.assertTrue(set(scene.zones(tuple(a))) & set(scene.zones(tuple(b))), key)
