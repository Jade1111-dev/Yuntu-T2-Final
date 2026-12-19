// Run with local Chrome and Playwright against the offline T2 server.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const url = process.env.POV_URL || "http://127.0.0.1:38478";

async function check(browser, floor) {
  const metro = floor === "B1";
  const title = metro ? "B1 地铁出站" : "B2 停车换乘";
  const staff = metro ? "站务员" : "停车场管理员";
  const question = metro ? "B1 地铁出站怎么走？" : "B2 停车后怎么走？";
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  let plans = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (req) => {
    if (req.url().endsWith("/plan")) plans++;
  });
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue()
      : route.abort(),
  );
  const snap = async (name) => {
    if (!process.env.YUNTU_SCREENSHOTS) return;
    await page.screenshot({
      path:
        process.env.YUNTU_SCREENSHOTS + "/二维/" + floor + "-" + name + ".jpg",
      quality: 92,
    });
  };
  const map = page.locator('.t2-map[data-view="2d"]');
  const state = () =>
    map.evaluate((el) => {
      const { floor, clock, spent, stage, position, progress } = el.dataset;
      return { floor, clock: +clock, spent: +spent, stage, position, progress };
    });
  const button = (name, scope = page) =>
    scope.getByRole("button", { name, exact: true });
  const entry = page.locator("dialog.entry-dialog[open]");
  const open = async (item) => {
    await page.locator(".sim-open:visible").click();
    if (item) await button(item, page.locator("dialog[open]")).click();
    await entry.getByRole("heading", { name: title }).waitFor();
  };
  const close = async () => {
    await button("关闭地下层互动", entry).click();
    await entry.waitFor({ state: "hidden" });
  };
  try {
    await page.goto(url);
    await button("2D").click();
    await button(floor, map.locator(".t2-floors")).click();
    const pin = metro ? "地铁站务员" : "停车场管理员";
    await map
      .locator('button.fm-caption[aria-label="' + pin + '"]')
      .first()
      .click();
    await entry.getByRole("heading", { name: title }).waitFor();
    await close();
    await snap("预览");
    await open();
    const lines = new Set();
    for (const role of [staff, "旅客", "初检员"]) {
      const choice = button(role, entry);
      await choice.click();
      assert.equal(await choice.getAttribute("aria-pressed"), "true");
      lines.add(await entry.locator(".sim-speech").innerText());
    }
    assert.equal(lines.size, 3);
    await snap("互动");
    const chat = page.locator(".t2-advisor");
    async function ask(prompt, screenshot) {
      await button("询问行程助手", entry).click();
      await chat.waitFor();
      const ai = chat.getByRole("checkbox", { name: "AI" });
      if (await ai.isVisible()) await ai.uncheck();
      await button(prompt, chat).click();
      const reply = await chat
        .locator(".chat-turn")
        .filter({ hasText: prompt })
        .locator(".chat-reply")
        .innerText();
      await snap(screenshot);
      await button("关闭助手", chat).click();
      return reply;
    }
    const answer = await ask(question, "助手");
    assert.ok(answer.includes(floor), answer);
    assert.match(answer, /入楼初检/);
    assert.match(answer, /安检/);

    await open();
    const plan = page.waitForResponse((r) => r.url().endsWith("/plan"));
    await button("从 " + floor + " 开始试走至 B268", entry).click();
    const response = await plan;
    assert.equal(response.status(), 200);
    const { stages } = await response.json();
    const [screen, transfer] = stages;
    assert.equal(screen.floor, floor);
    assert.equal(screen.kind, "screen");
    assert.equal(transfer.kind, "escalator");
    assert.equal(transfer.next_floor, "1F");
    await button("暂停时间").click();
    const slider = page.locator(".journey-live").getByLabel("全程进度");
    await slider.fill("0");
    const start = await state();
    assert.equal(start.spent, 0);
    assert.equal(start.floor, floor);
    const checked = screen.walk_s + screen.service_s;
    const landing = checked + transfer.walk_s;
    await open(title);
    const primary = entry.locator(".sim-primary");
    for (const [label, seconds] of [
      ["前往初检口", screen.walk_s],
      ["放置随身行李", screen.walk_s + Math.ceil(screen.service_s / 2)],
      ["取回行李并通过初检", checked],
      ["前往扶梯", landing],
      ["乘扶梯到 1F", landing + transfer.service_s],
    ]) {
      assert.ok((await primary.innerText()).startsWith(label), label);
      await primary.click();
      const transferred = seconds > landing;
      if (transferred) await entry.waitFor({ state: "hidden" });
      const after = await state();
      assert.equal(after.spent, seconds, label);
      assert.equal(after.clock, start.clock + seconds * 1000, label);
      assert.equal(after.floor, transferred ? "1F" : floor, label);
      assert.ok(after.position.startsWith(after.floor + ","), label);
      if (seconds === checked) {
        assert.equal(
          await entry
            .locator(".entry-steps button")
            .first()
            .getAttribute("data-state"),
          "done",
        );
        await snap("初检完成");
        await close();
        assert.deepEqual(await state(), after);
        await open("旅客与工作人员");
        assert.deepEqual(await state(), after);
        const reply = await ask(floor + " 我该坐哪部电梯？", "实时换层指引");
        assert.match(reply, /初检已完成/);
        assert.ok(reply.includes(transfer.name), reply);
        await open(title);
        assert.deepEqual(await state(), after);
      }
    }
    await snap("抵达1F");
    // Seek back from 1F on a small screen. Reopen the same unfinished check.
    await page.setViewportSize({ width: 390, height: 844 });
    await slider.fill(String(screen.walk_s));
    await open(title);
    assert.ok((await primary.innerText()).startsWith("放置随身行李"));
    await snap("手机初检");
    await primary.click();
    await close();
    assert.equal(
      (await state()).spent,
      screen.walk_s + Math.ceil(screen.service_s / 2),
    );
    assert.equal(plans, 1);
    assert.deepEqual(errors, []);
    console.log(floor, "2D 预览、角色、行程助手、入楼初检和换层通过");
  } catch (error) {
    console.error(floor, errors, await page.locator("body").innerText());
    await snap("失败");
    throw error;
  } finally {
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--disable-webgl", "--disable-background-networking"],
  });
  try {
    for (const floor of ["B1", "B2"]) await check(browser, floor);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
