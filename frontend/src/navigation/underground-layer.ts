import * as T from "three";
import { populationLayer } from "../immersive/life";
import type { Overlay, View } from "./Scene";
import {
  facilityHotspots,
  undergroundLayout,
  type Hotspot,
} from "./underground";

type Target = Hotspot & { actor?: "standing" | "walking" };
type Hit = {
  target: Target;
  x: number;
  top: number;
  bottom: number;
  radius: number;
  distance: number;
};

export function projectHotspots(
  targets: Target[],
  camera: T.PerspectiveCamera,
  width: number,
  height: number,
) {
  const hits: Hit[] = [];
  const point = new T.Vector3();
  camera.updateMatrixWorld();
  for (const target of targets) {
    const { x, z } = target;
    const distance = Math.hypot(x - camera.position.x, z - camera.position.z);
    const person = !!target.actor;
    if (distance > (person ? 11 : 15)) continue;
    point.set(x, person ? 2.06 : 2.38, z).project(camera);
    if (
      point.z < -1 ||
      point.z > 1 ||
      Math.abs(point.x) > 1 ||
      Math.abs(point.y) > 1
    )
      continue;
    const px = ((1 + point.x) * width) / 2;
    const top = ((1 - point.y) * height) / 2;
    point.set(x, 0, z).project(camera);
    const bottom = ((1 - point.y) * height) / 2;
    hits.push({
      target,
      x: px,
      top,
      bottom,
      radius: Math.max(14, (bottom - top) * (person ? 0.19 : 0.38)),
      distance,
    });
  }
  hits.sort((a, b) => a.distance - b.distance);
  const labels: Hit[] = [];
  for (const hit of hits) {
    const { target, x, top } = hit;
    if (
      target.actor === "walking" ||
      x < 12 ||
      x > width - 12 ||
      top < 55 ||
      top > height - 50
    )
      continue;
    if (
      labels.some(
        (h) =>
          h.target.kind === target.kind ||
          (Math.abs(h.x - x) < 96 && Math.abs(h.top - top) < 44),
      )
    )
      continue;
    labels.push({ ...hit, x: T.MathUtils.clamp(x, 47, width - 47) });
  }
  return { hits, labels };
}

export function undergroundLayer(
  host: HTMLElement,
  canvas: HTMLCanvasElement,
  view: View,
  scene: T.Scene,
  pick: (id: string) => void,
  invalidate: () => void,
) {
  const floor = view.floor === "B1" ? -1 : -2;
  const { population, facilities, floorHeight } = undergroundLayout(view);
  const group = new T.Group();
  scene.add(group);
  let targets: Target[] = [],
    hits: Hit[] = [];
  const actors = populationLayer(
    group,
    { [floor]: population },
    (x, z, role, standing) => {
      const guest = role === "guest";
      targets.push({
        x,
        z,
        kind: guest ? "traveler" : role === "screen" ? "screen" : "staff",
        title: guest ? "旅客" : role === "screen" ? "初检员" : "工作人员",
        actor: standing ? "standing" : "walking",
      });
    },
    floorHeight,
  );
  const chips = new Map<string, HTMLButtonElement>();
  let timer = 0,
    previewTime = 0,
    lastTime = 0,
    frozenTime: number | undefined;
  function draw(
    data: Overlay,
    camera: T.PerspectiveCamera,
    width: number,
    height: number,
    reduced: boolean,
  ) {
    const state = data.underground;
    if (!state) return;
    // Live/playback use only itinerary time. Idle preview can animate the
    // visitors locally without advancing a route, including after a pause.
    window.clearTimeout(timer);
    const preview =
      !state.paused && !reduced && !state.clock && !data.lines.length;
    const now = performance.now();
    if (preview && lastTime)
      previewTime += Math.min(0.25, (now - lastTime) / 1000);
    lastTime = preview ? now : 0;
    if (preview) timer = window.setTimeout(invalidate, 100);
    const time = reduced ? 0 : state.clock || previewTime;
    frozenTime = state.paused ? (frozenTime ?? time) : undefined;
    targets = facilityHotspots(facilities, data);
    const counts = actors(
      floor,
      camera.position,
      frozenTime ?? time,
      {
        floor,
        kind: "walk",
        name: "",
        yaw: 0,
        path_xy: data.highlighted.length
          ? data.highlighted.map(([x, , z]) => [x, z])
          : [[camera.position.x, camera.position.z]],
      },
      state.crowd,
    );
    canvas.dataset.guests = String(counts.guests);
    canvas.dataset.staff = String(counts.staff);
    const projection = projectHotspots(targets, camera, width, height);
    hits = projection.hits;
    for (const [kind, chip] of chips) {
      chip.hidden = !projection.labels.some((h) => h.target.kind === kind);
    }
    for (const {
      x,
      top,
      target: { kind, title },
    } of projection.labels) {
      let chip = chips.get(kind);
      if (!chip) {
        chip = document.createElement("button");
        chip.type = "button";
        chip.dataset.undergroundHotspot = kind;
        chip.addEventListener("click", () => pick("underground:" + kind));
        chips.set(kind, chip);
        host.append(chip);
      }
      if (chip.textContent !== title) chip.textContent = title;
      chip.style.transform =
        "translate(" +
        Math.round(x) +
        "px," +
        Math.round(top) +
        "px) translate(-50%, -100%)";
    }
  }
  return {
    draw,
    tap(x: number, y: number) {
      const hit = hits.find(
        (h) => Math.abs(h.x - x) <= h.radius && h.top <= y && y <= h.bottom,
      );
      if (hit) pick("underground:" + hit.target.kind);
    },
    dispose() {
      window.clearTimeout(timer);
      for (const chip of chips.values()) chip.remove();
    },
  };
}
