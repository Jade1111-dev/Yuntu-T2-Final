"""Offline Live regression: a nearby restroom takes priority over check-in and a meal."""

import math
import os
import shutil
from pathlib import Path

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check(page, url, width, check_3d):
    page.set_default_timeout(60000)
    errors, updates = [], []
    api = url + "/api/v2/t2/"
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def offline(route):
        if not route.request.url.startswith(url + "/"):
            errors.append(route.request.url)
            route.abort()
            return
        if route.request.url == api + "recalculate":
            updates.append(route.request)
        route.continue_()

    page.route("**/*", offline)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def capture(name):
        assert page.evaluate("document.body.scrollWidth <= innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"urgent-{width}-{name}.png"))

    def post(endpoint, action):
        with page.expect_response(api + endpoint) as event:
            action()
        reply = event.value
        assert reply.ok, reply.text()
        return reply.request.post_data_json, reply.json()

    with page.expect_response(url + "/api/auth/guest"):
        page.goto(url)
    button("2D").click()
    # On a floor with a known reference point, an unplanned journey can show
    # the exact facility without inventing a route or offering to confirm it.
    button("2F").click()
    button("行程助手").click()
    query, lookup = post("ask", button("找洗手间").click)
    assert "trip" not in query and "proposals" not in lookup
    assert lookup["priority"]["floor"] == "2F"
    expect(button("确认更新")).to_have_count(0)
    button("在地图上查看").click()
    preview = page.get_by_label("设施详情", exact=True)
    expect(preview).to_have_attribute("data-poi-id", lookup["priority"]["id"])
    button("关闭设施详情").click()
    button("3F").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    page.get_by_role("combobox", name="登机口", exact=True).select_option("B267")
    page.get_by_label("登机截止", exact=True).fill("2027-03-13T17:15")
    button("下一步 · 前往机场").click()
    button("自行填写到达时间").click()
    page.get_by_role("combobox", name="室内起点").select_option("3F")
    page.get_by_label("到达室内起点").fill("2027-03-13T14:00")
    trip, original = post("plan", button("规划至登机口").click)
    assert not trip["bag"] and trip["island"] == "G"
    assert "42 号门" in original["stages"][0]["name"]
    button("开始 Live").click()
    button("暂停时间").click()
    slider = page.get_by_label("全程进度", exact=True)
    slider.fill("285")
    status = "3F · 前往 G10 人工值机 · 步行中"
    expect(page.locator(".live-locate")).to_contain_text(status)
    original_duration = slider.get_attribute("max")
    # Read the rendered red dot in the map's own coordinate system.
    handle = button("移动旅客位置")
    expect(handle).to_be_visible()
    dot = handle.evaluate("""el => {
        const r = el.getBoundingClientRect();
        const g = document.querySelector('.t2-floor-map > svg > g');
        const p = new DOMPoint(r.x + r.width/2, r.y + r.height/2)
          .matrixTransform(g.getScreenCTM().inverse());
        return [p.x, p.y];
    }""")
    if check_3d:
        button("3D").click()
        expect(page.locator(".t2-walkview canvas[data-ready=yes]")).to_be_visible(timeout=90000)
        expect(handle).to_be_hidden()
        expect(page.locator(".live-locate")).to_contain_text(status)
        expect(slider).to_have_value("285")
        capture("traveler-3d")
        button("打开二维路线图").click()
        expect(handle).to_be_visible()
        expect(slider).to_have_value("285")

    button("行程助手").click()
    expect(page.locator(".chat-status")).to_contain_text(status)
    card = page.locator(".chat-proposal")
    first = card.locator(".priority-place")

    def ask(text):
        field = page.get_by_label("询问行程", exact=True)
        field.fill(text)
        query, reply = post("ask", lambda: field.press("Enter"))
        expect(page.locator(".chat-reply").last).to_have_text(reply["answer"])
        assert not query["share_with_model"]
        assert query["live"]["stage"] == status
        assert query["progress"]["spent_s"] == 285
        position = query["position"]
        assert position["floor"] == "3F"
        assert query["progress"]["position"] == [position["x"], position["z"]]
        assert math.dist(dot, query["progress"]["position"]) < 1
        assert slider.get_attribute("max") == original_duration and not updates
        assert reply.get("proposals"), reply["answer"]
        return next(p for p in reply["proposals"] if p["candidate_id"] == reply["selected"])

    def restroom(text):
        proposed = ask(text)
        place = proposed["priority"]
        assert place["kind"] == "wc" and place["floor"] == "3F"
        assert proposed["stages"][0].endswith(place["name"])
        assert place["walk_s"] > 0 and place["distance_m"] > 0
        expect(first).to_have_attribute("data-poi-id", place["id"])
        expect(first).to_contain_text(place["name"])
        expect(first).to_contain_text(f"步行约 {place['distance_m']} 米")
        expect(first).to_contain_text(f"停留 {place['minutes']} 分钟")
        return place

    ask("我现在想在机场吃个饭，安检后")
    near = restroom("我肚子疼，现在想上厕所")
    assert near["minutes"] == 5
    extended = restroom("5分钟拉不完")
    assert extended["minutes"] > near["minutes"]
    final = restroom("我现在就要上厕所")
    assert final == extended
    capture("proposal")
    first.get_by_role("button", name="在地图上查看").click()
    expect(preview).to_have_attribute("data-poi-id", final["id"])
    expect(preview).to_contain_text(final["name"])
    expect(button("3F")).to_have_attribute("aria-pressed", "true")
    expect(button("2D")).to_have_attribute("aria-pressed", "true")
    pin = page.locator(".t2-floor-map .fm-caption.fm-active").and_(
        button(final["name"])
    )
    expect(pin).to_be_visible()
    expect(handle).to_be_visible()
    capture("point")
    button("返回行程助手").click()
    expect(first).to_have_attribute("data-poi-id", final["id"])
    assert not updates
    decision, changed = post("recalculate", button("确认更新").click)
    assert decision["proposal"] and decision["progress"]["spent_s"] == 285
    assert math.dist(dot, decision["progress"]["position"]) < 1
    assert len(updates) == 1
    expect(card).to_have_count(0)
    expect(slider).to_have_value("285")
    stages = changed["result"]["stages"]
    kinds = [s["kind"] for s in stages]
    assert kinds.index("wc") < kinds.index("checkin") < kinds.index("security") < kinds.index("food")
    toilet = stages[kinds.index("wc")]
    assert toilet["stop_id"] == final["id"] and toilet["service_s"] == final["minutes"] * 60
    expect(page.locator(".live-locate")).to_contain_text(toilet["name"])
    capture("confirmed")

    # The next request must preserve every signed stop field, including the
    # after-security meal, urgent flag and occurrence number.
    button("行程助手").click()
    field = page.get_by_label("询问行程", exact=True)
    field.fill("我受伤了，需要急救")
    query, reply = post("ask", lambda: field.press("Enter"))
    assert query["trip"]["stops"] == changed["trip"]["stops"]
    assert reply["priority"]["kind"] == "pharmacy" and "120" in reply["answer"]
    expect(first).to_contain_text("工作人员")
    expect(first).to_contain_text("120")
    capture("aid")
    _, adjusted = post("ask", button("停留10分钟").click)
    assert adjusted["priority"]["kind"] == "pharmacy" and adjusted["priority"]["minutes"] == 10
    expect(first).to_contain_text("停留 10 分钟")
    # Jumping while a proposal is open invalidates it. Never let an old
    # suggestion reappear as a confirmation next to the new location.
    at_desk = sum(s["walk_s"] + s["service_s"] for s in stages[:kinds.index("checkin")])
    at_desk += stages[kinds.index("checkin")]["walk_s"]
    slider.fill(str(at_desk + 1))
    expect(page.locator(".chat-status")).to_contain_text("3F · G10 人工值机 · 办理中")
    expect(card).to_have_count(0)
    expect(button("确认更新")).to_have_count(0)
    assert len(updates) == 1
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=15000)
    webgl = os.getenv("RBCC_TEST_3D") == "1"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=["--enable-unsafe-swiftshader"] if webgl else ["--disable-webgl"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            with service() as base:
                page = browser.new_page(
                    viewport={"width": width, "height": height}, reduced_motion="reduce"
                )
                try:
                    check(page, base, width, webgl)
                    print("Passed urgent Live assistance:", width, flush=True)
                finally:
                    page.close()
        browser.close()
