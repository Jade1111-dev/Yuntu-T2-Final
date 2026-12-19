"""Run after building frontend/dist. Each viewport uses a fresh, offline T2 database."""

import os
import socket
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

import uvicorn
from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import main


@contextmanager
def service():
    # A return to a different station changes shared stock. Never use the demo database.
    with (
        tempfile.TemporaryDirectory() as folder,
        patch.object(main, "DB", Path(folder) / "equipment.sqlite"),
        patch.dict(os.environ, {"RBCC_OFFLINE": "1"}),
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
            yield f"http://127.0.0.1:{sock.getsockname()[1]}"
        finally:
            server.should_exit = True
            thread.join(10)
            assert not thread.is_alive(), "Local server failed to stop"


def check(page, url, width):
    page.set_default_timeout(60000)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    preview = page.get_by_label("设施详情", exact=True)
    api = url + "/api/v2/t2/"

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def capture(stage):
        assert page.evaluate("document.body.scrollWidth <= window.innerWidth")
        if folder := os.getenv("RBCC_CAPTURE"):
            page.screenshot(path=str(Path(folder) / f"equipment-{width}-{stage}.png"))

    def submit(path, trigger):
        with page.expect_response(api + path) as response:
            trigger.click()
        assert response.value.ok, response.value.text()
        return response.value

    def ask(prompt, kind, returning=False):
        button("行程助手").click()
        response = submit("ask", button(prompt))
        data = response.json()
        assert data["kind"] == kind and data["returning"] is returning
        assert ("可归还" if returning else "可用 3") in data["answer"]
        expect(page.locator(".t2-question")).to_contain_text(data["answer"])
        capture("return-advice" if returning else kind + "-advice")
        button("在地图上查看").click()
        expect(preview).to_be_visible()
        return data, response.request.post_data_json["position"]

    def station(kind, returning=False):
        button("取还设备").click()
        option = page.locator(f'.equipment-panel .equipment-option[data-kind="{kind}"] button')
        expect(option).to_contain_text("查看归还点" if returning else "查看领取点")
        capture(kind + ("-return-point" if returning else "-station"))
        option.click()
        expect(preview).to_be_visible()

    def confirm(action, kind, count):
        expect(preview.locator(".poi-stock")).to_have_text(f"可用 {count}" if count else "暂无库存")
        pickup = action == "pickup"
        trigger = button("确认在此领取" if pickup else "确认在此归还")
        with page.expect_response(api + "plan") as replan:
            response = submit("equipment/" + action, trigger)
        assert replan.value.ok, replan.value.text()
        stages = replan.value.json()["stages"]
        changes = {s["kind"] for s in stages if s["next_floor"]}
        assert changes == ({"lift"} if pickup else {"escalator"})
        counter = next(s["name"] for s in stages if s["kind"] == "checkin")
        assert counter.startswith("C"), counter  # B251 keeps its island after equipment changes.
        assert ("低位" in counter) == (pickup and kind == "wheelchair"), counter
        data = response.json()
        station_id = response.request.post_data_json["station_id"]
        stock = {s["id"]: s["available"] for s in data["stations"]}
        expected = count - 1 if pickup else count + 1
        assert stock[station_id] == expected
        expect(preview.locator(".poi-stock")).to_have_text(f"可用 {expected}")
        if pickup:
            assert data["held"]["kind"] == kind
            expect(preview).to_contain_text(data["held"]["id"])
        else:
            assert data["held"] is None
        capture(kind + "-" + action)
        button("关闭设施详情").click()
        if pickup:
            expect(page.locator(f'.fm-carrying[data-kind="{kind}"]')).to_be_visible()
            button("3D").click()
            expect(page.locator(f'.scene-carrying[data-kind="{kind}"]')).to_be_visible()
            capture(kind + "-3d")
            button("2D").click()
            expect(page.locator(f'.fm-carrying[data-kind="{kind}"]')).to_be_visible()
        else:
            expect(page.locator(".fm-carrying")).to_have_count(0)
        return station_id, stock

    page.goto(url)
    button("2D").click()
    if button("展开行程").is_visible():
        button("展开行程").click()
    page.get_by_role("combobox", name="登机口").select_option("B251")
    page.get_by_label("登机截止").fill("2027-03-13T17:30")
    button("下一步 · 前往机场").click()
    if button("自行填写到达时间").is_visible():
        button("自行填写到达时间").click()
    page.get_by_role("combobox", name="室内起点").select_option("3F")
    page.get_by_label("到达室内起点").fill("2027-03-13T14:40")
    stages = submit("plan", button("规划至登机口")).json()["stages"]
    screening = next(s["name"] for s in stages if s["kind"] == "security")
    return_point = "安检前 " + screening.removeprefix("国内安检 ").split()[0]

    advice, start = ask("最近的行李车", "trolley")
    expect(preview).to_contain_text("42 号门")
    initial, _ = confirm("pickup", "trolley", 3)
    assert initial == advice["station_id"]

    # Check that the assistant and the loan share the paused route position.
    def progressed(response):
        if response.url != api + "equipment/move":
            return False
        payload = response.request.post_data_json
        return any(payload[k] != start[k] for k in ("floor", "x", "z"))

    with page.expect_response(progressed) as moved:
        button("沿路线前进").click()
    assert moved.value.ok
    button("暂停前进").click()
    _, here = ask("最近归还点", "trolley", returning=True)
    held = page.request.get(api + "equipment").json()["held"]
    assert here != start and all(held[key] == here[key] for key in ("floor", "x", "z"))
    expect(button("确认在此归还")).to_be_enabled()
    button("关闭设施详情").click()

    # Jumping to boarding with a trolley must stop at security and offer a return.
    page.locator(".t2-strip button").last.click()
    expect(page.locator(".equipment-panel [role=alert]")).to_contain_text("安检前")
    expect(page.locator('.t2-strip button[aria-pressed="true"]')).to_contain_text("安检")
    expect(button("3F")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".equipment-panel .equipment-option")).to_contain_text(return_point)
    capture("security")
    button("关闭设备服务").click()

    button("查找机场设施").click()
    dialog = page.get_by_role("dialog", name="查找机场设施")
    dialog.get_by_label("搜索设施或编号").fill(return_point)
    dialog.locator(".poi-list button").filter(has_text="行李车").click()
    expect(preview).to_contain_text(return_point)
    returned, stock = confirm("return", "trolley", 0)
    assert returned != initial and stock[initial] == 2

    chair, _ = ask("最近的轮椅", "wheelchair")
    button("关闭设施详情").click()
    station("wheelchair")
    borrowed, _ = confirm("pickup", "wheelchair", 3)
    assert borrowed == chair["station_id"]
    station("wheelchair", returning=True)
    returned, _ = confirm("return", "wheelchair", 2)
    assert returned == borrowed
    assert not errors, errors


if __name__ == "__main__":
    expect.set_options(timeout=60000)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            executable_path=os.getenv("RBCC_TEST_CHROMIUM") or None,
            args=["--enable-unsafe-swiftshader"],
        )
        for width, height in [(1440, 900), (390, 844)]:
            page = browser.new_page(
                viewport={"width": width, "height": height}, reduced_motion="reduce"
            )
            try:
                with service() as url:
                    check(page, url, width)
                print("Passed equipment pickup, movement, advice and return:", width, flush=True)
            except Exception:
                print(page.locator("body").inner_text()[-1500:])
                raise
            finally:
                page.close()
        browser.close()
