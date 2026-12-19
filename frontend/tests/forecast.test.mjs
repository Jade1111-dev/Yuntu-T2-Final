// Optionally pass the path to GateMate/A3_wait/results/test_predictions.csv.gz.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const { outputFiles } = await build({
  entryPoints: ["src/decision/forecast.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { forecast, predictBoard } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
assert.deepEqual(
  ["default", "busy"].map((s) => {
    const { p50_s, p90_s, delta_s } = forecast(s);
    return [p50_s, p90_s, delta_s];
  }),
  [
    [420, 586, 0],
    [718, 992, 298],
  ],
);
const sample = forecast();
assert.ok(sample.label.includes("PHL"));
assert.ok(sample.attribution.includes("Henry Williams"));
assert.ok(!("truth" in sample));
sample.observations_min[0] = 99;
assert.equal(forecast().observations_min[0], 7);
assert.throws(() => forecast("invalid"));
assert.throws(() => predictBoard("D2", 450, 0, 20, [3, 3, 3, 3, 3, 3, 3]));
assert.throws(() => predictBoard("B", 450, 0, 20, [3, 3, 3, 3, 3, 3, NaN]));
let peak = 0;
function verify(station, minute, day, h, obs, med, high) {
  const [p50, p90] = predictBoard(station, minute, day, h, obs);
  peak = Math.max(peak, Math.abs(p50 - med * 60), Math.abs(p90 - high * 60));
  assert.ok(peak < 1e-8);
}
verify(
  "A-East",
  305,
  6,
  5,
  [12, 14, 12, 3, 3, 12, 3],
  12.328659405252347,
  13.34667855831199,
);
verify(
  "B",
  310,
  6,
  10,
  [4, 4, 4, 4, 4, 4, 4],
  4.001630781092365,
  5.052541466925193,
);
verify(
  "D/E",
  330,
  6,
  30,
  [5, 6, 5, 5, 5, 6, 5],
  5.632385510886365,
  10.217783985210392,
);
console.log(
  "A3 browser inference covers 3 sites, 4 horizons and two demo scenarios.",
);
if (process.argv[2]) {
  const [header, ...rows] = gunzipSync(readFileSync(process.argv[2]))
    .toString("utf8")
    .trim()
    .split(/\r?\n/);
  assert.equal(rows.length, 94608);
  const keys = header.split(",");
  for (const line of rows) {
    const row = line.split(",");
    const value = (k) => row[keys.indexOf(k)];
    const t = value("target");
    const minute = Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
    const weekday =
      (new Date(t.slice(0, 10) + "T00:00:00Z").getUTCDay() + 6) % 7;
    const observations = Array.from({ length: 7 }, (_, i) =>
      Number(value("lag" + i * 5)),
    );
    verify(
      value("station"),
      minute,
      weekday,
      Number(value("h")),
      observations,
      Number(value("p50")),
      Number(value("p90")),
    );
  }
  console.log(
    rows.length,
    "PHL holdout rows. Max absolute quantile error vs A3 reference (seconds)",
    peak,
  );
}
