"""Yuntu has a single Baiyun web application at both supported URLs."""

import json
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import __main__ as launcher
from backend import main


class WebStartup(unittest.TestCase):
    def test_single_web_app(self):
        with TestClient(main.app) as client:
            home = client.get("/")
            self.assertIn("<title>Yuntu 云途 · 广州白云 T2</title>", home.text)
            self.assertEqual(home.text, client.get("/t2").text)
            self.assertNotIn("base-map", home.text)
            schema = client.get("/openapi.json").json()
            self.assertIn("/api/v2/t2/plan", schema["paths"])
            self.assertEqual(schema["info"]["title"], "Yuntu 云途 | Baiyun T2")
            for path in ["/demo", "/lab", "/api/map", "/base-map.js", "/api/journeys"]:
                self.assertEqual(client.get(path).status_code, 404, path)
            self.assertEqual(client.post("/api/journeys", json={}).status_code, 404)

    def test_launcher_checks_the_running_server(self):
        from io import BytesIO

        for endpoints, expected in [
            (b'{"paths":{"/api/journeys":{}}}', False),
            (b'{"paths":{"/api/v2/t2/plan":{},"/api/journeys":{}}}', False),
            (b'{"paths":{"/api/v2/t2/plan":{},"/api/v2/t2/ask":{}}}', False),
            (
                b'{"paths":{"/api/v2/t2/plan":{},"/api/v2/t2/ask":{},"/api/v2/t2/ticket/scan":{}}}',
                False,
            ),
            (json.dumps({**main.app.openapi(), "info": {"version": "2.0.0"}}).encode(), False),
            (json.dumps(main.app.openapi()).encode(), True),
            (b"not an API", False),
        ]:
            with patch.object(launcher, "urlopen", return_value=BytesIO(endpoints)):
                self.assertEqual(launcher.ready("http://127.0.0.1:8770/"), expected)
