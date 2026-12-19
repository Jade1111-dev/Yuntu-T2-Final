// Browser port of the personal algorithms in Yuntu-Evaluation/src/plan.py
// (A4/A5) and Personal-Agent-Evidence/src/agent.py (PA3).
// Use the same time base for all inputs, in seconds. No access to Date.now,
// sensor state or the unobserved answer. Recompute on every gate/clock change.

export type TimeWindow = { start: number; end: number }; // inclusive, integer seconds
// Entry is blocked from start up to, but not including, end. Offset is the
// travel time from setting off to reaching this segment.
// Optional comparison scenario only. The café exit closes 17–13 min
// before the cutoff. It does not affect the route bypassing the café.
export function exitClosure(cutoff: number) {
  return { start: cutoff - 17 * 60, end: cutoff - 13 * 60 };
}
export type Closure = { start: number; end: number; offset?: number };
export type WindowInput = {
  now: number;
  cutoff: number;
  buffer: number;
  preparation: number;
  walk: number;
  service?: number;
  opens?: number;
  earliest?: number;
  desired?: number;
  closures?: readonly Closure[];
  hard?: boolean;
  // T2 closes at the exact cutoff. Older controlled experiments included it.
  inclusiveCutoff?: boolean;
};
type Action = {
  start: number;
  walkAt: number;
  finish: number;
  shortfall: number;
};

function before(a: Action, b: Action, want: number) {
  return (
    a.shortfall - b.shortfall ||
    Math.min(want, b.start) - Math.min(want, a.start) ||
    a.finish - b.finish ||
    a.start - b.start
  );
}

// Subtract the inverse image of each closed edge from each still-open interval.
// This retains an earlier feasible window even if waiting for reopening is too late.
function subtract(windows: TimeWindow[], start: number, end: number) {
  return windows.flatMap((w) => {
    if (start > w.end || end <= w.start) return [w];
    const left = { start: w.start, end: start - 1 },
      right = { start: end, end: w.end };
    return [left, right].filter((p) => p.start <= p.end);
  });
}

export function solveWindow(input: WindowInput) {
  const { cutoff, buffer, closures = [] } = input;
  const prep = Math.ceil(input.preparation);
  const walk = Math.ceil(input.walk);
  const service = Math.ceil(input.service ?? 0);
  const opens = input.opens ?? -Infinity;
  const earliest = Math.ceil(Math.max(input.now, input.earliest ?? input.now));
  const want = Math.floor(input.desired ?? Infinity);
  const limit = input.inclusiveCutoff
    ? Math.floor(cutoff)
    : Math.ceil(cutoff) - 1;
  const target = Math.min(limit, Math.floor(cutoff - buffer));
  function windowsUntil(end: number) {
    const latest = end - service - walk - prep;
    if (earliest > latest || opens + service > end) return [];
    let windows: TimeWindow[] = [{ start: earliest, end: latest }];
    for (const c of closures) {
      if (c.end <= c.start) continue;
      const shift = prep + (c.offset ?? 0);
      windows = subtract(
        windows,
        Math.ceil(c.start - shift),
        Math.ceil(c.end - shift),
      );
    }
    return windows;
  }
  const hardWindows = windowsUntil(limit);
  const windows = windowsUntil(target);
  const latestPrep = windows.at(-1)?.end;
  const latestWalk = latestPrep === undefined ? undefined : latestPrep + prep;
  // On each open interval the lexicographic objective is piecewise linear.
  // Check both ends and the preferred point, then replay the entry and finish.
  let choice: Action | undefined;
  // If opening itself prevents the buffer, any start reaching the gate
  // before opening has the same shortfall.
  const preferred = Math.min(
    want,
    Math.max(target - service, opens) - walk - prep,
  );
  for (const { start: lo, end: hi } of input.hard ? windows : hardWindows) {
    for (const start of [lo, hi, Math.min(hi, Math.max(lo, preferred))]) {
      const walkAt = start + prep;
      const finish = Math.max(walkAt + walk, opens) + service;
      if (
        finish > (input.hard ? target : limit) ||
        closures.some((c) => {
          const entry = walkAt + (c.offset ?? 0);
          return entry >= c.start && entry < c.end;
        })
      )
        continue;
      const candidate = {
        start,
        walkAt,
        finish,
        shortfall: Math.max(0, finish + buffer - cutoff),
      };
      if (!choice || before(candidate, choice, want) < 0) choice = candidate;
    }
  }
  return { hardWindows, windows, latestPrep, latestWalk, choice };
}

