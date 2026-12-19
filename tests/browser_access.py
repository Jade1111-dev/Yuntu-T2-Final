"""Offline browser regression for the built web app and real T2 travel planner.

Run python tests/browser_access.py after building frontend/dist. Only the
external map and chat services are replaced, with synthetic HTTP responses.
"""

import os
import socket
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import httpx
import uvicorn
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from test_access import END, KEY, START, compare_reply, poi

from backend import deepseek, main
from backend.navigation import access, amap

ORIGIN = "广州测试起点"
QUESTION = "我的登机口是哪个？"
ANSWER = "你的登机口是 A152，请按现场指引前往。"
MODES = {"taxi": "打车", "driving": "自驾", "transit": "公交地铁", "walking": "步行"}


def upstream(endpoint, *, params, **kwargs):
    assert params["key"] == KEY and not kwargs["follow_redirects"]
    if endpoint == access.PLACES and params["keywords"] == ORIGIN:
        return httpx.Response(
            200, json={"status": "1", "pois": [poi(ORIGIN)]}, request=httpx.Request("GET", endpoint),
        )
    if endpoint != access.PLACES:
        assert endpoint in access.ENDPOINTS.values()
        for name, expected in [("origin", START), ("destination", END)]:
            assert list(map(float, params[name].split(","))) == list(map(float, expected.split(",")))
    return compare_reply(endpoint, params)


def answer(url, **kwargs):
    assert url == deepseek.ENDPOINT
    messages = kwargs["json"]["messages"]
    assert "A152" in messages[0]["content"] and "road_minutes" in messages[0]["content"]
    assert messages[-1]["content"] == QUESTION
    for private in (ORIGIN, START, END, KEY, "path_xz", "polyline", "location"):
        assert private not in str(messages)
    return httpx.Response(
        200, json={"choices": [{"message": {"content": ANSWER}}]}, request=httpx.Request("POST", url),
    )


