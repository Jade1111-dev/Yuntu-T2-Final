"""Offline Live checks for dragging, repeated stops and isolation of a new ticket."""

import json
import math
import os
import shutil

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check(page, url, width):
    page.set_default_timeout(30000)
    page.clock.install()
    api = url + "/api/v2/t2/"
    errors, replies = [], []
    stale_once = None
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def offline(route):
        nonlocal stale_once
        req = route.request
        if not req.url.startswith(url + "/"):
            errors.append("Unexpected external request")
            route.abort()
            return
        if stale_once and req.url == api + stale_once:
            # Alter just the in-flight copy. The browser must still have the
            # previous signed route for its one-shot recovery request.
            stale_once = None
            data = req.post_data_json
            sig = data["progress"]["route_sig"]
            data["progress"]["route_sig"] = ("1" if sig[0] == "0" else "0") + sig[1:]
            route.continue_(post_data=json.dumps(data))
            return
        route.continue_()

    page.route("**/*", offline)
    page.on("response", lambda r: replies.append(r) if r.url.startswith(api) else None)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def post(name, action, *, stale=False):
        nonlocal stale_once
        start = len(replies)
        if stale:
            stale_once = name
        with page.expect_response(
            lambda r: r.url == api + name and (not stale or r.status != 409)
        ) as event:
            action()
        reply = event.value
        assert reply.ok, (name, reply.status, reply.text())
        if stale:
            relevant = [r for r in replies[start:] if r.url in (api + name, api + "recover")]
            assert [(r.url.removeprefix(api), r.status) for r in relevant] == [
                (name, 409), ("recover", 200), (name, 200),
            ]
            recovered = relevant[1].json()
            before = relevant[1].request.post_data_json["progress"]
            after = reply.request.post_data_json["progress"]
            assert recovered["spent_s"] == before["spent_s"] == after["spent_s"] > 0
            assert recovered["delay_s"] == before["delay_s"]
            assert math.dist(before["position"], after["position"]) < 1
            assert after["route_sig"] == recovered["result"]["route_sig"]
        return reply.request.post_data_json, reply.json()

    field = page.get_by_label("询问行程", exact=True)

    def ask(text, *, stale=False):
        field.fill(text)
        query, answer = post("ask", lambda: field.press("Enter"), stale=stale)
        assert not query["share_with_model"]
        expect(page.locator(".chat-reply").last).to_have_text(answer["answer"])
        return query, answer

    # Start a manual trip so there is no city-leg offset in the timeline.
    with page.expect_response(url + "/api/auth/guest"):
        page.goto(url)
    button("2D").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    gate = page.get_by_role("combobox", name="登机口", exact=True)
    deadline = page.get_by_label("登机截止", exact=True)
    flight = page.get_by_label("航班号（选填）")
    flight.fill("CZ3101")
    gate.select_option("B267")
    deadline.fill("2027-03-13T17:15")
    button("下一步 · 前往机场").click()
    button("自行填写到达时间").click()
    page.get_by_role("combobox", name="室内起点").select_option("3F")
    arrival = page.get_by_label("到达室内起点")
    arrival.fill("2027-03-13T14:00")
    _, original = post("plan", button("规划至登机口").click)
    button("开始 Live").click()
    live = page.locator(".journey-live")
    slider = live.get_by_label("全程进度")
    clock = live.locator("time")
    button("暂停时间").click()
    slider.fill("285")
    expect(live.locator(".live-locate")).to_contain_text("G10")

    # Drag across the public aisle while the clock is running. The real mouse
    # or touch release alone must replan, with the traveler held at the drop.
    handle = button("移动旅客位置")
    expect(handle).to_be_visible()

    def point():
        return handle.evaluate("""el => {
            const r = el.getBoundingClientRect();
            const x = r.x + r.width / 2, y = r.y + r.height / 2;
            const m = document.querySelector('.t2-floor-map > svg > g').getScreenCTM();
            const p = new DOMPoint(x, y).matrixTransform(m.inverse());
            return [p.x, p.y, x, y, m.a];
        }""")

    button("继续时间").click()
    before = point()
    x, y, scale = before[2:]
    if width < 600:
        touch = page.context.new_cdp_session(page)
        touch.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    else:
        page.mouse.move(x, y)
        page.mouse.down()
    expect(page.locator(".traveler-drag-ghost")).to_be_visible()
    contact = slider.input_value()
    page.clock.fast_forward(2500)
    assert slider.input_value() == contact
    if width < 600:
        touch.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x + 18 * scale, "y": y}]})
        release = lambda: touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    else:
        page.mouse.move(x + 18 * scale, y, steps=5)
        release = page.mouse.up
    drag, changed = post("recalculate", release)
    if width < 600:
        touch.detach()
    assert drag["progress"]["route_sig"] == original["route_sig"] and not drag.get("proposal")
    drop = drag["drop"]
    assert math.dist(drop, before[:2]) > 12
    expect(button("继续赶路")).to_be_enabled()
    expect(button("确认更新")).to_have_count(0)
    assert math.dist(point()[:2], drop) < 1
    spent, old_clock = slider.input_value(), clock.inner_text()
    page.clock.fast_forward(12000)
    assert clock.inner_text() != old_clock and slider.input_value() == spent
    assert math.dist(point()[:2], drop) < 1
    button("暂停时间").click()
    assert sum(r.url == api + "recalculate" for r in replies) == 1

    # Confirm, leave early, then request another visit. Signed history must
    # include the first completed visit, without treating it as still pending.
    for visit in (1, 2):
        button("行程助手").click()
        query, answer = ask("我现在想上厕所")
        cursor = query["progress"]
        assert cursor["route_sig"] == changed["result"]["route_sig"]
        assert cursor["spent_s"] == int(float(slider.input_value()))
        if visit == 1:
            assert cursor["delay_s"] >= 11 and math.dist(cursor["position"], drop) < 1
            _, answer = ask("我现在就要上厕所")
        assert answer["priority"]["kind"] == "wc" and answer["proposals"]
        decision, changed = post("recalculate", button("确认更新").click)
        assert decision["proposal"] and decision["progress"]["spent_s"] == cursor["spent_s"]
        stages = changed["result"]["stages"]
        stops = [s for s in stages if s["kind"] == "wc"]
        assert len(stops) == visit and stops[-1]["stop_id"] == answer["priority"]["id"]
        at = sum(s["walk_s"] + s["service_s"] for s in stages[:stages.index(stops[-1])])
        slider.fill(str(at + stops[-1]["walk_s"] + 5))
        expect(button("结束停留")).to_be_enabled()
        finish, changed = post("recalculate", button("结束停留").click)
        assert finish["finish_stop"]
        expect(button("结束停留")).to_have_count(0)
        assert not any(r.status == 409 for r in replies)

    # Deliberately stale network copies are distinct from normal repeated use.
    # Neither one should require a second question, a second click or a restart.
    if button("停留").is_visible():
        button("停留").click()
    button("继续时间").click()
    old_clock = clock.inner_text()
    button("行程助手").click()
    latest = int(float(slider.input_value()))
    query, answer = ask("我现在想上厕所", stale=True)
    assert query["progress"]["spent_s"] == latest and answer["proposals"]
    page.clock.fast_forward(3000)
    button("关闭助手").click()
    expect(button("暂停时间")).to_be_enabled()
    assert clock.inner_text() != old_clock and float(slider.input_value()) == latest
    button("暂停时间").click()
    button("行程助手").click()
    decision, changed = post("recalculate", button("确认更新").click, stale=True)
    assert decision["progress"]["spent_s"] == latest
    expect(button("确认更新")).to_have_count(0)
    expect(slider).to_have_value(str(latest))
    assert sum(r.status == 409 for r in replies) == 2

    # Change the ticket without reloading the page or clearing chat by hand.
    # No previous message, unsent draft, route token or urgent stop may leak.
    button("行程助手").click()
    expect(page.locator(".chat-turn").first).to_be_visible()
    field.fill("上一趟的草稿")
    button("关闭助手").click()
    button("结束 Live").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    button("行程").click()
    flight.fill("CZ3102")
    gate.select_option("B268")
    deadline.fill("2027-03-14T17:15")
    page.get_by_role("dialog", name="行程设置").get_by_label("到达室内起点").fill("2027-03-14T14:00")
    new_trip, _ = post("plan", button("更新行程").click)
    assert new_trip["gate"] == "B268" and not new_trip.get("stops")
    expect(button("开始 Live")).to_be_enabled()
    button("行程助手").click()
    expect(field).to_have_value("")
    expect(page.locator(".chat-turn")).to_have_count(0)
    expect(button("确认更新")).to_have_count(0)
    fresh, _ = ask("来得及登机吗？")
    assert fresh["flight_number"] == "CZ3102" and fresh["trip"]["gate"] == "B268"
    assert not any(fresh.get(k) for k in ("history", "selected", "candidates", "progress", "live"))
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=["--disable-webgl", "--disable-background-networking"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            with service() as base:
                page = browser.new_page(
                    viewport={"width": width, "height": height},
                    has_touch=width < 600, reduced_motion="reduce",
                )
                try:
                    check(page, base, width)
                    print("Passed Live context:", width, flush=True)
                finally:
                    page.close()
        browser.close()
