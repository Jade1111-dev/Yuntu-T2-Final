// Exercise the actual WebGL build from disk without a server or a network.
// Optional YUNTU_SCREENSHOTS records the same states for presentation QA.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");

async function verify(browser) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
    offline: true,
  });
  page.setDefaultTimeout(90000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push(req.url());
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 300));
  });
  const key = (k) => page.keyboard.press(k);
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const read = (sel) => page.locator(sel).innerText();
  const cursor = () =>
    page.locator("main").evaluate((el) => {
      const { position, clock, spent, progress, stage } = el.dataset;
      return { position, clock, spent, progress, stage };
    });
  async function check(name) {
    await page
      .locator("main[data-view=detail] canvas[data-ready=yes]")
      .waitFor();
    const clipped = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          ".show>header,aside,.offers,.offers button,.question h1,.flight-line,.wait-controls,footer",
        ),
      )
        .filter(
          (el) =>
            el.clientWidth &&
            (el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1),
        )
        .map((el) => el.className || el.tagName),
    );
    assert.deepEqual(clipped, [], name + " should fit without scrolling");
    if (process.env.YUNTU_SCREENSHOTS) {
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await page.screenshot({
        path: resolve(process.env.YUNTU_SCREENSHOTS, name + ".jpg"),
        quality: 96,
      });
    }
    console.log(name, await read("time"));
  }
  await page.goto(pathToFileURL(resolve("dist/show.html")).href);
  await check("start");
  const start = await cursor();
  assert.match(await read(".predicted"), /7 分[\s\S]*13:59/);
  assert.match(await read(".timing"), /14:10:47/);
  await click("繁忙");
  assert.deepEqual(await cursor(), start);
  assert.match(await read(".predicted"), /11 分 58 秒[\s\S]*13:54/);
  assert.match(await read(".timing"), /14:15:45/);
  await check("busy");
  await click("常规");
  await key("2");
  await check("step-2");
  const gate = await cursor();
  await key("4");
  const choice = await cursor();
  assert.equal(choice.position, gate.position);
  assert.equal(choice.clock - gate.clock, 900000);
  assert.match(await read(".recommendation"), /5 分钟[\s\S]*8 秒/);
  await check("step-4");
  await click("2D");
  assert.deepEqual(await cursor(), choice);
  await key("m");
  assert.deepEqual(await cursor(), choice);
  await click("需要 3 分钟");
  assert.match(await read(".recommendation"), /直接前往 B155/);
  await check("pack");
  await key("6");
  assert.match(await read(".outcome"), /23 分 12 秒[\s\S]*14:52:52/);
  await key("0");
  await key("6");
  assert.match(await read(".outcome"), /省下 15 分[\s\S]*14:49:52/);
  assert.equal(await read("time"), "14:34:52");
  await check("gate");
  for (const [width, height, label] of [
    [1280, 720, "projector"],
    [390, 844, "mobile"],
  ]) {
    await page.setViewportSize({ width, height });
    for (const k of ["0", "2", "3", "4", "5", "6"]) {
      await key(k);
      await check(label + "-" + k);
    }
  }
  assert.deepEqual(errors, []);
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
    await verify(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
