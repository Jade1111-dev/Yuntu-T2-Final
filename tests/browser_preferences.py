"""Offline browser checks for private preferences and free-text trip requests."""

import os
import re
import shutil
from pathlib import Path

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check_route(result, speed):
    stages = result["stages"]
    assert stages[-1]["kind"] == "gate"
    walks = [s for s in stages if s["distance_m"] > 0]
    assert walks
    for stage in walks:
        # Each leg rounds up to a second. Allow for rounded map distances.
        delta = stage["walk_s"] - stage["distance_m"] / speed
        assert -0.02 <= delta <= 1.02, (stage["name"], stage["walk_s"], stage["distance_m"], speed)


def check(page, url, width):
    page.set_default_timeout(30000)
    errors, writes, requests = [], [], []
    profile = url + "/api/account/travel-profile"
    intent = url + "/api/v2/t2/intent"
    plan = url + "/api/v2/t2/plan"
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def offline(route):
        req = route.request
        if not req.url.startswith(url + "/"):
            errors.append("Unexpected external request")
            route.abort()
            return
        if req.method == "POST" and req.url == profile:
            writes.append(req)
        if req.method == "POST" and req.url == intent:
            requests.append(req.post_data_json)
        route.continue_()

    page.route("**/*", offline)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    message = page.get_by_role("textbox", name="告诉行程助手你的需求", exact=True)
    needs = page.get_by_role("region", name="行程需求", exact=True)
    gate_field = page.get_by_role("combobox", name="登机口", exact=True)
    next_step = "下一步 · 前往机场"
    coffee = "我想喝咖啡，停留10分钟"
    shopping = "我想去免税店逛15分钟"
    both = "我想先喝杯咖啡，停留10分钟，再去免税店逛15分钟"

    def capture(name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            path = Path(folder)
            path.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=path / f"preferences-{width}-{name}.png", animations="disabled")

    def home():
        page.goto(url)
        button("2D").click()
        if button("展开行程").is_visible():
            button("展开行程").click()
        expect(button("设置出行偏好")).to_be_visible()
        expect(button("试跑全程")).to_be_enabled()
        expect(message).to_be_visible()
        expect(message).to_have_value("")

    def submit(endpoint, name):
        with page.expect_response(endpoint) as event:
            button(name).click()
        reply = event.value
        assert reply.request.method == "POST" and reply.ok, reply.text()
        return reply

    def check_request(count, text, gate="", stops=(), shops=()):
        assert len(requests) == count + 1, "A single request must only be parsed once"
        data = requests[-1]
        # Never forward an age, mobility setting, flight number or time to this endpoint.
        assert set(data) == {"message", "gate", "ai", "stops", "shops"}
        assert data["message"] == text and data["gate"] == gate and data["ai"] is False
        assert [(s["kind"], s["minutes"]) for s in data["stops"]] == list(stops)
        assert [s["minutes"] for s in data["shops"]] == list(shops)

    def send(text, *, trigger="发送需求", **context):
        count = len(requests)
        message.fill(text)
        reply = submit(intent, trigger)
        check_request(count, text, **context)
        data = reply.json()
        assert data["source"] == "local"
        return data

    def itinerary(name, gate, speed, pending=None):
        count = len(requests)
        if pending:
            message.fill(pending)
        reply = submit(plan, name)
        if pending:
            check_request(count, pending)
        else:
            assert len(requests) == count, "An empty message must not trigger another intent"
        trip = reply.request.post_data_json
        assert trip["gate"] == gate and trip["origin"] == "3F"
        for key in ("age", "age_group", "wheelchair", "walk_mps", "support", "travel_profile", "message"):
            assert f'"{key}"' not in reply.request.post_data, f"Private field in plan: {key}"
        result = reply.json()
        check_route(result, speed)
        expect(button("开始 Live")).to_be_enabled()
        return trip, result

    def manual_plan(gate):
        button("自行填写到达时间").click()
        page.get_by_role("combobox", name="室内起点").select_option("3F")
        page.get_by_label("到达室内起点").fill("2027-03-13T14:00")
        trip, route = itinerary("规划至登机口", gate, 0.8)
        assisted(route)
        return trip, route

    def assisted(result):
        assert result["step_free"]
        assert not any(s["kind"] in ("stairs", "escalator") for s in result["stages"])
        assert all(s["kind"] == "lift" for s in result["stages"] if s["next_floor"])

    # No profile is required. An untouched ticket keeps the familiar direct demo.
    home()
    for old in ("喝咖啡", "用餐", "逛免税店"):
        expect(button(old)).to_have_count(0)
    expect(button("发送需求")).to_be_disabled()
    capture("home")
    button("设置出行偏好").click()
    dialog = page.get_by_role("dialog", name="出行偏好", exact=True)
    expect(dialog).to_be_visible()
    capture("profile")
    expect(button("保存偏好")).to_be_disabled()
    button("跳过").click()
    expect(dialog).not_to_be_visible()
    original, direct = itinerary("试跑全程", "B268", 68 / 60)
    assert not requests and not writes and not original.get("stops") and not original.get("shops")
    assert not direct["step_free"]

    home()
    button("设置出行偏好").click()
    expect(dialog).to_be_visible()
    dialog.get_by_role("spinbutton", name="年龄（岁）").fill("73")
    expect(dialog.get_by_role("spinbutton")).to_have_count(1)
    expect(dialog).to_contain_text("自动估算")
    button("需要轮椅").click()
    capture("dialog")
    saved = submit(profile, "保存偏好")
    assert saved.request.post_data_json == {"age": 73, "walk_mps": None, "wheelchair": True}
    assert saved.json() == {"configured": True}
    assert len(writes) == 1
    expect(dialog).not_to_be_visible()
    ticket = page.locator(".t2-new")
    expect(ticket).to_be_visible()
    expect(ticket).not_to_contain_text("轮椅")
    expect(ticket).not_to_contain_text(re.compile(r"(?<!\d)73(?!\d)"))

    # A second message updates the coffee instead of adding a duplicate,
    # preserves duty-free shopping and does not include the private ticket.
    first = send(both)
    assert first["stops"][0]["kind"] == "cafe" and first["shops"]
    expect(needs).to_contain_text("咖啡")
    expect(needs).to_contain_text("免税")
    expect(message).to_have_value("")
    page.get_by_label("航班号（选填）").fill("CZ3101")
    gate_field.select_option("A145")
    page.get_by_label("登机截止", exact=True).fill("2027-03-13T17:30")
    updated = send("咖啡改成15分钟，再去用餐20分钟", gate="A145", stops=[("cafe", 10)], shops=[15])
    assert updated["shops"] == first["shops"]
    expect(needs).to_contain_text("咖啡")
    expect(needs).to_contain_text("餐")
    expect(message).to_have_value("")
    capture("ticket")
    button(next_step).click()
    international, route = manual_plan("A145")
    assert len(requests) == 2
    assert international["shops"] == first["shops"]
    assert sorted((s["kind"], s["minutes"]) for s in international["stops"]) == [
        ("cafe", 15), ("food", 20),
    ]
    stages = route["stages"]
    assert any(s["kind"] == "cafe" and s["service_s"] == 900 for s in stages)
    assert any(s["kind"] == "food" and s["floor"] == "4F" for s in stages)
    assert [s["next_floor"] for s in stages if s["next_floor"]] == ["4F", "3F"]
    assert {"shop", "security"} <= {s["kind"] for s in stages}
    assert any(v["node"] == "duty" for v in route["schedule"]["visits"])
    capture("international")

    # Selecting a domestic gate drops shopping immediately. Next also consumes
    # a pending edit before switching to the airport access screen.
    home()
    send(both)
    expect(needs).to_contain_text("免税")
    gate_field.select_option("B268")
    page.get_by_label("登机截止", exact=True).fill("2027-03-13T17:30")
    send("咖啡改成5分钟", trigger=next_step, gate="B268", stops=[("cafe", 10)])
    domestic, route = manual_plan("B268")
    assert not domestic["shops"] and not any(s["kind"] == "shop" for s in route["stages"])
    assert any(s["kind"] == "cafe" and s["service_s"] == 300 for s in route["stages"])

    # Clear the entire draft, then try the sample with an unsent coffee request.
    home()
    send(shopping)
    button("清空需求").click()
    expect(message).to_have_value("")
    domestic, route = itinerary("试跑全程", "B268", 0.8, coffee)
    assisted(route)
    assert not domestic["shops"] and not any(s["kind"] == "shop" for s in route["stages"])
    assert any(s["kind"] == "cafe" for s in route["stages"])
    assert any(s["kind"] == "lift" and s["next_floor"] == "2F" for s in route["stages"])
    visits = page.get_by_label("计划停留", exact=True)
    expect(visits).to_contain_text("10 分钟")
    expect(visits).to_contain_text(next(s["name"] for s in route["stages"] if s["kind"] == "cafe"))
    capture("domestic")

    # Choosing duty-free shopping without a ticket selects an international demo.
    home()
    sample, route = itinerary("试跑全程", "A145", 0.8, shopping)
    assert sample["shops"] and any(s["kind"] == "shop" for s in route["stages"])

    # The earlier departure in the international sample leaves room for
    # all three default visits, including accessible dining on another floor.
    home()
    text = "我想先喝咖啡10分钟，然后用餐20分钟，最后逛免税店15分钟"
    _, combined = itinerary("试跑全程", "A145", 0.8, text)
    assisted(combined)
    assert combined["schedule"]["status"] == "ok"
    assert len(combined["schedule"]["visits"]) == 3
    expect(visits).to_contain_text("45 分钟")
    capture("combined")

    # Changing assistance retains the age and uses the automatic estimate.
    home()
    button("设置出行偏好").click()
    expect(dialog.get_by_role("spinbutton", name="年龄（岁）")).to_have_value("")
    expect(button("需要轮椅")).to_have_attribute("aria-pressed", "false")
    button("不需要").click()
    estimate = submit(profile, "保存偏好").request.post_data_json
    assert estimate == {"walk_mps": None, "wheelchair": False} and len(writes) == 2
    expect(dialog).not_to_be_visible()
    _, route = itinerary("试跑全程", "B268", 54 / 60, coffee)
    assert not route["step_free"]
    assert any(s["kind"] == "cafe" for s in route["stages"])
    # The same private settings are reachable after planning. Clearing from
    # the account dialog recalculates the trip without discarding the cafe.
    button("个人需求").click()
    account = page.get_by_role("dialog", name="个人需求", exact=True)
    account.get_by_role("button", name="设置出行偏好").click()
    button("清除偏好").click()
    with page.expect_response(plan) as event:
        reply = submit(profile, "确认清除")
    assert reply.json() == {"configured": False}
    cleared = event.value.json()
    check_route(cleared, 68 / 60)
    assert not cleared["step_free"] and any(s["kind"] == "cafe" for s in cleared["stages"])
    expect(account).to_be_visible()
    button("关闭旅客设置").click()

    # Overlong optional stops can be dropped without editing the flight.
    home()
    _, late = itinerary("试跑全程", "B268", 68 / 60, "我想用餐，停留120分钟")
    assert late["schedule"]["status"] == "late"
    capture("late")
    trip, short = itinerary("取消餐饮和免税停留", "B268", 68 / 60)
    assert not trip.get("stops") and short["schedule"]["status"] == "ok"
    expect(visits).to_have_count(0)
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
                page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
                try:
                    check(page, base, width)
                    print("Passed private travel preferences:", width, flush=True)
                finally:
                    page.close()
        browser.close()