export type DecisionOption = {
  minutes: number;
  /** Arrival before adding preparation. Includes the remaining net coffee time. */
  eta: number;
  /** Seconds to reach the café from the current position, included in eta. */
  approach?: number;
  /** Coffee already consumed, in seconds. */
  consumed?: number;
  closures?: readonly Closure[];
};
export type DecisionInput = {
  now: number;
  cutoff: number;
  buffer: number;
  options: readonly DecisionOption[];
  preparation?: number;
  closures?: readonly Closure[];
  askCost?: number;
  replyDelay?: number;
};
export type DecisionRow = {
  minutes: number;
  eta: number;
  margin: number;
  preparation: number;
  feasible: boolean;
  meetsBuffer: boolean;
  blocked: boolean;
  latestPrep?: number;
  latestWalk?: number;
  windows: TimeWindow[];
  hardWindows: TimeWindow[];
};
export type Decision = {
  rows: DecisionRow[];
  best?: number;
  fallback?: number;
  minutes?: number;
  latestPrep?: number;
  latestWalk?: number;
  windows: TimeWindow[];
  ask: boolean;
  gain: number;
  cost: number;
  net: number;
  reason: string;
  ready?: number;
  packing?: number;
  question: string;
  /** A common reminder if the passenger doesn't answer. */
  reminder?: number;
};

function itinerary(
  input: DecisionInput,
  option: DecisionOption,
  preparation: number,
) {
  const now = Math.ceil(input.now);
  const rest = Math.max(
    0,
    Math.ceil(60 * option.minutes - (option.consumed ?? 0)),
  );
  const arrival = now + Math.max(0, Math.floor(option.approach ?? 0));
  const start = arrival + rest;
  const walk = Math.ceil(option.eta) - start;
  const prep = option.minutes > 0 ? Math.max(0, Math.ceil(preparation)) : 0;
  const closures = [...(input.closures ?? []), ...(option.closures ?? [])];
  const query = {
    now: arrival,
    walk,
    preparation: prep,
    cutoff: input.cutoff,
    buffer: input.buffer,
    closures,
  };
  const solution = solveWindow({ ...query, earliest: start, desired: start });
  const blocked = closures.some((c) => {
    const entry = start + prep + (c.offset ?? 0);
    return entry >= c.start && entry < c.end;
  });
  const eta = Math.ceil(option.eta) + prep;
  const margin = input.cutoff - eta;
  // A quote is for a fixed stop length. Do not silently replace it by a
  // later start, which would make ETA differ from the route the user accepts.
  const valid =
    walk >= 0 && Number.isFinite(eta) && (option.minutes === 0 || rest > 0);
  const feasible = valid && !blocked && solution.choice?.start === start;
  const row: DecisionRow = {
    minutes: option.minutes,
    eta,
    margin,
    preparation: prep,
    feasible,
    blocked,
    meetsBuffer: feasible && margin >= input.buffer,
    windows: valid ? solution.windows : [],
    hardWindows: valid ? solution.hardWindows : [],
    latestPrep: valid ? solution.latestPrep : undefined,
    latestWalk: valid ? solution.latestWalk : undefined,
  };
  return { row, query, start };
}

function plan(input: DecisionInput, preparation: number) {
  const quotes = input.options.map((o) => itinerary(input, o, preparation));
  const rows = quotes.map((o) => o.row);
  const feasible = rows.filter((row) => row.feasible);
  // Prefer the longest net rest achieving the buffer. If none can do it,
  // preserve as much of the buffer as possible without missing the flight.
  const best = feasible
    .filter((row) => row.meetsBuffer)
    .sort((a, b) => b.minutes - a.minutes || a.eta - b.eta)[0];
  const fallback = feasible.sort(
    (a, b) => a.eta - b.eta || b.minutes - a.minutes,
  )[0];
  return { rows, best, fallback, selected: best ?? fallback, quotes };
}

