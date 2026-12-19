import data from "./itinerary.json";
import { solveGraph } from "./graph";
import { decide, exitClosure } from "../decision/policy";
import type { Scenario } from "../decision/forecast";
import { type Timed } from "../t2/trip";
import { initialLive, liveRoute, liveView } from "../t2/live";
import { serviceTarget } from "../simulation/progress";
import type { ServiceKind } from "../simulation/Simulation";

export type Leg = {
  kind: string;
  name: string;
  floor: number;
  to_floor?: number;
  distance_m: number;
  duration_s: number;
  service_s: number;
};
export type Coffee = 0 | 5 | 20;
export type Gate = "B268" | "B155";
const seconds = (iso: string) => (Date.parse(iso) / 1000 + 8 * 3600) % 86400;
export const START = seconds(data.start),
  CUTOFF = seconds(data.cutoff);
export const SWITCH = START + data.anchor;
export const BUFFER = data.buffer * 60;
const AUTO_CHOICE_SECONDS = 6;
const sum = (route: Leg[]) => route.reduce((n, leg) => n + leg.duration_s, 0);
export const options: Coffee[] = [20, 5, 0];
function leg(stage: Timed): Leg {
  return {
    kind:
      (
        { checkin: "check", security: "sec", cafe: "shop" } as Record<
          string,
          string
        >
      )[stage.kind] ?? stage.kind,
    name: stage.name,
    floor: parseInt(stage.floor),
    to_floor: stage.next_floor ? parseInt(stage.next_floor) : undefined,
    duration_s: stage.end - stage.start,
    service_s: stage.service_s,
    distance_m: stage.distance_m,
  };
}
function build(traffic: Scenario, preparation: number) {
  const { originalStages, reroutes, prefix, anchor } = solveGraph(
    traffic,
    preparation,
  );
  const atSwitch = originalStages[prefix.length - 1];
  const approach = prefix.map((a, i) =>
    i === prefix.length - 1
      ? { ...leg(a), name: atSwitch.name, kind: "walk" }
      : leg(a),
  );
  const routes = {
    B268: originalStages.map(leg),
    0: reroutes[0].slice(prefix.length).map(leg),
    5: reroutes[5].slice(prefix.length).map(leg),
    20: reroutes[20].slice(prefix.length).map(leg),
  };
  const from = (stages: Timed[]) =>
    liveRoute(null, START * 1000, stages, false, CUTOFF * 1000);
  const frames = {
    B268: from(originalStages),
    0: from(reroutes[0]),
    5: from(reroutes[5]),
    20: from(reroutes[20]),
  };
  return {
    frames,
    originalStages,
    approach,
    routes,
    reroutes,
    anchor,
    switchAt: START + anchor,
    prefix,
  };
}
type Conditions = {
  traffic: Scenario;
  preparation?: 0 | 180;
  closure?: boolean;
};
const cache = new Map<string, ReturnType<typeof build>>();
function schedule(s: Conditions) {
  const key = s.traffic + "-" + (s.preparation ?? 0);
  if (!cache.has(key)) cache.set(key, build(s.traffic, s.preparation ?? 0));
  return cache.get(key)!;
}
export const { originalStages, reroutes, approach } = schedule({
  traffic: "default",
});
export const clock = (v: number, short = false) =>
  new Date(Math.floor(v) * 1000).toISOString().slice(11, short ? 16 : 19);
export const gap = (s: number) =>
  s === 0
    ? "恰逢截止，无法登机"
    : (s < 0 ? "晚 " : "提前 ") +
      Math.floor(Math.abs(s) / 60) +
      " 分 " +
      String(Math.abs(s) % 60).padStart(2, "0") +
      " 秒";
export function branch(
  gate: Gate,
  coffee: Coffee,
  s: Conditions = initial,
): Leg[] {
  const { routes } = schedule(s);
  return gate === "B268" ? routes.B268 : routes[coffee];
}
export function decision(
  now: number,
  s: Conditions & Partial<Pick<State, "running" | "auto" | "wait">> = initial,
) {
  const { routes } = schedule({ traffic: s.traffic });
  return decide({
    now: Math.floor(now),
    cutoff: CUTOFF,
    buffer: BUFFER,
    preparation: s.preparation,
    // A paused simulation spends no virtual time answering. In auto mode the
    // scripted choice occurs at the end of this countdown, never six seconds
    // after each individual tick.
    replyDelay: !s.running
      ? 0
      : s.auto
        ? Math.max(0, AUTO_CHOICE_SECONDS - Math.floor(s.wait ?? 0))
        : undefined,
    options: options.map((minutes) => {
      const path = routes[minutes],
        index = path.findIndex((step) => step.kind === "shop");
      return {
        minutes,
        eta: Math.floor(now) + sum(path),
        closures: s.closure && minutes ? [exitClosure(CUTOFF)] : [],
        approach:
          index < 0 ? 0 : sum(path.slice(0, index)) + travelSecs(path[index]),
      };
    }),
  });
}
export function quotes(now: number, s: Conditions = initial) {
  return decision(now, s).rows.map((row) => ({
    ...row,
    minutes: row.minutes as Coffee,
  }));
}
export type Phase =
  | "approach"
  | "gate"
  | "delay"
  | "choice"
  | "walk"
  | "arrived"
  | "checked"
  | "boarded"
  | "missed";
