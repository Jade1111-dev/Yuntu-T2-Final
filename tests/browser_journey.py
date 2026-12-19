"""Offline end-to-end demo. Run python tests/browser_journey.py after pnpm build."""

import os
import re
import shutil
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from browser_equipment import service  # Temporary SQLite database with RBCC_OFFLINE=1.
from playwright.sync_api import expect, sync_playwright


def check(page, url, width):
    page.set_default_timeout(15000)
    page.clock.install()
    errors, writes, external = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def local_only(route):
        req = route.request
        if not req.url.startswith(url + "/"):
            external.append(req.url)
            route.abort()
            return
        if req.method != "GET":
            writes.append(urlsplit(req.url).path)
        route.continue_()

    page.route("**/*", local_only)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def capture(step):
        assert page.evaluate("document.body.scrollWidth <= innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"journey-{width}-{step}.png"))

    def submit(endpoint, trigger):
        with page.expect_response(url + "/api/v2/t2/" + endpoint) as event:
            trigger.click()
        response = event.value
        assert response.ok, response.text()
        return response.request.post_data_json, response.json()

    def ask(question):
        payload, answer = submit("ask", button(question))
        assert not payload["share_with_model"] and not payload["history"]
        assert answer["local"]
        expect(page.locator(".chat-reply").last).to_have_text(answer["answer"])
        return payload, answer["answer"]

    # No login, no external map/model and no WebGL required.
    with page.expect_response(url + "/api/auth/guest") as guest:
        page.goto(url)
    assert guest.value.ok
    button("2D").click()
    expect(page.locator(".t2-floor-map")).to_be_visible()
    if button("展开行程").is_visible():
        button("展开行程").click()
    button("行程助手").click()
    expect(page.locator(".gm-chat")).to_contain_text("本地问答")
    query, answer = ask("打车还是地铁？")
    assert "trip" not in query and "live" not in query and "road" not in query
    assert "3F" in answer and "B1" in answer
    button("关闭助手").click()

    # Editing guest needs must preserve the unsubmitted ticket and never update a profile.
    gate = page.get_by_role("combobox", name="登机口")
    gate.select_option("B251")
    deadline = page.get_by_label("登机截止", exact=True)
    deadline.fill("2027-03-13T17:30")
    button("个人需求").click()
    dialog = page.get_by_role("dialog", name="个人需求")
    expect(dialog).to_contain_text("无需登录")
    dialog.locator("label", has_text="有托运行李").click()
    dialog.locator("label", has_text="无台阶直梯").click()
    dialog.get_by_label("提前到登机口（分钟）").fill("12")
    button("应用到本次行程").click()
    expect(dialog).to_have_count(0)
    expect(gate).to_have_value("B251")
    expect(deadline).to_have_value("2027-03-13T17:30")
    expect(page.get_by_label("有托运", exact=True)).to_be_checked()
    expect(page.locator(".t2-new")).not_to_contain_text("需要轮椅协助")
    assert all(path in ("/api/auth/guest", "/api/v2/t2/ask") for path in writes), writes
    assert page.request.get(url + "/api/account").json()["guest"]

    button("下一步 · 前往机场").click()
    expect(button("本地演示")).to_have_attribute("aria-pressed", "true")
    expect(button("高德规划")).to_have_count(0)
    origin = page.get_by_label("出发地点", exact=True)
    origin.select_option(label="中山大学")
    expect(page.get_by_label("计划出发时间", exact=True)).to_have_value("2027-03-13T14:30")

    def plan(trigger, floor, arrival):
        payload, route = submit("plan", trigger)
        assert payload["gate"] == "B251" and payload["origin"] == floor
        assert payload["bag"] and payload["step_free"] and payload["buffer_min"] == 12
        expected = datetime.fromisoformat(f"2027-03-13T{arrival}:00+08:00")
        assert datetime.fromisoformat(payload["start_at"]) == expected
        stages = route["stages"]
        assert stages[0]["floor"] == floor
        assert {s["kind"] for s in stages if s["next_floor"]} == {"lift"}
        assert sum(s["kind"] == "screen" for s in stages) == 1
        assert stages[-1]["kind"] == "gate"
        expect(button("开始 Live")).to_be_enabled()
        return route

    plan(button("规划到机场路线"), "3F", "15:31")
    overview = page.get_by_label("全程总览", exact=True)
    expect(overview).to_contain_text("中山大学")
    expect(overview).to_contain_text("本地演示")
    expect(button("选择步行")).to_have_count(0)
    expect(button("选择打车")).to_have_attribute("aria-pressed", "true")
    expect(button("选择打车")).to_contain_text("最快")
    plan(button("选择自驾"), "B2", "15:37")
    expect(overview).to_contain_text("停车区")
    journey = plan(button("选择公交地铁"), "B1", "15:43")
    expect(overview).to_contain_text("机场北站")
    expect(button("选择公交地铁")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".journey-slack")).to_have_attribute("data-status", "ok")
    capture("overview")
    overview.locator("summary").click()
    road = overview.locator("details button").filter(has_text="客村").first
    road.click()
    expect(road).to_have_attribute("aria-pressed", "true")
    button("显示全程").click()
    expect(page.locator(".cm-line .transit").first).to_be_visible()

    # Reduced motion makes each zoom step synchronous, including the T2 handoff.
    zoom = button("放大市区地图")
    for _ in range(12):
        if not zoom.is_visible():
            break
        zoom.click()
    expect(page.locator(".t2-floor-map")).to_be_visible()
    expect(button("B1")).to_have_attribute("aria-pressed", "true")
    button("全程").click()
    button("开始 Live").click()
    live = page.locator(".journey-live")
    expect(live.locator(".live-locate")).to_contain_text("公交地铁")
    expect(page.locator(".cm-live")).to_be_visible()
    slider = live.get_by_label("全程进度")
    clock = live.locator("time")
    assert float(slider.get_attribute("max")) == 73 * 60 + journey["schedule"]["elapsed_s"]
    button("暂停时间").click()
    paused = clock.inner_text()
    progress = slider.input_value()
    initial_eta = live.locator(".live-eta").inner_text()
    page.clock.fast_forward(5000)
    assert clock.inner_text() == paused and slider.input_value() == progress

    # Holding the traveler must leave the road marker still while clock and ETA advance.
    live.get_by_label("时间倍速").select_option("60")
    button("停留").click()
    button("继续时间").click()
    page.clock.fast_forward(5000)
    button("暂停时间").click()
    assert clock.inner_text() != paused and slider.input_value() == progress
    assert live.locator(".live-eta").inner_text() != initial_eta
    button("行程助手").click()
    query, answer = ask("来得及登机吗？")
    assert query["trip"]["origin"] == "B1"
    assert query["road"] == {"mode": "transit", "duration_s": 68 * 60}
    assert query["live"]["eta"] > query["live"]["clock"]
    assert "B251" in answer and "中山大学" not in str(query)
    button("关闭助手").click()
    button("继续赶路").click()

    slider.fill(str(69 * 60))
    expect(live.locator(".live-locate")).to_contain_text("已抵达机场")
    live.get_by_role("button", name=re.compile("进入 T2")).click()
    expect(button("B1")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".fm-traveler")).to_be_visible()
    assert float(slider.input_value()) == 73 * 60
    capture("terminal")
    button("行程助手").click()
    expect(page.locator(".chat-log")).to_contain_text("来得及登机吗？")
    ask("找洗手间")
    button("查找卫生间").click()
    expect(page.get_by_label("搜索设施或编号")).to_have_value("卫生间")
    button("关闭设施搜索").click()
    live.get_by_role("button", name="B251 登机口", exact=True).click()
    expect(live.locator(".live-locate")).to_contain_text("已到达登机口")
    expect(button("2F")).to_have_attribute("aria-pressed", "true")
    expect(button("重播")).to_be_visible()
    expect(live).to_contain_text("已到口，等待核验")
    button("模拟扫描登机牌").click()
    expect(live).to_contain_text("已核验登机牌")
    button("确认登机").click()
    expect(live).to_contain_text("已完成模拟登机")

    # Replay the same journey. First the predicted arrival is late while
    # the flight is still open. Only later does the actual clock reach cutoff.
    button("重播").click()
    button("暂停时间").click()
    expect(live).not_to_contain_text("已完成模拟登机")
    expect(live.locator(".live-locate")).to_contain_text("公交地铁")
    assert float(slider.input_value()) < 69 * 60
    live.get_by_label("时间倍速").select_option("60")
    button("停留").click()
    before = slider.input_value()
    button("继续时间").click()
    page.clock.fast_forward(int((journey["schedule"]["margin_s"] + 90) * 1000 / 60))
    button("暂停时间").click()
    expect(live.locator(".live-risk")).to_contain_text("预计晚")
    assert slider.input_value() == before
    capture("late")
    live.locator(".live-risk").click()
    expect(page.locator(".chat-status")).to_contain_text("预计晚")
    query, answer = ask("来得及登机吗？")
    cutoff = datetime.fromisoformat(query["trip"]["cutoff_at"]).timestamp() * 1000
    assert query["live"]["clock"] < cutoff < query["live"]["eta"]
    assert "改签" in answer
    button("关闭助手").click()
    button("继续时间").click()
    page.clock.fast_forward(181000)
    expect(live).to_contain_text("已过模拟登机截止")
    expect(live).to_contain_text("请联系航司工作人员")
    expect(slider).to_have_count(0)
    for label in ("暂停时间", "继续赶路", "模拟扫描登机牌", "确认登机", "确认更新"):
        expect(button(label)).to_have_count(0)
    expect(button("行程助手")).to_be_disabled()
    capture("cutoff")
    button("重新演示").click()
    button("暂停时间").click()
    expect(button("行程助手")).to_be_enabled()
    expect(live).not_to_contain_text("已过模拟登机截止")
    slider.fill(str(69 * 60))
    expect(live.locator(".live-locate")).to_contain_text("已抵达机场")
    button("结束 Live").click()
    expect(overview).to_be_visible()
    expect(live).to_have_count(0)

    # Walking is offered for the nearby example only.
    button("更换起点或时间").click()
    origin.select_option(label="机场南站")
    submit("plan", button("规划到机场路线"))
    expect(button("选择步行")).to_be_visible()

    # The home shortcut must use the clearly labelled local flow without asking a provider.
    page.reload()
    sample, _ = submit("plan", button("试跑全程"))
    assert sample["gate"] == "B268" and sample["island"] == "G" and sample["origin"] == "3F"
    expect(overview).to_contain_text("中山大学")
    expect(overview).to_contain_text("本地演示")
    expect(button("开始 Live")).to_be_enabled()
    assert not any(s.startswith("/api/v2/access/") for s in writes), writes
    assert not errors and not external, (errors, external)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=["--disable-webgl"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            with service() as base:
                page = browser.new_page(
                    viewport={"width": width, "height": height}, reduced_motion="reduce"
                )
                try:
                    check(page, base, width)
                    print("Passed offline journey:", width, flush=True)
                finally:
                    page.close()
        browser.close()
