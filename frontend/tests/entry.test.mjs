import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export {entryProgress} from "./src/simulation/entry";
      export {serviceState} from "./src/simulation/progress";
      export {timed} from "./src/t2/trip";
      export {initialLive, liveRoute, liveReducer, liveView} from "./src/t2/live";
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const {
  entryProgress,
  serviceState,
  timed,
  initialLive,
  liveRoute,
  liveReducer,
  liveView,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

function stage(kind, walk_s, service_s, extra = {}) {
  return {
    kind,
    name: kind,
    floor: "B1",
    path_xz: [
      [0, 0],
      [4, 2],
    ],
    walk_s,
    service_s,
    ...extra,
  };
}

for (const [floor, approach, walk, targets] of [
  ["B1", 36, 256, [36, 66, 96, 352, 400]],
  ["B2", 162, 237, [162, 192, 222, 459, 507]],
]) {
  test(floor + " 入口与 Live 共用行程时间，初检不完成正式安检", () => {
    const stages = timed([
      stage("screen", approach, 60, { floor }),
      stage("escalator", walk, 48, { floor, next_floor: "1F" }),
      stage("security", 100, 240, { floor: "3F" }),
    ]);
    const leg = {
      departure_at: new Date(0).toISOString(),
      arrival_at: new Date(90000).toISOString(),
      origin: { id: "home" },
      destination: { id: "t2" },
    };
    let live = initialLive(liveRoute(leg, 120000, stages, false));
    function act(type, payload = {}) {
      live = liveReducer(live, { type, ...payload, at: 0 });
      return liveView(live);
    }
    act("begin");
    act("suspend", { value: true });
    let view = act("seek", { seconds: 120 });
    const current = () =>
      entryProgress(stages, view.spent - view.indoor, floor);
    const labels = [
      "前往初检口",
      "放置随身行李",
      "取回行李并通过初检",
      "前往扶梯",
      "乘扶梯到 1F",
    ];
    for (const [i, target] of targets.entries()) {
      const step = current();
      assert.equal(step.next.label, labels[i]);
      assert.equal(step.next.target, target);
      assert.equal(
        step.screenState,
        ["pending", "active", "active", "done", "done"][i],
      );
      assert.equal(step.transferState, i < 4 ? "pending" : "active");
      view = act("seek", { seconds: view.indoor + step.next.target });
      assert.equal(view.clock, 120000 + target * 1000);
      assert.equal(
        serviceState(stages, "sec", view.spent - view.indoor).state,
        "pending",
      );
    }
    assert.equal(current().transferState, "done");
    assert.equal(current().next, undefined);
    assert.equal(view.stageIndex, 2);
    view = act("seek", { seconds: view.indoor + targets[1] - 0.25 });
    assert.equal(current().next.target, targets[1]);
    view = act("seek", { seconds: view.indoor + targets[1] });
    assert.equal(current().next.target, targets[2]);
  });
}

test("中途停留、跨楼层和前置服务不得越过，纯步行可衔接", () => {
  const screen = stage("screen", 10, 60);
  const lift = stage("lift", 10, 90, { next_floor: "3F" });
  const stop = stage("wc", 10, 60, { name: "卫生间", stop_id: "wc1" });
  const stages = timed([screen, stop, stage("walk", 5, 0), lift]);
  for (const t of [70, 85, 139.99]) {
    const state = entryProgress(stages, t, "B1");
    assert.equal(state.next, undefined);
    assert.match(state.blocked, /卫生间/);
  }
  assert.equal(entryProgress(stages, 140, "B1").next.target, 155);
  assert.equal(entryProgress(stages, 155, "B1").next.target, 245);
  for (const before of [
    stage("walk", 5, 0, { floor: "B2" }),
    stage("walk", 5, 0, { stop_id: "x" }),
    stage("security", 10, 60),
    stage("walk", 10, 2),
  ]) {
    const state = entryProgress(timed([before, screen, lift]), 0, "B1");
    assert.equal(state.next, undefined);
    assert.ok(state.blocked);
  }
  for (const t of [-1, NaN, Infinity])
    assert.equal(entryProgress(stages, t, "B1").next, undefined);
  assert.equal(entryProgress(stages, 0, "B2").next, undefined);
  assert.equal(
    entryProgress(timed([stage("security", 0, 90)]), 0, "B1").screenState,
    "absent",
  );
});

test("换口后保留已做部分，按同一个初检口抵扣，缺少初检时只推进现有换层", () => {
  const transfer = stage("stairs", 15, 90, { next_floor: "1F" });
  const prefix = stage("walk", 10, 40, { name: "初检口" });
  const resume = stage("screen", 5, 20, { name: "初检口" });
  const stages = timed([prefix, stage("relocate", 10, 0), resume, transfer]);
  assert.equal(entryProgress(stages, 60, "B1").next.target, 65);
  assert.equal(entryProgress(stages, 65, "B1").next.target, 85);
  assert.equal(entryProgress(stages, 85, "B1").next.label, "前往楼梯");
  assert.equal(entryProgress(stages, 100, "B1").next.label, "走楼梯到 1F");
  const other = timed([prefix, { ...resume, path_xz: [[3, 3]] }, transfer]);
  assert.equal(entryProgress(other, 55, "B1").next.target, 65);
  const suffix = entryProgress(timed([prefix, transfer]), 50, "B1");
  assert.equal(suffix.screenState, "absent");
  assert.equal(suffix.next.target, 65);
});

test("路网中 B1、B2 全部入口组合的动作严格前进，到本次换层终点停止", () => {
  const graph = JSON.parse(
    readFileSync("../backend/navigation/t2-graph.json", "utf8"),
  );
  const modes = { lift: "乘直梯", stairs: "走楼梯", escalator: "乘扶梯" };
  const seen = new Set();
  for (const [key, procedure] of Object.entries(graph.procedures)) {
    const floor = key.split("/")[1];
    if (!["B1", "B2"].includes(floor)) continue;
    // Use controlled walk times. Live owns speed and ETA.
    const stages = timed(
      procedure.slice(1, 3).map(({ poi, service, next, path }) => {
        const { kind, name, f } = graph.instructions[poi];
        return stage(kind, 10, service, {
          floor: f,
          name,
          next_floor: next,
          path_xz: path,
        });
      }),
    );
    const transfer = stages[1];
    seen.add(floor + transfer.kind);
    let t = 0;
    for (const kind of ["screen", "screen", "screen", "transfer", "transfer"]) {
      const { next } = entryProgress(stages, t, floor);
      assert.equal(next.kind, kind, key);
      assert.ok(next.target > t, key);
      t = next.target;
      if (t === transfer.end)
        assert.equal(
          next.label,
          modes[transfer.kind] + "到 " + transfer.next_floor,
          key,
        );
    }
    assert.equal(t, transfer.end, key);
    assert.equal(entryProgress(stages, t, floor).next, undefined, key);
  }
  assert.equal(seen.size, 6);
});
