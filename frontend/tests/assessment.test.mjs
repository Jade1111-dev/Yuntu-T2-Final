import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/decision/assessment.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { arrivalBudget, securityState, queueStress } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const regular = { p50_s: 420, p90_s: 586 };
const busy = { p50_s: 718, p90_s: 992 };
const sec = {
  kind: "security",
  start: 0,
  walk_s: 60,
  end: 600,
  service_s: 540,
  queue_s: 420,
};

test("Distinguish available time, unmet reserve and strict closing across midnight", () => {
  assert.equal(arrivalBudget(86400, 87000, 600).slack, 0);
  assert.equal(arrivalBudget(86400, 87000, 600).state, "ok");
  assert.equal(arrivalBudget(86400.1, 87000, 600).state, "tight");
  assert.equal(arrivalBudget(86999, 87000, 0).slack, 0);
  assert.equal(arrivalBudget(87000, 87000, 0).state, "late");
  assert.equal(arrivalBudget(87040, 87000, 600).margin, -40);
});

test("Scenario spread affects only the trial before entering security", () => {
  assert.deepEqual(queueStress([sec], 59, 900, regular), {
    extra: 166,
    absorbed: 0,
    eta: 1066,
  });
  assert.equal(queueStress([sec], 0, 900, busy).eta, 1174);
  assert.equal(
    queueStress([sec], 0, 900, { ...regular, p90_s: 599 }).eta,
    1079,
  );
  assert.equal(
    queueStress([sec], 0, 900, { ...regular, p90_s: 400 }),
    undefined,
  );
  assert.equal(sec.service_s, 540);
  for (const [steps, spent] of [
    [[sec], 60],
    [[sec], 600],
    [[], 0],
    [[{ ...sec, queue_s: null }], 0],
    [[{ kind: "walk", queue_s: 0 }, sec], 0],
  ]) {
    assert.equal(securityState(steps, spent).locked, true);
    assert.equal(queueStress(steps, spent, 900, regular), undefined);
  }
});

test("Opening wait absorbs the delay and closing conflicts invalidate the comparison", () => {
  const shop = {
    name: "免税香化",
    id: "beauty",
    opens: "07:00",
    closes: "23:00",
  };
  const visits = [{ ...shop, duration_s: 300 }];
  const replay = (wait, localStart) => {
    const eta = Date.parse("2026-12-03T" + localStart + "+08:00") / 1000 + 300;
    const stages = [
      sec,
      {
        kind: "shop",
        name: shop.name,
        start: 600,
        service_s: 300 + wait,
        end: 900 + wait,
      },
    ];
    return {
      eta,
      result: queueStress(stages, 0, eta, regular, visits, [shop]),
    };
  };
  const a = replay(180, "07:00:00");
  assert.deepEqual(a.result, { extra: 166, absorbed: 166, eta: a.eta });
  const b = replay(60, "07:00:00");
  assert.equal(b.result.eta, b.eta + 106);
  assert.equal(replay(0, "22:52:14").result.absorbed, 0);
  assert.equal(replay(0, "22:52:15").result.conflict, shop.name);
});
