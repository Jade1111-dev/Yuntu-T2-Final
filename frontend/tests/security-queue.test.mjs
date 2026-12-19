import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

// Replay the same graph with the shorter I1/D1 timing instead of D2.
// The anchor is expressed in elapsed seconds in the Live export.
const fixture = JSON.parse(readFileSync("src/show/itinerary.json", "utf8"));
fixture.anchor -= 180;
for (const path of [fixture.initial, ...Object.values(fixture.options)]) {
  const lane = path.find((step) => step.kind === "security");
  lane.service_s = 360;
  lane.queue_s = 300;
}
const { outputFiles } = await build({
  entryPoints: ["src/show/graph.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [
    {
      name: "short-lane",
      setup(builder) {
        builder.onLoad({ filter: /itinerary\.json$/ }, () => ({
          contents: JSON.stringify(fixture),
          loader: "json",
        }));
      },
    },
  ],
});
const { solveGraph } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
for (const traffic of ["default", "busy", "default"]) {
  const { originalStages, reroutes } = solveGraph(traffic, 0);
  const delta = traffic === "busy" ? 298 : 0;
  for (const path of [originalStages, ...Object.values(reroutes)]) {
    const lane = path.find((step) => step.kind === "security");
    assert.equal(lane.service_s, 360 + delta);
    assert.equal(lane.queue_s, 300 + delta);
  }
}
console.log(
  "Verified offline traffic changes preserve the shorter lane baseline.",
);
