"""Serve managed campus HTTPS or the Mac launcher’s temporary private HTTP link."""

import argparse
import os
import re
import secrets
import socket
import ssl
import stat
import sys
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / ".env.campus"
LAN_PORT = 8771
LIMITS = {
    f"RBCC_{service}_{limit}"
    for service in ("CHAT", "TICKET")
    for limit in ("DAILY_LIMIT", "USER_DAILY_LIMIT", "USER_MINUTE_LIMIT")
}
ALLOWED = LIMITS | {
    "RBCC_CAMPUS_ORIGIN", "RBCC_CAMPUS_NETWORKS", "RBCC_CAMPUS_BIND", "RBCC_CAMPUS_CODE",
    "RBCC_TLS_CERT", "RBCC_TLS_KEY", "RBCC_DB", "RBCC_OFFLINE", "RBCC_AGENT_ENABLED",
    "OPENAI_API_KEY", "OPENAI_VISION_MODEL", "OPENAI_CHAT_MODEL",
    "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "AMAP_WEB_SERVICE_KEY",
}


class ConfigurationError(Exception):
    """Only fixed, non-secret diagnostic messages may be shown to the operator."""


def initialize():
    try:
        fd = os.open(CONFIG, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise ConfigurationError(".env.campus 已存在，未覆盖。") from None
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        stream.write(f"""# 只填写本机的校网 IP、学校批准的客户端网段和实际 HTTPS 地址。
RBCC_CAMPUS_ORIGIN=https://<campus-host>:8443
RBCC_CAMPUS_BIND=
RBCC_CAMPUS_NETWORKS=
RBCC_CAMPUS_CODE=yt_{secrets.token_urlsafe(32)}
# 使用 PEM 证书链和匹配的私钥。建议放在仓库外，客户端须信任签发机构。
RBCC_TLS_CERT=
RBCC_TLS_KEY=
RBCC_DB=.rbcc/campus.sqlite
# 在线问答至少填一个模型密钥。机票识别需要 OpenAI。完全离线时改为 1。
RBCC_OFFLINE=0
RBCC_AGENT_ENABLED=1
OPENAI_API_KEY=
OPENAI_CHAT_MODEL=
OPENAI_VISION_MODEL=
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=
AMAP_WEB_SERVICE_KEY=
""")
    print("已创建 .env.campus。请在本机填写配置，再执行 python -m deploy.campus check。")


def load_settings():
    if not CONFIG.exists():
        raise ConfigurationError("缺少 .env.campus，请先执行 python -m deploy.campus init。")
    mode = CONFIG.lstat().st_mode
    if not stat.S_ISREG(mode) or (os.name == "posix" and mode & 0o077):
        raise ConfigurationError(".env.campus 必须是仅本人可读的普通文件，请设置 chmod 600。")
    return dotenv_values(CONFIG, encoding="utf-8-sig", interpolate=False)


def apply_settings(values: dict, *, mac_lan_invite: str | None = None, relay_invite: str | None = None):
    if values.keys() - ALLOWED or any(
        not isinstance(v, str) or any(c in v for c in "\x00\r\n") for v in values.values()
    ):
        raise ConfigurationError("校园配置包含未允许的配置项或无效值。")
    if values.get("RBCC_OFFLINE") not in ("0", "1") or values.get("RBCC_AGENT_ENABLED", "1") not in ("0", "1"):
        raise ConfigurationError("请将 RBCC_OFFLINE 和 RBCC_AGENT_ENABLED 设为 0 或 1。")
    for key in LIMITS & values.keys():
        if not values[key].isascii() or not values[key].isdecimal():
            raise ConfigurationError("校园试用额度必须是非负整数。")
    # Neither temporary guest mode can be activated by a dotenv file.
    if relay_invite is not None:
        if (mac_lan_invite is not None or {"RBCC_TLS_CERT", "RBCC_TLS_KEY"} & values.keys()
                or not re.fullmatch(r"[a-f0-9]{32}", relay_invite)):
            raise ConfigurationError("跨网分享不能混用校内启动配置。")
        values = {**values, "RBCC_LAN": "1", "RBCC_RELAY_INVITE": relay_invite,
                  "RBCC_TICKET_DAILY_LIMIT": "0"}
    elif mac_lan_invite is not None:
        if (not re.fullmatch(r"[a-z0-9]{8}", mac_lan_invite)
                or {"RBCC_TLS_CERT", "RBCC_TLS_KEY"} & values.keys()):
            raise ConfigurationError("本机分享临时链接无效或混用了 HTTPS 配置。")
        values = {**values, "RBCC_LAN": "1", "RBCC_LAN_INVITE": mac_lan_invite,
                  "RBCC_TICKET_DAILY_LIMIT": "0"}
    # A developer shell may contain custom endpoints, an employee key or
    # provider credentials. Never combine those with the campus credentials.
    for name in list(os.environ):
        if name.startswith(("RBCC_", "OPENAI_", "DEEPSEEK_", "AMAP_", "UVICORN_")) or name == "SSLKEYLOGFILE":
            del os.environ[name]
    os.environ.update({k: v.strip() for k, v in values.items() if v.strip()})
    os.environ["RBCC_CAMPUS"] = "1"
    from backend.campus import Settings

    try:
        settings = Settings.from_env()
    except ValueError:
        if relay_invite is not None:
            raise ConfigurationError("未能确认跨网访问地址，请重新启动分享。") from None
        if mac_lan_invite is not None:
            raise ConfigurationError("请核对本机分享地址和访问网段。") from None
        raise ConfigurationError("请核对 HTTPS 地址、校园 CIDR 列表和独立的校内访问口令。") from None
    if os.environ["RBCC_OFFLINE"] == "0" and not os.getenv("OPENAI_API_KEY"):
        if not os.getenv("DEEPSEEK_API_KEY"):
            raise ConfigurationError("在线模式需要模型密钥。完全离线请明确设置 RBCC_OFFLINE=1。")
        if mac_lan_invite is None and relay_invite is None:
            print("未配置 OPENAI_API_KEY，机票图片识别不可用。")
    return urlsplit(settings.origin)


def check_tls(host, cert, key):
    """Use OpenSSL's real SAN, validity and key checks without making a network call."""
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key, password=lambda: b"")
    # Trust the supplied certificate locally for this handshake only. This
    # does not install it or assert that a student's browser trusts its CA.
    client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client.hostname_checks_common_name = False
    client.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    client.load_verify_locations(cafile=str(cert))
    request, reply = ssl.MemoryBIO(), ssl.MemoryBIO()
    peer = server.wrap_bio(request, reply, server_side=True)
    probe = client.wrap_bio(reply, request, server_hostname=host)
    while True:
        try:
            probe.do_handshake()
            return
        except ssl.SSLWantReadError:
            try:
                peer.do_handshake()
            except ssl.SSLWantReadError:
                pass
            if not reply.pending:
                raise ssl.SSLError("Incomplete TLS handshake")


