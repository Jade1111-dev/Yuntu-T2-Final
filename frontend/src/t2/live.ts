import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import type { AccessLeg } from "./Access";
import type { Timed } from "./trip";

// Route offsets are seconds since departure. Only clock and ETA are epoch ms.
export function liveRoute(
  leg: AccessLeg | null,
  start: number,
  stages: Timed[],
  trolley: boolean,
  cutoff = Infinity,
) {
  const arrival = leg ? Date.parse(leg.arrival_at) : start;
  const departure = leg ? Date.parse(leg.departure_at) : start;
  const outdoor = Math.max(0, (arrival - departure) / 1000);
  const indoor = outdoor + Math.max(0, (start - arrival) / 1000);
  const duration = indoor + (stages.at(-1)?.end ?? 0);
  const control = trolley
    ? stages.findIndex((s) => s.kind === "customs" || s.kind === "security")
    : -1;
  const barrier =
    control < 0
      ? Infinity
      : indoor + stages[control].start + stages[control].walk_s;

  // A changed start, entrance, destination or access leg is a different trip.
  // Equipment can change transfer floors, counters and timing within that trip.
  const first = stages[0],
    last = stages.at(-1);
  const trip = JSON.stringify([
    start,
    departure,
    arrival,
    leg?.mode,
    leg?.origin.id,
    leg?.destination.id,
    first?.floor,
    first?.path_xz[0],
    last?.name,
    last?.path_xz.at(-1),
  ]);
  const schedule = JSON.stringify(
    stages.map((s) => [
      s.kind,
      s.name,
      s.floor,
      s.next_floor,
      s.walk_s,
      s.service_s,
    ]),
  );
  return {
    trip,
    schedule,
    departure,
    cutoff,
    outdoor,
    indoor,
    duration,
    stages,
    control,
    barrier,
  };
}

type Route = ReturnType<typeof liveRoute>;

export function initialLive(route: Route, speed = 1) {
  return {
    route,
    speed,
    active: false,
    running: false,
    holding: false,
    spent: 0,
    elapsed: 0,
    seekRevision: 0,
    suspended: false,
    at: 0,
  };
}
type State = ReturnType<typeof initialLive>;
type Action = (
  | { type: "route"; route: Route }
  | { type: "anchor"; route: Route; spent: number; hold: boolean }
  | { type: "holding"; hold: boolean }
  | { type: "dwell"; seconds: number }
  | { type: "suspend"; value: boolean }
  | { type: "seek"; seconds: number }
  | { type: "speed"; speed: number }
  | { type: "begin"; route?: Route }
  | { type: "pause" | "hold" | "tick" | "end" }
) & { at: number };

function stageAt(route: Route, spent: number) {
  if (spent >= route.barrier) return route.control;
  const index = route.stages.findIndex((s) => spent < route.indoor + s.end);
  return index < 0 ? Math.max(0, route.stages.length - 1) : index;
}

export function liveView(state: State) {
  const { active, running, holding, spent, elapsed, speed, route } = state;
  const { departure, outdoor, indoor, duration } = route;
  const blocked = active && spent >= route.barrier;
  const stageIndex = stageAt(route, spent);
  const stage = route.stages[stageIndex];
  const phase =
    spent < outdoor
      ? "outdoor"
      : spent < indoor
        ? "transfer"
        : spent >= duration && !blocked
          ? "arrived"
          : "indoor";
  const progress =
    spent < indoor || !stage
      ? 0
      : !stage.walk_s || blocked
        ? 1
        : Math.min(
            1,
            Math.max(0, (spent - indoor - stage.start) / stage.walk_s),
          );
  const clock = departure + elapsed * 1000;
  return {
    active,
    running,
    holding,
    blocked,
    spent,
    seekRevision: state.seekRevision,
    indoor,
    duration,
    speed,
    stageIndex,
    progress,
    outdoorProgress: outdoor ? Math.min(1, spent / outdoor) : 1,
    phase,
    clock,
    eta: clock + (duration - spent) * 1000,
  } as const;
}

