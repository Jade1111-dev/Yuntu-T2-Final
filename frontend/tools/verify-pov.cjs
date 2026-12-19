// Run with local Chrome, Playwright and the offline server. No external requests.
const { chromium } = require("playwright"),
  assert = require("node:assert/strict");
const url = process.env.POV_URL || "http://127.0.0.1:38478";
async function check(browser) {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(75000);
  const errors = [];
  let plans = 0;
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  page.on("request", (r) => {
    if (r.url().endsWith("/plan")) plans++;
  });
  await page.route("**/*", (r) =>
    r
      .request()
      .url()
      .startsWith(url + "/")
      ? r.continue()
      : r.abort(),
  );
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const snap = async (name) => {
    if (process.env.POV_SCREENSHOTS) {
      await page.waitForTimeout(260);
      await page.screenshot({
        path: process.env.POV_SCREENSHOTS + "/" + name + ".jpg",
        quality: 92,
      });
    }
  };
  const state = () =>
    page.locator(".t2-map").evaluate((e) => {
      let { clock, spent, position, progress, stage } = e.dataset;
      return { clock, spent, position, progress, stage };
    });
  const ready = async (floor) => {
    const map = page.locator(
      '.t2-map[data-floor="' + floor + '"][data-view="3d"]',
    );
    await map
      .locator(
        floor.startsWith("B")
          ? ".scene-host[data-eye=true] canvas"
          : "canvas[data-ready=yes]",
      )
      .waitFor();
    assert.equal(await page.locator(".camera-toolbar").count(), 0);
    await btn("打开二维路线图").waitFor();
  };
  try {
    await page.goto(url);
    await ready("3F");
    for (const floor of ["3F", "2F", "4F", "1F", "B1", "B2"]) {
      await page
        .locator(".t2-floors")
        .getByRole("button", { name: floor, exact: true })
        .click();
      await ready(floor);
      await snap(floor);
      console.log(floor, "OK");
    }
    await btn("打开二维路线图").click();
    await page.locator('.t2-map[data-floor=B2][data-view="2d"]').waitFor();
    await page.keyboard.press("m");
    await ready("B2");
    const pending = page.waitForResponse((r) => r.url().endsWith("/plan"));
    await btn("试走至 B268").click();
    const response = await pending;
    assert.equal(response.status(), 200);
    const trip = await response.json();
    await btn("暂停时间").click();
    const slider = page.locator(".journey-live").getByLabel("全程进度");
    const lengths = trip.stages.map((s) => s.walk_s + s.service_s);
    let start = 0;
    for (const floor of ["B2", "3F", "2F"]) {
      const index = trip.stages.findIndex(
        (s) => s.floor === floor && s.walk_s > 5,
      );
      assert.ok(index >= 0);
      start = lengths.slice(0, index).reduce((a, b) => a + b, 0);
      const at = start + Math.floor(trip.stages[index].walk_s * 0.5);
      await slider.fill(String(at));
      await ready(floor);
      const held = await state();
      console.log("Walking", floor, held);
      assert.ok(held.position.startsWith(floor + ","));
      assert.ok(+held.progress > 0 && +held.progress < 1);
      const eye = page.locator(".t2-map canvas:visible");
      await snap("walking-" + floor);
      await eye.press("ArrowRight");
      await btn("回正视角").waitFor();
      assert.deepEqual(await state(), held);
      await btn("打开二维路线图").click();
      await page.locator('.t2-map[data-view="2d"]').waitFor();
      assert.deepEqual(await state(), held);
      await snap("map-" + floor);
      await btn("3D").click();
      await ready(floor);
      assert.deepEqual(await state(), held);
      await btn("回正视角").click();
      assert.deepEqual(await state(), held);
      if (floor === "B2") {
        await page
          .locator(".t2-floors")
          .getByText("B1", { exact: true })
          .click();
        await ready("B1");
        assert.deepEqual(await state(), held);
        await btn("回到旅客").click();
        await ready("B2");
        assert.deepEqual(await state(), held);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("mobile");
    const original = await state();
    await page.keyboard.press("m");
    await page.locator('.t2-map[data-view="2d"]').waitFor();
    assert.deepEqual(await state(), original);
    await snap("mobile-map");
    await page.keyboard.press("m");
    await ready("2F");
    assert.deepEqual(await state(), original);
    // Simulate an actual lost GPU context, then retry from the exact same trip.
    await page.locator(".t2-map canvas:visible").evaluate((canvas) => {
      canvas
        .getContext("webgl2")
        .getExtension("WEBGL_lose_context")
        .loseContext();
    });
    await page.locator('.t2-map[data-view="2d"] .detail-notice').waitFor();
    assert.deepEqual(await state(), original);
    await btn("3D").click();
    await ready("2F");
    assert.deepEqual(await state(), original);
    assert.equal(plans, 1);
    assert.deepEqual(errors, []);
    console.log(
      "Passed direct first-person preview, walking, cross-floor switching and mobile M key.",
    );
  } catch (error) {
    await snap("error");
    throw error;
  }
}
(async () => {
  const browser = await chromium.launch({
    channel: "chrome",
    args: [
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--disable-background-networking",
    ],
  });
  try {
    await check(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
