// The disconnected player uses the Live export as a directed subgraph.
// Floors are part of node identity. Coincident landings are not shortcuts.
import data from "./itinerary.json";
import { timed, type Stage } from "../t2/trip";
import { forecast, type Scenario } from "../decision/forecast";
const origin = (s: Stage) => JSON.stringify([s.floor, s.path_xz[0]]);
const end = (s: Stage) =>
  JSON.stringify([s.next_floor ?? s.floor, s.path_xz.at(-1)]);
const first = data.initial as Stage[],
  changed = data.options[0] as Stage[];
const split = timed(changed).findIndex((s) => s.end === data.anchor) + 1;
const anchor = end(changed[split - 1]);
const graph = new Map<string, Map<string, Stage>>();
for (const step of [...first, ...changed, ...(data.options[5] as Stage[])]) {
  const src = origin(step);
  if (!graph.has(src)) graph.set(src, new Map());
  graph.get(src)!.set(JSON.stringify([end(step), step.kind]), step);
}
function search(
  source: string,
  dest: string,
  required: string[],
  queue: number,
  minutes = 0,
  packing = 0,
) {
  const open = [{ at: source, checked: 0, elapsed: 0, path: [] as Stage[] }];
  const seen = new Set<string>();
  while (open.length) {
    open.sort((a, b) => b.elapsed - a.elapsed);
    const node = open.pop()!,
      id = JSON.stringify([node.at, node.checked]);
    if (seen.has(id)) continue;
    seen.add(id);
    if (node.at === dest && node.checked === required.length) return node.path;
    for (const edge of graph.get(node.at)?.values() ?? []) {
      const control = ["screen", "checkin", "security", "cafe"].includes(
        edge.kind,
      );
      if (control && edge.kind !== required[node.checked]) continue;
      const walk_s = Math.ceil((edge.distance_m * 60) / 68);
      const service_s =
        edge.kind === "security"
          ? 120 + queue
          : edge.kind === "cafe"
            ? minutes * 60 + packing
            : edge.service_s;
      const step = {
        ...edge,
        walk_s,
        service_s,
        ...(edge.kind === "security" ? { queue_s: queue } : {}),
      };
      if (edge.kind === "cafe")
        step.desc =
          "咖啡 " +
          minutes +
          " 分钟" +
          (packing ? "，收拾行李 3 分钟" : "") +
          "。";
      open.push({
        at: end(edge),
        checked: node.checked + Number(control),
        elapsed: node.elapsed + walk_s + service_s,
        path: [...node.path, step],
      });
    }
  }
  throw Error("离线子图缺少必要路段");
}
export function solveGraph(traffic: Scenario, preparation: number) {
  const q = forecast(traffic).p50_s,
    controls = ["screen", "checkin", "security"];
  const originalStages = timed(
    search(origin(first[0]), end(first.at(-1)!), controls, q),
  );
  const shared = search(origin(first[0]), anchor, controls, q);
  const branch = (minutes: number) =>
    timed([
      ...shared,
      ...search(
        anchor,
        end(changed.at(-1)!),
        minutes ? ["cafe"] : [],
        q,
        minutes,
        preparation,
      ),
    ]);
  const reroutes = { 0: branch(0), 5: branch(5), 20: branch(20) };
  const prefix = reroutes[0].slice(0, shared.length);
  return { originalStages, reroutes, prefix, anchor: prefix.at(-1)!.end };
}
