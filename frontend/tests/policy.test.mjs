// Run from frontend/. Pass the optional Yuntu-Evaluation/results path for a
// row-by-row comparison against the archived Python experiments.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/decision/policy.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { decide, solveWindow, valueOfAnswer } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

function demo(wait = 15, extraSeconds = 0) {
  const now = 14 * 3600 + 3 * 60 + 12 + wait * 60 + extraSeconds;
  return {
    now,
    replyDelay: 0, // paused manual comparison
    cutoff: 14 * 3600 + 45 * 60,
    buffer: 600,
    options: [
      { minutes: 20, eta: now + 1900, approach: 317 },
      { minutes: 5, eta: now + 1000, approach: 317 },
      { minutes: 0, eta: now + 688 },
    ],
  };
}

test("T2 time progression, buffer and strict cutoff are distinct", () => {
  assert.deepEqual(
    [0, 15, 20, 30].map((t) => decide(demo(t)).best),
    [20, 5, 0, undefined],
  );
  assert.deepEqual(
    decide(demo()).rows.map((r) => r.margin),
    [-292, 608, 920],
  );
  assert.deepEqual(
    [6, 8, 9].map((t) => decide(demo(15, t)).best),
    [5, 5, 0],
  );
  const one = (eta) =>
    decide({ now: 0, cutoff: 120, buffer: 60, options: [{ minutes: 0, eta }] });
  assert.equal(one(60).best, 0);
  assert.equal(one(61).best, undefined);
  assert.equal(one(119).minutes, 0);
  assert.equal(one(120).minutes, undefined);
  assert.equal(decide({ ...demo(), options: [] }).minutes, undefined);
});

test("PA3 asks before the story choice, retains an explicit answer and charges coffee once", () => {
  const input = demo();
  const pending = decide(input);
  assert.deepEqual(
    [
      pending.ready,
      pending.packing,
      pending.ask,
      pending.gain,
      pending.cost,
      pending.net,
    ],
    [5, 0, true, 180, 30, 150],
  );
  assert.equal(decide(demo(15, 6)).ask, true);
  assert.equal(pending.latestWalk, input.now + 317 + 308);
  assert.equal(pending.reminder, pending.latestWalk - 180);
  assert.deepEqual(pending.windows, [
    { start: input.now + 617, end: input.now + 625 },
  ]);
  const packed = decide({ ...input, preparation: 180 });
  assert.equal(packed.best, 0);
  assert.equal(packed.ask, false);
  assert.deepEqual(
    packed.rows.map((r, i) => r.eta - input.options[i].eta),
    [180, 180, 0],
  );
  const answered = decide({ ...input, preparation: 0 });
  assert.equal(answered.best, 5);
  assert.equal(answered.ask, false);
  const earlier = decide({ ...demo(10), preparation: 180 });
  assert.equal(earlier.latestPrep, earlier.latestWalk - 180);
  assert.equal(earlier.rows[1].latestPrep, earlier.latestPrep);
});

test("PA3 suppresses low-value, late and irrelevant interruptions", () => {
  assert.equal(decide({ ...demo(), askCost: 180 }).ask, false);
  assert.equal(decide(demo()).confirmBy, demo().now + 8);
  assert.equal(decide({ ...demo(), replyDelay: 8 }).ask, true);
  assert.equal(decide({ ...demo(), replyDelay: 9 }).ask, false);
  assert.equal(decide({ ...demo(), replyDelay: 9 }).best, 0);
  assert.equal(decide({ ...demo(), replyDelay: undefined }).best, 0);
  assert.equal(decide(demo(10)).ask, false);
  assert.equal(decide(demo(20)).ask, false);
  const input = demo();
  assert.equal(
    decide({ ...input, options: input.options.slice(2) }).ask,
    false,
  );
  assert.equal(decide({ ...input, options: input.options.slice(1) }).ask, true);
  assert.equal(decide({ ...input, options: input.options.slice(1) }).gain, 172);
  assert.equal(
    valueOfAnswer(180, 180, 30, 30, { reply: 0.5, accuracy: 0.8, penalty: 600 })
      .ask,
    false,
  );
});