@contextmanager
def service():
    env = {"AMAP_WEB_SERVICE_KEY": KEY, "RBCC_OFFLINE": "0", "DEEPSEEK_API_KEY": "test-model"}
    with (
        tempfile.TemporaryDirectory() as folder,
        patch.object(main, "DB", Path(folder) / "browser.sqlite"),
        patch.dict(os.environ, env, clear=True),
        patch.object(amap.httpx, "post", side_effect=answer) as model,
        patch.object(amap.httpx, "get", side_effect=upstream) as calls,
        socket.socket() as sock,
    ):
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(main.app, log_level="error"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 10
            while thread.is_alive() and not server.started and time.monotonic() < deadline:
                time.sleep(0.02)
            assert server.started, "Local server failed to start"
            yield f"http://127.0.0.1:{sock.getsockname()[1]}/", calls, model
        finally:
            server.should_exit = True
            thread.join(10)
            assert not thread.is_alive(), "Local server failed to stop"


def check(page, url, calls, model):
    page.set_default_timeout(30000)
    errors, access_requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def local_only(route):
        request = route.request
        if not request.url.startswith(url):
            errors.append(request.url)
            route.abort()
            return
        if "/api/v2/access/" in request.url:
            access_requests.append(request)
        route.continue_()

    page.context.route("**/*", local_only)
    cutoff = datetime.now(access.CHINA).replace(second=0, microsecond=0) + timedelta(hours=4)
    departure = cutoff - timedelta(hours=2)
    plan_api = url + "api/v2/t2/plan"

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def check_plan(response, entry, start):
        assert response.ok, response.text()
        trip = response.request.post_data_json
        assert trip["origin"] == entry and trip["gate"] == "A152"
        assert datetime.fromisoformat(trip["start_at"]) == start, trip
        assert datetime.fromisoformat(trip["cutoff_at"]) == cutoff
        assert ORIGIN not in response.request.post_data and KEY not in response.text()
        result = response.json()
        assert result["schedule"]["solver"] == "PAJP"
        assert result["stages"][0]["floor"] == entry and result["stages"][-1]["kind"] == "gate"

    page.goto(url)
    button("2D").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    page.get_by_role("combobox", name="登机口").select_option("A152")
    page.get_by_label("登机截止").fill(cutoff.strftime("%Y-%m-%dT%H:%M"))
    button("下一步 · 前往机场").click()
    button("高德规划").click()
    panel = page.get_by_role("region", name="到机场路线")
    consent = panel.get_by_role("checkbox", name="同意将搜索词和起终点坐标发送至高德地图")
    field = panel.get_by_role("textbox", name="出发地点")
    search = button("搜索起点")
    plan = button("规划到机场路线")
    origin = panel.get_by_role("button", name=ORIGIN)
    expect(consent).not_to_be_checked()
    field.fill(ORIGIN)
    field.press("Enter")
    expect(search).to_be_disabled()
    expect(plan).to_be_disabled()
    assert not access_requests
    calls.assert_not_called()
    consent.check()
    search.click()
    origin.click()
    expect(plan).to_be_enabled()
    button("更换起点").click()
    expect(plan).to_be_disabled()
    field.fill(ORIGIN)
    search.click()
    origin.click()
    panel.get_by_label("计划出发时间").fill(departure.strftime("%Y-%m-%dT%H:%M"))

    with page.expect_response(plan_api) as initial, page.expect_response("**/api/v2/access/compare") as compare:
        plan.click()
    response = compare.value
    assert response.ok, response.text()
    payload = response.request.post_data_json
    assert payload["international"] is True and payload["origin"] == {"lng": 113.31, "lat": 23.13}
    assert datetime.fromisoformat(payload["departure_at"]) == departure
    assert KEY not in response.text()
    routes = {o["travel"]: o for o in response.json()["options"]}
    assert list(routes) == list(MODES)
    assert routes["taxi"]["destination"]["id"] == "48"
    overview = page.get_by_role("region", name="全程总览")
    expect(overview).to_contain_text(ORIGIN)
    expect(overview).to_contain_text("已选最快可用方案")
    expect(page.get_by_role("region", name="广州市至白云机场路线图")).to_be_visible()
    expect(page.locator("iframe, a[href^='http'], a[target='_blank']")).to_have_count(0)
    expect(button("放大市区地图")).to_be_visible()
    button("缩小市区地图").click()
    button("查看全程").click()
    lines = page.locator(".cm-line polyline")

    # A change of transport reuses the comparison and replans the indoor leg.
    for travel, label in MODES.items():
        choice = button("选择" + label)
        if travel == "taxi":
            indoor = initial.value
        else:
            with page.expect_response(plan_api) as changed:
                choice.click()
            indoor = changed.value
        leg = routes[travel]
        arrival = datetime.fromisoformat(leg["arrival_at"])
        check_plan(indoor, leg["entry"], arrival + timedelta(minutes=5))
        expect(choice).to_have_attribute("aria-pressed", "true")
        expect(overview).to_contain_text(leg["destination"]["name"])
        expect(lines).to_have_count(len(leg["steps"]))
        # A vertical SVG segment has a zero-width bounding box even when stroked.
        assert lines.evaluate_all(
            "(lines) => lines.map(p => p.getTotalLength() > 0 && getComputedStyle(p).stroke !== 'none' && p.getAttribute('class'))"
        ) == [step["mode"] for step in leg["steps"]]
        assert page.evaluate("document.body.scrollWidth <= window.innerWidth")
        if travel == "transit":
            details = overview.locator("details")
            details.locator("summary").click()
            details.get_by_role("button", name=leg["steps"][1]["instruction"]).click()
            expect(page.locator(".cm-line polyline.muted")).to_have_count(2)
            button("显示全程").click()
            expect(page.locator(".cm-line polyline.muted")).to_have_count(0)
            details.locator("summary").click()

    button("查看航站楼路线").click()
    expect(overview).to_be_hidden()
    expect(page.locator(".t2-stages")).to_contain_text(leg["entry"])
    button("行程设置").click()
    dialog = page.get_by_role("dialog", name="行程设置")
    dialog.get_by_label("下车至室内起点预留（分钟）").fill("9")
    with page.expect_response(plan_api) as updated:
        dialog.get_by_role("button", name="更新行程").click()
    check_plan(updated.value, leg["entry"], arrival + timedelta(minutes=9))
    expect(page.locator(".t2-stages")).to_contain_text("A152")
    button("行程助手").click()
    field = page.get_by_label("询问行程")
    field.fill(QUESTION)
    with page.expect_response("**/api/v2/t2/ask") as chat:
        field.press("Enter")
    assert chat.value.ok and ORIGIN not in chat.value.request.post_data
    expect(page.get_by_role("log", name="对话记录")).to_contain_text(ANSWER)
    model.assert_called_once()
    button("关闭助手").click()

    # Manual arrival replaces the Amap estimate and must not add transfer time again.
    button("到机场").click()
    button("自行填写到达时间").click()
    panel.get_by_role("combobox", name="室内起点").select_option("1F")
    manual = departure + timedelta(minutes=40)
    panel.get_by_label("到达室内起点").fill(manual.strftime("%Y-%m-%dT%H:%M"))
    with page.expect_response(plan_api) as override:
        button("规划至登机口").click()
    check_plan(override.value, "1F", manual)
    expect(button("全程")).to_be_disabled()
    assert [r.url.rsplit("/", 1)[1] for r in access_requests] == ["places", "places", "compare"]
    assert all(r.post_data_json["share_with_amap"] is True for r in access_requests)
    assert all(KEY not in r.url + (r.post_data or "") for r in access_requests)
    assert calls.call_count == 9
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=30000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or None,
            args=["--disable-webgl"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
            try:
                with service() as (url, calls, model):
                    check(page, url, calls, model)
                print("Passed T2 comparison, handoff, chat and manual arrival:", width, flush=True)
            except Exception:
                print(page.locator("body").inner_text()[-1800:])
                raise
            finally:
                page.close()
        browser.close()
