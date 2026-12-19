import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/navigation/eye.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { eyeLevel } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

function scene(floor) {
  const canvas = new EventTarget();
  let turned = false;
  const eye = eyeLevel(
    canvas,
    () => {},
    floor,
    (v) => {
      turned = v;
    },
  );
  const { camera } = eye;
  eye.set(true);
  return {
    eye,
    turned: () => turned,
    facing: () => camera.getWorldDirection(camera.position.clone()),
    press(code) {
      canvas.dispatchEvent(Object.assign(new Event("keydown"), { code }));
    },
  };
}

test("无行程时从停车场、地铁站向入口平视，不生成导航箭头", () => {
  for (const [floor, x, z] of [
    ["B2", -96, -23],
    ["B2", 96, -23],
    ["B1", 0, -29],
  ]) {
    const { eye, facing } = scene(floor);
    eye.align({ highlighted: [], traveler: [x, 0, z] });
    const p = eye.camera.position;
    assert.deepEqual([p.x, p.z], [x, z]);
    assert.ok(p.y > 1.5 && p.y < 2);
    assert.ok(facing().z > 0.98);
    assert.equal(eye.layer.visible, false);
    eye.dispose();
  }
});

test("同一坐标上往返时按行程进度换向，环视和回正不移动旅客", () => {
  const { eye, facing, turned, press } = scene("B2");
  const leg = {
    traveler: [-96, 0, -13],
    highlighted: [
      [-96, 0, -23],
      [-96, 0, -3],
      [-96, 0, -23],
    ],
  };
  const before = structuredClone(leg);
  eye.align({ ...leg, progress: 0.25 });
  const origin = eye.camera.position.clone();
  assert.ok(facing().z > 0.98);
  assert.equal(eye.layer.visible, true);
  eye.align({ ...leg, progress: 0.75 });
  assert.ok(facing().z < -0.98);
  const heading = facing();
  press("ArrowRight");
  eye.align({ ...structuredClone(leg), progress: 0.75 });
  assert.ok(turned());
  assert.ok(facing().distanceTo(heading) > 0.1);
  press("KeyR");
  eye.align({ ...leg, progress: 0.75 });
  assert.equal(turned(), false);
  assert.ok(facing().distanceTo(heading) < 1e-6);
  assert.deepEqual(eye.camera.position, origin);
  assert.deepEqual(leg, before);
  eye.dispose();
});
