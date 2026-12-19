"""Run on a local built T2 server. No external APIs or live positions are used."""

import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check(page, width):
    base = os.getenv("RBCC_TEST_URL", "http://127.0.0.1:8770").rstrip("/")
    page.set_default_timeout(60000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))

    def button(text):
        return page.get_by_role("button", name=text, exact=True)

    def capture(stage):
        assert page.evaluate("document.body.scrollWidth <= window.innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"map-{width}-{stage}.png"))

    def search(query):
        button("查找机场设施").click()
        dialog = page.get_by_role("dialog", name="查找机场设施")
        dialog.get_by_label("搜索设施或编号").fill(query)
        dialog.locator(".poi-list button").first.click()
        expect(page.get_by_label("设施详情", exact=True)).to_be_visible()
        expect(button("2D")).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".t2-floor-map .fm-caption.fm-active").first).to_be_visible()

    def route(trigger):
        with page.expect_response("**/api/v2/t2/plan") as reply:
            trigger.click()
        assert reply.value.ok, reply.value.text()
        return reply.value.json()["stages"]

    page.goto(base)
    expect(button("3D")).to_have_attribute("aria-pressed", "true")
    expect(button("3F")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".t2-walkview canvas[data-ready=yes]")).to_be_visible(timeout=60000)
    capture("home")
    search("轮椅")
    expect(page.get_by_label("设施详情", exact=True)).to_contain_text("轮椅")
    capture("service")
    button("关闭设施详情").click()
    search("B270")
    expect(button("2F")).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_label("设施详情", exact=True)).to_contain_text("B269,270")
    button("关闭设施详情").click()
    button("B2").click()
    expect(button("B2")).to_have_attribute("aria-pressed", "true")
    button("3D").click()
    expect(button("B2")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".scene-host[data-eye=true] canvas")).to_be_visible(timeout=60000)
    capture("parking")
    button("打开二维路线图").click()
    expect(button("B2")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".t2-floor-map > svg")).to_be_visible()
    if button("展开行程").is_visible():
        button("展开行程").click()
    page.get_by_role("combobox", name="登机口").select_option("B251")
    page.get_by_label("登机截止").fill("2027-03-13T17:30")
    page.locator(".trip-preferences summary").click()
    page.get_by_role("combobox", name="值机岛").select_option("D")
    page.get_by_label("换层偏好").select_option("stairs")
    button("下一步 · 前往机场").click()
    if button("自行填写到达时间").is_visible():
        button("自行填写到达时间").click()
    page.get_by_role("combobox", name="室内起点").select_option("B2")
    page.get_by_label("到达室内起点").fill("2027-03-13T14:40")
    stages = route(button("规划至登机口"))
    assert stages[0]["kind"] == "screen" and stages[0]["floor"] == "B2"
    assert any(s["kind"] == "checkin" and s["name"].startswith("D") for s in stages)
    assert {s["kind"] for s in stages if s["next_floor"]} == {"stairs"}
    expect(page.locator(".t2-stages")).to_contain_text("入楼初检")
    capture("planned")
    search("H08")
    expect(page.get_by_label("设施详情", exact=True)).to_contain_text("H08")
    expect(button("3F")).to_have_attribute("aria-pressed", "true")
    capture("counter")
    changed = route(button("改走 H 岛，重新规划"))
    assert any(s["kind"] == "checkin" and s["name"].startswith("H") for s in changed)
    expect(page.locator(".t2-stages")).to_contain_text("H10")
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=30000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or None,
            args=["--enable-unsafe-swiftshader"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
            try:
                check(page, width)
                print("Passed facility search and parking route:", width, flush=True)
            finally:
                page.close()
        browser.close()