// Rematch a milestone rather than an array index. A through lift can replace
// two escalators and shift every later stage. Preserve service progress too.
function remap(state: State, route: Route) {
  const { spent, route: old } = state;
  if (spent < old.indoor || old.stages === route.stages) return spent;
  if (spent >= old.duration && spent < old.barrier) return route.duration;
  const index = stageAt(old, spent);
  const from = old.stages[index];
  if (!from) return spent;
  const to =
    route.stages.find((s) => s.floor === from.floor && s.name === from.name) ??
    route.stages.find(
      (s) =>
        s.floor === from.floor &&
        (s.kind === from.kind || (!!from.next_floor && !!s.next_floor)),
    ) ??
    (from.next_floor &&
      route.stages.find((s) => s.next_floor === from.next_floor)) ??
    route.stages[Math.min(index, route.stages.length - 1)];
  if (!to) return spent;
  const offset = spent - old.indoor - from.start;
  const section =
    offset < from.walk_s
      ? to.walk_s * (offset / from.walk_s)
      : to.walk_s +
        (from.service_s
          ? to.service_s * ((offset - from.walk_s) / from.service_s)
          : 0);
  return route.indoor + to.start + section;
}

function locate(state: State, spent: number, elapsed: number) {
  const { duration, barrier } = state.route;
  const arrived = spent >= duration && spent < barrier;
  return {
    ...state,
    spent,
    elapsed,
    running:
      state.running &&
      !arrived &&
      state.route.departure + elapsed * 1000 < state.route.cutoff,
    holding: state.holding && !arrived,
  };
}

// Settle wall time at the old speed BEFORE applying any user action. A delayed
// frame can consume several walks and queues, never time past final arrival.
function advance(state: State, at: number, pin = state.holding) {
  if (!state.running || state.suspended || at <= state.at) return state;
  const { duration, barrier, departure, cutoff } = state.route;
  const delta = Math.min(
    ((at - state.at) / 1000) * state.speed,
    Math.max(0, (cutoff - departure) / 1000 - state.elapsed),
  );
  const elapsed =
    pin || barrier <= duration
      ? delta
      : Math.min(delta, duration - state.spent);
  const spent = pin
    ? state.spent
    : Math.min(state.spent + delta, barrier, duration);
  return locate({ ...state, at }, spent, state.elapsed + elapsed);
}

export function liveReducer(prev: State, action: Action): State {
  const { at } = action;
  if (action.type === "begin") {
    const route = action.route ?? prev.route;
    if (!route.duration) return prev;
    return {
      ...initialLive(route, prev.speed),
      active: true,
      running: route.departure < route.cutoff,
      at,
    };
  }
  if (action.type === "end") return initialLive(prev.route, prev.speed);
  if (
    action.type === "route" &&
    prev.route.trip === action.route.trip &&
    prev.route.control === action.route.control &&
    prev.route.schedule === action.route.schedule &&
    prev.route.cutoff === action.route.cutoff
  )
    return prev;
  // For a drag or confirmation pin the signed position shown at the last
  // render, but charge the entire interval since then to the running clock.
  const state = advance(prev, at, prev.holding || action.type === "holding");
  // A model load or an interactive service is presentation time, never
  // passenger delay. Preserve the play/pause and hold choices when it ends.
  if (action.type === "suspend")
    return { ...state, suspended: action.value, at };
  const { route, speed, active, spent, elapsed } = state;
  // Check the settled clock, including the interval between the previous
  // frame and a click. Only a new run can move back across the cutoff.
  if (active && route.departure + elapsed * 1000 >= route.cutoff) return state;
  if (action.type === "holding") {
    if (!active || spent >= route.duration) return prev;
    return { ...state, holding: action.hold, at };
  }
  if (action.type === "anchor") {
    // The server has kept the walked prefix. Never rematch by a station
    // name or restart at the entrance on a confirmed change of gate.
    const { route, spent, hold } = action;
    return locate(
      { ...state, route, holding: hold, at },
      Math.min(spent, route.duration, route.barrier),
      state.elapsed,
    );
  }
  switch (action.type) {
    case "dwell": {
      if (
        !active ||
        !state.holding ||
        spent < route.indoor ||
        spent >= route.duration ||
        !Number.isFinite(action.seconds) ||
        action.seconds <= 0
      )
        return state;
      // A simulated delay changes time but never moves the signed cursor.
      return locate(
        { ...state, at },
        spent,
        Math.min(
          elapsed + action.seconds,
          (route.cutoff - route.departure) / 1000,
        ),
      );
    }
    case "tick":
      return state;
    case "pause":
      if (!active || spent >= route.duration) return state;
      return { ...state, running: !state.running, at };
    case "hold":
      if (!active || spent >= route.duration || spent >= route.barrier)
        return state;
      return { ...state, holding: !state.holding };
    case "speed":
      return Number.isFinite(action.speed) && action.speed > 0
        ? { ...state, speed: action.speed }
        : state;
    case "seek": {
      if (!active || !Number.isFinite(action.seconds)) return state;
      const next = Math.max(
        0,
        Math.min(
          action.seconds,
          route.duration,
          route.barrier,
          spent + (route.cutoff - route.departure) / 1000 - elapsed,
        ),
      );
      // A deliberate time jump invalidates an in-flight question or preview.
      // Normal clock ticks keep the conversation and recalculate at confirmation.
      return locate(
        { ...state, seekRevision: state.seekRevision + 1 },
        next,
        Math.max(0, elapsed + next - spent),
      );
    }
    case "route": {
      const next = action.route;
      if (!active || route.trip !== next.trip) return initialLive(next, speed);
      const target = Math.min(remap(state, next), next.barrier, next.duration);
      return locate({ ...state, route: next }, target, elapsed);
    }
  }
}

