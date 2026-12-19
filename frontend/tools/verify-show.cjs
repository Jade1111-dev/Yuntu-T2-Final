// Run from frontend with Playwright installed for local QA. No app server or network required.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

async function verify(browser, file, small) {
  const isMap = file.includes("map");
  const page = await browser.newPage({
    viewport: small
      ? { width: 390, height: 844 }
      : { width: 1280, height: 768 },
    offline: true,
    serviceWorkers: "block",
  });
  const errors = [];
  page.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push(req.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(pathToFileURL(resolve("dist", file)).href);
  const phase = (name) =>
    page.locator('[data-phase="' + name + '"]').waitFor({ timeout: 40000 });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await phase("approach");
  await page.locator(".route-map").waitFor();
  if (isMap) assert.equal(await page.locator("canvas,.fallback").count(), 0);
  else await page.locator(".fallback").waitFor();
  const task = (name) =>
    page
      .locator("dialog[open]")
      .getByRole("button", { name, exact: true })
      .click();
  const cursor = () =>
    page.locator("main").evaluate((el) => ({ ...el.dataset }));
  await button("场景模拟").click();
  await task("旅客与工作人员");
  await task("返回场景模拟");
  await task("安检模拟");
  await task("先去值机");
  await task("前往值机柜台");
  await task("扫描模拟证件");
  const check = await cursor();
  assert.equal(check.spent, "564");
  await task("关闭场景模拟");
  await button("场景模拟").click();
  await task("值机模拟");
  assert.deepEqual(await cursor(), check);
  await task("确认无需托运");
  await task("领取登机牌");
  await task("继续安检");
  await task("前往安检口");
  await task("核验登机牌");
  await task("将行李放入托盘");
  await task("通过安检并取回行李");
  await task("返回导航");
  assert.equal((await cursor()).spent, "1578");
  await page.keyboard.press("2");
  const change = await cursor();
  await page.keyboard.press("4");
  const choice = await cursor();
  assert.equal(choice.position, change.position);
  assert.equal(choice.clock - change.clock, 900000);
  assert.equal(await page.locator("time").innerText(), "14:18:12");
  assert.equal(
    await page.locator("[data-best=true]").getAttribute("data-id"),
    "5",
  );
  for (const [n, best] of [
    [0, "20"],
    [20, "0"],
    [30, null],
    [15, "5"],
  ]) {
    await button(n + " 分").click();
    assert.equal(
      await page
        .locator("[data-best=true]")
        .evaluateAll((all) => all[0]?.dataset.id ?? null),
      best,
    );
  }
  await button("20 分").click();
  await page.locator('[data-id="20"]').click();
  await page.keyboard.press("6");
  await phase("missed");
  assert.equal(await page.locator("time").innerText(), "14:45:00");
  await button("回到咖啡选择").click();
  assert.equal(await button("20 分").getAttribute("aria-pressed"), "true");
  await page.locator('[data-id="0"]').click();
  await page.keyboard.press("6");
  await phase("arrived");
  await button("模拟扫描登机牌").click();
  await button("确认登机").click();
  await phase("boarded");
  await button("重置行程").click();
  await page.getByLabel("回放速度").selectOption("4");
  await button("一键演示全程").click();
  await phase("boarded");
  assert.equal(await page.locator("time").innerText(), "14:34:58");
  assert.equal(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    true,
  );
  assert.deepEqual(errors, []);
  console.log("Passed offline Chrome", file, page.viewportSize());
  await page.close();
}

(async () => {
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-webgl", "--disable-background-networking"],
  });
  try {
    await Promise.all([
      verify(browser, "show.html", false),
      verify(browser, "show-map.html", true),
    ]);
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
