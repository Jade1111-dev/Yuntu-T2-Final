import type { Proposal } from "./Advisor";

export type ProposalFrame = {
  clock: number;
  eta: number;
  cutoff: number;
  buffer: number;
  quotedSpent?: number;
  spent?: number;
};

export type Forecast = {
  arrival: number;
  margin: number;
  stale?: "progress" | "risk" | "closed";
};

// Match T2's whole-second planner. Exactly at closing is already too late.
export function gateRisk(marginSeconds: number, bufferMinutes: number) {
  return marginSeconds < 1
    ? "late"
    : marginSeconds < bufferMinutes * 60
      ? "tight"
      : "ok";
}

// Keep the signed quote intact. When the passenger stands still both routes
// lose the same amount of time. Walking or changing stages can change the
// route itself, so only a new server preview can be acted on in that case.
export function forecast(
  quote: Pick<Proposal, "arrival" | "margin_s" | "delta_s" | "action">,
  frame?: ProposalFrame,
): Forecast {
  if (!frame)
    return { arrival: Date.parse(quote.arrival), margin: quote.margin_s };

  const { clock, eta, cutoff, buffer, quotedSpent, spent } = frame;
  const arrival = eta + quote.delta_s * 1000;
  const margin = Math.floor((cutoff - arrival) / 1000);
  if (clock >= cutoff) return { arrival, margin, stale: "closed" };
  if (quote.action !== "hold" && quote.action !== "resume") {
    if (spent !== quotedSpent || arrival < clock)
      return { arrival, margin, stale: "progress" };
    const changed = (before: number, now: number) =>
      gateRisk(before, buffer) !== gateRisk(now, buffer);
    if (
      changed(quote.margin_s, margin) ||
      changed(quote.margin_s + quote.delta_s, margin + quote.delta_s)
    )
      return { arrival, margin, stale: "risk" };
  }
  return { arrival, margin };
}
