"""Mobile HTTP invitation flow, entirely in-process. Run after building frontend/dist.

Chromium only sees the simulated campus origin. No port is opened and no model
provider is contacted. Set RBCC_CAPTURE to save optional phone screenshots.
Set RBCC_TEST_3D=1 for WebGL and RBCC_TEST_RELAY=1 for simulated HTTPS forwarding.
"""

import json
import os
import re
import secrets
import shutil
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

RELAY = os.getenv("RBCC_TEST_RELAY") in ("1", "pinggy")
HOST = "127.0.0.1" if RELAY else "10.4.161.18"
PINGGY = RELAY and os.getenv("RBCC_TEST_RELAY") == "pinggy"
PUBLIC = "https://fixture.a.pinggy.link" if PINGGY else "https://yuntu-test-only.trycloudflare.com"
ORIGIN = PUBLIC if RELAY else f"http://{HOST}:8771"
INVITE = secrets.token_hex(16) if RELAY else "dk6c92fk"
ENTRY = f"{ORIGIN}/{INVITE}"
MODEL = "https://model.invalid/v1/chat/completions"
WISH = "打包杯冰摇特调"
QUESTION = "接下来该怎么走？"
ANSWER = "请跟随地图指引前往值机区。"
CAPTURE = os.getenv("RBCC_CAPTURE")
WEBGL = os.getenv("RBCC_TEST_3D") == "1"


