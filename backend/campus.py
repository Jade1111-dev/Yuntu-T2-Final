"""Campus admission and isolated, guest-only invitations for Mac demonstrations."""

import hmac
import os
import re
import secrets
import time
from contextlib import closing
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv4Network, IPv6Network, ip_address, ip_network
from urllib.parse import urlsplit

from fastapi import Form, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from deploy.providers import PINGGY, provider

from . import accounts

COOKIE = "__Host-yuntu_access"
LAN_COOKIE = "yuntu_lan_access"
PRIVATE = tuple(IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
LOGIN = "/campus/enter"
PAGES = ("/", "/t2")
HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' blob: data:; connect-src 'self'; worker-src 'self'; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    ),
    "Referrer-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
}


@dataclass(frozen=True, repr=False)
class Settings:
    origin: str
    networks: tuple[IPv4Network | IPv6Network, ...]
    code: bytes
    invite_path: str = ""
    relay: bool = False

    @property
    def lan(self):
        return bool(self.invite_path)

    @classmethod
    def from_env(cls):
        origin = os.getenv("RBCC_CAMPUS_ORIGIN", "").strip().lower()
        mode = os.getenv("RBCC_LAN", "0")
        if mode not in ("0", "1"):
            raise ValueError("Unknown LAN mode.")
        try:
            networks = tuple(ip_network(n.strip()) for n in
                             os.getenv("RBCC_CAMPUS_NETWORKS", "").split(","))
        except ValueError:
            raise ValueError("Set RBCC_CAMPUS_NETWORKS to the approved campus CIDRs.") from None
        if any(n.prefixlen == 0 for n in networks):
            raise ValueError("A catch-all network is not a campus network.")
        code = os.getenv("RBCC_CAMPUS_CODE", "")
        if (not re.fullmatch(r"[A-Za-z0-9_-]{20,128}", code)
                or code.startswith("sk-") or code in (
                    os.getenv("OPENAI_API_KEY"), os.getenv("DEEPSEEK_API_KEY"),
                    os.getenv("AMAP_WEB_SERVICE_KEY"), os.getenv("RBCC_STAFF_KEY"))):
            raise ValueError("Generate a separate random RBCC_CAMPUS_CODE using token_urlsafe(24).")
        if "RBCC_RELAY_INVITE" in os.environ:
            token = os.environ["RBCC_RELAY_INVITE"]
            if (
                mode != "1"
                or "RBCC_LAN_INVITE" in os.environ
                or not provider(origin)
                or not re.fullmatch(r"[a-f0-9]{32}", token)
                or networks != (IPv4Network("127.0.0.1/32"),)
                or os.getenv("RBCC_CAMPUS_BIND") != "127.0.0.1"
                or any(os.getenv(k) for k in ("RBCC_TLS_CERT", "RBCC_TLS_KEY"))
            ):
                raise ValueError("Invalid temporary sharing configuration.")
            return cls(origin, networks, code.encode(), "/" + token, relay=True)
        if mode == "1":
            # The development server and managed HTTPS launcher never opt in.
            # No wildcard, public interface, hostname or forwarded client address.
            address = IPv4Address(os.environ.get("RBCC_CAMPUS_BIND", ""))
            invite = os.environ.get("RBCC_LAN_INVITE", "")
            if (
                origin != f"http://{address}:8771"
                or not re.fullmatch("[a-z0-9]{8}", invite)
                or any(os.getenv(k) for k in ("RBCC_TLS_CERT", "RBCC_TLS_KEY"))
                or not any(
                    address in block and all(
                        isinstance(net, IPv4Network) and net.prefixlen >= 22 and net.subnet_of(block)
                        for net in networks
                    )
                    for block in PRIVATE
                )
            ):
                raise ValueError("Invalid private LAN address or invitation.")
            return cls(origin, networks, code.encode(), "/" + invite)

        parsed = urlsplit(origin)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
                or origin != f"https://{parsed.netloc}" or parsed.port == 0
                or not re.fullmatch(r"[a-z0-9.\[\]:-]+", parsed.netloc)
                or parsed.hostname in ("0.0.0.0", "::") or parsed.netloc.endswith(":")):
            raise ValueError("Set RBCC_CAMPUS_ORIGIN to the exact HTTPS origin, without a path.")
        if parsed.port == 443:
            origin = origin.removesuffix(":443")
        return cls(origin, networks, code.encode())

    def allowed(self, request):
        scheme, host = self.origin.split("://", 1)
        if request.scope["scheme"] != ("http" if self.relay else scheme) or not request.client:
            return False
        if request.headers.getlist("host") != [host]:
            return False
        try:
            peer = ip_address(request.client.host)
        except ValueError:
            return False
        if not any(peer in network for network in self.networks):
            return False
        if self.relay:
            # Only the local connector can reach this listener. The browser enters
            # over HTTPS. Use the edge address for quotas, never for admission.
            if request.headers.getlist("x-forwarded-proto") != ["https"]:
                return False
            if PINGGY.fullmatch(self.origin):
                # The final entry is the peer appended by the reverse proxy.
                # Never charge by the visitor-supplied leftmost address.
                chain = request.headers.getlist("x-forwarded-for")
                if not chain:
                    return False
                value = chain[-1].rsplit(",", 1)[-1].strip()
                match = re.fullmatch(r"(?:\[([0-9a-fA-F:]+)\]|([0-9.]+))(?::[0-9]{1,5})?", value)
                if match:
                    value = match[1] or match[2]
            else:
                addresses = request.headers.getlist("cf-connecting-ip")
                if len(addresses) != 1:
                    return False
                value = addresses[0]
            try:
                request.state.relay_peer = str(ip_address(value))
            except ValueError:
                return False
        return True

    def _sign(self, payload, peer):
        text = f"{peer}|{payload}" if peer else payload
        return hmac.digest(self.code, text.encode(), "sha256").hex()

    def issue(self, peer=""):
        payload = f"{int(time.time())}.{secrets.token_urlsafe(18)}"
        return payload + "." + self._sign(payload, peer)

    def valid(self, cookie, peer=""):
        if not re.fullmatch(r"[0-9]{1,12}\.[A-Za-z0-9_-]{24}\.[0-9a-f]{64}", cookie):
            return False
        payload, signature = cookie.rsplit(".", 1)
        if not hmac.compare_digest(self._sign(payload, peer), signature):
            return False
        age = int(time.time()) - int(payload.split(".")[0])
        return 0 <= age < accounts.LIFETIME


