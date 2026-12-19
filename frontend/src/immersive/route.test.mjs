// Run from the frontend directory with node src/immersive/route.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const story = JSON.parse(
  readFileSync(new URL("../show/itinerary.json", import.meta.url), "utf8"),
);
const result = await build({
  stdin: {
    contents:
      'export * from "./src/immersive/route";export * from "./src/immersive/projection"',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  packages: "external",
});
const source = result.outputFiles[0].text.replace(
  'from "three"',
  "from " + JSON.stringify(import.meta.resolve("three")),
);
const { route, angle, projectStages } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const near = (a, b) =>
  assert.ok(Math.abs(a - b) < 1e-5, a + " differs from " + b);
const distance = ([x, z], [u, v]) => Math.hypot(x - u, z - v);
const initial = projectStages(story.initial);
const legs = [
  ...initial,
  ...Object.values(story.options).flatMap((plan) =>
    projectStages(plan, initial),
  ),
];
for (const step of legs) {
  const walk = route(step);
  const length = step.path_xy
    .slice(1)
    .reduce((sum, v, i) => sum + distance(step.path_xy[i], v), 0);
  near(walk.length, length);
  const end = walk.pose(1);
  near(angle(end.yaw - step.yaw), 0);
  let covered = 0;
  // At every vertex the traveller and route ribbon must meet, including after
  // near-collinear short segments and the final turn toward a boarding sign.
  for (let i = 0; i < step.path_xy.length; i++) {
    if (i) covered += distance(step.path_xy[i], step.path_xy[i - 1]);
    const { x, z } = walk.pose(covered / walk.length);
    near(distance([x, z], step.path_xy[i]), 0);
  }
  for (let i = 0; i <= 100; i++) {
    const pose = walk.pose(i / 100);
    assert.ok(Object.values(pose).every(Number.isFinite));
    near(pose.s, (walk.length * i) / 100);
  }
  walk.geometry.dispose();
}
const bend = route({
  ...legs[0],
  path_xy: [
    [0, 0],
    [0, 0],
    [0, -12],
    [5, -12],
  ],
});
near(bend.pose(-1).s, 0);
near(bend.pose(NaN).s, 0);
near(bend.pose(0.5).z, -8.5);
near(bend.pose(1.2).x, 5);
bend.geometry.dispose();
const waiting = route({ ...legs[0], path_xy: [[3, 5]], yaw: Math.PI });
near(waiting.pose(0).z, 5);
near(waiting.pose(0).yaw, Math.PI);
waiting.geometry.dispose();
assert.throws(() => route({ ...legs[0], path_xy: [] }));
console.log(
  "Verified 3D walking distance and camera alignment for",
  legs.length,
  "T2 route segments.",
);
