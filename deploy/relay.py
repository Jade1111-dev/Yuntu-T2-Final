"""HTTPS tunnels for an explicitly requested temporary Mac demo.

The child process gets a loopback origin and no provider credentials. It forwards
web traffic, including the invite URL, for the duration of this demo.
"""

import hashlib
import platform
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from importlib import metadata
from pathlib import Path

import uvicorn

from . import campus
from .campus import ConfigurationError
from .providers import PINGGY

LOOPBACK = "127.0.0.1"
VERSION = "2026.12.2"
# SHA256 of the unpacked Mach-O files published in the Cloudflare release notes.
CHECKSUM = {
    "arm64": "fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082",
    "amd64": "9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7",
}
URL = re.compile(r"https://[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.trycloudflare\.com(?=\s|[|\"/]|$)")


class Unavailable(ConfigurationError):
    """The connector failed before any public invitation was shown."""


def _reason(line, service="Cloudflare"):
    # Do not echo raw child output (URLs, credentials, local paths, IPs).
    text = line.lower()
    status = re.search(r"(?:status(?: code)?[ :]+|http/\S+ )([45]\d{2})\b", text)
    if status:
        code = status[1]
        if code == "429":
            return f"{service} 暂时限制了申请次数（HTTP 429）。"
        return f"{service} 未能提供临时网址（HTTP {code}）。"
    if "flag provided but not defined" in text or "incorrect usage" in text:
        return "当前 cloudflared 版本不支持启动参数。"
    if "x509:" in text or "certificate verify failed" in text:
        return f"Mac 无法验证 {service} 的服务证书。"
    if "failed to fetch features" in text or "icmp proxy" in text:
        return None  # Non-fatal startup notices.
    if any(t in text for t in ("no such host", "srv record", "failed to resolve", "lookup ", "dns resolution")):
        return f"当前网络无法解析 {service} 的地址。"
    if any(t in text for t in ("connection refused", "connection reset", "network is unreachable",
                                "no route to host", "connection denied")):
        return f"与 {service} 的网络连接被拒绝或中断。"
    if "timeout" in text or "timed out" in text or "deadline exceeded" in text:
        return f"连接 {service} 超时。"
    return None