export function useLive(
  leg: AccessLeg | null,
  start: number,
  stages: Timed[],
  trolley: boolean,
  cutoff = Infinity,
) {
  const route = useMemo(
    () => liveRoute(leg, start, stages, trolley, cutoff),
    [leg, start, stages, trolley, cutoff],
  );
  const [state, dispatch] = useReducer(liveReducer, route, initialLive);
  const latest = useRef(state);
  latest.current = state;
  useLayoutEffect(() => {
    dispatch({ type: "route", route, at: performance.now() });
  }, [route]);
  useEffect(() => {
    if (!state.running || state.suspended) return;
    const timer = window.setInterval(
      () => dispatch({ type: "tick", at: performance.now() }),
      80,
    );
    return () => window.clearInterval(timer);
  }, [state.running, state.suspended]);
  const controls = useMemo(
    () => ({
      begin: (route?: Route) =>
        dispatch({ type: "begin", route, at: performance.now() }),
      // A network response can beat the next 80 ms render by 24 simulated
      // seconds at 300×. Check the actual simulated time before applying it.
      readClock: () =>
        liveView(advance(latest.current, performance.now())).clock,
      end: () => dispatch({ type: "end", at: performance.now() }),
      addWait: (seconds: number) =>
        dispatch({ type: "dwell", seconds, at: performance.now() }),
      togglePause: () => dispatch({ type: "pause", at: performance.now() }),
      toggleHold: () => dispatch({ type: "hold", at: performance.now() }),
      suspend: (value: boolean) =>
        dispatch({ type: "suspend", value, at: performance.now() }),
      setHolding: (hold: boolean) =>
        dispatch({ type: "holding", hold, at: performance.now() }),
      anchor: (stages: Timed[], spent: number, hold: boolean) =>
        dispatch({
          type: "anchor",
          route: liveRoute(leg, start, stages, trolley, cutoff),
          spent,
          hold,
          at: performance.now(),
        }),
      seek: (seconds: number) =>
        dispatch({ type: "seek", seconds, at: performance.now() }),
      setSpeed: (speed: number) =>
        dispatch({ type: "speed", speed, at: performance.now() }),
    }),
    [leg, start, trolley, cutoff],
  );
  // Keep the index valid during the render which replaces the stage list,
  // even before the layout effect settles the old monotonic clock.
  const current =
    route === state.route
      ? state
      : liveReducer(state, { type: "route", route, at: state.at });
  return { ...liveView(current), ...controls };
}
