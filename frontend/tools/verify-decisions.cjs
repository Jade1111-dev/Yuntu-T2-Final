// Run from frontend with a local app and Playwright. No outside network.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");
const base = process.argv[2] || "http://127.0.0.1:38478";
let page,
  errors = [];
const btn = (name) => page.getByRole("button", { name, exact: true });
const snapshot = async (name) => {
  if (process.env.YUNTU_SCREENSHOTS)
    await page.screenshot({
      path: resolve(process.env.YUNTU_SCREENSHOTS, name + ".jpg"),
      quality: 92,
    });
};
const get = (path) =>
  page
    .waitForResponse((r) => r.url().endsWith("/" + path))
    .then(async (r) => {
      const data = await r.json();
      assert.ok(r.ok(), JSON.stringify(data.detail));
      return data;
    });
async function setup(browser, width = 1360, offline = false) {
  page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 820 },
    reducedMotion: "reduce",
    offline,
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) => {
    let link = r.request().url();
    if (/^https?:/.test(link) && (offline || !link.startsWith(base + "/"))) {
      errors.push(link);
      return r.abort();
    }
    return r.continue();
  });
}
async function player(browser, file, width) {
  await setup(browser, width, true);
  await page.goto(pathToFileURL(resolve("dist", file)).href);
  const state = () =>
    page.locator("main").evaluate((el) => ({ ...el.dataset }));
  const click = (name) => btn(name).click();
  const rec = () =>
    page.locator('.offers button[data-best="true"]').getAttribute("data-id");
  const start = await state();
  await click("算法依据");
  const panel = page.getByRole("dialog", { name: "行程算法依据" });
  const stress = panel.locator(".gm-stress");
  assert.match(await stress.innerText(), /2 分 46 秒[\s\S]*14:13:33/);
  assert.match(await panel.innerText(), /最晚 13:59:00/);
  assert.match(await panel.locator(".gm-balance").innerText(), /24 分 13 秒/);
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await snapshot("offline-" + width);
  await panel.locator(".gm-sample summary").click();
  const sample = await panel.locator(".gm-sample").innerText();
  assert.match(sample, /7,848/);
  assert.match(sample, /73.8 秒.*78.2 秒/);
  assert.match(sample, /90.66%/);
  await panel.locator(".gm-sample summary").click();
  await click("繁忙客流");
  assert.equal((await state()).eta - start.eta, 298);
  assert.equal((await state()).clock, start.clock);
  assert.equal((await state()).position, start.position);
  assert.match(await stress.innerText(), /4 分 34 秒[\s\S]*14:20:19/);
  await snapshot("busy-" + width);
  await click("关闭算法依据");
  await page.keyboard.press("4");
  assert.equal(await rec(), "0");
  await click("算法依据");
  assert.equal(await btn("常规客流").isDisabled(), true);
  assert.equal(await stress.count(), 0);
  assert.doesNotMatch(await panel.innerText(), /最晚入楼|进入航站楼/);
  await click("关闭算法依据");
  await click("重置行程");
  await page.keyboard.press("4");
  assert.equal(await rec(), "5");
  await snapshot("choice-" + width);
  await click("算法依据");
  assert.match(
    await panel.locator(".gm-proposed").innerText(),
    /14:34:52.*还剩 8 秒/,
  );
  assert.match(
    await panel.locator(".gm-reason").innerText(),
    /最晚 14:18:20 确认/,
  );
  await snapshot("reason-" + width);
  await page.getByLabel(/模拟咖啡店出口关闭/).check();
  assert.equal(await rec(), "0");
  assert.ok(await page.locator('[data-id="5"]').isDisabled());
  await page.getByLabel(/模拟咖啡店出口关闭/).uncheck();
  await click("关闭算法依据");
  await click("需要 3 分钟");
  assert.equal(await rec(), "0");
  assert.match(await page.locator('[data-id="5"]').innerText(), /14:37:52/);
  await snapshot("answer-" + width);
  await page.locator('[data-id="5"]').click();
  await page.keyboard.press("6");
  assert.equal((await state()).clock, "52672000");
  assert.equal((await state()).phase, "arrived");
  assert.deepEqual(errors, []);
  console.log(
    file,
    "offline P50, hold, closure, PA3, confirmed packing and arrival pass",
  );
  await page.close();
}
async function live(browser) {
  await setup(browser);
  const guest = get("guest");
  await page.goto(base);
  await guest;
  await btn("2D").click();
  if (await btn("展开行程").isVisible()) await btn("展开行程").click();
  const response = get("plan");
  await btn("试跑全程").click();
  let route = await response;
  const proof = route.schedule.evidence;
  console.log("Live plan", proof);
  assert.equal(proof.queue_s, 420);
  assert.match(proof.latest_full_at, /13:59/);
  const click = (name) => btn(name).click();
  await click("算法依据");
  const panel = page.getByRole("dialog", { name: "行程算法依据" });
  assert.match(await panel.innerText(), /最晚入楼 13:59:00/);
  assert.match(
    await panel.locator(".gm-stats").innerText(),
    /7 分[\s\S]*2 分[\s\S]*9 分/,
  );
  assert.match(await panel.locator(".gm-stress").innerText(), /2 分 46 秒/);
  await snapshot("plan");
  const traffic = async (name) => {
    const r = get("recalculate");
    await click(name);
    const data = await r;
    await page.waitForFunction(
      (name) =>
        [...document.querySelectorAll(".gm-switch button")].some(
          (el) =>
            el.innerText === name && el.getAttribute("aria-pressed") === "true",
        ),
      name,
    );
    return data.result;
  };
  const busy = await traffic("繁忙客流");
  assert.equal(busy.schedule.elapsed_s - route.schedule.elapsed_s, 298);
  await snapshot("live-busy");
  await traffic("常规客流");
  await click("关闭算法依据");
  await click("开始 Live");
  await click("暂停时间");
  const bar = page.locator(".journey-live"),
    slider = bar.getByLabel("全程进度");
  await bar.getByRole("button", { name: /进入 T2/ }).click();
  const start = Number(await slider.inputValue());
  const state = () =>
    page.locator(".t2-map").evaluate((el) => {
      const { clock, spent, position } = el.dataset;
      return { clock, spent, position };
    });
  await slider.fill(String(start + 100));
  const before = await state();
  await click("算法依据");
  assert.doesNotMatch(await panel.innerText(), /最晚入楼/);
  const changed = await traffic("繁忙客流");
  assert.equal(changed.schedule.evidence.queue_s, 718);
  assert.deepEqual(await state(), before);
  const back = await traffic("常规客流");
  assert.deepEqual(await state(), before);
  await click("关闭算法依据");
  let at = start;
  for (const step of back.stages) {
    at += step.walk_s + step.service_s;
    if (step.next_floor === "2F") break;
  }
  await slider.fill(String(at + 30));
  const anchor = await state();
  const gate = get("recalculate");
  await click("模拟换口");
  assert.equal((await gate).trip.gate, "B155");
  await click("咖啡方案");
  const rows = page.locator("button.live-coffee-row");
  const pick = () =>
    page.locator('button.live-coffee-row[data-recommended="true"]').innerText();
  await rows.nth(1).waitFor();
  await page.locator(".gm-rationale summary").click();
  const time = +anchor.clock + 8 * 3600000;
  const minutes = Math.round(
    ((14 * 3600 + 18 * 60 + 12) * 1000 - (time % 86400000)) / 60000,
  );
  console.log("Live 2F", anchor, minutes);
  await page.getByLabel("原地等待分钟数").fill(String(minutes));
  await click("计入行程");
  await snapshot("live-choice");
  assert.match(await pick(), /5 分钟/);
  const held = await state();
  assert.equal(held.position, anchor.position);
  assert.equal(+held.clock - +anchor.clock, minutes * 60000);
  await page.getByLabel(/模拟咖啡店出口关闭/).check();
  assert.ok(await rows.nth(1).isDisabled());
  await page.getByLabel(/模拟咖啡店出口关闭/).uncheck();
  const compare = get("coffee-options");
  await click("需要 3 分钟");
  await compare;
  assert.match(await pick(), /不喝咖啡/);
  await snapshot("live-answer");
  const confirm = get("recalculate");
  await rows.nth(1).click();
  const chosen = await confirm;
  assert.equal(chosen.trip.pack_min, 3);
  assert.equal(
    chosen.result.stages.find((s) => s.kind === "cafe").service_s,
    480,
  );
  assert.deepEqual(await state(), held);
  console.log(
    "Confirmed",
    chosen.result.schedule.arrival_at,
    chosen.result.schedule.evidence,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await snapshot("mobile-live");
  await click("算法依据");
  assert.equal(await panel.locator(".gm-stress").count(), 0);
  assert.match(
    await panel.locator(".gm-balance").innerText(),
    /还差 2 分 52 秒/,
  );
  await snapshot("mobile-evidence");
  await click("关闭算法依据");
  assert.deepEqual(errors, []);
  console.log(
    "Live evidence, queue, same-position replan, delay, PA3 and signed commitment pass",
  );
}
(async () => {
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-webgl", "--disable-background-networking"],
  });
  try {
    await player(browser, "show-map.html", 390);
    await player(browser, "show.html", 1360);
    await live(browser);
  } catch (e) {
    await snapshot("failed-test");
    console.error(errors);
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
