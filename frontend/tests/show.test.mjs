import assert from "node:assert/strict";
import { build } from "esbuild";
const { outputFiles } = await build({
  entryPoints: ["src/show/engine.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const {
  frame,
  perform,
  initial,
  clock,
  tick,
  next,
  choose,
  jump,
  delayed,
  SWITCH,
  CUTOFF,
  BUFFER,
  quotes,
  decision: compare,
  ended,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

// Every manual action is a seek within the same trip. The clock and the
// position must be identical to reaching the same point in automatic mode.
{
  let cursor = initial;
  assert.equal(perform(cursor, "sec", 0), cursor);
  for (const [kind, times] of [
    ["check", [444, 564, 684, 804]],
    ["sec", [1038, 1218, 1398, 1578]],
  ]) {
    for (const [k, t] of times.entries()) {
      cursor = perform(cursor, kind, k / 3);
      const { live, now } = frame(cursor);
      assert.equal(live.spent, t);
      assert.equal(now, 13 * 3600 + 35 * 60 + t);
      assert.equal(live.clock, now * 1000);
      assert.equal(live.progress, k === 3 ? 0 : 1);
      assert.equal(cursor.running, false);
    }
    assert.equal(perform(cursor, kind, 0), cursor);
  }
  assert.equal(frame(cursor).stage.kind, "escalator");
}
const decision = jump(initial, "choice");
{
  const now = frame(decision).now;
  const running = { ...decision, running: true, auto: false };
  assert.equal(clock(compare(now, decision).confirmBy), "14:18:20");
  assert.equal(compare(now, decision).best, 5);
  assert.equal(compare(now, running).best, 0);
  for (let wait = 0; wait <= 6; wait++)
    assert.equal(compare(now + wait, { ...running, auto: true, wait }).best, 5);
  assert.equal(compare(now + 9, decision).best, 0);
}
assert.equal(clock(frame(initial).now), "13:35:00");
assert.equal(frame(initial).gate, "B268");
assert.equal(clock(SWITCH), "14:03:12");
assert.equal(frame(decision).gate, "B155");
assert.equal(clock(frame(decision).now), "14:18:12");
assert.equal(tick(decision, 120), decision);
assert.deepEqual(
  quotes(frame(decision).now).map((q) => [q.minutes, clock(q.eta), q.margin]),
  [
    [20, "14:49:52", -292],
    [5, "14:34:52", 608],
    [0, "14:29:40", 920],
  ],
);
function replay(s, dt) {
  let seconds = 0;
  const phases = new Set();
  while (s.running && seconds < 200) {
    const t = frame(s);
    assert.ok(t.progress >= 0 && t.progress <= 1);
    assert.ok(t.now <= CUTOFF);
    phases.add(s.phase);
    s = tick(s, dt);
    assert.ok(t.now <= frame(s).now);
    seconds += dt;
  }
  assert.ok(seconds < 200, "playback never settled");
  return { s, seconds, phases: [...phases] };
}
for (const rate of [0.5, 1, 2, 4]) {
  const { s, seconds, phases } = replay(
    { ...initial, running: true, rate },
    0.05,
  );
  assert.deepEqual(phases, [
    "approach",
    "gate",
    "delay",
    "choice",
    "walk",
    "arrived",
    "checked",
  ]);
  assert.equal(s.phase, "boarded");
  assert.equal(s.coffee, 5);
  assert.equal(clock(frame(s).now), "14:34:58");
  assert.equal(frame(s).margin, 602);
  assert.equal(next(s), s);
  if (rate === 1) console.log("Automatic playback (s)", seconds.toFixed(1));
}
for (const [hold, recommendation] of [
  [0, 20],
  [900, 5],
  [1200, 0],
  [1800, undefined],
]) {
  const p = delayed(decision, hold);
  const options = quotes(frame(p).now);
  assert.equal(
    options.find((q) => q.margin >= BUFFER)?.minutes,
    recommendation,
  );
  for (const { minutes, eta } of options) {
    const selected = choose(p, minutes);
    assert.ok(
      frame(selected).route.every(
        (s) => s.kind !== "check" && s.kind !== "sec",
      ),
    );
    const { s } = replay(selected, 0.13);
    assert.equal(s.phase, eta < CUTOFF ? "arrived" : "missed");
    assert.equal(frame(s).now, Math.min(eta, CUTOFF));
    const viaJump = jump(selected, "arrived");
    assert.equal(viaJump.phase, s.phase);
    assert.equal(frame(viaJump).now, frame(s).now);
    assert.equal(viaJump.coffee, minutes);
    assert.equal(choose(s, 0), s);
    if (ended(s)) assert.equal(next(s), s);
    else assert.equal(next(next(s)).phase, "boarded");
  }
}
const borderline = delayed(decision, 900 + 920);
assert.equal(jump(choose(borderline, 0), "arrived").phase, "missed");
const expired = tick(
  { ...decision, running: true },
  CUTOFF - frame(decision).now,
);
assert.equal(expired.phase, "missed");
assert.equal(choose(expired, 0), expired);
assert.equal(jump(expired, "arrived").phase, "missed");
console.log(
  "Passed first-person story, 4 playback rates, 12 manual branches, jumps and cutoff.",
);

// Compare the output of the disconnected solver with independently generated
// production route snapshots at every step, not just the endpoint time.
const { readFileSync } = await import("node:fs");
const snapshot = JSON.parse(readFileSync("src/show/itinerary.json", "utf8"));
const { switchTraffic, decision: policy } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
for (const traffic of ["default", "busy"]) {
  const base = switchTraffic(initial, traffic);
  const delta = traffic === "busy" ? 298 : 0;
  const at = jump(base, "choice");
  assert.equal(frame(at).now, SWITCH + 900 + delta);
  assert.equal(switchTraffic(at, "busy"), at);
  assert.equal(policy(frame(at).now, at).best, delta ? 0 : 5);
  for (const preparation of [0, 180]) {
    const pending = { ...at, preparation };
    for (const coffee of [20, 5, 0]) {
      const planned = choose(pending, coffee);
      const rows = frame(planned).stages;
      const expected = snapshot.options[coffee];
      assert.equal(rows.length, expected.length);
      for (const [i, r] of rows.entries()) {
        const s = expected[i];
        for (const field of ["kind", "floor", "path_xz", "walk_s"])
          assert.deepEqual(r[field], s[field]);
        assert.equal(
          r.service_s,
          s.service_s +
            (s.kind === "security"
              ? delta
              : s.kind === "cafe"
                ? preparation
                : 0),
        );
      }
      const quote = policy(frame(at).now, pending).rows.find(
        (r) => r.minutes === coffee,
      );
      assert.equal(frame(planned).eta, quote.eta);
      assert.equal(
        frame(jump(planned, "arrived")).now,
        Math.min(quote.eta, CUTOFF),
      );
    }
  }
  const run = replay({ ...base, running: true, rate: 4 }, 0.05);
  assert.equal(run.s.phase, "boarded");
  assert.equal(run.s.coffee, delta ? 0 : 5);
}
const closed = { ...decision, closure: true };
assert.equal(policy(frame(closed).now, closed).best, 0);
assert.equal(choose(closed, 5), closed);
assert.equal(jump(closed, "arrived").coffee, 0);
console.log(
  "Verified offline graph against Live stages, traffic, packing, closure and replay.",
);
