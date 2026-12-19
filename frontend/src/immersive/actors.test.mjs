// From frontend, run node src/immersive/actors.test.mjs. Exercise actual
// instanced transforms without requiring a WebGL-capable runner.
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/immersive/life.js"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  packages: "external",
});
const source = bundle.outputFiles[0].text.replace(
  'from "three"',
  "from " + JSON.stringify(import.meta.resolve("three")),
);
const { life } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

const batches = [];
globalThis.document = {
  createElement: () => ({
    getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {},
    }),
  }),
};
const update = life({
  add(...objects) {
    batches.push(...objects.filter((o) => o.isInstancedMesh));
  },
});
delete globalThis.document;
assert.ok(batches.length);
function render(step, mode, time, service, [x, z] = step.path_xy.at(-1)) {
  const counts = update(step.floor, { x, z }, time, step, mode, service);
  for (const mesh of batches)
    assert.ok(mesh.count <= mesh.instanceMatrix.count);
  return counts;
}
const snapshot = () =>
  batches.map((mesh) => mesh.instanceMatrix.array.slice(0, 16 * mesh.count));
const hall = {
  floor: 3,
  kind: "check",
  path_xy: [
    [-14, 161.9],
    [-35.65, 131.95],
  ],
  yaw: 0,
};
const atStart = (mode, time = 0) =>
  render(hall, mode, time, undefined, hall.path_xy[0]);
const normal = atStart("normal");
const frozen = snapshot();
assert.ok(normal.guests > 0 && normal.staff > 0);
assert.ok(atStart("busy").guests > normal.guests);
assert.equal(atStart("off").guests, 0);
atStart("normal");
assert.deepEqual(snapshot(), frozen);
atStart("normal", 2);
assert.notDeepEqual(snapshot(), frozen);

for (const step of [
  hall,
  {
    floor: 3,
    kind: "check",
    path_xy: [
      [-78.42, 120],
      [-78.42, 110.6],
    ],
    yaw: Math.PI / 2,
  },
  {
    floor: 3,
    kind: "sec",
    path_xy: [
      [-111, -32],
      [-111, -40.3],
    ],
    yaw: 0,
  },
]) {
  const { staff, guests } = render(step, "off", 9, 0);
  assert.ok(staff > 0);
  assert.equal(guests, 0);
  const start = snapshot();
  render(step, "off", 9, 2 / 3);
  const service = snapshot();
  assert.notDeepEqual(service, start);
  render(step, "off", 9, 0);
  assert.deepEqual(snapshot(), start);
  render(step, "off", 9, 2 / 3);
  assert.deepEqual(snapshot(), service);
  if (step.kind === "sec") {
    render(step, "off", 9, 1);
    assert.notDeepEqual(snapshot(), service);
  }
}
console.log(
  "OK: three crowd levels, frozen motion, counter, kiosk and security gestures.",
);
