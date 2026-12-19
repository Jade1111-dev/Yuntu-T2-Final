// Derive the routing graph from the same T2 plan the renderer uses. Public
// procedures and airside pier paths join at a named, aligned landing.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const dir = "src/indoor/";
const bundle = await build({
  stdin: {
    contents:
      'export * from "./src/indoor/plan"; export { corridorsFor } from "./src/indoor/terminal";',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const {
  defaults,
  gates,
  departureIslands,
  gateIslands,
  plan,
  layout,
  doorXs,
  splitXs,
  floors,
  floorOutline,
  corridorsFor,
  floorHoles,
  islands,
  islandX,
  lanes,
  publicAisle,
} = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const hash = createHash("sha256");
for (const file of [
  "architecture.ts",
  "mobility.ts",
  "terminal.ts",
  "osm.json",
  "plan.ts",
])
  hash.update(readFileSync(dir + file));
const routes = new Map(),
  procedures = {},
  piers = {},
  instructions = {};
const uniq = (target, key, data) => {
  if (target[key] && JSON.stringify(target[key]) !== JSON.stringify(data))
    throw Error("Ambiguous " + key);
  target[key] = data;
};
const round = (x) => Math.round(x * 10000) / 10000;

function encode(step) {
  const { id, f, kind, minutes } = step.poi;
  const info = { id, f, kind, name: step.name, desc: step.desc };
  const key = JSON.stringify(info);
  if (!routes.has(key)) {
    const index = String(routes.size);
    routes.set(key, index);
    instructions[index] = info;
  }
  // The target is arrival at the scanner. Waiting, scanning and boarding
  // after arrival do not consume any of the pre-cutoff allowance.
  return {
    poi: routes.get(key),
    path: step.path.map((pt) => pt.map(round)),
    service: ["gate", "wait"].includes(kind) ? 0 : Math.round(minutes * 60),
    next: step.next,
  };
}

function record(prefs, key) {
  const p = plan(prefs);
  if (p.error) throw Error(p.error);
  if (prefs.counter !== "auto" && p.counter.group !== prefs.counter)
    throw Error("Unexpected check-in island for " + key);
  if (p.steps.filter((s) => s.poi.kind === "screen").length !== 1)
    throw Error("Expected one entrance check for " + key);
  const sequence = p.steps.filter((s) => s.poi.kind !== "board").map(encode);
  // The 3F pier begins at security. For other levels the split is the
  // *post-security* transfer, not an earlier visit to the arrivals level.
  const security = sequence.findIndex(
    (s) => instructions[s.poi].kind === "security",
  );
  const split =
    p.air === "3F"
      ? security
      : sequence.findIndex((s, i) => i > security && s.next === p.air);
  if (split < 1) throw Error("Missing airside transfer");
  const landing = instructions[sequence[split].poi].id;
  uniq(procedures, key, sequence.slice(0, split + 1));
  uniq(piers, prefs.gate + "/" + landing, sequence.slice(split + 1));
  return landing;
}

// Determine every possible landing once per departure area, then compute
// each remaining pier once per landing, independently of the check-in island.
for (const area of ["A", "B"])
  for (const floor of floors) {
    const [first, ...others] = gates.filter(
      (g) => g.ref.startsWith(area) && g.floor === floor,
    );
    if (!first) continue;
    const banks = departureIslands(area === "A");
    const samples = new Map();
    for (const origin of ["B2", "B1", "1F", "3F"])
      for (const mode of ["auto", "lift", "stairs", "trolley"])
        for (const bag of [false, true])
          for (const online of [false, true]) {
            const needsDesk = !online || bag || area === "A";
            for (const counter of needsDesk ? banks : ["auto"]) {
              const prefs = {
                ...defaults,
                gate: first.ref,
                origin,
                accessible: mode === "lift",
                liftsOnly: mode === "trolley",
                stairs: mode === "stairs",
                bag,
                online,
                counter,
              };
              // Preserve keys used by clients without the new options.
              const parts = [area, origin, +prefs.accessible, +bag, +online];
              if (prefs.stairs) parts.push("stairs");
              if (prefs.liftsOnly) parts.push("trolley");
              if (counter !== "auto") parts.push(counter);
              const key = [...parts, floor].join("/");
              const landing = record(prefs, key);
              samples.set(landing, { prefs, key });
            }
          }
    for (const { ref: gate } of others)
      for (const [landing, { prefs, key }] of samples)
        if (record({ ...prefs, gate }, key) !== landing)
          throw Error("Inconsistent landing for " + gate);
  }
// Use the same station IDs and transfer banks as both maps.
const { points, areas } = layout();
// Service positions are at the entrances. The footprint of the shop itself
// is an obstacle, never the destination of a walking instruction.
const location = ({ id, name, kind, f: floor, x, z, minutes, group }) => ({
  id,
  name,
  kind,
  floor,
  x: round(x),
  z: round(z),
  minutes,
  group,
});
const amenities = points
  .filter((p) => p.optional)
  .map((p) => ({
    ...location(p),
    note: p.note,
    // Match the web directory. The duty-free zone is after 3F controls.
    ...(p.kind === "duty"
      ? {
          name: "旅行商店",
          kind: "shop",
          note: "候机区示意商店。免税店请查看 3F 免税集中区。",
        }
      : {}),
  }));
const equipment = points
  .filter((p) => p.kind === "trolley" || p.kind === "wheelchair")
  .map(({ id, kind, name, f: floor, x, z, initiallyEmpty }) => ({
    initial: initiallyEmpty ? 0 : 3,
    id,
    kind,
    name,
    floor,
    x,
    z,
  }));
if (
  !equipment.length ||
  new Set(equipment.map((p) => p.id)).size !== equipment.length
)
  throw Error("Equipment stations must have unique IDs");
const data = {
  gate_islands: gateIslands,
  gate_floors: Object.fromEntries(gates.map(({ ref, floor }) => [ref, floor])),
  floor_holes: Object.fromEntries(floors.map((f) => [f, floorHoles(f)])),
  floor_outlines: Object.fromEntries(
    floors.map((f) => [f, floorOutline(f).map((pt) => pt.map(round))]),
  ),
  amenities,
  walk_points: points
    .filter((p) => !p.optional && p.kind !== "board")
    .map(location),
  walk_areas: Object.fromEntries(
    floors.map((f) => [
      f,
      areas
        .filter((a) => a.f === f)
        .map(({ x, z, w, d }) => [x, z, w, d].map(round)),
    ]),
  ),
  walk_corridors: Object.fromEntries(floors.map((f) => [f, corridorsFor(f)])),
  walk_islands: islands.map(islandX),
  walk_lanes: lanes,
  walk_aisles: publicAisle,
  equipment,
  equipment_lifts: points
    .filter((p) => p.kind === "lift")
    .map(({ id, name, f: floor, x, z, group }) => ({
      id,
      name,
      floor,
      x,
      z,
      group,
    })),
  equipment_doors: doorXs,
  equipment_splits: splitXs,
  source_sha256: hash.digest("hex"),
  instructions,
  procedures,
  piers,
};
const text =
  JSON.stringify(data).replaceAll('},"', '},\n"').replaceAll('],"', '],\n"') +
  "\n";
const path = "../backend/navigation/t2-graph.json";
if (process.argv.includes("--check")) {
  if (text !== readFileSync(path, "utf8"))
    throw Error("Stale T2 graph. Run pnpm t2:export.");
} else writeFileSync(path, text);
console.log(
  "T2",
  gates.length,
  "stands,",
  Object.keys(procedures).length,
  "procedures,",
  Object.keys(piers).length,
  "pier routes",
);
