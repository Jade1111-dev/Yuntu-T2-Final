import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/t2/proposalClock.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { forecast, gateRisk } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

const at = (time) => Date.parse("2026-12-20T" + time + "+08:00");
const gate = Object.freeze({
  arrival: "2026-12-20T13:25:40+08:00",
  margin_s: 4760,
  delta_s: 233,
  action: "route",
});
const frame = {
  clock: at("13:14:12"),
  eta: at("13:21:47"),
  cutoff: at("14:45"),
  buffer: 10,
  quotedSpent: 1692,
  spent: 1692,
};
const held = (s) => ({
  ...frame,
  clock: frame.clock + s * 1000,
  eta: frame.eta + s * 1000,
});

// Live, static planning and a paused clock agree initially.
assert.equal(gateRisk(0, 0), "late");
assert.equal(gateRisk(1, 0), "ok");
assert.equal(gateRisk(0, 10), "late");
assert.equal(gateRisk(599, 10), "tight");
assert.equal(gateRisk(600, 10), "ok");
assert.deepEqual(forecast(gate), forecast(gate, frame));
// A delayed flight-plan decision once displayed 13:25 even after 13:27.
assert.deepEqual(forecast(gate, held(770)), {
  arrival: at("13:38:30"),
  margin: 3990,
});
// All alternatives move together, even a shorter route.
const short = { ...gate, margin_s: 5113, delta_s: -120 };
assert.deepEqual(forecast(short, held(770)), {
  arrival: at("13:32:37"),
  margin: 4343,
});
assert.equal(forecast(gate, held(4160)).stale, undefined);
assert.equal(forecast(gate, held(4161)).stale, "risk");
assert.equal(forecast(short, held(4394)).stale, "risk"); // baseline crossed
const tight = { ...gate, margin_s: 599 };
assert.equal(forecast(tight, held(4161)).stale, undefined);
assert.equal(forecast(tight, held(4760)).stale, "risk"); // exact cutoff
assert.equal(forecast(gate, { ...held(4759), buffer: 0 }).stale, undefined);
assert.equal(forecast(gate, { ...held(4760), buffer: 0 }).stale, "risk");
assert.equal(forecast(tight, held(4761)).stale, "risk");
assert.equal(forecast(gate, held(5448)).stale, "closed");
const walking = { ...frame, spent: 1693 };
assert.equal(forecast(gate, walking).stale, "progress");
assert.equal(forecast({ ...gate, action: "hold" }, walking).stale, undefined);
assert.equal(forecast({ ...gate, delta_s: -999 }, frame).stale, "progress");
assert.equal(
  forecast(gate, { ...frame, quotedSpent: undefined }).stale,
  "progress",
);
console.log(
  "Passed Live proposal clock, movement, risk transitions and cutoff.",
);
