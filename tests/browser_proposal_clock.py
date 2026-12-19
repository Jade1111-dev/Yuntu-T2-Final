"""Exercise the Live gate-change preview before and after a delay, offline."""

import os
import re
import shutil

from browser_equipment import service
from playwright.sync_api import expect, sync_playwright


def check(page, url):
    errors, updates = [], []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("request", lambda req: updates.append(req) if req.url.endswith("/recalculate") else None)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(url + "/") else r.abort())
    page.clock.install()
    page.set_default_timeout(15000)
    live = page.locator(".journey-live")
    card = page.locator(".chat-proposal")
    field = page.get_by_label("询问行程", exact=True)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def tick(seconds):
        button("继续时间").click()
        page.clock.fast_forward(seconds * 1000)
        button("暂停时间").click()

    def post(action, trigger):
        with page.expect_response(url + "/api/v2/t2/" + action) as event:
            trigger()
        reply = event.value
        assert reply.ok, reply.text()
        assert not reply.request.post_data_json.get("share_with_model")
        return reply.json()

    with page.expect_response(url + "/api/auth/guest"):
        page.goto(url)
    button("2D").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    trip = post("plan", button("试跑全程").click)
    button("开始 Live").click()
    button("暂停时间").click()
    live.get_by_role("button", name=re.compile("进入 T2")).click()
    slider = live.get_by_label("全程进度")
    elapsed = int(float(slider.input_value()))
    for stage in trip["stages"]:
        elapsed += stage["walk_s"] + stage["service_s"]
        if stage["next_floor"] == "2F":
            break
    slider.fill(str(elapsed + 30))
    button("停留").click()
    button("行程助手").click()
    field.fill("登机口改到 B155")
    post("ask", lambda: field.press("Enter"))
    expect(card).to_contain_text("13:25")
    tick(770)
    expect(card).to_contain_text("13:34")
    expect(card).to_contain_text("13:38")
    expect(card).to_contain_text("余 66 分")
    expect(button("确认更新")).to_be_enabled()
    assert float(slider.input_value()) == elapsed + 30

    # Crossing a risk threshold must require a new server quote. A refresh
    # can neither change the active gate nor consume an unsent draft.
    tick(3460)
    expect(button("确认更新")).to_have_count(0)
    field.fill("我的草稿")
    post("ask", button("重新试算").click)
    expect(field).to_have_value("我的草稿")
    expect(button("确认更新")).to_be_enabled()
    expect(live).to_contain_text("B268")
    button("继续赶路").click()
    tick(6)
    expect(card.locator(".proposal-times")).to_have_count(0)
    expect(button("确认更新")).to_have_count(0)
    post("ask", button("停下并重算").click)
    expect(button("继续赶路")).to_be_enabled()
    expect(button("确认更新")).to_be_enabled()
    assert not updates
    button("继续时间").click()
    page.clock.fast_forward(1600 * 1000)
    expect(live).to_contain_text("请联系航司工作人员")
    expect(button("确认更新")).to_have_count(0)
    assert not errors and not updates, errors


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or shutil.which("chromium"),
            args=["--disable-webgl", "--disable-background-networking"],
        )
        for width in (1440, 390):
            with service() as base:
                page = browser.new_page(
                    viewport={"width": width, "height": 880},
                    reduced_motion="reduce", service_workers="block",
                )
                try:
                    check(page, base)
                    print("Passed Live proposal clock:", width, flush=True)
                finally:
                    page.close()
        browser.close()
