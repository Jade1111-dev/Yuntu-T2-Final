"""Outdoor access API. Synthetic provider fixtures only, no network or passenger data."""

import logging
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend import main
from backend.navigation import access, amap

BASE = "/api/v2/access/"
KEY = "private-test-key"
START, VIA, STOP, END = "113.31,23.13", "113.31,23.131", "113.32,23.14", "113.32,23.142"


def poi(name, code="P1", **extra):
    return {"id": code, "name": name, "address": "广州", "location": START, **extra}


def walking(a, b):
    return {"instruction": "向北步行", "distance": "110", "duration": "90", "polyline": f"{a};{b}"}


def drive():
    return {
        "cost": {"duration": "420"}, "distance": "2300",
        "steps": [
            {"instruction": "沿路向北", "step_distance": "210", "cost": {"duration": "60"},
             "polyline": f"{START};{VIA}"},
            {"instruction": "右转", "step_distance": "2090", "cost": {"duration": "360"},
             "polyline": f"{VIA};{STOP};{END}"},
        ],
    }


def transit():
    return {
        "cost": "3.0", "duration": "990", "walking_distance": "220",
        "segments": [
            {
                "walking": {"steps": [walking(START, VIA)]},
                "bus": {"buslines": [
                    {"departure_stop": {"name": "起始站"}, "arrival_stop": {"name": "机场北"},
                     "name": "地铁3号线", "distance": "1900", "duration": "600",
                     "polyline": f"{VIA};{STOP}"},
                    {"name": "另一路", "polyline": f"{STOP};{VIA}"},
                ]},
                "railway": {"via_stops": [], "spaces": [], "alters": []},
                "taxi": [],
            },
            {"walking": {"steps": [walking(STOP, END)]}, "bus": {"buslines": []}},
        ],
    }


def compare_reply(endpoint, params, *, walk_distance=1800):
    """Multiple candidates per target. An earlier result need not be the right one."""
    if endpoint == access.PLACES:
        by_name = {
            "广州白云国际机场T2航站楼出发层": [
                ("T3", "广州白云国际机场T3航站楼出发层"),
                ("arrival", "广州白云国际机场T2航站楼到达层"),
                ("general", "广州白云国际机场T2航站楼出发层"),
                ("dom", "广州白云国际机场T2航站楼国内出发层"),
                ("48", "白云机场T2航站楼48号门"),
                ("42", "白云机场T2航站楼42号门"),
            ],
            "广州白云国际机场T2航站楼停车场": [
                ("wrong", "白云机场T1航站楼停车场"), ("shuttle", "T2大巴专用停车场"),
                ("exit", "T2航站楼停车场出口"), ("park", "白云机场T2航站楼停车场入口"),
            ],
            "机场北地铁站": [("rail", "白云机场北站"), ("metro", "机场北(地铁站)")],
        }
        items = by_name[params["keywords"]]
        data = {"pois": [poi(name, code, location=END, tel=KEY) for code, name in items]}
    elif endpoint == access.ENDPOINTS["walking"]:
        data = {"route": {"paths": [
            {"distance": "2800", "duration": "850", "steps": [walking(START, END)]},
            {"distance": str(walk_distance), "duration": "1210", "steps": [walking(START, END)]},
        ]}}
    elif endpoint == access.ENDPOINTS["transit"]:
        data = {"route": {"transits": [
            transit(), transit() | {"duration": "900"}, transit() | {"duration": "0"},
        ]}}
    else:
        data = {"route": {"paths": [
            drive() | {"cost": {"duration": "800"}}, drive(), drive() | {"steps": []},
        ]}}
    return httpx.Response(200, json={"status": "1", **data}, request=httpx.Request("GET", endpoint))


class AccessTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "access.sqlite"))
        self.enterContext(patch.dict(os.environ, {"AMAP_WEB_SERVICE_KEY": KEY}, clear=True))
        self.http = self.enterContext(patch.object(amap.httpx, "get"))
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest", json={}).raise_for_status()
        self.route = {
            "mode": "driving", "crs": "GCJ-02", "share_with_amap": True,
            "origin": {"lng": 113.31000001, "lat": 23.13},
            "destination": {"lng": 113.32, "lat": 23.142},
        }
        self.search = {"query": " 广州南站 ", "share_with_amap": True}
        self.compare = {
            "origin": self.route["origin"], "crs": "GCJ-02", "international": False,
            "share_with_amap": True, "departure_at": "2027-03-01T23:20:00Z",
        }

    def reply(self, status="1", code=200, **data):
        self.http.return_value = httpx.Response(
            code, json={"status": status, **data}, request=httpx.Request("GET", access.PLACES)
        )

    def post(self, operation, data, code=200):
        res = self.client.post(BASE + operation, json=data)
        self.assertEqual(res.status_code, code, res.text[:240])
        self.assertIn("no-store", res.headers["cache-control"])
        self.assertNotIn(KEY, res.text)
        return res.json()

    def get_params(self, url):
        self.http.assert_called_once()
        self.assertEqual(self.http.call_args.args, (url,))
        kwargs = self.http.call_args.kwargs
        self.assertFalse(kwargs["follow_redirects"])
        self.assertEqual(kwargs["params"]["key"], KEY)
        self.assertGreater(kwargs["timeout"], 0)
        return kwargs["params"]

    def test_passenger_session_required(self):
        self.client.cookies.clear()
        self.post("places", self.search, 401)
        self.post("route", self.route, 401)
        self.post("compare", self.compare, 401)
        self.http.assert_not_called()

    def test_consent_and_coordinates_checked_before_network(self):
        for operation, data in (("places", self.search), ("route", self.route), ("compare", self.compare)):
            for invalid in (False, None, 1, "true", "yes"):
                self.post(operation, data | {"share_with_amap": invalid}, 422)
            self.post(operation, {k: v for k, v in data.items() if k != "share_with_amap"}, 422)
        for changes in ({"query": "  "}, {"query": "a" * 81}, {"scope": "unknown"}):
            self.post("places", self.search | changes, 422)
        for changes in ({"international": 1}, {"crs": "WGS84"}, {"key": KEY},
                        {"departure_at": "2027-03-01T17:55"}, {"destination": self.route["destination"]}):
            self.post("compare", self.compare | changes, 422)
        for changes in (
            {"mode": "bus"}, {"crs": "WGS84"}, {"destination": self.route["origin"]},
            {"origin": {"lng": 113.31, "lat": 99}}, {"key": KEY},
        ):
            self.post("route", self.route | changes, 422)
        self.http.assert_not_called()

    def test_missing_configuration_and_offline(self):
        for env in ({"RBCC_OFFLINE": "1"}, {"AMAP_WEB_SERVICE_KEY": "  "}):
            with patch.dict(os.environ, env):
                self.post("places", self.search, 503)
                self.post("route", self.route, 503)
                self.post("compare", self.compare, 503)
        self.http.assert_not_called()

    def test_compare_parallel_targets_fastest_valid_path_and_handoffs(self):
        places, routes = Barrier(3, timeout=4), Barrier(4, timeout=4)

        def provider(endpoint, *, params, timeout, follow_redirects):
            (places if endpoint == access.PLACES else routes).wait()
            self.assertEqual(params["key"], KEY)
            self.assertFalse(follow_redirects)
            self.assertLessEqual(timeout, 9)
            if endpoint == access.PLACES:
                self.assertNotIn("origin", params)
                self.assertEqual(params["region"], "广州市")
            elif endpoint == access.ENDPOINTS["transit"]:
                self.assertEqual((params["date"], params["time"]), ("2027-03-02", "07:20"))
            return compare_reply(endpoint, params)

        self.http.side_effect = provider
        for international, door in ((False, "42"), (True, "48")):
            self.http.reset_mock()
            result = self.post("compare", self.compare | {"international": international})
            self.assertEqual(self.http.call_count, 7)
            self.assertTrue(result["walking_allowed"])
            self.assertEqual(result["unavailable"], [])
            self.assertEqual(
                [(o["travel"], o["mode"], o["entry"], o["destination"]["id"], o["duration_s"])
                 for o in result["options"]],
                [("taxi", "driving", "3F", door, 420), ("driving", "driving", "B2", "park", 420),
                 ("transit", "transit", "B1", "metro", 900), ("walking", "walking", "3F", door, 1210)],
            )
            for option in result["options"]:
                self.assertEqual(option["departure_at"], "2027-03-02T07:20:00+08:00")
                self.assertEqual(option["destination"]["location"], option["polyline"][-1])
        self.assertNotIn(b"113.310000", main.DB.read_bytes())

    def test_compare_partial_failure_does_not_repurpose_wrong_area(self):
        def provider(endpoint, *, params, **kwargs):
            if params.get("keywords") == access.TARGETS["t2"]:
                items = [
                    poi("白云机场T2航站楼国内出发层", "dom", location=END),
                    poi("白云机场T2航站楼42号门", "other", location=END),
                ]
                return httpx.Response(200, json={"status": "1", "pois": items},
                                      request=httpx.Request("GET", endpoint))
            if endpoint == access.ENDPOINTS["transit"]:
                raise httpx.ReadTimeout(KEY)
            return compare_reply(endpoint, params)

        self.http.side_effect = provider
        result = self.post("compare", self.compare | {"international": True})
        self.assertEqual(result["unavailable"], ["taxi", "transit"])
        self.assertEqual([o["travel"] for o in result["options"]], ["driving"])
        self.assertEqual(self.http.call_count, 5)

    def test_walking_limit_checked_before_routing_and_again_on_actual_path(self):
        far = {"lng": 113.32, "lat": 23.23}
        self.post("route", self.route | {"mode": "walking", "destination": far}, 422)
        self.http.assert_not_called()

        def provider(endpoint, *, params, **kwargs):
            if endpoint == access.PLACES and params["keywords"] == access.TARGETS["t2"]:
                items = [poi("白云机场T2航站楼出发层", location="113.32,23.23")]
                return httpx.Response(200, json={"status": "1", "pois": items},
                                      request=httpx.Request("GET", endpoint))
            return compare_reply(endpoint, params)

        self.http.side_effect = provider
        result = self.post("compare", self.compare)
        self.assertFalse(result["walking_allowed"])
        self.assertNotIn(access.ENDPOINTS["walking"], [c.args[0] for c in self.http.call_args_list])
        self.http.side_effect = lambda url, params, **kw: compare_reply(url, params, walk_distance=2001)
        self.post("route", self.route | {"mode": "walking"}, 422)
        result = self.post("compare", self.compare)
        self.assertFalse(result["walking_allowed"])
        self.assertNotIn("walking", [o["travel"] for o in result["options"]])

    def test_compare_all_failures_and_rate_limit(self):
        self.http.side_effect = httpx.ReadTimeout(KEY)
        self.post("compare", self.compare, 504)
        self.http.side_effect = None
        self.reply(status="0", infocode="10003", info=KEY)
        self.post("compare", self.compare, 429)
        self.reply(pois=None)
        self.post("compare", self.compare, 502)
        self.reply(pois=[])
        for _ in range(7):
            self.post("compare", self.compare, 422)
        self.client.post("/api/auth/guest").raise_for_status()
        self.http.reset_mock()
        self.post("compare", self.compare, 429)
        self.http.assert_not_called()

    def test_search_uses_city_limit_and_returns_minimal_data(self):
        self.reply(pois=[poi("广州南站", address=[], tel=KEY), poi("重复"), {}, poi("坏数据", "P2", location="180,91")])
        places = self.post("places", self.search)["places"]
        params = self.get_params("https://restapi.amap.com/v5/place/text")
        self.assertEqual(params["keywords"], "广州南站")
        self.assertEqual((params["region"], params["city_limit"]), ("广州市", "true"))
        self.assertEqual(places, [{"id": "P1", "name": "广州南站", "address": "",
                                   "location": {"lng": 113.31, "lat": 23.13}}])
        self.assertNotIn("广州南站".encode(), main.DB.read_bytes())

    def test_t2_prioritizes_departures_and_rejects_other_terminals(self):
        names = [
            "广州白云国际机场T2航站楼", "广州白云国际机场T1航站楼", "广州白云国际机场T3航站楼出发层",
            "白云机场T2航站楼到达层", "白云机场T2航站楼停车场", "白云机场T2航站楼出发层",
            "白云机场T2航站楼-国内出发安检", "白云机场T2-T3航站楼穿梭巴士出发点",
        ]
        self.reply(pois=[poi(name, str(i)) for i, name in enumerate(names)])
        data = self.post("places", self.search | {"scope": "t2"})
        self.assertEqual([p["name"] for p in data["places"]], [names[5], names[0]])

    def test_airport_north_metro_excludes_intercity_station(self):
        self.reply(pois=[poi("白云机场北站", "C"), poi("机场北(地铁站)", "A"),
                         poi("机场南(地铁站)", "B"), poi("机场北", "M", type="交通设施服务;地铁站"),
                         poi("机场北高速", "D")])
        data = self.post("places", self.search | {"scope": "metro"})
        self.assertEqual([p["id"] for p in data["places"]], ["A", "M"])

    def test_search_malformed_versus_empty(self):
        for bad in (None, {}, [{}], [{"location": KEY}], [poi("不可用", location="NaN,90")]):
            self.reply(pois=bad)
            self.post("places", self.search, 502)
        for pois in ([], [poi("机场南(地铁站)")]):
            self.reply(pois=pois)
            self.assertEqual(self.post("places", self.search | {"scope": "metro"}), {"places": []})

    def test_driving_v5_geometry_eta_and_privacy(self):
        self.reply(route={"paths": [drive()]})
        data = self.post("route", self.route)
        params = self.get_params(amap.ENDPOINT)
        self.assertEqual(params["origin"], "113.310000,23.130000")
        self.assertEqual(params["destination"], "113.320000,23.142000")
        self.assertEqual(params["show_fields"], "cost,polyline")
        self.assertEqual((data["crs"], data["provider"], data["mode"]), ("GCJ-02", "amap", "driving"))
        self.assertEqual((data["duration_s"], data["distance_m"], len(data["polyline"])), (420, 2300, 4))
        self.assertEqual((data["steps"][0]["duration_s"], data["steps"][0]["distance_m"]), (60, 210))
        start, end = map(datetime.fromisoformat, (data["departure_at"], data["arrival_at"]))
        self.assertEqual(start.utcoffset(), timedelta(hours=8))
        self.assertEqual(end - start, timedelta(seconds=420))
        self.assertNotIn(params["origin"].encode(), main.DB.read_bytes())

    def test_walking_v3_keeps_unknown_step_costs_null(self):
        self.reply(route={"paths": [{"distance": "2000", "duration": "1800", "steps": [
            {"instruction": "向东北步行", "polyline": f"{START};{END}"},
        ]}]})
        data = self.post("route", self.route | {"mode": "walking"})
        self.get_params("https://restapi.amap.com/v3/direction/walking")
        self.assertEqual(data["duration_s"], 1800)
        self.assertEqual(data["steps"][0]["mode"], "walking")
        self.assertIsNone(data["steps"][0]["duration_s"])
        self.assertIsNone(data["steps"][0]["distance_m"])

    def test_transit_v3_preserves_walks_one_vehicle_and_waiting_time(self):
        self.reply(route={"distance": "99999", "transits": [transit()]})
        data = self.post("route", self.route | {"mode": "transit"})
        params = self.get_params("https://restapi.amap.com/v3/direction/transit/integrated")
        self.assertEqual((params["city"], params["cityd"], params["extensions"]), ("广州市", "广州市", "all"))
        when = datetime.fromisoformat(data["departure_at"])
        self.assertEqual((params["date"], params["time"]), (when.strftime("%Y-%m-%d"), when.strftime("%H:%M")))
        self.assertEqual([s["mode"] for s in data["steps"]], ["walking", "transit", "walking"])
        self.assertIn("机场北", data["steps"][1]["instruction"])
        self.assertIn("地铁3号线", data["steps"][1]["instruction"])
        self.assertEqual((data["duration_s"], data["distance_m"], len(data["polyline"])), (990, 2120, 4))

    def test_scheduled_access_uses_china_time_and_preserves_date(self):
        self.reply(route={"transits": [transit()]})
        scheduled = self.route | {"mode": "transit", "departure_at": "2027-03-01T23:20:00Z"}
        data = self.post("route", scheduled)
        params = self.get_params(access.ENDPOINTS["transit"])
        self.assertEqual((params["date"], params["time"]), ("2027-03-02", "07:20"))
        self.assertEqual(data["arrival_at"], "2027-03-02T07:36:30+08:00")
        self.http.reset_mock()
        self.post("route", scheduled | {"departure_at": "2027-03-02T07:20:00"}, 422)
        self.http.assert_not_called()

    def test_transit_skips_unusable_alternatives(self):
        interrupted = transit() | {"emergency": [{"linetype": "1"}]}
        train = transit()
        train["segments"][0]["railway"] = {"id": "train"}
        taxi = transit()
        taxi["segments"][0]["taxi"] = {"drivetime": "90"}
        no_walk = transit()
        no_walk["segments"][0]["walking"] = {"distance": "110", "steps": []}
        for candidate in (interrupted, train, taxi, no_walk):
            self.reply(route={"transits": [candidate]})
            self.post("route", self.route | {"mode": "transit"}, 502)
        self.reply(route={"transits": [interrupted, transit() | {"distance": "2240"}]})
        self.assertEqual(self.post("route", self.route | {"mode": "transit"})["distance_m"], 2240)

    def test_invalid_geometry_and_totals_are_rejected(self):
        point = {"instruction": "出发", "polyline": START}
        for change in ({"steps": [point]}, {"steps": []}, {"distance": "0"},
                       {"cost": {"duration": "0"}}, {"cost": {"duration": "604801"}},
                       {"steps": [point | {"polyline": f"{START};113.34,23.15"}]},
                       {"steps": [point | {"polyline": f"{START};oops;{END}"}]}):
            self.reply(route={"paths": [drive() | change]})
            self.post("route", self.route, 502)
        self.reply(route={"paths": []})
        self.post("route", self.route, 422)

    def test_provider_info_codes_are_checked_even_on_http_200(self):
        for code, expected in (("10003", 429), ("10021", 429), ("20801", 422), ("20803", 422),
                               ("10009", 502)):
            self.reply(status="0", infocode=code, info=KEY)
            self.post("route", self.route, expected)
        self.reply(infocode="20802", route={"paths": [drive()]})
        self.post("route", self.route, 422)

    def test_disconnected_steps_cannot_be_joined_by_a_straight_line(self):
        path = drive()
        path["steps"][1]["polyline"] = f"{STOP};{END}"
        self.reply(route={"paths": [path]})
        self.post("route", self.route, 502)

    def test_provider_failures_do_not_echo_private_data(self):
        for args, expected in (({"status": "0", "info": KEY}, 502), ({"code": 403}, 502),
                               ({"code": 429}, 429), ({"route": []}, 502), ({"route": {}}, 502)):
            self.reply(**args)
            self.post("route", self.route, expected)
        self.http.side_effect = httpx.ReadTimeout(KEY)
        self.post("route", self.route, 504)
        self.post("places", self.search, 504)

    def test_rate_limited_before_call_and_across_guest_sessions(self):
        self.reply(pois=[])
        for _ in range(10):
            self.post("places", self.search)
        self.client.post("/api/auth/guest", json={}).raise_for_status()
        self.post("places", self.search, 429)
        self.assertEqual(self.http.call_count, 10)
        self.reply(route={"paths": [drive()]})
        self.post("route", self.route)

    def test_httpx_logger_omits_amap_urls(self):
        logger = logging.getLogger("httpx")
        with self.assertLogs(logger, level="INFO") as events:
            logger.info("other requests remain visible")
            for endpoint in [access.PLACES, *access.ENDPOINTS.values()]:
                logger.info("HTTP Request: GET %s?key=%s", endpoint, KEY)
        self.assertEqual(len(events.output), 1)
        self.assertNotIn(KEY, events.output[0])
