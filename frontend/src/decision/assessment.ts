import type { Result, Shop, Timed } from "../t2/trip";
import type { Forecast } from "./forecast";

export function arrivalBudget(eta: number, cutoff: number, buffer: number) {
  // Use whole seconds consistently with solveWindow. Arrival at cutoff fails,
  // even for a user who has explicitly requested no buffer.
  const arrival = Math.ceil(eta);
  const limit = Math.ceil(cutoff) - 1;
  const target = Math.min(limit, Math.floor(cutoff - buffer));
  return {
    arrival,
    margin: Math.floor(cutoff - arrival),
    slack: target - arrival,
    state: arrival > limit ? "late" : arrival > target ? "tight" : "ok",
  } as const;
}

export function securityState(stages: Timed[], spent: number) {
  const stage = stages.find((s) => s.kind === "security");
  const resumed = stages.some((s) => s.kind === "walk" && s.queue_s != null);
  const locked =
    !stage ||
    resumed ||
    stage.queue_s == null ||
    spent >= stage.start + stage.walk_s;
  return { stage, resumed, locked };
}

type Visit = Result["schedule"]["visits"][number];

// Perturb just the upcoming queue. Replay the booked shop durations on the
// same path. A later arrival can replace opening wait or invalidate a visit.
export function queueStress(
  stages: Timed[],
  spent: number,
  eta: number,
  forecast: Pick<Forecast, "p50_s" | "p90_s">,
  visits: readonly Visit[] = [],
  shops: readonly Shop[] = [],
) {
  const { stage, locked } = securityState(stages, spent);
  if (locked || !stage) return;
  const extra = Math.max(0, forecast.p90_s - forecast.p50_s);
  if (!extra) return;
  const start = eta - stages.at(-1)!.end;
  let delay = extra;
  for (const s of stages) {
    if (s.start < stage.end || s.kind !== "shop" || s.stop_id) continue;
    const visit = visits.find((v) => v.name === s.name);
    const shop = shops.find((x) => x.id === visit?.id);
    if (!visit || !shop || visit.duration_s > s.service_s)
      return { extra, conflict: s.name } as const;
    const wait = s.service_s - visit.duration_s;
    delay = Math.max(0, delay - wait);
    if (shop.opens === "00:00" && shop.closes === "24:00") continue;
    const seconds = (t: string) =>
      3600 * Number(t.slice(0, 2)) + 60 * Number(t.slice(3));
    const local = start + s.end - visit.duration_s + 8 * 3600;
    const service = local % 86400;
    if (
      service < seconds(shop.opens) ||
      service + delay + visit.duration_s > seconds(shop.closes)
    )
      return { extra, conflict: s.name } as const;
  }
  return { extra, absorbed: extra - delay, eta: eta + delay } as const;
}
