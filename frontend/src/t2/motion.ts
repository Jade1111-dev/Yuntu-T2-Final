import { useEffect, useState } from "react";
import type { Timed, Stage } from "./trip";
import type { Position } from "./equipment";

// Interpolate by distance so short bends and long corridors have the same pace.
export function along(stage: Timed, progress: number): Position {
  const path = stage.path_xz;
  const lengths = path
    .slice(1)
    .map(([x, z], i) => Math.hypot(x - path[i][0], z - path[i][1]));
  let left = lengths.reduce((a, b) => a + b, 0) * progress;
  for (const [i, len] of lengths.entries()) {
    if (len && left < len) {
      const [x, z] = path[i],
        [endX, endZ] = path[i + 1];
      return {
        floor: stage.floor,
        x: x + ((endX - x) * left) / len,
        z: z + ((endZ - z) * left) / len,
      };
    }
    left -= len;
  }
  const [x, z] = path.at(-1)!;
  return { floor: stage.floor, x, z };
}

function firstControl(s: Stage) {
  return s.kind === "security" || s.kind === "customs";
}

export function useJourneyMotion(
  stages: Timed[],
  trolley: boolean,
  suspended?: { current: boolean },
) {
  const [step, setStep] = useState(0);
  const [progress, setProgress] = useState(0);
  const [walking, walk] = useState(false);
  const [blocked, block] = useState(false);
  const index = Math.min(step, Math.max(0, stages.length - 1));
  const active = stages[index];
  const limit = trolley ? stages.findIndex(firstControl) : -1;
  const stopped =
    limit !== -1 && (index > limit || (index === limit && progress === 1));
  const finished = !!active && index === stages.length - 1 && progress === 1;

  function goTo(next: number, fraction = 1, route: Stage[] = stages) {
    walk(false);
    const boundary = trolley ? route.findIndex(firstControl) : -1;
    const beyond = boundary !== -1 && next > boundary;
    setStep(beyond ? boundary : next);
    setProgress(beyond ? 1 : fraction);
    block(beyond);
    return !beyond;
  }
  function resume() {
    if (stopped) {
      block(true);
      return;
    }
    if (finished) goTo(0, 0);
    walk(true);
  }

  useEffect(() => {
    if (!walking || !active) return;
    if (stopped || finished) {
      walk(false);
      block(stopped);
      return;
    }
    if (progress === 1) {
      setStep(index + 1);
      setProgress(0);
      return;
    }
    // Accelerated map traversal only. It never changes PAJP's trip clock.
    const duration = Math.min(8500, Math.max(1800, active.distance_m * 36));
    const timer = window.setInterval(() => {
      if (!suspended?.current)
        setProgress((p) => Math.min(1, p + 80 / duration));
    }, 80);
    return () => clearInterval(timer);
  }, [active, walking, index, progress === 1, stopped, finished]);

  return {
    active,
    index,
    progress,
    walking,
    finished,
    blocked,
    goTo,
    resume,
    pause: () => walk(false),
    dismiss: () => block(false),
    position: active ? along(active, progress) : undefined,
  };
}
