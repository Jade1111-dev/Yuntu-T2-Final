"""Server-side chat credentials. Provider keys are restricted to their official endpoints."""

import ctypes
import getpass
import os
import sys
from functools import lru_cache
from pathlib import Path

STORE = Path(__file__).resolve().parents[1] / ".rbcc" / "deepseek.bin"
ENDPOINT = "https://api.deepseek.com/chat/completions"
DEFAULT_MODEL = "deepseek-chat"
OPENAI = "https://api.openai.com/v1/chat/completions"


class Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]


def _dpapi(value, protect):
    """Protect local credentials using the current Windows user's DPAPI key."""
    buf = ctypes.create_string_buffer(value)
    src = Blob(len(value), ctypes.addressof(buf))
    dst = Blob()
    api = ctypes.windll.crypt32
    transform = api.CryptProtectData if protect else api.CryptUnprotectData
    if not transform(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dst)):
        raise OSError("Windows could not access the local DeepSeek configuration")
    try:
        return ctypes.string_at(dst.data, dst.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.c_void_p(dst.data))


@lru_cache(maxsize=1)
def _read_local(encrypted):
    return _dpapi(encrypted, False).decode()


def config():
    """Preserve explicit compatible backends. Never send a DeepSeek key to a custom URL."""
    if os.getenv("RBCC_OFFLINE") == "1" or os.getenv("RBCC_AGENT_ENABLED") == "0":
        return None
    url, model, key = (os.getenv("RBCC_LLM_" + k) for k in ("URL", "MODEL", "KEY"))
    if url and model and key:
        return url, model, key
    if os.getenv("RBCC_LLM_URL") == "":
        return None
    key = os.getenv("DEEPSEEK_API_KEY")
    if not key and sys.platform == "win32" and STORE.is_file():
        try:
            key = _read_local(STORE.read_bytes())
        except (UnicodeError, OSError):
            key = None
    if key and key.strip():
        return ENDPOINT, os.getenv("DEEPSEEK_MODEL") or DEFAULT_MODEL, key.strip()
    key = os.getenv("OPENAI_API_KEY", "").strip()
    if key:
        return OPENAI, os.getenv("OPENAI_CHAT_MODEL") or "gpt-4.1-mini", key
    return None


if __name__ == "__main__":
    if sys.platform != "win32" or not sys.stdin.isatty():
        raise SystemExit("Use DEEPSEEK_API_KEY outside an interactive Windows terminal.")
    value = getpass.getpass("DeepSeek API key (hidden): ").strip()
    if not value.startswith("sk-") or len(value) < 16 or not value.isascii():
        raise SystemExit("Invalid key format.")
    STORE.parent.mkdir(exist_ok=True)
    STORE.write_bytes(_dpapi(value.encode(), True))
    print("Saved with Windows user encryption.")
