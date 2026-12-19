import type { Timed } from "../t2/trip";
import type { ServiceKind, SimStage } from "./Simulation";

export function serviceIndex(stages: Timed[], kind: ServiceKind) {
  return stages.findIndex(
    (s) =>
      (kind === "check"
        ? s.kind === "checkin" || (s.kind === "bag" && !s.stop_id)
        : s.kind === "security") && s.service_s > 0,
  );
}
export function serviceAt(step: Timed, spent: number) {
  const start = step.start + step.walk_s;
  if (spent < start || !step.service_s) return undefined;
  return Math.min(1, Math.max(0, (spent - start) / step.service_s));
}
// Milestones are read from the same clock as the moving dot. This deliberately
// stores no completion flags: seeking or replaying restores every procedure.
export function serviceState(
  stages: Timed[],
  kind: ServiceKind,
  spent: number,
): SimStage | undefined {
  const step = stages[serviceIndex(stages, kind)];
  if (!step) return undefined;
  const p = serviceAt(step, spent);
  return {
    name: step.name,
    state: p === undefined ? "pending" : p === 1 ? "done" : "active",
    progress: p ?? 0,
  };
}
export function serviceTarget(
  stages: Timed[],
  kind: ServiceKind,
  part: number,
  spent: number,
) {
  const i = serviceIndex(stages, kind),
    step = stages[i];
  if (
    !step ||
    spent >= step.end ||
    !Number.isFinite(part) ||
    part < 0 ||
    part > 1
  )
    return;
  if (
    kind === "sec" &&
    (stages[serviceIndex(stages, "check")]?.end ?? 0) > spent
  )
    return;
  return Math.max(
    spent,
    step.start + step.walk_s + Math.ceil(part * step.service_s),
  );
}
