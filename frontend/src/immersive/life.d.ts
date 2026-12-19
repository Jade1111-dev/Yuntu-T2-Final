import type { Scene, Vector3 } from "three";
import type { WalkStep } from "./route";
export type Crowd = "normal" | "busy" | "off";
export function life(
  scene: Scene,
): (
  floor: number,
  eye: Vector3,
  seconds: number,
  step: WalkStep,
  crowd: Crowd,
  serviceProgress?: number,
) => { guests: number; staff: number };
