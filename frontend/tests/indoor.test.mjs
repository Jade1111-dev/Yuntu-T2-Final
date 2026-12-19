import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { build } from "esbuild";
const result = await build({
  entryPoints: ["src/indoor/plan.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const {
  plan,
  defaults,
  gates,
  gateIslands,
  gateFloor,
  lookup,
  floors,
  lanes,
  islands,
  islandX,
  splitXs,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(result.outputFiles[0].contents).toString("base64")
);
const reference = JSON.parse(
  readFileSync("../backend/navigation/t2-reference-gates.json", "utf8"),
);
const graph = JSON.parse(
  readFileSync("../backend/navigation/t2-graph.json", "utf8"),
);
assert.equal(gates.length, 108);
for (const [floor, refs] of Object.entries(reference))
  for (const ref of refs) {
    const gate = lookup(ref);
    assert.equal(gate.floor, floor, ref);
    assert.equal(graph.gate_floors[gate.ref], floor, ref);
  }
assert.equal(gateFloor("A145"), gateFloor("B156"));
assert.notEqual(gateFloor("B155"), gateFloor("B156"));
assert.equal(lookup("B256").ref, "B255,B256");
assert.equal(lookup("B270").ref, "B269,270");
assert.equal(lookup("B211"), undefined);
assert.equal(Object.keys(gateIslands).length, gates.length);
assert.equal(gateIslands.B268, "G");
assert.equal(gateIslands[lookup("B270").ref], "G");
assert.equal(gateIslands.A60, "K");
assert.equal(gateIslands.A173, "Q");
assert.equal(gateIslands.B171, "C");
assert.equal(gateIslands.B279, "J");
let checked = 0;
function check(p) {
  const r = plan(p),
    ss = r.steps;
  assert.equal(r.error, "");
  if (p.counter === "auto" && r.hasCounter)
    assert.equal(r.counter.group, gateIslands[p.gate]);
  assert.equal(ss.at(-1).poi.ref, p.gate);
  assert.equal(ss.at(-1).poi.kind, "board");
  assert.equal(ss.at(-1).poi.f, gateFloor(p.gate));
  const pos = (k) => ss.findIndex((s) => s.poi.kind === k);
  assert.equal(ss.filter((s) => s.poi.kind === "screen").length, 1);
  assert.ok(pos("screen") < pos("security"));
  for (const step of ss.filter((s) => s.next)) {
    assert.equal(
      step.poi.kind,
      p.accessible ? "lift" : p.stairs ? "stairs" : "escalator",
    );
  }
  const transfers = ss.slice(pos("security") + 1).filter((step) => step.next);
  assert.equal(transfers.length, r.air === "3F" ? 0 : 1);
  if (transfers.length) assert.equal(transfers[0].next, r.air);
  assert.equal(pos("border") >= 0, r.intl);
  if (r.intl)
    assert.ok(
      pos("customs") < pos("border") && pos("border") < pos("security"),
    );
  assert.ok(
    pos("security") < pos("wait") &&
      pos("wait") < pos("gate") &&
      pos("gate") < pos("board"),
  );
  assert.equal(
    ss.some((s) => s.poi.id === r.counter.id),
    !p.online || p.bag || r.intl,
  );
  if (p.accessible) assert.equal(pos("escalator"), -1);
  assert.equal(
    ss.some((s) => p.closed.includes(s.poi.group)),
    false,
  );
  for (let i = 0; i < ss.length; i++) {
    const { poi, path, start, end } = ss[i];
    if (i > 0) {
      const prev = ss[i - 1];
      assert.equal(prev.next || prev.poi.f, poi.f);
      const from = prev.next
        ? r.points.find((t) => t.f === prev.next && t.group === prev.poi.group)
        : prev.poi;
      assert.deepEqual(path[0], [from.x, from.z]);
      assert.equal(start, prev.end);
    }
    assert.ok(end >= start);
    for (let j = 1; j < path.length; j++) {
      const [x, z] = path[j - 1],
        [u, v] = path[j];
      if (
        poi.f === "3F" &&
        x < 154 &&
        Math.min(z, v) < 5 &&
        Math.max(z, v) > 5
      ) {
        assert.equal(x, u);
        assert.ok(
          splitXs.includes(Math.abs(x)),
          "walk through the queue entrance",
        );
      }
      for (const a of [
        ...r.areas.filter((a) => a.f === poi.f),
        ...(poi.f === "3F" ? desks : []),
      ]) {
        if (
          Math.min(x, u) >= a.x + a.w / 2 ||
          Math.max(x, u) <= a.x - a.w / 2 ||
          Math.min(z, v) >= a.z + a.d / 2 ||
          Math.max(z, v) <= a.z - a.d / 2
        )
          continue;
        for (let k = 0; k <= 100; k++)
          if (
            Math.abs(x + ((u - x) * k) / 100 - a.x) < a.w / 2 &&
            Math.abs(z + ((v - z) * k) / 100 - a.z) < a.d / 2
          )
            assert.fail([a.id, poi.id, x, z, u, v].join(","));
      }
    }
  }
  checked++;
}
const desks = islands.map((bank) => ({
  id: bank,
  x: islandX(bank),
  z: 39,
  w: 8,
  d: 38,
}));
for (const { ref: gate } of gates)
  for (const origin of ["B2", "B1", "1F", "3F"])
    for (const bag of [true, false])
      for (const online of [true, false])
        for (const accessible of [true, false]) {
          const p = { ...defaults, gate, origin, bag, online, accessible };
          check(p);
          const r = plan(p);
          const stops = r.points
            .filter((q) => q.optional && r.possible(q))
            .map((q) => q.id);
          assert.equal(stops.includes("4F-main"), r.intl && r.air === "4F");
          check({
            ...p,
            stops,
            counter: r.counters.at(-1).id,
            closed: ["L2", "L4", "L6"],
          });
        }
for (const origin of ["B2", "B1", "1F", "3F"]) {
  for (const counter of islands) {
    const gate = counter < "K" ? "B251" : "A152";
    for (const mode of [{ stairs: true }, { accessible: true }, {}]) {
      const p = { ...defaults, ...mode, origin, gate, counter };
      check(p);
      const r = plan(p);
      assert.equal(r.counter.group, counter);
      const start = r.steps.findIndex((s) => s.poi === r.counter);
      const end = r.steps.findIndex((s) => s.poi.kind === "security");
      assert.ok(start > 0 && end > start);
      assert.ok(
        r.steps.slice(start + 1, end + 1).reduce((m, s) => m + s.m, 0) > 220,
      );
    }
  }
}
const accessible = { ...defaults, accessible: true, gate: "A168" };
assert.equal(
  plan({ ...accessible, gate: "A145", closed: ["L5", "L6"] }).error,
  "",
);
assert.ok(plan({ ...accessible, gate: "B155", closed: ["L7", "L8"] }).error);
assert.ok(plan({ ...accessible, closed: ["L1", "L2"] }).error);
assert.ok(plan({ ...accessible, closed: ["L5", "L6"] }).error);
assert.ok(
  plan({ ...accessible, closed: ["L5"] }).steps.some(
    (s) => s.poi.group === "L6",
  ),
);
assert.equal(
  plan({ ...defaults, gate: "B250", online: true }).counter.kind,
  "bag",
);
console.log(
  "Indoor regression passed for " +
    checked +
    " trips and " +
    gates.length +
    " boarding positions.",
);
const geometry = await build({
  entryPoints: ["src/indoor/terminal.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const {
  stands,
  floorOutline,
  floorHoles,
  inFloor,
  airsideArea,
  corridorsFor,
  dist,
  mix,
  projection,
  walk,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(geometry.outputFiles[0].contents).toString("base64")
);
function inside([x, z], polygon) {
  let yes = false;
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i];
    if (
      a[1] > z !== b[1] > z &&
      x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]
    )
      yes = !yes;
  }
  return (
    yes ||
    polygon
      .slice(1)
      .some((b, i) => dist(projection(polygon[i], b, [x, z]), [x, z]) < 0.001)
  );
}
function within(a, b, floor) {
  for (let j = 0; j <= 100; j++)
    assert.ok(
      inFloor(mix(a, b, j / 100), floor),
      JSON.stringify([floor, a, b]),
    );
}
const model = plan(defaults);
assert.equal(floors.length, 6);
assert.equal(islands.length, 13);
assert.equal(new Set(model.points.map((p) => p.id)).size, model.points.length);
assert.equal(
  model.points.filter((p) => p.kind === "security").length,
  2 * lanes.length,
);
for (const bank of islands)
  assert.equal(model.points.filter((p) => p.group === bank).length, 24);
for (const f of floors) {
  const onFloor = model.points.filter((p) => p.f === f);
  for (const kind of ["lift", "stairs", "escalator", "wheelchair"])
    assert.ok(
      onFloor.some((p) => p.kind === kind),
      f + " " + kind,
    );
  for (const p of onFloor) assert.ok(inFloor([p.x, p.z], f), p.id);
}
console.log(model.points.length, "points on", floors.length, "floors");
for (const a of model.areas) {
  const { x, z, w, d } = a;
  const aFloor = a.f;
  const corners = [
    [x - w / 2, z - d / 2],
    [x + w / 2, z - d / 2],
    [x + w / 2, z + d / 2],
    [x - w / 2, z + d / 2],
  ];
  corners.forEach((a, i) => within(a, corners[(i + 1) % 4], aFloor));
}
assert.notDeepEqual(floorOutline("2F"), floorOutline("4F"));
assert.deepEqual(
  ["2F", "3F", "4F"].map((f) => floorHoles(f).length),
  [3, 0, 1],
);
for (const f of floors) {
  for (const [a, b] of corridorsFor(f)) within(a, b, f);
  for (const hole of floorHoles(f)) {
    for (const p of hole) assert.ok(inside(p, floorOutline(f)));
    assert.equal(inFloor(mix(hole[0], hole[2], 0.5), f), false);
  }
}
for (const g of stands) {
  const p = model.points.find((p) => p.id === "board" + g.ref);
  assert.equal(p.f, g.floor);
  assert.deepEqual([p.x, p.z], g.pos);
  assert.equal(airsideArea(g.floor, p.x, p.z), g.ref[0], g.ref);
  within(g.foot, g.pos, g.floor);
}
for (const f of ["1F", "2F", "3F", "4F"]) {
  for (const p of model.points.filter((p) => p.f === f)) {
    const a = [p.x, p.z],
      area = airsideArea(f, ...a);
    if (!area) continue;
    const line = walk(f, area, a, a);
    within(a, line[0], f);
  }
}
for (const routes of [graph.procedures, graph.piers]) {
  const unique = new Set();
  for (const steps of Object.values(routes))
    for (const { path, poi } of steps) {
      const { f } = graph.instructions[poi];
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1],
          b = path[i];
        const key = [f, ...a, ...b].join("/");
        if (unique.has(key)) continue;
        unique.add(key);
        within(a, b, f);
      }
    }
}
console.log(
  "Verified Walk bindings, accessible transfers, floor silhouettes, atrium openings and route segments.",
);