def _password_entrance(app, settings, connect, web):
    template = (web / "campus.html").read_text(encoding="utf-8")

    def entrance(message="", status=200):
        # Only fixed server messages are interpolated. Never reflect user input.
        return HTMLResponse(template.replace("<!--error-->", message), status_code=status)

    @app.post(LOGIN)
    def enter(request: Request, code: str = Form("")):
        try:
            with closing(connect()) as db:
                accounts.limit(db, request, "campus-enter")
        except HTTPException as exc:
            if exc.status_code != 429:
                raise
            return entrance("尝试次数过多，请在一分钟后重试。", 429)
        if not secrets.compare_digest(code.strip().encode(), settings.code):
            return entrance("口令不正确，请向项目组确认。", 403)
        response = RedirectResponse("/", status_code=303)
        response.set_cookie(COOKIE, settings.issue(), secure=True, httponly=True,
                            samesite="strict", max_age=accounts.LIFETIME)
        return response

    return entrance


def _new_link():
    return HTMLResponse(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>请重新扫码 · 云途</title><link rel="stylesheet" href="/app/campus.css">'
        '<main><header>Yuntu 云途<span>校园演示</span></header>'
        '<section><h1>请重新扫描 Mac 上的二维码</h1></section>'
        '<footer>请复制完整网址。<br>每次重启服务，分享网址都会更新。</footer></main></html>',
        status_code=404,
    )


def install(app, settings, connect, web, ticket_size):
    entrance = None if settings.lan else _password_entrance(app, settings, connect, web)
    cookie = LAN_COOKIE if settings.lan else COOKIE
    secure = settings.origin.startswith("https://")

    def reject(request):
        path = request.scope["path"]
        if not settings.allowed(request):
            if settings.relay:
                return JSONResponse({"detail": "请通过本次 HTTPS 分享链接访问。"}, 403)
            return JSONResponse({"detail": "请连接指定校园网并使用本次分享网址。"}, 403)
        if request.method not in ("GET", "HEAD"):
            if request.method != "POST" or request.headers.getlist("origin") != [settings.origin]:
                return JSONResponse({"detail": "请从云途校内入口提交。"}, 403)
            # The clients send fixed-length JSON, form data or one bounded ticket.
            length = request.headers.get("content-length", "")
            if not re.fullmatch(r"[0-9]{1,10}", length) or "transfer-encoding" in request.headers:
                return JSONResponse({"detail": "缺少有效的请求长度。"}, 411)
            limit = {LOGIN: 1024, "/api/v2/t2/ticket/scan": ticket_size}.get(path, 512 * 1024)
            if int(length) > limit:
                return JSONResponse({"detail": "提交内容过大。"}, 413)
            if not settings.lan and path == LOGIN:
                return None
        elif path.startswith("/app/") or (
            not settings.lan and path in ("/manifest.webmanifest", "/sw.js")
        ):
            return None
        if path == "/api/account/staff" or path.startswith(("/docs", "/redoc", "/openapi")):
            return JSONResponse({"detail": "Not Found"}, 404)
        if settings.lan and request.method == "GET" and path == settings.invite_path:
            return None
        peer = request.client.host if settings.lan else ""
        if not settings.valid(request.cookies.get(cookie, ""), peer):
            if settings.lan:
                if request.method == "GET" and not path.startswith(("/api/", "/assets/")):
                    return _new_link()
                return JSONResponse({"detail": "请重新扫描 Mac 上的二维码。"}, 401)
            if path in PAGES and request.method == "GET":
                return entrance()
            return JSONResponse({"detail": "校内访问已过期，请刷新并重新输入口令。"}, 401)
        return None

    @app.middleware("http")
    async def admission(request, call_next):
        response = reject(request)
        if response is None:
            request.state.lan = settings.lan
            response = await call_next(request)
            if (settings.lan and request.method == "GET" and request.scope["path"] == settings.invite_path
                    and response.status_code == 200):
                response.set_cookie(
                    cookie, settings.issue(request.client.host), secure=secure, httponly=True, samesite="strict",
                    max_age=accounts.LIFETIME,
                )
            elif request.url.path == "/api/auth/logout" and response.status_code == 200:
                response.delete_cookie(cookie, secure=secure, httponly=True, samesite="strict")
        response.headers.update(HEADERS)
        response.headers.setdefault("Cache-Control", "no-store")
        if settings.relay:
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["X-Robots-Tag"] = "noindex, nofollow, noarchive"
            response.headers["Referrer-Policy"] = "no-referrer"
        return response
