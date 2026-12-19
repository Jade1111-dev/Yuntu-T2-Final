import type { Floor } from "../indoor/plan";
import type { Overlay, Pin } from "../navigation/Scene";
import { point, type Timed } from "./trip";

export function stagesOnFloor(
  floor: Floor,
  stages: Timed[],
  active: number,
): Overlay {
  const pins: Pin[] = [],
    lines: number[][][] = [];
  stages.forEach((s, i) => {
    if (s.floor !== floor || s.kind === "relocate") return;
    if (s.path_xz.length > 1) lines.push(s.path_xz.map(point));
    if (i === 0 || stages[i - 1].floor !== floor)
      pins.push({
        name: i === 0 ? "起点" : "换层出口",
        point: point(s.path_xz[0]),
        priority: 1,
        id: "start-" + i,
      });
    if (
      (s.kind !== "shop" || s.stop_id) &&
      s.kind !== "duty" &&
      s.kind !== "walk"
    )
      pins.push({
        name: s.name,
        id: String(i),
        point: point(s.path_xz.at(-1)!),
        priority: active === i ? 10 : s.kind === "gate" ? 5 : 1,
      });
  });
  const current = stages[active];
  const highlighted =
    current?.floor === floor ? current.path_xz.map(point) : [];
  return { pins, lines, highlighted };
}
