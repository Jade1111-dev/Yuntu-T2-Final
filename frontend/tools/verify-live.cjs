// Run with Playwright and Chrome against the local offline app.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

async function check(browser, url) {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(70000);
  const errors = [];
  const capture = async (name) => {
    if (!process.env.YUNTU_SCREENSHOTS) return;
    // Wait for the WebGL frame following React's committed route change.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.screenshot({
      path: process.env.YUNTU_SCREENSHOTS + "/" + name + ".jpg",
      quality: 92,
    });
  };
  let plans = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (req.url().endsWith("/plan")) plans++;
  });
  await page.route("**/*", (route) =>
    route
      .request()
      .url()
      .startsWith(url + "/")
      ? route.continue()
      : route.abort(),
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const task = (name) =>
    page
      .locator("dialog[open]")
      .getByRole("button", { name, exact: true })
      .click();
  const result = (path) =>
    page.waitForResponse((r) => r.url().endsWith("/" + path));
  const live = page.locator(".journey-live");
  const slider = live.getByLabel("全程进度");
  const state = () =>
    page.locator(".t2-map").evaluate((el) => {
      const { clock, spent, position, progress, stage } = el.dataset;
      return { clock, spent, position, progress, stage };
    });
  const guest = result("guest");
  await page.goto(url);
  await guest;
  await button("2D").click();
  if (await button("展开行程").isVisible()) await button("展开行程").click();
  const plan = result("plan");
  await button("试跑全程").click();
  const data = await (await plan).json();
  await button("开始 Live").click();
  await button("暂停时间").click();
  await live.getByRole("button", { name: /进入 T2/ }).click();
  const start = Number(await slider.inputValue());
  await slider.fill(String(start + 100));
  const original = await state();
  await button("3D").click();
  assert.equal(await page.locator(".camera-toolbar").count(), 0);
  const ready = () =>
    page.locator(".t2-map[data-detail=true] [data-ready=yes]").waitFor();
  await ready();
  assert.deepEqual(await state(), original);
  await button("打开二维路线图").click();
  assert.deepEqual(await state(), original);
  await button("2D").click();
  await button("继续时间").click();
  await page.waitForFunction(
    (spent) => +document.querySelector(".t2-map").dataset.spent > spent,
    start + 100,
  );
  await button("场景模拟").click();
  const frozen = await state();
  await task("旅客与工作人员");
  await task("繁忙");
  await ready();
  await page.waitForTimeout(360);
  assert.deepEqual(await state(), frozen);
  await task("关闭场景模拟");
  await page.waitForFunction(
    (spent) => +document.querySelector(".t2-map").dataset.spent > spent,
    +frozen.spent,
  );
  await button("暂停时间").click();
  await button("场景模拟").click();
  for (const name of [
    "值机模拟",
    "前往值机柜台",
    "扫描模拟证件",
    "关闭场景模拟",
  ])
    await task(name);
  const counter = await state();
  await capture("check-3d");
  await button("2D").click();
  assert.deepEqual(await state(), counter);
  await capture("check-2d");
  await button("场景模拟").click();
  for (const name of [
    "值机模拟",
    "确认无需托运",
    "领取登机牌",
    "继续安检",
    "前往安检口",
    "核验登机牌",
    "将行李放入托盘",
    "通过安检并取回行李",
    "返回导航",
  ])
    await task(name);
  let t = start;
  for (const stage of data.stages) {
    t += stage.walk_s + stage.service_s;
    if (stage.next_floor === "2F") break;
  }
  await slider.fill(String(t + 30));
  const before = await state();
  assert.ok(before.position.startsWith("2F,"));
  const reroute = result("recalculate");
  await button("模拟换口").click();
  assert.equal((await (await reroute).json()).trip.gate, "B155");
  await capture("gate-map");
  await button("3D").click();
  await ready();
  await capture("gate-eye");
  assert.equal((await state()).clock, before.clock);
  assert.equal((await state()).position, before.position);
  await button("咖啡方案").click();
  const proposals = page.locator("button.live-coffee-row");
  await proposals.nth(1).waitFor();
  const coffee = result("recalculate");
  await proposals.nth(1).click();
  assert.equal((await (await coffee).json()).trip.stops[0].minutes, 5);
  await proposals.first().waitFor({ state: "hidden" });
  const after = await state();
  for (const key of ["position", "clock", "spent"])
    assert.equal(after[key], before[key]);
  for (const view of ["2D", "3D"]) {
    await button(view).click();
    if (view === "3D") await ready();
    await capture("coffee-" + view);
    assert.deepEqual(await state(), after);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  assert.deepEqual(await state(), after);
  await capture("mobile-eye");
  await slider.fill(await slider.getAttribute("max"));
  await button("模拟扫描登机牌").click();
  await button("确认登机").click();
  await button("2D").click();
  assert.match(await live.innerText(), /已完成模拟登机/);
  assert.equal(plans, 1);
  assert.deepEqual(errors, []);
  console.log(
    "Passed Live camera changes, service progress, gate change, coffee and boarding.",
  );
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
    await check(browser, "http://127.0.0.1:38478");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