test("An unanswered question that cannot be asked uses both preparation times", () => {
  const input = {
    now: 0,
    cutoff: 1000,
    buffer: 600,
    options: [
      { minutes: 20, eta: 1300, consumed: 240 },
      { minutes: 5, eta: 400, consumed: 240 },
      { minutes: 0, eta: 340 },
    ],
  };
  const p = decide(input);
  assert.deepEqual(
    [p.ready, p.packing, p.ask, p.reminder],
    [5, 0, false, undefined],
  );
  assert.deepEqual([p.best, p.minutes], [0, 0]);
  assert.equal(decide({ ...input, preparation: 0 }).best, 5);
  assert.equal(decide({ ...input, preparation: 180 }).best, 0);
  assert.equal(decide({ ...demo(), askCost: 180 }).best, 0);
  assert.equal(decide({ ...demo(), replyDelay: 446 }).best, 0);
  assert.equal(decide({ ...demo(0), askCost: 180 }).best, 5);
});

test("Both fixed departures must be open even if packing avoids a closure", () => {
  const input = {
    now: 0,
    cutoff: 1000,
    buffer: 300,
    askCost: 1000,
    options: [
      { minutes: 5, eta: 490, closures: [{ start: 300, end: 480 }] },
      { minutes: 0, eta: 180 },
    ],
  };
  const p = decide(input);
  assert.deepEqual([p.ready, p.packing, p.ask, p.best], [0, 5, false, 0]);
  assert.equal(decide({ ...input, preparation: 180 }).best, 5);
});

test("An unanswered fallback must arrive before cutoff in both cases", () => {
  const input = {
    now: 0,
    cutoff: 1000,
    buffer: 300,
    options: [{ minutes: 5, eta: 820 }],
  };
  const p = decide(input);
  assert.deepEqual(
    [p.ask, p.best, p.fallback, p.minutes],
    [false, undefined, undefined, undefined],
  );
  assert.equal(decide({ ...input, preparation: 0 }).fallback, 5);
  assert.equal(decide({ ...input, preparation: 180 }).fallback, undefined);
  assert.equal(decide({ ...input, cutoff: 1001 }).fallback, 5);
});

test("Only remaining rest counts, and a changed route recomputes the decision", () => {
  const input = {
    now: 100,
    cutoff: 1000,
    buffer: 300,
    options: [
      { minutes: 5, eta: 500, consumed: 120 },
      { minutes: 0, eta: 320 },
    ],
  };
  const original = decide(input);
  assert.deepEqual(original.rows[0].windows, [{ start: 280, end: 480 }]);
  assert.deepEqual(original.windows, [{ start: 280, end: 300 }]);
  const closed = decide({
    ...input,
    options: [
      { ...input.options[0], closures: [{ start: 300, end: 350, offset: 20 }] },
      input.options[1],
    ],
  });
  assert.equal(closed.rows[0].blocked, true);
  assert.equal(closed.rows[0].feasible, false);
  assert.deepEqual(closed.rows[0].windows, [{ start: 330, end: 480 }]);
  assert.equal(closed.best, 0);
  assert.equal(decide({ ...input, preparation: 180 }).best, 5);
  assert.equal(
    decide({
      ...input,
      preparation: 180,
      options: [{ minutes: 5, eta: 520, consumed: 300 }, input.options[1]],
    }).best,
    0,
  );
  assert.deepEqual(original.rows[0].windows, [{ start: 280, end: 480 }]);
  assert.deepEqual(original.windows, [{ start: 280, end: 300 }]);
});

test("An unrelated detour cannot change the gain for the recommended café", () => {
  const input = demo();
  input.options[0].eta += 600;
  const p = decide(input);
  assert.equal(p.ready, 5);
  assert.equal(p.gain, 172);
  assert.equal(p.ask, true);
});

test("A closure ends the current quote even if a later window reopens", () => {
  const input = demo();
  const start = input.now + 317 + 300;
  input.options[1].closures = [{ start: start + 4, end: start + 6 }];
  const p = decide(input);
  assert.equal(p.confirmBy, input.now + 3);
  assert.equal(decide({ ...input, replyDelay: 3 }).ask, true);
  assert.equal(decide({ ...input, replyDelay: 4 }).best, 0);
});

test("A late gate opening can prevent the buffer even when arrival is feasible", () => {
  const input = {
    now: 0,
    cutoff: 1000,
    buffer: 500,
    opens: 700,
    walk: 300,
    preparation: 10,
    service: 60,
  };
  const p = solveWindow(input);
  assert.deepEqual(p.windows, []);
  assert.equal(p.choice.start, 390);
  assert.equal(p.choice.finish, 760);
  assert.equal(solveWindow({ ...input, hard: true }).choice, undefined);
});

