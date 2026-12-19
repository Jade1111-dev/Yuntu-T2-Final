// GateMate A3. The server and the disconnected demo read the same tree export.
// This estimates historical PHL board values, never a live CAN queue.
import model from "./phl-board.json";

type Sample = typeof model.samples.default;
export type Scenario = keyof typeof model.samples;
export type Forecast = Sample & {
  scenario: Scenario;
  source: string;
  p50_s: number;
  p90_s: number;
  delta_s: number;
  label: string;
  attribution: string;
};

type Tree = number | [number, number, Tree, Tree];

function unpack(encoded: string): Tree[] {
  const raw = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  const view = new DataView(raw.buffer);
  let offset = 0;
  function tree(): Tree {
    const tag = view.getUint16(offset, true);
    offset += 2;
    if (tag === 0xffff) {
      const value = view.getFloat64(offset, true);
      offset += 8;
      return value;
    }
    const [feature, threshold] = model.splits[tag];
    return [feature, threshold, tree(), tree()];
  }
  const trees: Tree[] = [];
  while (offset < raw.length) trees.push(tree());
  if (trees.length !== 500) throw new Error("Incomplete A3 estimator");
  return trees;
}

let p50: Tree[] | undefined;
let p90: Tree[] | undefined;
function evaluate(trees: Tree[], x: number[]): number {
  let total = 0;
  for (let node of trees) {
    while (typeof node !== "number") {
      node = node[x[node[0]] <= node[1] ? 2 : 3];
    }
    total += node;
  }
  return total;
}

// Original 17-feature layout from A3_wait/predictor.py. The seven readings
// run from the latest known bulletin backwards in five-minute increments.
export function predictBoard(
  station: string,
  targetMinute: number,
  weekday: number,
  horizon: number,
  w: readonly number[],
): [number, number] {
  const site = model.stations.indexOf(station);
  const offset = (model.offset as Record<number, number>)[horizon];
  if (
    site < 0 ||
    !Number.isFinite(offset) ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6 ||
    !Number.isInteger(targetMinute) ||
    targetMinute % 5 ||
    targetMinute < 5 * 60 + horizon ||
    targetMinute >= 20 * 60 ||
    w.length !== 7 ||
    w.some((v) => !Number.isFinite(v) || v < 0)
  ) {
    throw new Error("Invalid historical checkpoint window");
  }
  const sum = (a: number, b: number) => a + b;
  const x = [
    site,
    targetMinute,
    weekday,
    horizon,
    ...w,
    w[0] - w[1],
    w[0] - w[3],
    w[0] - w[6],
    w.slice(0, 4).reduce(sum, 0) / 4,
    w.reduce(sum, 0) / 7,
    Math.max(...w) - Math.min(...w),
  ];
  const med = Math.max(0, evaluate((p50 ??= unpack(model.p50)), x));
  const high = Math.max(med, evaluate((p90 ??= unpack(model.p90)), x) + offset);
  return [med * 60, high * 60];
}

function seconds(sample: Sample) {
  // Read the calendar components *as recorded at PHL*, even in another time zone.
  const local = sample.target_at;
  const weekday =
    (new Date(local.slice(0, 10) + "T00:00:00Z").getUTCDay() + 6) % 7;
  const targetMinute =
    Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
  return predictBoard(
    sample.station,
    targetMinute,
    weekday,
    sample.horizon_min,
    sample.observations_min,
  ).map(Math.round);
}

export function forecast(scenario: Scenario = "default"): Forecast {
  if (scenario !== "default" && scenario !== "busy")
    throw new Error("Unknown A3 scenario");
  const sample = model.samples[scenario];
  const [p50_s, p90_s] = seconds(sample);
  const baseline =
    scenario === "default" ? p50_s : seconds(model.samples.default)[0];
  return {
    ...sample,
    observations_min: [...sample.observations_min],
    scenario,
    source: model.source,
    p50_s,
    p90_s,
    delta_s: p50_s - baseline,
    label: "PHL 历史看板样本 · 演示映射，非白云现场数据",
    attribution: model.attribution,
  };
}