export type State = Conditions & {
  phase: Phase;
  elapsed: number;
  index: number;
  delay: number;
  wait: number;
  coffee: Coffee;
  running: boolean;
  auto: boolean;
  rate: number;
};
export const initial: State = {
  traffic: "default",
  phase: "approach",
  elapsed: 0,
  index: 0,
  delay: 900,
  wait: 0,
  coffee: 20,
  running: false,
  auto: true,
  rate: 1,
};
export const ended = (s: State) =>
  s.phase === "boarded" || s.phase === "missed";
export const isStop = (s: State) =>
  s.phase === "arrived" || s.phase === "checked" || ended(s);
const travelSecs = (step: Leg) => step.duration_s - step.service_s;
function sceneDuration(step: Leg) {
  const move = Math.max(1.25, Math.min(6.5, step.distance_m / 61));
  return {
    move,
    all:
      move +
      (step.service_s > 0
        ? step.kind === "sec" || step.kind === "check"
          ? 3.1
          : 1.3
        : 0),
  };
}
function fraction(t: number, step: Leg) {
  const { move, all } = sceneDuration(step);
  if (t <= move)
    return { progress: t / move, spent: (t / move) * travelSecs(step) };
  return {
    progress: 1,
    spent:
      travelSecs(step) +
      step.service_s * Math.min(1, (t - move) / (all - move)),
  };
}
export function frame(s: State) {
  const { approach, frames, anchor, routes, originalStages, switchAt, prefix } =
    schedule(s);
  const before = s.phase === "approach";
  const gate: Gate = before ? "B268" : "B155";
  const tail = branch(gate, s.coffee, s);
  const route = before ? approach : tail;
  const i =
    isStop(s) && s.phase !== "missed"
      ? route.length - 1
      : Math.min(s.index, route.length - 1);
  const step = route[i];
  const moving = before || s.phase === "walk" || s.phase === "missed";
  const { spent } = moving ? fraction(s.elapsed, step) : { spent: 0 };
  const delay =
    before || s.phase === "gate"
      ? 0
      : s.phase === "delay"
        ? Math.min(1, s.elapsed / 4) * s.delay
        : s.delay;
  const full = before ? frames.B268 : frames[s.coffee];
  const pathTime = (before ? 0 : anchor) + sum(route.slice(0, i)) + spent;
  const distanceTime =
    isStop(s) && s.phase !== "missed"
      ? full.duration
      : Math.min(full.duration, pathTime);
  const elapsed =
    s.phase === "missed" ? CUTOFF - START : distanceTime + delay + s.wait;
  const live = liveView({
    ...initialLive(full),
    active: true,
    spent: distanceTime,
    elapsed,
    running: s.running,
  });
  const now = live.clock / 1000,
    eta = live.eta / 1000;
  const progress = live.progress;
  const seq = before ? routes.B268 : tail;
  const current = full.stages[live.stageIndex];
  const advance =
    before || s.phase === "walk"
      ? sceneDuration(step).all
      : s.phase === "gate"
        ? 4.5
        : s.phase === "delay"
          ? 4
          : s.phase === "choice"
            ? AUTO_CHOICE_SECONDS
            : s.phase === "arrived"
              ? 3
              : 2.5;
  return {
    gate,
    originalStages,
    switchAt,
    preserved: before ? 0 : prefix.length,
    live,
    stages: full.stages,
    stage: current,
    route: seq,
    step,
    i,
    progress,
    now: Math.floor(now),
    eta: Math.floor(eta),
    margin: CUTOFF - Math.floor(eta),
    advance,
    distance: Math.ceil((1 - progress) * current.distance_m),
    service: Math.max(0, Math.ceil(current.end - live.spent)),
  };
}
function playhead(step: Leg, offset: number) {
  const { move, all } = sceneDuration(step);
  const walk = travelSecs(step);
  return offset < walk
    ? (move * offset) / Math.max(1, walk)
    : move + ((all - move) * (offset - walk)) / Math.max(1, step.service_s);
}
export function perform(s: State, kind: ServiceKind, part: number): State {
  if (s.phase !== "approach") return s;
  const { originalStages, approach } = schedule(s);
  const offset = serviceTarget(originalStages, kind, part, frame(s).live.spent);
  if (offset === undefined) return s;
  const index = originalStages.findIndex((stage) => offset < stage.end);
  if (index < 0 || index >= approach.length) return s;
  return {
    ...s,
    index,
    elapsed: playhead(approach[index], offset - originalStages[index].start),
  };
}
export function choose(s: State, coffee: Coffee): State {
  if (s.phase !== "choice" || schedule(s).switchAt + s.delay + s.wait >= CUTOFF)
    return s;
  if (
    s.closure &&
    decision(frame(s).now, s).rows.some(
      (r) => r.minutes === coffee && r.blocked,
    )
  )
    return s;
  return {
    ...s,
    phase: "walk",
    coffee,
    index: 0,
    elapsed: 0,
    running: true,
    auto: false,
  };
}
export function jump(s: State, phase: Phase): State {
  const clean = {
    ...initial,
    rate: s.rate,
    traffic: s.traffic,
    preparation: s.preparation,
    closure: s.closure,
    phase,
  };
  if (phase === "approach") return clean;
  if (phase === "gate" || phase === "delay" || phase === "choice")
    return { ...clean, auto: false };
  // Preserve any hold time and user decision when skipping through the playback.
  if (phase === "walk" || phase === "arrived") {
    const committed = s.phase === "walk" || isStop(s);
    const liveChoice = s.phase === "choice";
    const delay = committed || liveChoice ? s.delay : initial.delay;
    const wait = committed || liveChoice ? s.wait : 0;
    const coffee = committed
      ? s.coffee
      : ((decision(schedule(s).switchAt + delay + wait, s).minutes ??
          0) as Coffee);
    let scene: State = {
      ...clean,
      delay,
      wait,
      coffee,
      phase: "walk",
      auto: false,
    };
    if (schedule(s).switchAt + delay + wait >= CUTOFF)
      return { ...scene, phase: "missed" };
    if (phase === "arrived") {
      // Fast forward by the same legs as normal playback, including the cutoff.
      while (scene.phase === "walk") scene = next(scene);
    }
    return scene;
  }
  return { ...clean, coffee: 5, auto: false };
}
export function delayed(s: State, delay: number): State {
  if (s.phase !== "choice" && s.phase !== "gate") return s;
  const t: State = {
    ...s,
    delay,
    wait: 0,
    elapsed: 0,
    index: 0,
    coffee: 20,
    phase: "choice",
    auto: false,
    running: false,
  };
  return schedule(s).switchAt + delay >= CUTOFF ? { ...t, phase: "missed" } : t;
}
export function next(s: State): State {
  const start = (phase: Phase, index = 0): State => ({
    ...s,
    phase,
    index,
    elapsed: 0,
  });
  switch (s.phase) {
    case "approach":
      return s.index + 1 < schedule(s).approach.length
        ? start("approach", s.index + 1)
        : start("gate");
    case "gate":
      return start("delay");
    case "delay":
      return delayed({ ...s, phase: "gate" }, s.delay).phase === "missed"
        ? { ...start("missed"), running: false }
        : start("choice");
    case "choice": {
      const best = decision(frame(s).now, s);
      return { ...choose(s, (best.minutes ?? 0) as Coffee), auto: s.auto };
    }
    case "walk": {
      const info = frame(s);
      if (
        schedule(s).switchAt +
          s.delay +
          s.wait +
          sum(info.route.slice(0, info.i + 1)) >=
        CUTOFF
      ) {
        const { step } = info;
        const total = step.duration_s;
        const remaining =
          CUTOFF -
          (schedule(s).switchAt +
            s.delay +
            s.wait +
            sum(info.route.slice(0, info.i)));
        const { move, all } = sceneDuration(step);
        const t =
          remaining <= travelSecs(step)
            ? (move * remaining) / Math.max(1, travelSecs(step))
            : move +
              ((all - move) * (remaining - travelSecs(step))) /
                Math.max(1, total - travelSecs(step));
        return {
          ...start("missed", s.index),
          running: false,
          elapsed: Math.max(0, t),
        };
      }
      if (s.index + 1 < info.route.length) return start("walk", s.index + 1);
      return { ...start("arrived"), running: s.running && s.auto };
    }
    case "arrived":
      return { ...start("checked"), running: s.running && s.auto };
    case "checked":
      return { ...start("boarded"), running: false };
    default:
      return s;
  }
}
export function tick(s: State, delta: number): State {
  if (!s.running || ended(s)) return s;
  const { advance } = frame(s);
  const elapsed = Math.min(advance, s.elapsed + delta * s.rate);
  let a: State = { ...s, elapsed };
  if (s.phase === "choice") {
    a.wait = s.wait + (s.auto ? elapsed - s.elapsed : delta * s.rate);
    if (schedule(s).switchAt + s.delay + a.wait >= CUTOFF)
      return { ...a, phase: "missed", elapsed: 0, running: false };
    if (!s.auto) return { ...a, elapsed: 0 };
  }
  if (s.phase === "walk" && frame(a).now >= CUTOFF) return next(a);
  if (elapsed >= advance) return next(a);
  return a;
}

export function switchTraffic(s: State, traffic: Scenario): State {
  const { stages, live } = frame(s);
  const security = stages.find((r) => r.kind === "security");
  if (!security || live.spent >= security.start + security.walk_s) return s;
  return { ...s, traffic };
}
