"""Compile the offline route alternatives with the production Live planner and gate event."""
from pathlib import Path
import base64
import gzip
import hashlib
import json
import os
import tempfile
from unittest.mock import patch
from fastapi.testclient import TestClient
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from backend.navigation.walk import SHA256
from backend import main

OUT = ROOT / "frontend" / "src" / "show"


def compile_model(html):
    # Only read the binary script block. Do not load scripts from a supplied page.
    source = Path(html).read_text(encoding="utf-8")
    block = next(
        (
            body
            for attrs, body in re.findall(
                r"<script\b([^>]*)>(.*?)</script>", source, re.S
            )
            if re.search(r'\bid=["\'](?:model|data)["\']', attrs)
            and "application/octet-stream" in attrs
        ),
        None,
    )
    if not block:
        raise ValueError("Missing T2 model")
    packed = base64.b64decode("".join(block.split()), validate=True)
    raw = gzip.decompress(packed)
    if len(raw) != 50_579_724 or hashlib.sha256(raw).hexdigest() != SHA256:
        raise ValueError("Wrong T2 asset version")
    (ROOT / "frontend/public/app/t2.glb.gz").write_bytes(packed)


def story():
    """Freeze only ordinary Live stage arrays. Never ship signatures or sessions."""
    with tempfile.TemporaryDirectory() as temp, patch.object(
        main, "DB", Path(temp) / "story.sqlite"
    ), patch.dict(
        os.environ, {"RBCC_OFFLINE": "1", "RBCC_AGENT_ENABLED": "0"}
    ), TestClient(
        main.app
    ) as client:
        client.post("/api/auth/guest").raise_for_status()

        def post(action, body):
            r = client.post("/api/v2/t2/" + action, json=body)
            r.raise_for_status()
            return r.json()

        def at(trip, result):
            return {
                "trip": trip,
                "progress": {
                    "spent_s": anchor,
                    "delay_s": 0,
                    "stages": result["stages"],
                    "route_sig": result["route_sig"],
                },
            }

        trip = {
            "origin": "3F",
            "gate": "B268",
            "island": "G",
            "bag": False,
            "online": False,
            "step_free": False,
            "buffer_min": 10,
            "shops": [],
            "start_at": "2026-12-20T13:35:00+08:00",
            "cutoff_at": "2026-12-20T14:45:00+08:00",
        }
        initial = post("plan", trip)
        elapsed = 0
        for leg in initial["stages"]:
            elapsed += leg["walk_s"] + leg["service_s"]
            if leg.get("next_floor") == "2F":
                break
        anchor = elapsed + 30
        switch = post("recalculate", {**at(trip, initial), "gate_event": "B155"})
        position = at(**switch)
        offers = post("coffee-options", position)["options"]
        branches = {}
        for offer in offers:
            reply = post("recalculate", {**position, "proposal": offer["token"]})
            assert reply["trip"]["gate"] == "B155"
            path = reply["result"]["stages"]
            assert sum(s["walk_s"] + s["service_s"] for s in path) == offer["elapsed_s"]
            assert sum(s["kind"] == "security" for s in path) == 1
            assert sum(s["kind"] == "checkin" for s in path) == 1
            branches[str(offer["minutes"])] = path
        assert set(branches) == {"0", "5", "20"}
        return {
            "hash": SHA256,
            "version": initial["map_version"],
            "start": trip["start_at"],
            "cutoff": trip["cutoff_at"],
            "buffer": trip["buffer_min"],
            "anchor": anchor,
            "initial": initial["stages"],
            "options": branches,
        }


if __name__ == "__main__":
    if len(sys.argv) > 1:
        compile_model(sys.argv[1])
    output = OUT / "itinerary.json"
    raw = json.dumps(story(), ensure_ascii=False, separators=(",", ":"))
    output.write_text(raw, encoding="utf-8")
    print("Exported Live route, switch and three coffee branches to", output.name)