def _environment(home):
    # Keep shell model keys, tunnel tokens and user configuration out of child processes.
    return {"HOME": str(home), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"}


def _verify(path, arch):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == CHECKSUM[arch]


def connector(folder: Path) -> Path:
    existing = shutil.which("cloudflared", path="/opt/homebrew/bin:/usr/local/bin")
    if existing:
        return Path(existing)
    arch = {"arm64": "arm64", "x86_64": "amd64"}.get(platform.machine())
    if not arch:
        raise Unavailable("未能识别 Mac 芯片，请先安装 cloudflared。")
    target = folder / f"cloudflared-{VERSION}-{arch}"
    if target.is_file() and not target.is_symlink() and _verify(target, arch):
        return target
    print("首次跨网分享，正在下载 Cloudflare 官方工具（约 20 MB）…", flush=True)
    url = f"https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/cloudflared-darwin-{arch}.tgz"
    try:
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            archive, binary = Path(temp) / "release.tgz", Path(temp) / "cloudflared"
            subprocess.run(
                ["/usr/bin/curl", "-q", "--fail", "--silent", "--location", "--proto", "=https",
                 "--connect-timeout", "12", "--max-time", "120", "--retry", "1",
                 "--max-filesize", "33554432", "--output", str(archive), url],
                env=_environment(temp), check=True, timeout=155,
            )
            # Only copy a bounded regular file, never extract links or archive paths.
            with tarfile.open(archive, "r:gz") as package:
                member = package.getmember("cloudflared")
                if not member.isfile() or not 0 < member.size < 100 * 1024 * 1024:
                    raise ValueError
                with package.extractfile(member) as src, binary.open("xb") as dst:
                    shutil.copyfileobj(src, dst)
            if not _verify(binary, arch):
                raise ValueError
            binary.chmod(0o700)
            binary.replace(target)
    except (KeyError, ValueError, OSError, EOFError, tarfile.TarError, subprocess.SubprocessError):
        raise Unavailable(
            "跨网工具下载或校验失败。请换网络重试，或安装 cloudflared 后重新启动。"
        ) from None
    return target


def _ensure_pinggy(tmp):
    try:
        if metadata.version("pinggy") == "0.4.0":
            return
    except metadata.PackageNotFoundError:
        pass
    print("首次启动，正在准备 Pinggy 跨网工具…", flush=True)
    try:
        subprocess.run([
            sys.executable, "-I", "-m", "pip", "install", "--disable-pip-version-check",
            "--no-deps", "--only-binary=:all:", "--require-hashes", "--timeout", "10",
            "--retries", "1", "-r", str(Path(__file__).with_name("requirements-share.txt")),
        ], check=True, cwd=tmp, env=_environment(tmp), timeout=50, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        raise Unavailable("Pinggy 工具安装失败。") from None


@contextmanager
def tunnel(binary, port, timeout=28):
    """A missing binary selects the Pinggy SDK in its own key-free child process."""
    pinggy = binary is None
    service = "Pinggy" if pinggy else "Cloudflare"
    with tempfile.TemporaryDirectory() as tmp:
        pidfile = Path(tmp) / "connected.pid"
        if pinggy:
            _ensure_pinggy(tmp)
            args = [sys.executable, "-I", "-B", str(Path(__file__).with_name("pinggy_client.py")), str(port)]
        else:
            config = Path(tmp) / "config.yml"
            config.write_text("{}\n")
            args = [
                str(binary), "tunnel", "--config", str(config), "--no-autoupdate",
                "--protocol", "auto", "--retries", "1", "--pidfile", str(pidfile),
                "--no-chunked-encoding", "--grace-period", "2s",
                "--metrics", LOOPBACK + ":0", "--url", f"http://{LOOPBACK}:{port}",
            ]
        try:
            child = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, env=_environment(tmp), cwd=tmp)
        except OSError:
            raise Unavailable(f"Mac 未能运行 {service}。") from None
        registered = threading.Event()
        origin = reason = None

        def read_status():
            nonlocal origin, reason
            # Do not log URLs or pass through diagnostics that may contain private data.
            for raw in child.stdout:
                line = re.sub(r"\x1b\[[0-9;]*m", "", raw.decode(errors="replace"))
                reason = _reason(line, service) or reason
                if pinggy:
                    if line.startswith("YUNTU_PINGGY "):
                        address = line.removeprefix("YUNTU_PINGGY ").strip()
                        if PINGGY.fullmatch(address):
                            origin = address
                            registered.set()
                        else:
                            reason = "Pinggy 返回的网址未通过校验。"
                    elif "YUNTU_NO_HTTPS" in line:
                        reason = "Pinggy 未提供 HTTPS 网址。"
                    continue
                if origin is None and (match := URL.search(line)):
                    origin = match[0]
                if "Registered tunnel connection" in line:
                    registered.set()

        reader = threading.Thread(target=read_status, daemon=True)
        reader.start()
        try:
            deadline = time.monotonic() + timeout
            while child.poll() is None and time.monotonic() < deadline:
                # cloudflared writes this private file only after connecting.
                # Also recognize registration logs from older Homebrew releases.
                if not registered.is_set() and pidfile.is_file() and pidfile.read_text().strip() == str(child.pid):
                    registered.set()
                if origin and registered.is_set():
                    yield origin, child
                    return
                time.sleep(0.1)
            status = child.poll()
            if status is not None:
                reader.join(timeout=1)
            if registered.is_set() and not origin:
                raise Unavailable("Cloudflare 已连接，但未返回可用的临时网址。")
            stage = "已获取临时网址，隧道未连通" if origin else "还未取得临时网址"
            detail = reason or ("连接超时。" if status is None else f"连接程序退出（{status}）。")
            raise Unavailable(f"{stage}。{detail}")
        finally:
            if child.poll() is None:
                child.terminate()
            try:
                child.wait(timeout=4)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            reader.join(timeout=2)
            child.stdout.close()


@contextmanager
def public_link(folder, port):
    # Only establishment failures may try the other tunnel. Never fall back to
    # binding a LAN interface, or treat an app exception as a provider error.
    with ExitStack() as stack:
        print("正在连接 Cloudflare…", flush=True)
        try:
            connection = stack.enter_context(tunnel(connector(folder), port))
        except Unavailable as first:
            print(f"Cloudflare 未连接。{first} 正在尝试 Pinggy…", flush=True)
            try:
                connection = stack.enter_context(tunnel(None, port, timeout=20))
            except Unavailable as second:
                raise ConfigurationError(f"Pinggy 未连接。{second} 两条隧道均未建立。") from None
        yield connection


def run(folder, settings, ready):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        # Keep this exact socket reserved until the connector exits.
        sock.bind((LOOPBACK, 0))
        port = sock.getsockname()[1]
        with public_link(folder, port) as (origin, child):
            invite = secrets.token_hex(16)
            campus.apply_settings({
                **settings,
                "RBCC_CAMPUS_ORIGIN": origin,
                "RBCC_CAMPUS_BIND": LOOPBACK,
                "RBCC_CAMPUS_NETWORKS": LOOPBACK + "/32",
                "RBCC_CAMPUS_CODE": "yt_" + secrets.token_urlsafe(32),
            }, relay_invite=invite)
            config = uvicorn.Config(
                "backend.main:app", host=LOOPBACK, port=port, access_log=False, log_level="warning",
                proxy_headers=False, server_header=False, timeout_graceful_shutdown=3,
            )
            server = uvicorn.Server(config)
            worker = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            worker.start()
            try:
                deadline = time.monotonic() + 30
                while worker.is_alive() and not server.started and time.monotonic() < deadline:
                    time.sleep(0.05)
                if not server.started or child.poll() is not None:
                    raise ConfigurationError("跨网服务未能启动。请重新运行 Yuntu-Share.command。")
                ready(f"{origin}/{invite}")
                while worker.is_alive() and child.poll() is None:
                    worker.join(0.4)
                raise ConfigurationError("跨网分享已断开。请重新运行 Yuntu-Share.command 并使用新二维码。")
            finally:
                server.should_exit = True
                worker.join(5)
