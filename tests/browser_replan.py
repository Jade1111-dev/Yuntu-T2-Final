"""Offline browser regression for moving a traveler and accepting a coffee stop.

Run after building the frontend. Set RBCC_TEST_3D=0 on hosts without WebGL.
"""
import math
import os
import re
import shutil
from pathlib import Path

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check(page, url, width, check_3d):
    page.set_default_timeout(60000)
    page.clock.install()
    errors, recalculations = [], []
    api = url + "/api/v2/t2/"
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def offline(route):
        if not route.request.url.startswith(url + "/"):
            errors.append("Unexpected external request")
            route.abort()
            return
        if route.request.url == api + "recalculate":
            recalculations.append(route.request)
        route.continue_()

    page.route("**/*", offline)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def capture(name):
        assert page.evaluate("document.body.scrollWidth <= innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"replan-{width}-{name}.png"))

    def post(endpoint, action):
        with page.expect_response(api + endpoint) as res:
            action()
        assert res.value.ok, res.value.text()
        return res.value.request.post_data_json, res.value.json()

    with page.expect_response(url + "/api/auth/guest"):
        page.goto(url)
    button("2D").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    _, original = post("plan", button("试跑全程").click)
    assert original["stages"][-1]["kind"] == "gate"
    expect(page.locator(".traveler-drag-handle")).to_have_count(0)
    button("开始 Live").click()
    live = page.locator(".journey-live")
    slider = live.get_by_label("全程进度")
    clock = live.locator("time")
    button("暂停时间").click()
    live.get_by_role("button", name=re.compile("进入 T2")).click()
    indoor = int(slider.input_value())
    assert indoor > 0
    assert float(slider.get_attribute("max")) == indoor + original["schedule"]["elapsed_s"]
    # Seek to the public 3F aisle after screening, before the G island desks.
    elapsed = 0
    for stage in original["stages"]:
        if stage["kind"] == "checkin":
            break
        elapsed += stage["walk_s"] + stage["service_s"]
    else:
        raise AssertionError("Sample no longer has a check-in stage")
    slider.fill(str(indoor + elapsed + 2))
    expect(button("3F")).to_have_attribute("aria-pressed", "true")
    handle = button("移动旅客位置")
    expect(handle).to_be_visible()

    def center():
        box = handle.bounding_box()
        return (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)

    # Read the public SVG transform to compare floor positions at different zooms.
    plane = page.locator(".t2-floor-map > svg > g").first

    def floor_position():
        return plane.evaluate("""(g, [x,y]) => {
            const p = new DOMPoint(x,y).matrixTransform(g.getScreenCTM().inverse());
            return [p.x,p.y];
        }""", center())

    def drag(dx, name):
        x, y = center()
        if width < 600:
            touch = page.context.new_cdp_session(page)

            def move(kind, points):
                touch.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": points})

            move("touchStart", [{"id": 1, "x": x, "y": y}])
            move("touchMove", [{"id": 1, "x": x + dx, "y": y}])
            release = lambda: move("touchEnd", [])
        else:
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + dx, y, steps=5)
            release = page.mouse.up
        expect(page.locator(".traveler-drag-ghost")).to_be_visible()
        expect(page.locator(".traveler-drag-layer")).to_have_attribute("data-valid", "true")
        capture(name)
        payload, response = post("recalculate", release)
        if width < 600:
            touch.detach()
        expect(page.locator(".traveler-drag-layer")).to_have_count(0)
        expect(button("继续赶路")).to_be_enabled()
        assert payload["progress"]["spent_s"] == elapsed + 2
        assert payload["drop"] and not payload.get("proposal")
        stages = response["result"]["stages"]
        assert any(math.dist(s["path_xz"][0], payload["drop"]) < 0.1 for s in stages)
        return payload["drop"]

    before = floor_position()
    handle.click()
    handle.press("ArrowRight")
    expect(page.locator(".traveler-drag-ghost")).to_be_visible()
    handle.press("Escape")
    expect(page.locator(".traveler-drag-layer")).to_have_count(0)
    assert not recalculations and floor_position() == before
    scale = plane.evaluate("(g) => g.getScreenCTM().a")
    drop = drag(18 * scale, "2d-drag")
    assert math.dist(drop, before) > 12
    assert math.dist(floor_position(), drop) < 1
    if check_3d:
        # The inset returns to the editable map without seeking or recalculating.
        def live_frame():
            return page.locator(".t2-map").evaluate("""el => {
                const {clock, spent, position, progress, stage} = el.dataset;
                return [clock, spent, position, progress, stage];
            }""")

        frame = live_frame()
        assert all(frame)
        count = len(recalculations)
        button("3D").click()
        expect(page.locator(".t2-walkview canvas[data-ready=yes]")).to_be_visible(timeout=60000)
        expect(handle).to_be_hidden()
        assert live_frame() == frame
        inset = button("打开二维路线图")
        # The traveler is centered in this north-up map via the inverse translation.
        center_xz = inset.locator("svg > g").first.evaluate("""g => {
            const {e, f} = g.transform.baseVal.getItem(0).matrix;
            return [-e, -f];
        }""")
        assert math.dist(center_xz, drop) < 1
        capture("3d-after-drag")
        inset.click()
        expect(button("2D")).to_have_attribute("aria-pressed", "true")
        expect(handle).to_be_visible()
        assert live_frame() == frame and len(recalculations) == count
        assert math.dist(floor_position(), drop) < 1
        other = drag(12, "drag-after-3d")
        assert math.dist(other, drop) > 1
        drop = other
        expect(plane).to_be_visible()
        assert math.dist(floor_position(), drop) < 1

    # A stationary traveler and a paused clock are independent.
    spent = slider.input_value()
    old_clock = clock.inner_text()
    button("继续时间").click()
    page.clock.fast_forward(12000)
    button("暂停时间").click()
    assert clock.inner_text() != old_clock and slider.input_value() == spent
    assert math.dist(floor_position(), drop) < 1
    button("行程助手").click()
    proposal = page.locator(".chat-proposal")

    def ask_for_coffee():
        field = page.get_by_label("询问行程", exact=True)
        field.fill("加一站咖啡，停留10分钟")
        question, answer = post("ask", lambda: field.press("Enter"))
        assert not question["share_with_model"] and answer["proposals"]
        assert math.dist(question["progress"]["position"], drop) < 1
        expect(proposal).to_contain_text("咖啡")
        expect(button("确认更新")).to_be_enabled()

    previous = len(recalculations)
    original_duration = slider.get_attribute("max")
    ask_for_coffee()
    button("保持原路线").click()
    expect(proposal).to_have_count(0)
    assert slider.get_attribute("max") == original_duration
    ask_for_coffee()
    capture("proposal")
    assert len(recalculations) == previous
    decision, updated = post("recalculate", button("确认更新").click)
    assert decision["proposal"] and not decision.get("drop")
    assert math.dist(decision["progress"]["position"], drop) < 1
    expect(proposal).to_have_count(0)
    if button("关闭助手").is_visible():
        button("关闭助手").click()
    expect(button("停留")).to_be_visible()
    assert slider.input_value() == spent
    assert math.dist(floor_position(), drop) < 1
    result = updated["result"]
    assert float(slider.get_attribute("max")) == indoor + result["schedule"]["elapsed_s"]
    assert float(slider.get_attribute("max")) >= float(original_duration) + 590
    button("继续时间").click()
    page.clock.fast_forward(10000)
    button("暂停时间").click()
    assert float(slider.input_value()) > float(spent)
    assert math.dist(floor_position(), drop) > 1

    # Seek into the actual 10-minute visit, then leave it early.
    at = indoor
    for stage in result["stages"]:
        at += stage["walk_s"]
        if stage["kind"] == "cafe":
            assert stage["service_s"] == 600
            break
        at += stage["service_s"]
    else:
        raise AssertionError("Confirmed trip did not include a coffee stop")
    slider.fill(str(at + 3))
    expect(live.locator(".live-locate")).to_contain_text(stage["name"] + " · 停留中")
    expect(live.locator(".live-break")).to_contain_text("剩余 9:57")
    expect(button("结束停留")).to_be_enabled()
    capture("coffee")
    end, shorter = post("recalculate", button("结束停留").click)
    assert end["finish_stop"]
    assert end["progress"]["spent_s"] == at + 3 - indoor
    assert math.dist(end["progress"]["position"], stage["path_xz"][-1]) < 1
    assert shorter["result"]["schedule"]["elapsed_s"] <= result["schedule"]["elapsed_s"] - 597
    expect(button("结束停留")).to_have_count(0)
    assert float(slider.input_value()) == at + 3
    live.get_by_role("button", name="B268 登机口", exact=True).click()
    expect(live.locator(".live-locate")).to_contain_text("已到达登机口")
    expect(page.locator(".traveler-drag-handle")).to_have_count(0)
    button("结束 Live").click()
    expect(live).to_have_count(0)
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=30000)
    webgl = os.getenv("RBCC_TEST_3D") != "0"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=["--enable-unsafe-swiftshader"] if webgl else ["--disable-webgl"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            with service() as base:
                page = browser.new_page(
                    viewport={"width": width, "height": height},
                    has_touch=width < 600, reduced_motion="reduce",
                )
                try:
                    check(page, base, width, webgl and width > 600)
                    print("Passed offline live replan:", width, flush=True)
                finally:
                    page.close()
        browser.close()
