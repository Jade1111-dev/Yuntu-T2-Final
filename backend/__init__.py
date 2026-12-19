"""Read local provider settings without sourcing shell commands or replacing exported values."""

import os
from pathlib import Path

from dotenv import dotenv_values

WEB_VERSION = "2.12.0"


def load_local_settings(path: Path):
    allowed = {
        "DEEPSEEK_API_KEY",
        "DEEPSEEK_MODEL",
        "OPENAI_API_KEY",
        "OPENAI_VISION_MODEL",
        "OPENAI_CHAT_MODEL",
        "AMAP_WEB_SERVICE_KEY",
        "RBCC_STAFF_KEY",
        "RBCC_OFFLINE",
        "RBCC_AGENT_ENABLED",
    }
    for key, value in dotenv_values(path, interpolate=False, encoding="utf-8-sig").items():
        if key in allowed and value and value.strip():
            os.environ.setdefault(key, value.strip())


if os.getenv("RBCC_CAMPUS", "0") == "0":
    load_local_settings(Path(__file__).resolve().parents[1] / ".env")
