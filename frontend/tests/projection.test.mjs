import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export {projectStages} from "./src/immersive/projection";
      export {route} from "./src/immersive/route";
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { projectStages, route } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const graph = JSON.parse(
  readFileSync("../backend/navigation/t2-graph.json", "utf8"),
);
const story = JSON.parse(readFileSync("src/show/itinerary.json", "utf8"));

function timed(stages) {
  let end = 0;
  return stages.map((s) => {
    const start = end;
    end += s.walk_s + s.service_s;
    return { ...s, start, end };
  });
}
function checkJoins(stages, steps) {
  assert.equal(steps.length, stages.length);
  steps.forEach((step, i) => {
    if (!step) return;
    const prior = steps[i - 1];
    assert.equal(step.floor + "F", stages[i].floor);
    if (prior) {
      assert.equal(step.floor, prior.to_floor ?? prior.floor);
      assert.deepEqual(
        step.path_xy[0],
        prior.exit_xy ?? prior.path_xy.at(-1),
        step.name,
      );
    }
    assert.ok(
      step.path_xy.length > 0 && step.path_xy.flat().every(Number.isFinite),
    );
    assert.ok(Number.isFinite(step.yaw));
  });
}

test("42 号门、G10、D2 与 B268 按 Live 顺序落在精细模型上", () => {
  const stages = timed(story.initial);
  const before = structuredClone(stages);
  const steps = projectStages(stages);
  checkJoins(stages, steps);
  assert.deepEqual(stages, before);
  assert.deepEqual(
    steps.map((s) => s.kind),
    ["walk", "walk", "walk", "check", "sec", "lift", "walk", "gate"],
  );
  assert.deepEqual(steps[0].path_xy[0], [-153, 164]);
  assert.deepEqual(steps[3].path_xy.at(-1), [-78.42, 110.6]);
  assert.deepEqual(steps[4].path_xy.at(-1), [-111, -40.3]);
  assert.equal(steps.at(-1).name, "B268");
  assert.equal(steps.at(-1).floor, 2);
});

test("2F 途中换口，三种咖啡决策都保留已经走过的精确位置", () => {
  const stages = timed(story.initial);
  const i = stages.findIndex(
    (s) => s.start <= story.anchor && story.anchor < s.end,
  );
  const progress = (story.anchor - stages[i].start) / stages[i].walk_s;
  assert.ok(progress > 0 && progress < 1);
  const first = projectStages(stages);
  const { x, z } = route(first[i]).pose(progress);
  let previous = first;
  for (const minutes of [0, 5, 20, 0]) {
    const changed = timed(story.options[minutes]);
    const steps = projectStages(changed, previous);
    checkJoins(changed, steps);
    assert.deepEqual(steps.slice(0, i), first.slice(0, i));
    assert.equal(changed[i].kind, "walk");
    const [a, b] = steps[i].path_xy.at(-1);
    assert.ok(Math.hypot(x - a, z - b) < 1e-6);
    const cafes = steps.filter((s) => s.kind === "shop");
    assert.equal(cafes.length, minutes ? 1 : 0);
    if (minutes) assert.deepEqual(cafes[0].path_xy.at(-1), [-25, -131.18]);
    assert.equal(steps.at(-1).name, "B155");
    assert.equal(steps.at(-1).floor, 4);
    previous = steps;
  }
});

test("四种起点与所有登机口保持楼层和几何连续，仅缺少模型的区域回退", () => {
  const unavailable = new Set(
    "A60 A61 A62 A63 A64 A65 A66 A67 A68 A69 A70 A144 A155 A156 A157 A162 A163 A164 A165 A166 A167".split(
      " ",
    ),
  );
  const refs = Object.entries(graph.gate_floors);
  assert.equal(refs.length, 108);
  for (const [id, floor] of refs) {
    for (const origin of ["3F", "1F", "B1", "B2"]) {
      const key = [id[0], origin, 0, 0, 0, graph.gate_islands[id], floor].join(
        "/",
      );
      const prefix = graph.procedures[key];
      const pier =
        graph.piers[id + "/" + graph.instructions[prefix.at(-1).poi].id];
      const stages = timed(
        [...prefix.slice(1), ...pier].map((p) => {
          const { kind, name, f } = graph.instructions[p.poi];
          return {
            kind,
            name,
            floor: f,
            next_floor: p.next,
            path_xz: p.path,
            walk_s: 50,
            service_s: p.service,
          };
        }),
      );
      const steps = projectStages(stages);
      checkJoins(stages, steps);
      stages.forEach((stage, i) => {
        const skip =
          stage.floor.startsWith("B") ||
          (unavailable.has(id) && ["wait", "gate"].includes(stage.kind));
        assert.equal(steps[i] === null, skip, key + " " + stage.name);
      });
      if (!unavailable.has(id))
        assert.equal(steps.at(-1).name, id.split(",")[0]);
    }
  }
});

test("安检前在转角后调整路线，保留小数秒位置且不提前越过安检", () => {
  const stages = timed(story.initial);
  const i = stages.findIndex((s) => s.kind === "security");
  const leg = stages[i],
    path = leg.path_xz;
  const [a, b] = path.slice(-2);
  const cut = [...path.slice(0, -1), a.map((n, j) => n + (b[j] - n) * 0.373)];
  const distance = (ps) =>
    ps
      .slice(1)
      .reduce(
        (sum, [x, z], j) => sum + Math.hypot(x - ps[j][0], z - ps[j][1]),
        0,
      );
  const progress = distance(cut) / distance(path);
  const played = Math.floor(progress * leg.walk_s);
  const history = {
    kind: "walk",
    name: "已走路段",
    floor: leg.floor,
    path_xz: cut,
    walk_s: played,
    service_s: 0,
  };
  const updated = timed([
    ...stages.slice(0, i),
    history,
    { ...leg, path_xz: [cut.at(-1), b], walk_s: leg.walk_s - played },
    ...stages.slice(i + 1),
  ]);
  const old = projectStages(stages);
  const { x, z } = route(old[i]).pose(progress);
  const steps = projectStages(updated, old);
  checkJoins(updated, steps);
  const [u, v] = steps[i + 1].path_xy[0];
  assert.ok(Math.hypot(x - u, z - v) < 1e-6);
  assert.equal(steps[i].kind, "walk");
  assert.equal(steps[i + 1].kind, "sec");
  assert.equal(steps[i + 2].kind, "lift");
});

test("未建模的设施交还 Live，后续值机和安检继续显示", () => {
  const stages = timed(story.initial);
  const desk = stages.findIndex((s) => s.kind === "checkin");
  const stop = {
    ...stages[desk],
    kind: "wc",
    name: "洗手间",
    stop_id: "3F-test",
  };
  const inserted = timed([
    ...stages.slice(0, desk),
    stop,
    ...stages.slice(desk),
  ]);
  const projected = projectStages(inserted);
  assert.equal(projected[desk], null);
  assert.equal(projected[desk + 1].kind, "check");
  assert.equal(projected[desk + 2].kind, "sec");
  checkJoins(inserted, projected);
});
