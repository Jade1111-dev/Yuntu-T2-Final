"""在 Mac 上启动云途。默认生成同一私网可用的临时 HTTP 链接。"""

import argparse
import getpass
import os
import re
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import warnings
from ipaddress import IPv4Address, IPv4Interface, IPv4Network
from itertools import pairwise
from pathlib import Path

from cryptography import x509
from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from dotenv import dotenv_values

from . import campus
from .campus import ConfigurationError

PILOT = Path.home() / "Library" / "Application Support" / "Yuntu" / "Pilot"
ENV_FILE = campus.ROOT / ".env"
IS_MAC = sys.platform == "darwin"
HTTPS_PORT = 8443
INVITE_CHARS = "abcdefghjkmnpqrstuvwxyz23456789"
PRIVATE = tuple(IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
MODEL_SETTINGS = campus.LIMITS | {
    "OPENAI_API_KEY",
    "OPENAI_CHAT_MODEL",
    "OPENAI_VISION_MODEL",
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_MODEL",
    "RBCC_AGENT_ENABLED",
    "RBCC_OFFLINE",
}


def _run(*args):
    # Never pass provider credentials or the access code to system commands.
    return subprocess.run(
        args,
        capture_output=True,
        check=True,
        text=True,
        timeout=5,
        env={"HOME": str(Path.home()), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"},
    ).stdout


def network() -> tuple[str, IPv4Interface]:
    route = _run("/sbin/route", "-n", "get", "default")
    match = re.search(r"(?m)^\s*interface:\s*(en\d+)\s*$", route)
    if not match:
        raise ConfigurationError("未找到默认的有线或 Wi-Fi 接口。请连接校网并断开 VPN。")
    device = match[1]
    info = _run("/sbin/ifconfig", device)
    entries = re.findall(r"(?m)^\s*inet\s+([\d.]+)\s+netmask\s+(\S+)", info)
    if "status: inactive" in info or len(entries) != 1:
        raise ConfigurationError("需要一个已连接且只有一个 IPv4 地址的校网接口。")
    ip, mask = entries[0]
    mask = IPv4Address(int(mask, 16) if mask.startswith("0x") else mask)
    interface = IPv4Interface(f"{ip}/{mask}")
    subnet, host = interface.network, interface.ip
    if (
        subnet.netmask != mask
        or not 0 < subnet.prefixlen < 31
        or host in (subnet.network_address, subnet.broadcast_address)
    ):
        raise ConfigurationError("校网地址或掩码不可用，请重新连接。")
    if not any(subnet.subnet_of(block) for block in PRIVATE):
        raise ConfigurationError("仅支持 10.x、172.16–31.x 或 192.168.x 的校内私有网络。")
    return device, interface


def scope(interface: IPv4Interface, phones: list[str]) -> str:
    subnet = interface.network
    if not phones:
        return str(IPv4Network((interface.ip, max(22, subnet.prefixlen)), strict=False))
    result = []
    for phone in dict.fromkeys(phones):
        try:
            ip = IPv4Address(phone)
        except ValueError:
            raise ConfigurationError("--phone 只接受单个手机 IPv4 地址，可重复指定。") from None
        # On large campuses, two devices on the same WLAN can be on different
        # subnets. Allow an explicitly named peer, never the entire wider range.
        nearby = IPv4Network((interface.ip, 16), strict=False)
        if (ip not in subnet and ip not in nearby) or ip in (
            interface.ip,
            subnet.network_address,
            subnet.broadcast_address,
        ):
            raise ConfigurationError("手机地址不在附近网段。可双击 Yuntu-Share.command 跨网分享。")
        result.append(f"{ip}/32")
    return ",".join(result)


def _owner_only(info):
    return (
        stat.S_ISREG(info.st_mode)
        and info.st_nlink == 1
        and info.st_uid == os.geteuid()
        and info.st_mode & 0o400
        and not info.st_mode & 0o077
    )


def _model_file():
    # Check and read the very same descriptor. Never follow a substituted link.
    message = "请使用当前用户拥有的普通 .env 文件，并在项目目录执行 chmod 600 .env。"
    try:
        descriptor = os.open(ENV_FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(descriptor, encoding="utf-8-sig") as stream:
            if not _owner_only(os.fstat(stream.fileno())):
                raise ConfigurationError(message)
            config = dotenv_values(stream=stream, interpolate=False)
    except FileNotFoundError:
        return {}
    except OSError:
        raise ConfigurationError(message) from None
    return {k: v.strip() for k, v in config.items() if k in MODEL_SETTINGS and v and v.strip()}


def model_settings() -> dict[str, str]:
    values = _model_file()
    values.setdefault("RBCC_OFFLINE", "0")
    if values["RBCC_OFFLINE"] == "0" and not (
        values.get("OPENAI_API_KEY") or values.get("DEEPSEEK_API_KEY")
    ):
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            key = getpass.getpass("本次 OpenAI API Key（隐藏输入，直接回车使用离线功能） ").strip()
        if key:
            values["OPENAI_API_KEY"] = key
        else:
            values["RBCC_OFFLINE"] = "1"
    if values["RBCC_OFFLINE"] == "1":
        values.pop("OPENAI_API_KEY", None)
        values.pop("DEEPSEEK_API_KEY", None)
        print("离线模式，可使用本地行程问答。")
    return values


def show_limits():
    # Only import the backend after campus.preflight has disabled auto-loading .env.
    from backend import deepseek, usage, vision

    chat = deepseek.config()
    if chat:
        provider = "DeepSeek" if chat[0] == deepseek.ENDPOINT else "OpenAI"
        limit = os.getenv("RBCC_CHAT_DAILY_LIMIT", str(usage.DEFAULTS["chat"][0]))
        print(f"在线问答  {provider}  全站每天最多调用 {limit} 次")
    if not os.getenv("RBCC_LAN") and vision.api_key():
        limit = os.getenv("RBCC_TICKET_DAILY_LIMIT", str(usage.DEFAULTS["ticket"][0]))
        print(f"机票识别  OpenAI  全站每天最多调用 {limit} 次")


def _private(path: Path, *, directory=False):
    if directory:
        path.mkdir(parents=True, mode=0o700, exist_ok=True)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    kind = (
        stat.S_ISDIR(info.st_mode)
        if directory
        else stat.S_ISREG(info.st_mode) and info.st_nlink == 1
    )
    if not kind or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ConfigurationError("试用目录或凭证权限不安全，请检查 Yuntu/Pilot 的文件和权限。")


def _prepare_store():
    if PILOT.parent.is_symlink():
        raise ConfigurationError("云途试用数据目录不能是链接。")
    _private(PILOT, directory=True)


def _domain(args) -> str | None:
    if args.domain is None and args.cert is None and args.key is None:
        return None
    if not (args.domain and args.cert and args.key):
        raise ConfigurationError("域名分享须同时指定 --domain、--cert 和 --key。")
    host = args.domain.lower()
    labels = host.split(".")
    if (
        len(host) > 253
        or len(labels) < 2
        or labels[-1].isdigit()
        or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in labels)
    ):
        raise ConfigurationError("--domain 只填完整域名，如 yuntu.example.edu，无需协议、端口或路径。")
    return host


def _check_dns(host, address):
    try:
        answers = socket.getaddrinfo(host, HTTPS_PORT, type=socket.SOCK_STREAM)
    except OSError:
        raise ConfigurationError("校网 DNS 无法解析该域名，请核对校方提供的域名和网络。") from None
    if {item[4][0] for item in answers} != {str(address)}:
        raise ConfigurationError("域名必须只指向上方 Mac 校网 IPv4 地址，请核对校网 DNS 记录。")


def _trusted_pair(cert_path, key_path):
    base = Path(os.environ.get("YUNTU_LAUNCH_DIR", "."))
    try:
        cert = (base / Path(cert_path).expanduser()).resolve(strict=True)
        key = base / Path(key_path).expanduser()
        if not _owner_only(key.lstat()):
            raise ConfigurationError("私钥需为当前用户独占的普通文件，请核对归属并设置权限 600。")
        key = key.resolve(strict=True)
        if not cert.is_file() or cert.samefile(key):
            raise ConfigurationError("请分别提供 PEM 证书链和匹配的私钥文件。")
    except OSError:
        raise ConfigurationError("无法访问指定的证书链或私钥，请检查路径和文件权限。") from None
    if any(p.is_relative_to(PILOT) or p.is_relative_to(campus.ROOT / "frontend") for p in (cert, key)):
        raise ConfigurationError("请将现有证书链和私钥放在网站资源和 Yuntu/Pilot 目录之外。")
    return cert, key


def _verify_trust(host: str, cert: Path):
    # Only public certificates reach Apple's local verification tool. Do
    # not pass -r: a root bundled with the server must not grant itself trust.
    try:
        content = cert.read_bytes()
        if b"PRIVATE KEY-----" in content:
            raise ConfigurationError("证书链文件不得包含私钥。")
        chain = x509.load_pem_x509_certificates(content)
        if not chain or chain[0].issuer == chain[0].subject:
            raise ConfigurationError("域名模式需要受信任机构签发的服务器证书，不能使用自签证书。")
        for leaf, issuer in pairwise(chain):
            leaf.verify_directly_issued_by(issuer)
        command = ["/usr/bin/security", "verify-cert", "-L", "-R", "offline", "-p", "ssl", "-n", host]
        with tempfile.TemporaryDirectory() as directory:
            for i, item in enumerate(chain):
                public = Path(directory) / f"{i}.der"
                public.write_bytes(item.public_bytes(serialization.Encoding.DER))
                command.extend(["-c", str(public)])
            _run(*command)
    except (OSError, ValueError, TypeError, InvalidSignature, UnsupportedAlgorithm, subprocess.SubprocessError):
        raise ConfigurationError(
            "Mac 未能验证域名与证书信任链。请使用受信任的完整 PEM 证书链，服务器证书在前。"
        ) from None


def show_url(url: str):
    try:
        import qrcode

        qr = qrcode.QRCode()
        qr.add_data(url)
        qr.print_ascii(tty=True)
    except (ImportError, AttributeError, ValueError, OSError, RuntimeError):
        print("二维码组件不可用，请手动输入网址。")
    # Keep the full URL visible on short Terminal windows below the QR code.
    print(f"\n打开或分享下方完整网址\n\n  \033[1;36m{url}\033[0m\n")


def show_invite(url: str, *, lan: bool, relay: bool = False):
    try:
        from .invite import write_invite

        path = PILOT / ("Yuntu-Share.html" if relay else "Yuntu-Install.html")
        _private(path)
        if relay:
            write_invite(path, url, lan=True, relay=True)
        else:
            write_invite(path, url, lan=lan)
        _run("/usr/bin/open", str(path))
    except (ImportError, ConfigurationError, OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        # The guide is optional. Terminal access remains usable.
        print("未能自动显示本机扫码页，请使用下方网址或二维码。")


def _share():
    from . import relay

    print("云途 · 内网穿透  优先使用 Cloudflare，失败后尝试 Pinggy。请勿公开分享网址。", flush=True)
    settings = model_settings()
    _prepare_store()
    db = PILOT / "share.sqlite"
    _private(db)
    settings["RBCC_DB"] = str(db)

    def ready(url):
        show_limits()
        show_invite(url, lan=True, relay=True)
        show_url(url)
        print("手机可使用 Wi-Fi 或流量。保持 Mac 唤醒，按 Control + C 停止分享。", flush=True)

    relay.run(PILOT, settings, ready)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--share", action="store_true", help="通过 Cloudflare 或 Pinggy 内网穿透分享给手机")
    parser.add_argument("--domain", help="已解析到本机的校内分享域名，如 yuntu.example.edu")
    parser.add_argument("--cert", metavar="PATH", help="对应的完整 PEM 证书链文件")
    parser.add_argument("--key", metavar="PATH", help="对应的私钥文件，仅本人可读")
    parser.add_argument(
        "--phone", action="append", default=[], metavar="IP", help="只允许指定手机，可重复"
    )
    args = parser.parse_args(argv)
    if (
        not IS_MAC
        or not all(s.isatty() for s in (sys.stdin, sys.stdout, sys.stderr))
        or any(os.getenv(name) for name in ("SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"))
    ):
        print("请从 Mac 本机终端启动，勿通过 SSH、管道或重定向运行。", file=sys.stderr)
        return 1
    previous = os.umask(0o077)
    try:
        if args.share:
            if args.phone or args.domain or args.cert or args.key:
                raise ConfigurationError("跨网分享请单独使用 --share。")
            _share()
            return 0
        domain = _domain(args)
        device, interface = network()
        address = interface.ip
        clients = scope(interface, args.phone)
        lan = domain is None
        port = campus.LAN_PORT if lan else HTTPS_PORT
        campus.check_bind(str(address), port)
        print(f"云途 · 校园分享  {device}  {address}\n允许访问  {clients}")
        print("仅在获准的校园网使用。")
        settings = {}
        if lan:
            origin = f"http://{address}:{port}"
            invite = "".join(secrets.choice(INVITE_CHARS) for _ in range(8))
            url = f"{origin}/{invite}"
        else:
            _check_dns(domain, address)
            cert, key = _trusted_pair(args.cert, args.key)
            _verify_trust(domain, cert)
            settings.update(RBCC_TLS_CERT=str(cert), RBCC_TLS_KEY=str(key))
            url = origin = f"https://{domain}:{port}"
            invite = None
        settings.update(model_settings())
        _prepare_store()
        db = PILOT / ("lan.sqlite" if lan else "pilot.sqlite")
        _private(db)
        code = "yt_" + secrets.token_urlsafe(32)
        options = campus.preflight(
            {
                **settings,
                "RBCC_CAMPUS_ORIGIN": origin,
                "RBCC_CAMPUS_NETWORKS": clients,
                "RBCC_CAMPUS_BIND": str(address),
                "RBCC_CAMPUS_CODE": code,
                "RBCC_DB": str(db),
            },
            mac_lan_invite=invite,
        )
        show_limits()
        show_invite(url, lan=lan)
        show_url(url)
        if lan:
            print("HTTP 未加密。请只用虚构信息，勿输入个人信息或密码。")
            print("在同一校网扫码访问。重新启动后请分享新链接。")
        else:
            print("手机需连接同一校网并已信任签发机构。若浏览器出现证书警告，请停止访问并核对 DNS 和证书。")
            print(f"本次访客口令  {code}\n请单独告知试用者。")
        print("请保持本终端开启，按 Control + C 停止分享。", flush=True)
        campus.serve(options)
    except (EOFError, KeyboardInterrupt):
        print("\n试用已停止。")
    except ConfigurationError as exc:
        print(exc, file=sys.stderr)
        return 1
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, getpass.GetPassWarning):
        print("未能启动，请检查 Mac 校网连接、文件权限及端口占用。", file=sys.stderr)
        return 1
    finally:
        os.umask(previous)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