// Personal Agent experiment. All quantities are seconds, including the cost
// of interruption. V2 is opt-in for simulation only, without assumed user data.
export function valueOfAnswer(
  gain: number,
  available: number,
  cost: number,
  delay: number,
  model?: { reply: number; accuracy: number; penalty: number },
) {
  // The simulation compares expected values in minutes. Preserve its order
  // of operations at floating-point ties before converting back to seconds.
  const net = model
    ? (0.5 *
        model.reply *
        (model.accuracy * (gain / 60) -
          (1 - model.accuracy) * (model.penalty / 60)) -
        cost / 60) *
      60
    : gain - cost;
  const timely = delay <= available;
  return { ask: timely && net > 0, timely, net };
}

// The PA3 alarm is computed on the same suffix as the coffee quote. The
// discrete choices stay separate from this continuous rest opportunity.
function alarm(ready: WindowInput, desired: number) {
  const r = solveWindow({ ...ready, desired, hard: true });
  const p = solveWindow({ ...ready, preparation: 180, desired, hard: true });
  // With a closure the two cases can have disjoint safe windows. An earlier
  // alert cannot be assumed safe simply because a later one was safe.
  let reminder: number | undefined;
  for (const a of r.windows) {
    for (const b of p.windows) {
      const end = Math.min(desired, a.end, b.end);
      if (end >= Math.max(a.start, b.start))
        reminder = Math.max(reminder ?? -Infinity, end);
    }
  }
  const gain =
    reminder === undefined
      ? 0
      : Math.max(
          0,
          Math.min(
            desired,
            Math.max(r.choice?.start ?? 0, p.choice?.start ?? 0),
          ) - reminder,
        );
  return { gain, reminder };
}

export function decide(input: DecisionInput): Decision {
  const ready = plan(input, 0);
  const packing = plan(input, 180);
  const known = input.preparation != null;
  const chosen =
    !known || input.preparation === 0
      ? ready
      : input.preparation === 180
        ? packing
        : plan(input, input.preparation!);
  const selected = chosen.selected;
  const first = ready.best?.minutes;
  const alternate = packing.best?.minutes;
  const cost = Math.max(0, input.askCost ?? 30);
  const delay = Math.max(0, input.replyDelay ?? 30);
  // Use the recommended café's own route. A longer rest goal may extend
  // the opportunity only when the approach and remaining walk still match.
  const coffee = ready.quotes.filter(
    (o) => o.row.minutes > 0 && o.start > o.query.now,
  );
  const route =
    coffee.find((o) => o.row === ready.best) ??
    coffee.find((o) => o.row.minutes === alternate);
  const desired =
    route &&
    Math.max(
      ...coffee
        .filter(
          (o) =>
            o.query.now === route.query.now &&
            o.query.walk === route.query.walk,
        )
        .map((o) => o.start),
    );
  const changed = first !== alternate;
  const alarmPlan =
    !known && route && desired !== undefined
      ? alarm(route.query, desired)
      : undefined;
  const gain = known || !changed ? 0 : (alarmPlan?.gain ?? 0);
  const reminder = known ? selected?.latestPrep : alarmPlan?.reminder;
  const { ask, timely, net } = valueOfAnswer(
    gain,
    (reminder ?? -Infinity) - input.now,
    cost,
    delay,
  );
  const reason = known
    ? "已按本次回答重新计算。"
    : !coffee.length
      ? "当前没有可比较的咖啡停留。"
      : !changed
        ? "两种准备时间下建议相同，无需追问。"
        : reminder === undefined
          ? "没有共同可用的提醒时段，优先保留直达选择。"
          : !timely
            ? "剩余时间不足以等待回答，先按较早时刻提醒。"
            : !ask
              ? "可多休息的时间未超过打扰成本。"
              : "回答会改变咖啡建议，且来得及在提醒前确认。";
  return {
    rows: chosen.rows,
    best: chosen.best?.minutes,
    fallback: chosen.fallback?.minutes,
    minutes: selected?.minutes,
    latestPrep: selected?.latestPrep,
    latestWalk: selected?.latestWalk,
    windows: selected?.windows ?? [],
    ready: first,
    packing: alternate,
    ask,
    gain,
    cost,
    net,
    reason,
    reminder,
    question: "喝完咖啡后，你还需要 3 分钟收拾行李吗？",
  };
}
