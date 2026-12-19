"""Exercise the ticket endpoint with synthetic images and a mocked OpenAI transport."""

import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient

from backend import main

PATH = "/api/v2/t2/ticket/scan"
URL = "https://api.openai.com/v1/responses"
KEY = "sk-test-only-not-a-real-key"
CONSENT = {"X-Share-With-OpenAI": "true"}
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
FIELDS = {
    "flight_number": "CZ3101",
    "flight_date": "2026-12-19",
    "origin": "CAN",
    "destination": "SHA",
    "terminal": "T2",
    "gate": "B256",
    "seat": "12A",
    "boarding_time": "12:30",
    "cutoff_time": "12:50",
    "departure_time": "13:05",
}


def upstream(code, body):
    return httpx.Response(code, request=httpx.Request("POST", URL), json=body)


def answer(status="single", **changes):
    payload = {"status": status, "fields": FIELDS | changes}
    return upstream(
        200,
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": json.dumps(payload)}],
                }
            ],
        },
    )


class TicketUpload(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(main, "DB", root / "test.sqlite"))
        self.enterContext(patch.dict(os.environ, {"OPENAI_API_KEY": KEY}, clear=True))
        self.post = self.enterContext(
            patch.object(httpx.AsyncClient, "post", new_callable=AsyncMock)
        )
        self.post.return_value = answer()
        self.client = self.enterContext(TestClient(main.app))
        self.client.post("/api/auth/guest", json={}).raise_for_status()

    def upload(self, code=200, data=PNG, mime="image/png", headers=CONSENT):
        response = self.client.post(
            PATH, headers=headers, files={"file": ("private.png", data, mime)}
        )
        self.assertEqual(response.status_code, code, response.text[:200])
        self.assertEqual(response.headers["cache-control"], "no-store")
        for private in ("private.png", KEY, "PNR-SECRET", base64.b64encode(PNG).decode()):
            self.assertNotIn(private, response.text)
        return response.json()

    def ready(self):
        response = self.client.get("/api/v2/t2/catalog").raise_for_status()
        self.assertNotIn(KEY, response.text)
        return response.json()["vision_ready"]

    def test_session_consent_and_configuration_before_sharing(self):
        self.assertTrue(self.ready())
        self.upload(403, headers={})
        self.upload(403, headers={"X-Share-With-OpenAI": "false"})
        for settings in ({"RBCC_OFFLINE": "1"}, {"OPENAI_API_KEY": ""}):
            with patch.dict(os.environ, settings):
                self.assertFalse(self.ready())
                self.upload(503)
        self.client.cookies.clear()
        self.upload(401, headers={})
        self.post.assert_not_awaited()

    def test_structured_vision_request_and_plan(self):
        result = self.upload()
        self.post.assert_awaited_once()
        args, kwargs = self.post.await_args
        self.assertEqual(args[0] if args else kwargs["url"], URL)
        self.assertEqual(httpx.Headers(kwargs["headers"])["authorization"], "Bearer " + KEY)
        body = kwargs["json"]
        self.assertEqual(body["model"], "gpt-4.1-mini")
        self.assertIs(body["store"], False)
        self.assertEqual(body["text"]["format"]["type"], "json_schema")
        self.assertIs(body["text"]["format"]["strict"], True)
        self.assertNotIn("private.png", json.dumps(body))
        self.assertNotIn(KEY, json.dumps(body))
        images = [
            item["image_url"]
            for msg in body["input"]
            if msg["role"] == "user"
            for item in msg["content"]
            if item["type"] == "input_image"
        ]
        self.assertEqual(images, ["data:image/png;base64," + base64.b64encode(PNG).decode()])
        self.assertEqual(result["status"], "review")
        self.assertEqual(result["fields"], FIELDS)
        self.assertEqual(result["gate_ref"], "B255,B256")
        self.assertEqual(result["cutoff_at"], "2026-12-19T12:50")
        self.assertEqual(result["cutoff_source"], "printed")
        self.assertIsNone(result["cutoff_estimate_min"])
        for private in (PNG, base64.b64encode(PNG), b"CZ3101", b"private.png"):
            self.assertNotIn(private, main.DB.read_bytes())
        self.client.post(
            "/api/v2/t2/plan",
            json={
                "gate": result["gate_ref"],
                "origin": "3F",
                "start_at": "2026-12-19T10:00:00+08:00",
                "cutoff_at": result["cutoff_at"] + "+08:00",
            },
        ).raise_for_status()

    def test_ticket_to_gate_floor_including_shared_and_remote_gates(self):
        for code, ref, floor in [
            ("A145", "A145", "3F"),
            ("B156", "B156", "3F"),
            ("B155", "B155", "4F"),
            ("A168", "A168", "4F"),
            ("B50", "B50", "1F"),
            ("A60", "A60", "1F"),
            ("B256", "B255,B256", "2F"),
            ("B270", "B269,270", "2F"),
        ]:
            with self.subTest(gate=code):
                self.post.return_value = answer(gate=code)
                ticket = self.upload()
                self.assertEqual(ticket["gate_ref"], ref)
                route = self.client.post(
                    "/api/v2/t2/plan",
                    json={
                        "gate": ticket["gate_ref"],
                        "origin": "3F",
                        "start_at": "2026-12-19T10:00:00+08:00",
                        "cutoff_at": ticket["cutoff_at"] + "+08:00",
                    },
                ).raise_for_status().json()
                self.assertEqual(route["stages"][-1]["floor"], floor)

    def test_image_types_and_configurable_model(self):
        os.environ["OPENAI_VISION_MODEL"] = "gpt-4.1"
        # Only the container signatures are checked locally. Vision is mocked.
        for mime, data in [
            ("image/jpeg", b"\xff\xd8\xff\xe0\x00\x10JFIF\x00" + bytes(32) + b"\xff\xd9"),
            ("image/webp", b"RIFF\x24\x00\x00\x00WEBPVP8 " + bytes(28)),
        ]:
            self.upload(data=data, mime=mime)
            body = self.post.await_args.kwargs["json"]
            self.assertEqual(body["model"], "gpt-4.1")
            self.assertIn("data:" + mime + ";base64,", json.dumps(body))

    def test_invalid_or_oversize_upload_never_reaches_openai(self):
        self.assertEqual(self.client.post(PATH, headers=CONSENT, json={}).status_code, 415)
        self.upload(422, data=b"")
        self.upload(415, data=b"fake png")
        self.upload(415, data=b"\x00\x00\x00\x18ftypheic" + bytes(32), mime="image/heic")
        self.upload(413, data=PNG + bytes(10 * 1024 * 1024))
        self.upload(413, data=PNG + bytes(11 * 1024 * 1024))
        multiple = self.client.post(PATH, headers=CONSENT, files={"file": PNG, "extra": PNG})
        self.assertEqual(multiple.status_code, 400)
        self.post.assert_not_awaited()

    def test_local_rate_limit_precedes_provider(self):
        for _ in range(10):
            self.upload()
        self.upload(429)
        self.assertEqual(self.post.await_count, 10)

    def test_missing_cutoff_estimates_from_departure_without_changing_ticket_fields(self):
        self.post.return_value = answer(
            flight_number="GM8306", destination="PKX", gate="B268", seat="18A",
            boarding_time="14:20", departure_time="15:00", cutoff_time=None,
        )
        ticket = self.upload()
        self.assertIsNone(ticket["fields"]["cutoff_time"])
        self.assertEqual(ticket["cutoff_at"], "2026-12-19T14:45")
        self.assertEqual(ticket["cutoff_source"], "estimated")
        self.assertEqual(ticket["cutoff_estimate_min"], 15)
        self.assertFalse(ticket["warnings"])
        route = self.client.post(
            "/api/v2/t2/plan",
            json={
                "gate": ticket["gate_ref"], "origin": "3F", "bag": False,
                "start_at": "2026-12-19T12:00:00+08:00", "buffer_min": 10,
                "cutoff_at": ticket["cutoff_at"] + "+08:00",
            },
        ).raise_for_status().json()
        desk = next(s for s in route["stages"] if s["kind"] == "checkin")
        self.assertTrue(desk["name"].startswith("G"))
        self.assertEqual(route["schedule"]["margin_s"] + route["schedule"]["elapsed_s"], 165 * 60)

    def test_cutoff_respects_printed_times_and_midnight(self):
        for printed, boarding, departure, expected in [
            ("14:35", "14:20", "15:00", "2027-01-01T14:35"),
            ("14:35", None, None, "2027-01-01T14:35"),
            (None, None, "15:00", "2027-01-01T14:45"),
            (None, "23:30", "00:10", "2026-12-31T23:55"),
            ("23:50", "23:30", "00:10", "2026-12-31T23:50"),
            ("00:15", "23:50", "00:30", "2027-01-01T00:15"),
        ]:
            with self.subTest(expected=expected):
                self.post.return_value = answer(
                    flight_date="2027-01-01", boarding_time=boarding,
                    departure_time=departure, cutoff_time=printed,
                )
                result = self.upload()
                self.assertEqual(result["cutoff_at"], expected)
                self.assertEqual(result["cutoff_source"], "printed" if printed else "estimated")

    def test_incomplete_date_or_conflicting_clocks_require_manual_cutoff(self):
        for changes in [
            {"cutoff_time": None, "departure_time": None},
            {"cutoff_time": None, "departure_time": "12:40"},
            {"cutoff_time": None, "flight_date": "12-19"},
            {"flight_date": None},
            {"flight_date": "2026-02-30"},
            {"flight_date": "12-19"},
            {"cutoff_time": "24:03"},
            {"cutoff_time": "12:10"},
            {"cutoff_time": "23:55", "departure_time": "00:10"},
        ]:
            with self.subTest(changes=changes):
                self.post.return_value = answer(gate="B270", **changes)
                result = self.upload()
                self.assertEqual(result["gate_ref"], "B269,270")
                self.assertIsNone(result["cutoff_at"])
                self.assertIsNone(result["cutoff_source"])
                self.assertIsNone(result["cutoff_estimate_min"])
                self.assertTrue(result["warnings"])

    def test_incompatible_multiple_and_unknown_flights(self):
        for changes in ({"origin": "SZX"}, {"destination": "CAN"}, {"terminal": "T3"}):
            self.post.return_value = answer(**changes)
            result = self.upload()
            self.assertEqual(result["status"], "incompatible")
            self.assertIsNone(result["gate_ref"])
            self.assertIsNone(result["cutoff_at"])
        self.post.return_value = answer(terminal="T3", cutoff_time=None)
        rejected = self.upload()
        self.assertIsNone(rejected["cutoff_at"])
        self.assertIsNone(rejected["cutoff_source"])
        self.post.return_value = answer("ambiguous")
        result = self.upload()
        self.assertEqual(result["status"], "ambiguous")
        self.assertFalse(any(result["fields"].values()))
        self.assertIsNone(result["gate_ref"])
        self.assertIsNone(result["cutoff_at"])
        self.post.return_value = answer(flight_number=None, gate="Z999")
        self.assertIsNone(self.upload()["gate_ref"])
        self.post.return_value = answer("unreadable")
        self.upload(422)
        self.post.return_value = answer(**dict.fromkeys(FIELDS))
        self.upload(422)

    def test_provider_failures_and_unexpected_private_fields_are_sanitized(self):
        for code, outcome in [
            (502, answer(passenger_name="PNR-SECRET")),
            (502, upstream(200, {"status": "completed", "output": []})),
            (502, upstream(500, {"error": {"message": "PNR-SECRET"}})),
            (502, httpx.ConnectError("PNR-SECRET")),
            (504, httpx.ReadTimeout("PNR-SECRET")),
            (429, upstream(429, {"error": {"message": "PNR-SECRET"}})),
        ]:
            with self.subTest(code=code):
                self.post.side_effect = [outcome]
                self.upload(code)
