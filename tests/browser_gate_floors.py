"""Check the offline T2 directory, ticket, indoor route and Live destination on both viewports."""

import os
import shutil
from pathlib import Path

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check(page, url, width):
    page.set_default_timeout(60000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def offline(route):
        if route.request.url.startswith(url + "/"):
            route.continue_()
        else:
            errors.append(route.request.url)
            route.abort()

    page.route("**/*", offline)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def expand():
        if button("展开行程").is_visible():
            button("展开行程").click()

    def capture(stage):
        assert page.evaluate("document.body.scrollWidth <= innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"gate-{width}-{stage}.png"))

    with page.expect_response(url + "/api/auth/guest"):
        page.goto(url)
    button("2D").click()
    if width > 600 and os.getenv("RBCC_CAPTURE"):
        for level in ["2F", "4F", "3F"]:
            button(level).click()
            expect(button(level)).to_have_attribute("aria-pressed", "true")
            page.locator(".t2-map").screenshot(
                path=str(Path(os.environ["RBCC_CAPTURE"]) / f"map-{level}.png"),
                animations="disabled",
            )
    expand()
    select = page.get_by_role("combobox", name="登机口", exact=True)
    refs = select.locator("optgroup option").evaluate_all("rows => rows.map(o => o.value)")
    codes = [
        part if part[0].isalpha() else ref[0] + part for ref in refs for part in ref.split(",")
    ]
    assert len(codes) == len(set(codes)) == 110

    for code, floor, ref in [
        ("A145", "3F", "A145"),
        ("B156", "3F", "B156"),
        ("B155", "4F", "B155"),
        ("B50", "1F", "B50"),
        ("A60", "1F", "A60"),
        ("B270", "2F", "B269,270"),
        ("B256", "2F", "B255,B256"),
    ]:
        button("查找机场设施").click()
        dialog = page.get_by_role("dialog", name="查找机场设施")
        dialog.get_by_label("搜索设施或编号").fill("登机口 " + code.lower())
        row = dialog.locator(".poi-list button")
        expect(row).to_have_count(1)
        expect(row).to_contain_text(ref)
        expect(row.locator("strong")).to_have_text(floor)
        if floor == "1F":
            expect(row).to_contain_text("摆渡")
        row.click()
        preview = page.get_by_label("设施详情", exact=True)
        expect(preview).to_contain_text(ref)
        expect(preview).to_contain_text(floor)
        expect(button(floor)).to_have_attribute("aria-pressed", "true")
        button("关闭设施详情").click()

    expand()
    for gate, floor in [
        ("A145", "3F"),
        ("B156", "3F"),
        ("B155", "4F"),
        ("B52", "1F"),
        ("A50", "1F"),
        ("B251", "2F"),
    ]:
        if gate != "A145":
            button("行程设置").click()
        select.select_option(gate)
        expect(select.locator("option:checked")).to_contain_text(floor)
        if gate == "A145":
            page.get_by_label("登机截止", exact=True).fill("2027-03-13T17:30")
            button("下一步 · 前往机场").click()
            expect(page.locator(".t2-access-pass")).to_contain_text("A145 · 3F")
            page.get_by_label("出发地点", exact=True).select_option(label="中山大学")
            action = "规划到机场路线"
        elif gate == "B156":
            # Changing from international to domestic resets the outdoor arrival.
            button("更新行程").click()
            button("自行填写到达时间").click()
            page.get_by_role("combobox", name="室内起点").select_option("3F")
            page.get_by_label("到达室内起点").fill("2027-03-13T14:40")
            action = "规划至登机口"
        else:
            action = "更新行程"
        with page.expect_response(url + "/api/v2/t2/plan") as event:
            button(action).click()
        response = event.value
        assert response.ok, response.text()
        assert response.request.post_data_json["gate"] == gate
        stages = response.json()["stages"]
        assert stages[-1]["kind"] == "gate" and stages[-1]["floor"] == floor
        assert next(s for s in stages if s["kind"] == "checkin")["floor"] == "3F"
        assert next(s for s in stages if s["kind"] == "security")["floor"] == "3F"
        changes = [s["next_floor"] for s in stages if s["next_floor"]]
        assert (not changes) if floor == "3F" else changes[-1] == floor
        if gate == "A145":
            expect(page.locator(".journey-title")).to_contain_text("3F")
            button("查看航站楼路线").click()
        expect(page.locator(".t2-gate .gate-level")).to_have_text(floor)
        page.locator(".t2-strip button").last.click()
        expect(page.locator(".t2-guide")).to_contain_text(floor)
        expect(button(floor)).to_have_attribute("aria-pressed", "true")
        button("开始 Live").click()
        live = page.locator(".journey-live")
        destination = live.get_by_role("button", name=gate + " 登机口", exact=True)
        expect(destination).to_contain_text(floor)
        requested = gate
        if gate == "B251":
            # Seek just beyond the 2F landing, then change floor via the assistant.
            button("暂停时间").click()
            slider = live.get_by_label("全程进度")
            elapsed = 0
            for stage in stages:
                elapsed += stage["walk_s"] + stage["service_s"]
                if stage["next_floor"] == "2F":
                    break
            slider.fill(str(elapsed + 30))
            expect(button("2F")).to_have_attribute("aria-pressed", "true")
            button("行程助手").click()
            field = page.get_by_label("询问行程", exact=True)
            field.fill("登机口改到 B155")
            field.press("Enter")
            expect(page.locator(".chat-proposal")).to_contain_text("B155 · 4F")
            expect(destination).to_contain_text("2F")
            with page.expect_response(url + "/api/v2/t2/recalculate") as update:
                button("确认更新").click()
            assert update.value.ok, update.value.text()
            revised = update.value.json()["result"]["stages"]
            assert [s["next_floor"] for s in revised if s["next_floor"]] == ["2F", "3F", "4F"]
            assert sum(s["kind"] == "security" for s in revised) == 1
            expect(page.locator(".chat-proposal")).to_have_count(0)
            if button("关闭助手").is_visible():
                button("关闭助手").click()
            expect(slider).to_have_value(str(elapsed + 30))
            expect(button("2F")).to_have_attribute("aria-pressed", "true")
            gate, floor = "B155", "4F"
            destination = live.get_by_role("button", name=gate + " 登机口", exact=True)
            expect(destination).to_contain_text(floor)
            capture("B251-to-B155")
        destination.click()
        expect(live.locator(".live-locate")).to_contain_text(floor + " · 已到达登机口")
        expect(button(floor)).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".fm-traveler")).to_be_visible()
        capture(gate if gate == requested else "arrived-from-" + requested)
        button("结束 Live").click()
        if gate == "A145":
            button("查看航站楼路线").click()

    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=30000)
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
                    print("Passed offline gate floors:", width, flush=True)
                finally:
                    page.close()
        browser.close()
