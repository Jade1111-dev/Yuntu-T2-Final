import { useMemo, useLayoutEffect, useRef } from "react";
import { ArrowUpDown, MapPinned, ShieldCheck, Ticket } from "lucide-react";
import { WalkView, type WalkStep } from "../immersive/WalkView";
import { projectStages } from "../immersive/projection";
import { getModel } from "../show/model";
import { serviceAt } from "../simulation/progress";
import type { Crowd } from "../simulation/Simulation";
import type { Timed } from "./trip";
import { departureDoor, type Floor } from "../indoor/plan";
import geometry from "../immersive/projection.json";
import "./detail.css";

// The same door and lift landmarks used for the first frame of a route.
export function previewStep(
  floor: Floor,
  name: string,
  international: boolean,
): WalkStep | undefined {
  const doors: Record<number, number> = geometry.doors;
  const starts = {
    "1F": [0, 145],
    "2F": geometry.lifts.国内候机区电梯,
    "3F": [doors[departureDoor(international)], 164],
    "4F": geometry.lifts.北指廊电梯,
  };
  if (floor === "B1" || floor === "B2") return;
  return {
    name,
    kind: "walk",
    floor: parseInt(floor),
    path_xy: [starts[floor]],
    // Face the gates from the lift rather than the nearest support column.
    yaw: floor === "2F" ? -2.22 : floor === "4F" ? 0.68 : 0,
  };
}

// This is a presentation cache only. The prior projected path is needed
// to clip a walked prefix at exactly the same point after a gate change.
export function useProjection(stages: Timed[], journey: number) {
  const previous = useRef<{ id: number; steps: (WalkStep | null)[] }>();
  const mapped = useMemo(() => {
    if (!stages.length) return [];
    try {
      return projectStages(
        stages,
        previous.current?.id === journey ? previous.current.steps : undefined,
      );
    } catch (e) {
      console.warn("精细模型投影不可用", e);
      return stages.map(() => null);
    }
  }, [stages, journey]);
  useLayoutEffect(() => {
    previous.current = { id: journey, steps: mapped };
  }, [journey, mapped]);
  return mapped;
}
type Props = {
  visible: boolean;
  step: WalkStep;
  stage?: Timed;
  progress: number;
  spent: number;
  clock: number;
  crowd: Crowd;
  ready: () => void;
  fail: () => void;
};
export function DetailLayer({
  visible,
  step,
  stage,
  progress,
  spent,
  clock,
  crowd,
  ready,
  fail,
}: Props) {
  return (
    <div
      className="detailed-layer"
      aria-hidden={!visible}
      data-model-step={step.kind}
    >
      <WalkView
        model={getModel}
        step={step}
        progress={progress}
        crowd={crowd}
        simTime={stage ? clock / 1000 : undefined}
        serviceProgress={stage ? serviceAt(stage, spent) : undefined}
        onReady={ready}
        onFail={fail}
      />
    </div>
  );
}

export function CurrentGuide({
  stage,
  spent,
  progress,
}: {
  stage: Timed;
  spent: number;
  progress: number;
}) {
  const service = serviceAt(stage, spent);
  const Icon =
    stage.kind === "security"
      ? ShieldCheck
      : stage.kind === "checkin"
        ? Ticket
        : stage.next_floor
          ? ArrowUpDown
          : MapPinned;
  const remaining =
    service !== undefined ? Math.ceil(Math.max(0, stage.end - spent)) : 0;
  return (
    <div className="detail-current">
      <i>
        <Icon size={22} />
      </i>
      <div>
        <small>
          {stage.floor} ·{" "}
          {service !== undefined
            ? "办理与停留"
            : progress === 1
              ? "已到达"
              : "沿金色箭头前进"}
        </small>
        <strong>{stage.name}</strong>
      </div>
      <b>
        {service !== undefined
          ? Math.floor(remaining / 60) +
            "分" +
            String(remaining % 60).padStart(2, "0") +
            "秒"
          : Math.ceil((1 - progress) * stage.distance_m) + " m"}
      </b>
    </div>
  );
}
