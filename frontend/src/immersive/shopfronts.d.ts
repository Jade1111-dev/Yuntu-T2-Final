import type { Camera, Scene } from "three";
export function shopfronts(
  scene: Scene,
  spots: object,
  pois: object,
): (floor: number, camera: Camera, hide: boolean) => void;
