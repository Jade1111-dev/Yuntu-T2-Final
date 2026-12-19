"""Run against a built local server. Set RBCC_TEST_URL to its base URL if needed."""

import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def check(page, width):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    base = os.getenv("RBCC_TEST_URL", "http://127.0.0.1:8770").rstrip("/")
    page.set_default_timeout(35000)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def capture(name):
        assert page.evaluate("document.body.scrollWidth <= window.innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"t2-{name}-{width}.png"))

    def plan(action):
        with page.expect_response("**/api/v2/t2/plan") as result:
            action()
        response = result.value
        assert response.ok, response.status
        data = response.json()
        assert data["schedule"]["solver"] == "PAJP"
        expect(page.locator(".t2-strip button[aria-pressed]")).to_have_count(len(data["stages"]))
        return data

    canvas = page.locator(".t2-walkview canvas[data-ready=yes]")
    locator = button("打开二维路线图")
    floor_map = page.locator(".t2-floor-map")

    def eye(level):
        expect(button("3D")).to_have_attribute("aria-pressed", "true")
        expect(button(level)).to_have_attribute("aria-pressed", "true")
        expect(canvas).to_be_visible(timeout=60000)
        expect(canvas).to_have_attribute("aria-label", re.compile("第一人称导航.*" + level))
        expect(locator).to_contain_text(level)

    def cursor():
        return page.locator(".t2-map").evaluate("""el => {
            const {stage, progress, position} = el.dataset;
            return [stage, progress, position];
        }""")

    panel = page.locator(".t2-panel")
    steps = page.locator(".t2-stages")
    guide = page.locator(".t2-guide")
    with page.expect_response("**/api/auth/guest") as guest:
        page.goto(base + "/")
    expect(steps).to_have_count(0)
    expect(page.locator(".t2-timeline")).to_have_count(0)
    expect(button("下一步 · 前往机场")).to_be_disabled()
    page.get_by_role("combobox", name="登机口").select_option("A168")
    # With the entrance check and longer walk, leave a 45-minute window
    # after the delay so the direct route fits but misses the 10-minute buffer.
    page.get_by_label("登机截止").fill("2026-12-18T11:45")
    page.get_by_label("有托运").check()
    capture("ticket")
    button("下一步 · 前往机场").click()
    manual = button("自行填写到达时间")
    if manual.is_visible():
        manual.click()
    page.get_by_label("到达室内起点").fill("2026-12-18T10:00")
    initial = plan(lambda: button("规划至登机口").click())
    assert guest.value.ok
    eye("3F")
    expect(steps).to_contain_text("A168")
    start = cursor()
    assert all(start) and start[2].startswith("3F,")
    capture("terminal")

    ticket = page.locator(".t2-gate")
    ticket.click()
    expect(page.locator(".t2-ticketline")).to_be_hidden()
    ticket.click()
    expect(page.locator(".t2-ticketline")).to_be_visible()
    button("收起行程").click()
    expect(panel).to_be_hidden()
    expect(guide).to_be_visible()
    button("展开行程").click()
    expect(panel).to_be_visible()

    # Looking around changes only the camera. Test both ways of facing ahead.
    canvas.press("ArrowLeft")
    button("回正视角").click()
    expect(button("回正视角")).to_be_hidden()
    canvas.press("ArrowUp")
    expect(button("回正视角")).to_be_visible()
    canvas.press("r")
    expect(button("回正视角")).to_be_hidden()
    assert cursor() == start
    locator.click()
    expect(button("2D")).to_have_attribute("aria-pressed", "true")
    expect(floor_map.locator(".fm-traveler")).to_be_visible()
    expect(floor_map.get_by_role("button", name="免税集中区")).to_be_visible()
    assert cursor() == start
    button("3D").click()
    eye("3F")
    assert cursor() == start

    # Seek to the gate in first person, then select its label on the same floor plan.
    page.locator(".t2-strip button").last.click()
    eye("4F")
    gate = initial["stages"][-1]["name"]
    at_gate = cursor()
    locator.click()
    floor_map.get_by_role("button", name=gate, exact=True).click()
    assert cursor() == at_gate
    expect(guide).to_contain_text(gate)
    expect(steps.locator('[aria-current="step"]')).to_contain_text(gate)
    next_stage = initial["stages"][1]["name"]
    steps.get_by_role("button", name=next_stage).click()
    expect(guide).to_contain_text(next_stage)
    button("3D").click()
    eye("3F")

    # A real context loss automatically preserves the selected stage in 2D.
    previous = cursor()
    canvas.evaluate(
        "c => c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()"
    )
    expect(button("2D")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".t2-floor-map > svg")).to_be_visible()
    expect(guide).to_contain_text(next_stage)
    expect(canvas).to_be_hidden()
    assert cursor() == previous
    for name in ("放大", "缩小", "全层视图"):
        button(name).click()
    capture("flat")
    page.locator(".t2-strip button").first.click()
    button("3D").click()
    eye("3F")
    locator.click()
    # Selecting the T2 entrance zooms to the public side. The shop zone is
    # beyond security and may now be off-screen, so restore the floor overview.
    button("全层视图").click()
    floor_map.get_by_role("button", name="免税集中区").click()
    expect(button("3F")).to_have_attribute("aria-pressed", "true")

    added = plan(lambda: button("加入免税香化").click())
    assert added["schedule"]["visits"][0]["duration_s"] == 600
    dwell = page.get_by_label("免税香化停留时间")
    adjusted = plan(lambda: dwell.select_option("5"))
    assert adjusted["schedule"]["visits"][0]["duration_s"] == 300
    assert adjusted["schedule"]["elapsed_s"] == added["schedule"]["elapsed_s"] - 300
    expect(page.locator(".t2-dwell")).to_contain_text("到店")
    button("定位区域").click()
    capture("shops")
    button("航站楼").click()
    expect(steps).to_contain_text("停留 5 分钟")

    # A non-mutating delay preview should not drop the active trip's visit
    # until accepted. Restoring the original arrival should recover that visit.
    button("行程助手").click()
    assistant = page.locator(".t2-advisor")
    assistant.get_by_text("+60 分", exact=True).click()
    expect(assistant).to_contain_text("将跳过 免税香化")
    expect(steps).to_contain_text("停留 5 分钟")
    late = plan(lambda: button("将到达时间延后 60 分钟").click())
    assert late["schedule"]["status"] == "tight" and not late["schedule"]["visits"]
    restored = plan(lambda: page.get_by_text("恢复原时间", exact=False).click())
    assert restored["schedule"]["visits"] == adjusted["schedule"]["visits"]

    # A domestic itinerary drops international shops and honors step-free routing.
    button("行程设置").click()
    dialog = page.get_by_role("dialog", name="行程设置")
    dialog.get_by_role("combobox", name="登机口").select_option("B251")
    dialog.get_by_role("combobox", name="室内起点").select_option("B1")
    dialog.get_by_role("checkbox", name="无台阶").check()
    domestic = plan(lambda: button("更新行程").click())
    assert domestic["step_free"] and not domestic["schedule"]["visits"]
    assert any(s["kind"] == "lift" for s in domestic["stages"])
    assert all(s["kind"] != "escalator" for s in domestic["stages"])
    expect(ticket).to_contain_text("B251")
    expect(button("B1")).to_have_attribute("aria-pressed", "true")
    button("3D").click()
    expect(page.locator(".scene-host[data-eye=true] canvas")).to_be_visible(timeout=60000)
    expect(locator).to_contain_text("B1")
    page.locator(".t2-strip button").last.click()
    eye("2F")
    expect(guide).to_contain_text("B251")
    expect(canvas).to_have_count(1)
    locator.click()
    expect(floor_map.get_by_role("button", name=domestic["stages"][-1]["name"], exact=True)).to_be_visible()
    capture("domestic")
    button("免税店").click()
    expect(button("加入免税香化")).to_be_disabled()
    expect(page.locator(".t2-stores")).to_contain_text("国内出发无法进入国际免税区")
    assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or None,
            args=["--enable-unsafe-swiftshader"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(viewport={"width": width, "height": height})
            try:
                check(page, width)
                print("Passed T2:", width, flush=True)
            finally:
                page.close()
        browser.close()
