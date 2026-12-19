import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

// Load the real plan, renderer, picking and camera without a WebGL context.
// Importing the modules must remain safe for the offline model export.
const { outputFiles } = await build({
  stdin: {
    contents: `
    export { Scene } from "three";
    export { layout } from "./src/indoor/plan";
    export { eyeLevel } from "./src/navigation/eye";
    export { undergroundLayer } from "./src/navigation/underground-layer";`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { Scene, layout, eyeLevel, undergroundLayer } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const t2 = layout();
const noop = () => {};
function scene(t, id) {
  const { x, z, f: floor } = t2.points.find((p) => p.id === id);
  const elements = new Set();
  const saved = [globalThis.document, globalThis.window];
  globalThis.window = {
    clearTimeout: noop,
    setTimeout() {
      throw Error("Paused scene requested animation");
    },
  };
  globalThis.document = {
    createElement: () =>
      Object.assign(new EventTarget(), {
        dataset: {},
        style: {},
        remove() {
          elements.delete(this);
        },
        getContext: () => ({
          createRadialGradient: () => ({ addColorStop: noop }),
          fillRect: noop,
        }),
      }),
  };
  const host = { append: (element) => elements.add(element) };
  const canvas = Object.assign(new EventTarget(), {
    dataset: {},
    focus: noop,
    setPointerCapture: noop,
  });
  const model = new Scene();
  const picks = [];
  const layer = undergroundLayer(
    host,
    canvas,
    { floor, t2 },
    model,
    (id) => picks.push(id),
    noop,
  );
  const eye = eyeLevel(canvas, noop, floor, noop, layer.tap);
  eye.set(true);
  const draw = ({
    position = [x, 0, z],
    crowd = "normal",
    width = 900,
    height = 640,
    lines = [],
    pins = [],
    clock = 0,
    paused = true,
  } = {}) => {
    const overlay = {
      traveler: position,
      lines,
      pins,
      highlighted: lines.at(-1) ?? [],
      progress: 1,
      underground: { crowd, clock, paused },
    };
    eye.resize(width, height);
    eye.align(overlay);
    layer.draw(overlay, eye.camera, width, height, false);
    return Object.fromEntries(
      [...elements]
        .filter((e) => !e.hidden)
        .map((e) => [e.dataset.undergroundHotspot, e]),
    );
  };
  t.after(() => {
    layer.dispose();
    eye.dispose();
    [globalThis.document, globalThis.window] = saved;
    assert.equal(elements.size, 0);
  });
  return { x, z, canvas, picks, draw, model, eye };
}
function pointer(canvas, type, x, y) {
  canvas.dispatchEvent(
    Object.assign(new Event(type), {
      pointerId: 1,
      button: 0,
      clientX: x,
      clientY: y,
      offsetX: x,
      offsetY: y,
    }),
  );
}
function coords(button) {
  return button.style.transform.match(/-?\d+(?=px)/g).map(Number);
}

for (const id of ["metro", "parking西", "parking东"]) {
  test(id + " 入口人物、点击、拖拽与人流档位", (t) => {
    const { canvas, picks, draw } = scene(t, id);
    for (const [width, height] of [
      [900, 640],
      [320, 720],
      [390, 844],
      [360, 350],
    ]) {
      const labels = draw({ width, height });
      assert.deepEqual(Object.keys(labels).sort(), ["staff", "traveler"]);
      const [a, b] = coords(labels.staff),
        [c] = coords(labels.traveler);
      assert.ok(
        a >= 45 && c <= width - 45 && c - a > 88 && b > 40 && b < height - 40,
      );
    }
    const labels = draw();
    const normal = Number(canvas.dataset.guests);
    assert.ok(normal > 0 && Number(canvas.dataset.staff) > 0);
    labels.traveler.dispatchEvent(new Event("click"));
    const [x, y] = coords(labels.staff);
    pointer(canvas, "pointerdown", x, y + 70);
    pointer(canvas, "pointerup", x, y + 70);
    pointer(canvas, "pointerdown", x, y + 70);
    pointer(canvas, "pointermove", x + 35, y + 70);
    pointer(canvas, "pointermove", x, y + 70);
    pointer(canvas, "pointerup", x, y + 70);
    assert.deepEqual(picks, ["underground:traveler", "underground:staff"]);
    draw({ crowd: "busy" });
    assert.ok(Number(canvas.dataset.guests) > normal);
    assert.deepEqual(Object.keys(draw({ crowd: "off" })), ["staff"]);
    assert.equal(canvas.dataset.guests, "0");
  });
  test(id + " 初检员与本次实际换层口", (t) => {
    const { x, z, draw, picks, canvas } = scene(t, id);
    const checkpoint = [x, 0, id === "metro" ? -13 : 50];
    const screenLine = [[x, 0, z], checkpoint];
    const { screen } = draw({ position: checkpoint, lines: [screenLine] });
    screen.dispatchEvent(new Event("click"));
    // Body of the checker at x+1.37, z+3.65 in the landing view.
    pointer(canvas, "pointerdown", 268, 360);
    pointer(canvas, "pointerup", 268, 360);
    assert.deepEqual(picks, ["underground:screen", "underground:screen"]);
    const transfer = [-54, 0, 82];
    const lines = [screenLine, [[-54, 0, 63], transfer]];
    const labels = draw({ position: transfer, lines });
    assert.equal(labels.transfer.textContent, "L1 直梯");
    labels.transfer.dispatchEvent(new Event("click"));
    assert.equal(picks.at(-1), "underground:transfer");
    assert.equal(draw({ position: [-36, 0, 82], lines }).transfer, undefined);
    assert.equal(
      draw({ position: [-36, 0, 82], pins: [{ id: "2", point: [-36, 0, 82] }] })
        .transfer.textContent,
      "T1 楼梯",
    );
  });
}
test("时钟来自 Live，暂停后场景的实例矩阵保持不变", (t) => {
  const { draw, model } = scene(t, "metro");
  const frame = (clock, paused) => {
    draw({ clock, paused });
    const mesh = model.children[0].children[0];
    return mesh.instanceMatrix.array.slice(0, mesh.count * 16);
  };
  const first = frame(5, false);
  const paused = frame(6, true);
  assert.notDeepEqual(first, paused);
  assert.deepEqual(frame(7, true), paused);
  assert.deepEqual(frame(5, false), first);
});
