// The same world units, floor and polyline as the overhead map. The perspective
// camera is a view only: it never updates route progress or the trip clock.
import * as T from "three";
import { angle, guide, route } from "../immersive/route";
import type { Overlay } from "./Scene";

export function eyeLevel(
  canvas: HTMLCanvasElement,
  redraw: () => void,
  floor: string,
  onTurn: (turned: boolean) => void,
  tap?: (x: number, y: number) => void,
) {
  const layer = new T.Group();
  layer.position.y = 0.18;
  layer.visible = false;
  const arrows = guide(layer);
  const camera = new T.PerspectiveCamera(69, 1, 0.08, 1400);
  const entranceYaw = floor.startsWith("B") ? Math.PI : 0;
  let yaw = 0,
    pitch = 0,
    grab: number | null = null,
    movement = 0,
    lastX = 0,
    lastY = 0;
  let segment: number[][] | undefined,
    shape: ReturnType<typeof route> | undefined,
    enabled = false;

  function reset() {
    if (!enabled) return;
    yaw = pitch = 0;
    onTurn(false);
    redraw();
  }
  function shift(dx: number, dy: number) {
    yaw = angle(yaw + dx);
    pitch = T.MathUtils.clamp(pitch + dy, -1, 1);
    onTurn(Math.abs(yaw) + Math.abs(pitch) > 0.035);
    redraw();
  }
  function start(e: PointerEvent) {
    if (!enabled || grab !== null || e.button !== 0) return;
    grab = e.pointerId;
    movement = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(grab);
  }
  function drag(e: PointerEvent) {
    if (!enabled || e.pointerId !== grab) return;
    movement += Math.hypot(lastX - e.clientX, lastY - e.clientY);
    const gain = 2 / Math.min(580, canvas.clientHeight || 580);
    shift((lastX - e.clientX) * gain, (e.clientY - lastY) * gain);
    lastX = e.clientX;
    lastY = e.clientY;
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== grab) return;
    grab = null;
    if (enabled && e.type === "pointerup" && movement < 6)
      tap?.(e.offsetX, e.offsetY);
  }
  function keydown(e: KeyboardEvent) {
    if (!enabled || e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.code) {
      case "KeyR":
        reset();
        break;
      case "ArrowLeft":
        shift(-0.16, 0);
        break;
      case "ArrowRight":
        shift(0.16, 0);
        break;
      case "ArrowUp":
        shift(0, 0.12);
        break;
      case "ArrowDown":
        shift(0, -0.12);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  canvas.addEventListener("pointerdown", start);
  canvas.addEventListener("pointermove", drag);
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("lostpointercapture", end);
  canvas.addEventListener("dblclick", reset);
  canvas.addEventListener("keydown", keydown);

  function align(data: Overlay) {
    if (!data.traveler) return;
    const path = data.highlighted,
      [x, , z] = data.traveler;
    if (
      segment !== path &&
      (!segment ||
        path.length !== segment.length ||
        path.some(
          ([x, , z], i) => x !== segment![i][0] || z !== segment![i][2],
        ))
    ) {
      if (segment) reset();
      segment = path;
      let endYaw = entranceYaw;
      for (let i = path.length - 1; i > 0; --i) {
        const dx = path[i][0] - path[i - 1][0],
          dz = path[i][2] - path[i - 1][2];
        if (Math.hypot(dx, dz) > 0.001) {
          endYaw = Math.atan2(dx, -dz);
          break;
        }
      }
      shape =
        path.length > 1
          ? route({
              path_xy: path.map(([x, , z]) => [x, z]),
              name: "",
              kind: "walk",
              floor: 0,
              yaw: endYaw,
            })
          : undefined;
      layer.visible = !!shape?.length;
      if (shape) arrows.set(shape);
    }

    // Live already resolved the fraction walked, including backtracking or
    // crossings. Map-only callers supply a point instead of a progress value.
    const distance =
      shape && Number.isFinite(data.progress)
        ? shape.length * T.MathUtils.clamp(data.progress!, 0, 1)
        : projectedDistance(path, x, z);
    arrows.advance(distance);
    const pose = shape?.length
      ? shape.pose(distance / shape.length)
      : undefined;
    camera.position.set(x, 1.9, z);
    camera.rotation.set(
      (pose?.pitch ?? -0.08) + pitch,
      -(pose?.yaw ?? entranceYaw) - yaw,
      0,
      "YXZ",
    );
  }
  return {
    camera,
    align,
    layer,
    reset,
    set(value: boolean) {
      enabled = value;
      layer.visible = enabled && !!shape?.length;
      yaw = pitch = 0;
      grab = null;
      redraw();
    },
    resize(w: number, h: number) {
      camera.aspect = w / h;
      camera.fov = T.MathUtils.clamp(69 + (1.1 - camera.aspect) * 13, 63, 81);
      camera.updateProjectionMatrix();
    },
    dispose() {
      canvas.removeEventListener("pointerdown", start);
      canvas.removeEventListener("pointermove", drag);
      canvas.removeEventListener("pointerup", end);
      canvas.removeEventListener("lostpointercapture", end);
      canvas.removeEventListener("dblclick", reset);
      canvas.removeEventListener("keydown", keydown);
    },
  };
}

function projectedDistance(path: number[][], x: number, z: number) {
  let best = Infinity,
    total = 0,
    travelled = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, , b] = path[i - 1],
      dx = path[i][0] - a,
      dz = path[i][2] - b;
    const length = Math.hypot(dx, dz);
    if (length < 0.001) continue;
    const t = T.MathUtils.clamp(
      ((x - a) * dx + (z - b) * dz) / (length * length),
      0,
      1,
    );
    const gap = Math.hypot(x - a - t * dx, z - b - t * dz);
    if (gap < best) {
      travelled = total + t * length;
      best = gap;
    }
    total += length;
  }
  return travelled;
}