def filepath(name, default=""):
    path = os.getenv(name, default)
    if not path:
        raise ConfigurationError("请填写 RBCC_TLS_CERT 和 RBCC_TLS_KEY。")
    location = (ROOT / Path(path).expanduser()).resolve()
    if location.is_relative_to(ROOT / "frontend"):
        raise ConfigurationError("证书、私钥和数据库不能放在网站资源目录。")
    return str(location)


def check_bind(address: str, port: int = 0):
    try:
        bind = ip_address(address)
        addr = getattr(bind, "ipv4_mapped", None) or bind
        if (addr.is_unspecified or addr.is_multicast or "%" in str(bind)
                or (addr.version == 4 and addr.is_reserved)):
            raise ValueError
        with socket.socket(socket.AF_INET if bind.version == 4 else socket.AF_INET6) as probe:
            if port:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind((str(bind), port))
    except (ValueError, OSError):
        if port:
            raise ConfigurationError(f"本机校网地址或端口 {port} 不可用。请检查网络并先停止已有的云途服务。") from None
        raise ConfigurationError("RBCC_CAMPUS_BIND 必须是本机的一个具体校网 IP。") from None
    return bind


def preflight(values=None, *, mac_lan_invite: str | None = None):
    if values is None:
        if mac_lan_invite is not None:
            raise ConfigurationError(".env.campus 仅支持 HTTPS。")
        values = load_settings()
    origin = apply_settings(values, mac_lan_invite=mac_lan_invite)
    bind = check_bind(os.getenv("RBCC_CAMPUS_BIND", ""), LAN_PORT if mac_lan_invite is not None else 0)
    if mac_lan_invite is not None:
        os.environ["RBCC_DB"] = filepath("RBCC_DB", ".rbcc/lan.sqlite")
        return {"host": str(bind), "port": LAN_PORT, "log_level": "warning"}
    try:
        address = ip_address(origin.hostname)
    except ValueError:
        address = None  # Campus DNS may resolve differently on a client.
    if address is not None and address != bind:
        raise ConfigurationError("使用 IP 地址访问时，HTTPS 地址必须与监听 IP 一致。")
    cert, key = filepath("RBCC_TLS_CERT"), filepath("RBCC_TLS_KEY")
    try:
        check_tls(origin.hostname, cert, key)
    except (ValueError, OSError):
        raise ConfigurationError("TLS 校验失败，请核对证书与私钥、证书有效期和 SAN 域名或 IP。") from None
    os.environ["RBCC_DB"] = filepath("RBCC_DB", ".rbcc/campus.sqlite")
    return {"host": str(bind), "port": origin.port or 443, "ssl_certfile": cert, "ssl_keyfile": key}


def serve(options):
    uvicorn.run("backend.main:app", **options, workers=1, proxy_headers=False,
                access_log=False, server_header=False)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("init", "check", "serve"))
    args = parser.parse_args(argv)
    previous = os.umask(0o077)
    try:
        if args.command == "init":
            initialize()
        else:
            options = preflight()
            print("校园 HTTPS 配置检查通过。客户端仍须信任证书签发机构。", flush=True)
            if args.command == "serve":
                serve(options)
    except ConfigurationError as exc:
        print(exc, file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError):
        print("无法读取校园配置或启动服务，请检查文件、权限及监听端口。", file=sys.stderr)
        return 1
    finally:
        os.umask(previous)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
