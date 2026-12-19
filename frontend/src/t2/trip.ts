import {
  departureIslands,
  gateIslands,
  type Floor,
  type P,
  type Prefs,
} from "../indoor/plan";
import { lan } from "../model";
export type Shop = {
  id: string;
  name: string;
  category: string;
  opens: string;
  closes: string;
};
export type Catalog = {
  amap_ready: boolean;
  assistant_ready: boolean;
  vision_ready: boolean;
  shops: Shop[];
  directory: string;
  zone_xz: P;
  map_version: string;
};
export type Selection = { id: string; minutes: number };
export type Origin = Prefs["origin"];
export const entrances: Record<Origin, string> = {
  "3F": "3F 出租车 · 出发层下客点",
  B1: "B1 地铁 · 机场北站",
  "1F": "1F 巴士 · 接驳下客点",
  B2: "B2 自驾 · 停车区（示意）",
};
export type Stop = {
  kind: string;
  minutes: number;
  id?: string | null;
  urgent?: boolean;
  occurrence?: number;
  after_security?: boolean;
};
export type Settings = {
  traffic?: "default" | "busy";
  pack_min?: 0 | 3;
  stops?: Stop[];
  flight_number?: string;
  island?: string;
  stairs?: boolean;
  origin: Origin;
  gate: string;
  online: boolean;
  bag: boolean;
  step_free: boolean;
  buffer_min: number;
  start_at: string;
  cutoff_at: string;
  cutoff_estimate_min?: number;
  transfer: number;
};
export const availableIslands = (s: Settings) => {
  if (!s.gate || (s.gate.startsWith("B") && s.online && !s.bag)) return [];
  return departureIslands(s.gate.startsWith("A"));
};
export function assignedIsland(s: Settings) {
  const banks = availableIslands(s);
  if (!banks.length) return "";
  return s.island && banks.includes(s.island) ? s.island : gateIslands[s.gate];
}
export type Stage = {
  queue_s?: number | null;
  stop_id?: string | null;
  kind: string;
  name: string;
  desc: string;
  floor: Floor;
  next_floor?: Floor;
  path_xz: P[];
  distance_m: number;
  walk_s: number;
  service_s: number;
};
export type Timed = Stage & { start: number; end: number };
export type Result = {
  route_sig: string;
  recovery_token?: string;
  // The input signed together with these stages. Never rebuild a signed trip
  // from view defaults (e.g. automatic check-in island) after a route change.
  signedInput?: ReturnType<typeof tripInput>;
  map_version: string;
  step_free: boolean;
  distance_m: number;
  stages: Stage[];
  schedule: {
    evidence?: import("../decision/Explanation").Evidence | null;
    status: "ok" | "tight" | "late";
    elapsed_s: number;
    arrival_at: string;
    margin_s: number;
    search_limited: boolean;
    dwell_s: number;
    opening_wait_s: number;
    visits: {
      id: string;
      name: string;
      start_at: string;
      duration_s: number;
    }[];
    excluded: { id: string; reason: string }[];
  };
};

export const local = (ms: number) =>
  new Date(ms + 8 * 3600_000).toISOString().slice(0, 16);
export const china = (s: string) => Date.parse(s + "+08:00");
export const time = (ms: number, base = ms) => {
  const value = local(ms),
    day = value.slice(0, 10);
  if (day === local(base).slice(0, 10)) return value.slice(11);
  return (
    (day === local(base + 86400_000).slice(0, 10) ? "次日" : day.slice(5)) +
    " " +
    value.slice(11)
  );
};
export const mins = (s: number) => Math.ceil(s / 60) + " 分钟";
export function initial(): Settings {
  return {
    gate: "",
    origin: "3F",
    online: false,
    bag: false,
    step_free: false,
    buffer_min: 10,
    start_at: local(Date.now()),
    cutoff_at: "",
    transfer: 5,
  };
}

export function timed(stages: Stage[]): Timed[] {
  let end = 0;
  return stages.map((s) => {
    const start = end;
    end += s.walk_s + s.service_s;
    return { ...s, start, end };
  });
}
export const point = ([x, z]: P) => [x, 0, z];
export function tripInput(
  settings: Settings,
  start: number,
  shops: Selection[],
) {
  const { gate, origin, online, bag, step_free, cutoff_at, buffer_min } =
    settings;
  const island = assignedIsland(settings);
  return {
    gate,
    origin,
    online,
    bag,
    step_free,
    ...(settings.stairs && !step_free && { stairs: true }),
    ...(island && { island }),
    cutoff_at: cutoff_at + "+08:00",
    start_at: new Date(start).toISOString(),
    buffer_min,
    traffic: settings.traffic ?? "default",
    pack_min: settings.pack_min ?? 0,
    ...(settings.stops?.length && { stops: settings.stops }),
    shops,
  };
}
export async function fetchTrip(
  settings: Settings,
  start: number,
  shops: Selection[],
  signal: AbortSignal,
): Promise<Result> {
  const signedInput = tripInput(settings, start, shops);
  const res = await fetch("/api/v2/t2/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify(signedInput),
  });
  if (!res.ok)
    throw Error(
      res.status === 401
        ? lan
          ? "演示已过期，请刷新页面后重试。"
          : "登录已过期，请重试。"
        : res.status === 422
          ? "行程无法生成，请核对时间、登机口和停留安排。"
          : "行程服务暂不可用。",
    );
  return { ...(await res.json()), signedInput };
}