def check(page, client, code, key):
    page.set_default_timeout(45000)
    errors, messages = [], []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    context = page.context

    def forward(route):
        request = route.request
        if not request.url.startswith(ORIGIN + "/"):
            errors.append("The browser tried to leave the campus origin")
            route.abort()
            return
        # TestClient must never sign the browser in on its behalf. Only accept
        # cookies Chromium actually sent for this origin.
        client.cookies.clear()
        headers = request.all_headers()
        body = request.post_data_buffer or b""
        target = request.url
        if RELAY:
            target = target.replace("https://", "http://", 1)
            headers["x-forwarded-proto"] = "https"
            headers["x-forwarded-for" if PINGGY else "cf-connecting-ip"] = "203.0.113.9"
        reply = client.request(request.method, target, headers=headers, content=body)
        for secret in (code, key):
            if (secret in request.url or secret in str(headers) or secret.encode() in body
                    or secret in str(reply.headers) or secret.encode() in reply.content):
                errors.append("Server credential leaked across the browser boundary")
                route.abort()
                return
        response_headers = dict(reply.headers)
        if cookies := reply.headers.get_list("set-cookie"):
            response_headers["set-cookie"] = "\n".join(cookies)
        route.fulfill(status=reply.status_code, headers=response_headers, body=reply.content)

    def provider(_transport, request):
        # Intercept even an unexpected HTTPX call before opening a network socket.
        assert str(request.url) == MODEL and request.method == "POST"
        assert request.headers["authorization"] == "Bearer " + key
        payload = json.loads(request.content)
        messages.append(payload["messages"][-1]["content"])
        if "tools" in payload:
            content = ANSWER
        else:
            content = json.dumps({"mentions": [{"phrase": "冰摇特调", "target": "cafe"}]})
        return httpx.Response(200, request=request, json={"choices": [{"message": {"content": content}}]})

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def post(path, action):
        with page.expect_response(ORIGIN + "/api/" + path) as event:
            action()
        response = event.value
        assert response.ok and response.request.method == "POST", (path, response.status)
        assert "no-store" in response.headers["cache-control"]
        return response.request.post_data_json, response.json()

    def capture(name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if CAPTURE:
            target = Path(CAPTURE)
            target.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=target / f"lan-{name}.png", animations="disabled")

    def guest_only():
        expect(page.locator('input[type="password"], input[type="file"]')).to_have_count(0)
        expect(page.locator("body")).not_to_contain_text(re.compile("校内试用口令|安装云途|机票识别|登录|注册"))

    context.route("**/*", forward)
    with patch.object(httpx.HTTPTransport, "handle_request", provider):
        assert not context.cookies()
        with page.expect_response(ORIGIN + "/api/auth/guest") as guest, \
                page.expect_response(ORIGIN + "/api/v2/t2/catalog") as catalog:
            entry = page.goto(ENTRY)
        assert entry.status == 200 and entry.request.redirected_from is None
        expect(page).to_have_url(ENTRY)
        assert page.evaluate("window.isSecureContext") == RELAY
        expect(page.locator("html[data-campus][data-lan]")).to_have_count(1)
        expect(page.locator('link[rel="manifest"]')).to_have_count(0)
        expect(page.locator("body")).to_contain_text("仅供演示，请勿输入个人信息")
        assert guest.value.ok and guest.value.json()["guest"]
        options = catalog.value.json()
        assert options["assistant_ready"] and not options["vision_ready"] and not options["amap_ready"]
        cookies = {c["name"]: c for c in context.cookies()}
        assert "yuntu_session" not in cookies and "__Host-yuntu_access" not in cookies
        for name in ("yuntu_lan_access", "yuntu_lan_session"):
            cookie = cookies[name]
            assert cookie["httpOnly"] and cookie["secure"] == RELAY
            assert cookie["sameSite"] == "Strict" and cookie["path"] == "/"
        assert page.evaluate("fetch('/api/account').then(r => r.json()).then(p => p.guest)")
        if WEBGL:
            button("3D").click()
            expect(button("3D")).to_have_attribute("aria-pressed", "true")
            expect(page.locator(".t2-walkview canvas[data-ready=yes]")).to_be_visible(timeout=60000)
            expect(button("3F")).to_have_attribute("aria-pressed", "true")
            capture("3d")
        button("2D").click()
        expect(page.locator(".t2-floor-map > svg")).to_be_visible()
        if button("展开行程").is_visible():
            button("展开行程").click()
        expect(button("试跑全程")).to_be_enabled()
        guest_only()
        capture("home")

        button("设置出行偏好").click()
        profile = page.get_by_role("dialog", name="出行偏好", exact=True)
        expect(profile).to_contain_text("第三方转发" if RELAY else "未加密连接")
        profile.get_by_role("spinbutton", name="年龄（岁）").fill("73")
        button("需要轮椅").click()
        capture("preferences")
        _, saved = post("account/travel-profile", button("保存偏好").click)
        assert saved == {"configured": True}
        expect(profile).not_to_be_visible()

        needs = page.get_by_role("region", name="行程需求")
        needs.get_by_role("textbox").fill(WISH)
        draft, intent = post("v2/t2/intent", button("发送需求").click)
        assert draft["ai"] and draft["message"] == WISH and messages == [WISH]
        assert intent["source"] == "ai" and intent["stops"] == [{"kind": "cafe", "minutes": 10}]
        expect(button("移除咖啡")).to_be_visible()
        capture("intent")
        trip, result = post("v2/t2/plan", button("试跑全程").click)
        assert trip["gate"] == "B268" and WISH not in str(trip)
        assert result["step_free"]
        assert any(s["kind"] == "cafe" and s["service_s"] == 600 for s in result["stages"])
        assert result["stages"][-1]["kind"] == "gate"

        button("开始 Live").click()
        live = page.locator(".journey-live")
        button("暂停时间").click()
        live.get_by_role("button", name=re.compile("进入 T2")).click()
        expect(button("移动旅客位置")).to_be_visible()
        capture("live")
        button("行程助手").click()
        field = page.get_by_label("询问行程", exact=True)
        field.fill(QUESTION)
        query, answer = post("v2/t2/ask", lambda: field.press("Enter"))
        assert query["share_with_model"] and query["live"] and query["progress"]
        for data in (draft, trip, query):
            assert all(f'"{k}"' not in json.dumps(data) for k in ("age", "wheelchair", "travel_profile"))
        assert messages == [WISH, QUESTION] and answer["answer"] == ANSWER
        expect(page.locator(".chat-reply").last).to_have_text(ANSWER)
        capture("chat")

        button("关闭助手").click()
        button("结束 Live").click()
        button("模拟旅客").click()
        expect(button("清空本次演示")).to_be_visible()
        guest_only()
        with page.expect_response(ORIGIN + "/api/auth/logout") as logout, \
                page.expect_response(ORIGIN + "/api/auth/guest") as again:
            button("清空本次演示").click()
        assert logout.value.ok and again.value.json()["guest"]
        expect(page).to_have_url(ENTRY)
        expect(button("试跑全程")).to_be_enabled()
        expect(page.get_by_role("region", name="行程需求").get_by_role("textbox")).to_have_value("")
        expect(button("移除咖啡")).to_have_count(0)
        new_session = next(c for c in context.cookies() if c["name"] == "yuntu_lan_session")
        assert new_session["value"] != cookies["yuntu_lan_session"]["value"]
        assert page.evaluate("fetch('/api/account/travel-profile').then(r => r.json())") == {"configured": False}
        assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=30000)
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=[
                "--enable-unsafe-swiftshader" if WEBGL else "--disable-webgl",
                "--disable-background-networking",
                "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=http://127.0.0.1:1",
            ],
        )
        code, key = secrets.token_urlsafe(24), "sk-synthetic-" + secrets.token_urlsafe(24)
        db = Path(folder) / "sessions.sqlite"
        try:
            with patch.dict(os.environ, {
                "RBCC_CAMPUS": "1", "RBCC_LAN": "1", "RBCC_CAMPUS_ORIGIN": ORIGIN,
                "RBCC_CAMPUS_BIND": HOST, "RBCC_CAMPUS_NETWORKS": "127.0.0.1/32" if RELAY else "10.4.160.0/22",
                "RBCC_CAMPUS_CODE": code, "RBCC_DB": str(db),
                ("RBCC_RELAY_INVITE" if RELAY else "RBCC_LAN_INVITE"): INVITE,
                "RBCC_AGENT_ENABLED": "1", "RBCC_OFFLINE": "0", "AMAP_WEB_SERVICE_KEY": "",
                "RBCC_LLM_URL": MODEL, "RBCC_LLM_MODEL": "test", "RBCC_LLM_KEY": key,
                "OPENAI_API_KEY": key, "DEEPSEEK_API_KEY": "",
            }, clear=True):
                from backend import main

                with patch.object(main, "DB", db), TestClient(
                    main.create_app(), base_url=ORIGIN, client=(HOST if RELAY else "10.4.161.99", 50401),
                    follow_redirects=False,
                ) as client:
                    device = pw.devices["iPhone 13"]
                    page = browser.new_page(
                        user_agent=device["user_agent"], viewport=device["viewport"],
                        has_touch=True, is_mobile=True, reduced_motion="reduce",
                    )
                    check(page, client, code, key)
                    print("Passed", "relay" if RELAY else "LAN", "invitation and guest Live journey (Chromium mobile)")
        finally:
            browser.close()
