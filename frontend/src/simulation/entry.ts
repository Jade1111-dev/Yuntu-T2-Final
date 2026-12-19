import type { Timed } from "../t2/trip";

export type EntryFloor = "B1" | "B2";
type State = "pending" | "active" | "done" | "absent";

export type EntryProgress = {
  screen?: Timed;
  transfer?: Timed;
  screenState: State;
  transferState: State;
  next?: {
    kind: "screen" | "transfer";
    label: string;
    detail: string;
    /** Absolute indoor route seconds, excluding outdoor travel and live holds. */
    target: number;
  };
  blocked?: string;
};

function state(step: Timed | undefined, spent: number): State {
  if (!step) return "absent";
  if (spent >= step.end) return "done";
  return spent >= step.start + step.walk_s ? "active" : "pending";
}

// During a relocation the backend keeps elapsed checkpoint time in a walk
// record and shortens the resumed service. Credit it at this desk only.
function previouslyScreened(stages: readonly Timed[], screen: Timed) {
  const point = screen.path_xz.at(-1);
  let used = 0;
  for (const s of stages) {
    if (s === screen) break;
    const end = s.path_xz.at(-1);
    if (
      s.floor === screen.floor &&
      s.name === screen.name &&
      point &&
      end &&
      end[0] === point[0] &&
      end[1] === point[1]
    )
      used = s.kind === "walk" ? used + s.service_s : 0;
  }
  return used;
}

/** Derive every button from the current signed timeline, including after a seek. */
export function entryProgress(
  stages: readonly Timed[],
  spent: number,
  floor: EntryFloor,
): EntryProgress {
  const here = stages.filter((s) => s.floor === floor && !s.stop_id);
  const screen = here.find((s) => s.kind === "screen");
  const transfer = here.find(
    (s) =>
      s.next_floor &&
      s.next_floor !== floor &&
      (s.kind === "lift" || s.kind === "stairs" || s.kind === "escalator"),
  );
  const result: EntryProgress = {
    screen,
    transfer,
    screenState: state(screen, spent),
    transferState: state(transfer, spent),
  };
  if (!screen && !transfer) return result;
  if (!Number.isFinite(spent) || spent < 0)
    return { ...result, blocked: "请先到达航站楼入口。" };

  const step = screen && spent < screen.end ? screen : transfer;
  if (!step || spent >= step.end) return result;

  // A replan may prepend signed walking history, or insert an urgent visit.
  // Fast-forward through approach walks only, never a stop or another floor.
  for (const s of stages) {
    if (s === step) break;
    if (s.end <= spent) continue;
    if (s.floor !== floor)
      return { ...result, blocked: "请先返回旅客所在楼层。" };
    if (s.kind !== "walk" || s.stop_id || s.service_s || s.next_floor)
      return { ...result, blocked: `请先按行程完成「${s.name}」。` };
  }

  const arrive = step.start + step.walk_s;
  if (step === screen) {
    const used = previouslyScreened(stages, step);
    const scanned = arrive + Math.ceil((step.service_s + used) / 2) - used;
    result.next =
      spent < arrive
        ? {
            kind: "screen",
            label: "前往初检口",
            target: arrive,
            detail: `沿人行通道前往${step.name}。`,
          }
        : spent < scanned && scanned < step.end
          ? {
              kind: "screen",
              label: "放置随身行李",
              target: scanned,
              detail: "按初检员提示，将随身行李放到传送带上。",
            }
          : {
              kind: "screen",
              label: "取回行李并通过初检",
              target: step.end,
              detail: "核对并取回随身物品。登机前还需通过正式安检。",
            };
  } else {
    const mode =
      step.kind === "lift" ? "直梯" : step.kind === "stairs" ? "楼梯" : "扶梯";
    result.next =
      spent < arrive
        ? {
            kind: "transfer",
            label: "前往" + mode,
            target: arrive,
            detail: `请沿引导线前往${step.name}。`,
          }
        : {
            kind: "transfer",
            label:
              (mode === "楼梯" ? "走" : "乘") + mode + "到 " + step.next_floor,
            target: step.end,
            detail: `到达 ${step.next_floor} 后继续跟随本次行程。`,
          };
  }
  return result;
}