test("Half-open closures split windows, including their shifted boundaries", () => {
  const result = solveWindow({
    now: 0,
    cutoff: 200,
    buffer: 20,
    walk: 40,
    preparation: 10,
    closures: [
      { start: 50, end: 70, offset: 10 },
      { start: 60, end: 90, offset: 10 },
      { start: 100, end: 105 },
    ],
  });
  assert.deepEqual(result.windows, [
    { start: 0, end: 29 },
    { start: 70, end: 89 },
    { start: 95, end: 130 },
  ]);
  assert.equal(result.latestWalk, 140);
  assert.equal(result.choice.start, 130);
});

// Forward simulation of the original 96 controlled RQ1 cases, independent of
// inverse windows. Keep the experiment's inclusive scan deadline.
function* cases() {
  for (const walk of [600, 1080])
    for (const preparation of [0, 180])
      for (const earliest of [0, 480])
        for (const hard of [false, true])
          for (const reveal of [210, 345, null])
            for (const closed of [false, true])
              yield {
                walk,
                preparation,
                earliest,
                hard,
                now: Math.max(180, reveal ?? 0, closed ? 240 : 0),
                desired: 900,
                opens: 1200,
                service: 180,
                cutoff: 2400,
                buffer: 600,
                inclusiveCutoff: true,
                closures: closed ? [{ start: 840, end: 960, offset: 300 }] : [],
              };
}
const solved = [...cases()].map((x) => solveWindow(x));
test("RQ1 closed-form solution matches a second-by-second oracle on all 96 cases", () => {
  let i = 0;
  for (const x of cases()) {
    let best;
    for (let s = x.now; s <= 2400; ++s) {
      const entry = s + x.preparation + 300;
      const finish = Math.max(1200, s + x.preparation + x.walk) + 180;
      if (
        s < x.earliest ||
        (x.closures.length && entry >= 840 && entry < 960) ||
        finish > (x.hard ? 1800 : 2400)
      )
        continue;
      const score = [Math.max(0, finish - 1800), -Math.min(900, s), finish, s];
      if (
        !best ||
        (score[0] - best[0] ||
          score[1] - best[1] ||
          score[2] - best[2] ||
          score[3] - best[3]) < 0
      )
        best = score;
    }
    assert.equal(solved[i++].choice?.start, best?.[3], "case " + i);
  }
  assert.equal(i, 96);
  assert.equal(solved.filter((s) => s.choice).length, 90);
  // RQ1 case 68. Retrying at reopening (660) would be too late.
  assert.deepEqual(solved[67].windows, [{ start: 480, end: 539 }]);
  assert.equal(solved[67].choice.start, 539);
});

const archive = process.argv[2];
if (archive)
  test("Exact replay of archived RQ1 and PA3/V2 decisions", () => {
    const csv = readFileSync(archive + "/rq1_controlled/decisions.csv", "utf8")
      .trim()
      .split(/\r?\n/);
    const ours = csv.filter((row) => row.includes(",Ours,"));
    assert.equal(ours.length, 96);
    for (const row of ours) {
      const r = row.split(",");
      assert.equal(
        solved[Number(r[0]) - 1].choice?.start,
        r[10] === "" ? undefined : Number(r[10]),
      );
    }
    const read = (name) =>
      gunzipSync(
        readFileSync(archive + "/rq2_sim/" + name + ".csv.gz"),
      ).toString();
    const decisions = read("decisions");
    const draws = read("draws").trim().split(/\r?\n/).slice(1);
    assert.equal(draws.length, 144000);
    for (const policy of ["PA3", "V2"]) {
      let n = 0,
        yes = 0;
      for (const [, id, asked] of decisions.matchAll(
        new RegExp("^(\\d+),\\d+," + policy + ",([01]),", "gm"),
      )) {
        const [, reply, delay, accuracy, q, C, , D, G] = draws[Number(id)]
          .split(",")
          .map(Number);
        const h = Math.min(G, D - 180),
          gain = Math.min(G, D) - h;
        const model =
          policy === "V2" ? { reply, accuracy, penalty: C * 60 } : undefined;
        const actual = valueOfAnswer(gain, h, q * 60, delay, model).ask;
        assert.equal(+actual, Number(asked), policy + " id=" + id);
        yes += +actual;
        n++;
      }
      assert.equal(n, draws.length);
      assert.equal(yes, policy === "V2" ? 24326 : 75762);
    }
  });
