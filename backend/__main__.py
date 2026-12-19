"""Launch Yuntu 云途 and open it when ready."""

import argparse
import asyncio
import json
import socket
import sys
import threading
import time
import webbrowser
from urllib.request import urlopen

import uvicorn

from . import WEB_VERSION


def ready(url):
    try:
        with urlopen(url + "openapi.json", timeout=0.5) as response:
            schema = json.load(response)
            endpoints = (
                "/api/v2/t2/plan", "/api/v2/t2/ask", "/api/v2/t2/ticket/scan",
                "/api/v2/access/compare", "/api/v2/t2/recalculate",
            )
            return schema["info"]["version"] == WEB_VERSION and all(
                path in schema["paths"] for path in endpoints
            )
    except (OSError, ValueError, KeyError, TypeError):
        return False


def open_when_ready(url):
    for _ in range(50):
        if ready(url):
            webbrowser.open(url)
            return
        time.sleep(0.2)


def run_server(port):
    config = uvicorn.Config("backend.main:app", host="127.0.0.1", port=port)
    server = uvicorn.Server(config)
    if sys.platform == "win32":
        with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
            runner.run(server.serve())
    else:
        server.run()


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--port", type=int, default=8770)
    cli.add_argument("--no-browser", action="store_true")
    args = cli.parse_args()
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Yuntu 云途 · Baiyun T2   {url}", flush=True)
    if ready(url):
        if not args.no_browser:
            webbrowser.open(url)
        return
    # Refuse to open unrelated services or older versions on a reused port.
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", args.port)) == 0:
            raise SystemExit(
                f"Port {args.port} is running another version or service. "
                f"Stop it or use python -m backend --port {args.port + 1}."
            )
    if not args.no_browser:
        threading.Thread(target=open_when_ready, args=(url,), daemon=True).start()
    run_server(args.port)


if __name__ == "__main__":
    main()
