// Exercise real WebGL targets against the offline Live planner.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const url = process.env.POV_URL || "http://127.0.0.1:38478";

async function exercise(browser, floor) {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const errors = [];
  let plans = 0;
  page.setDefaultTimeout(45000);
  page.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(e.message);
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
  const map = page.locator(".t2-map");
  const state = () =>
    map.evaluate((e) => {
      const { clock, spent, position, progress, stage, floor } = e.dataset;
      return { clock, spent, position, progress, stage, floor };
    });
  const dialog = page.locator("dialog.entry-dialog");
  const hot = (kind) =>
    page.locator('[data-underground-hotspot="' + kind + '"]:visible');
  const canvas = page.locator(".scene-host[data-eye=true] canvas:visible");
  const snap = async (name) => {
    if (process.env.YUNTU_SCREENSHOTS)
      await page.screenshot({
        path: process.env.YUNTU_SCREENSHOTS + "/" + floor + "-" + name + ".jpg",
        quality: 91,
      });
  };
  try {
    await page.goto(url);
    await page.locator(".t2-floors").getByText(floor, { exact: true }).click();
    await canvas.waitFor();
    await hot("staff").waitFor();
    await snap("preview");
    await hot("traveler").click();
    await dialog.waitFor();
    assert.equal(
      await dialog.locator(".sim-roles [aria-pressed=true]").innerText(),
      "旅客",
    );
    await btn("精简").click();
    await btn("关闭地下层互动").click();
    await page.locator('.scene-host canvas[data-guests="0"]').waitFor();
    assert.equal(await hot("traveler").count(), 0);
    await hot("staff").click();
    assert.match(
      await dialog.locator(".sim-roles [aria-pressed=true]").innerText(),
      /站务员|停车场管理员/,
    );
    await btn("繁忙").click();
    await btn("关闭地下层互动").click();
    await hot("traveler").waitFor();
    const resp = page.waitForResponse((r) => r.url().endsWith("/plan"));
    await btn("试走至 B268").click();
    const trip = await (await resp).json();
    await btn("暂停时间").click();
    const slider = page.locator(".journey-live").getByLabel("全程进度");
    await slider.fill("0");
    await hot("staff").click();
    const first = await state();
    assert.equal(+first.spent, 0);
    const step = dialog.locator(".sim-primary");
    const screen = trip.stages[0];
    assert.equal(screen.kind, "screen");
    await step.click();
    await snap("screen");
    const at = await state();
    assert.equal(+at.spent, screen.walk_s);
    await btn("看二维路线").click();
    await page.locator('.t2-map[data-view="2d"]').waitFor();
    assert.deepEqual(await state(), at);
    await snap("map");
    await btn("3D").click();
    await canvas.waitFor();
    await snap("screen-eye");
    assert.deepEqual(await state(), at);
    await hot("screen").first().click();
    await step.click();
    await step.click();
    const checked = await state();
    assert.equal(+checked.spent, screen.walk_s + screen.service_s);
    assert.equal(
      +checked.clock - Number(first.clock),
      Number(checked.spent) * 1000,
    );
    assert.equal(await dialog.locator("[data-state=done]").count(), 1);
    await step.click();
    await btn("关闭地下层互动").click();
    await snap("transfer");
    await hot("transfer").click();
    await step.click();
    await dialog.waitFor({ state: "detached" });
    const landed = await state();
    assert.equal(landed.floor, trip.stages[1].next_floor);
    assert.equal(
      +landed.spent,
      +checked.spent + trip.stages[1].walk_s + trip.stages[1].service_s,
    );
    await btn("继续时间").waitFor();
    assert.equal(plans, 1);
    assert.deepEqual(errors, []);
    console.log(floor, "passed", landed);
  } catch (e) {
    console.log(
      floor,
      await state(),
      await page
        .locator("[data-underground-hotspot]:visible")
        .allTextContents(),
    );
    await snap("failure");
    throw e;
  } finally {
    await page.close();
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
    for (const floor of ["B1", "B2"]) await exercise(browser, floor);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
