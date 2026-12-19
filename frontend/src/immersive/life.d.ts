import type { Group, Scene, Vector3 } from "three";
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

export type LocalPopulation = {
  stations: [];
  people: {
    id: number;
    x: number;
    y: number;
    a: number;
    mode: "wait" | "work";
    role: "guest" | "guide" | "screen";
  }[];
  routes: {
    id: number;
    x: number;
    z: number;
    dx: number;
    dz: number;
    length: number;
    a: number;
    phase: number;
  }[];
};
export function populationLayer(
  group: Group,
  population: Record<number, LocalPopulation>,
  onPerson: (x: number, z: number, role: string, standing: boolean) => void,
  floorHeight: (x: number, z: number) => number,
): ReturnType<typeof life>;
