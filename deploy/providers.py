"""HTTPS origins accepted for temporary demo tunnels. No paths, credentials or ports."""

import re

LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
CLOUDFLARE = re.compile(rf"https://{LABEL}\.trycloudflare\.com")
PINGGY = re.compile(
    rf"https://{LABEL}(?:\.{LABEL}){{0,2}}\.(?:pinggy(?:-free)?\.link|pinggy\.(?:online|net|io))"
)


def provider(origin: str) -> str | None:
    if PINGGY.fullmatch(origin):
        return "Pinggy"
    if CLOUDFLARE.fullmatch(origin):
        return "Cloudflare"
    return None
