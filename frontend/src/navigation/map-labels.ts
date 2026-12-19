import { Vector3, type OrthographicCamera } from "three";
import type { Kind, Location } from "../indoor/plan";
import type { Overlay, Pin, View } from "./Scene";
import { available } from "./equipment";

// Landmarks have to be usable before the first flight is entered. At the floor
// scale prioritise orientation, then progressively expose rooms and desks.
// The two curbside destinations, controls on either side and representative
// islands get a head start over dense rows of otherwise identical facilities.
const landmarks = new Set([
  "taxi42",
  "taxi48",
  "secD2",
  "secI2",
  "screen44",
  "screen46",
  "sky-stage",
]);
const rank: Partial<Record<Kind, number>> = {
  train: 100,
  parking: 100,
  taxi: 100,
  bus: 99,
  security: 98,
  gate: 97,
  screen: 95,
  wheelchair: 94,
  carousel: 93,
  checkin: 92,
  lift: 90,
  info: 88,
  escalator: 87,
  family: 86,
  wc: 85,
  cafe: 84,
  access: 83,
  food: 82,
  lounge: 81,
  trolley: 93,
  shop: 79,
  walkway: 78,
  door: 77,
};
type Label = {
  point: Vector3;
  id?: string;
  name: string;
  title: string;
  kind?: Kind;
  priority?: number;
  count?: number;
  desk?: boolean;
  width: number;
  tag?: HTMLElement;
};
type Rect = { x: number; y: number; w: number; h: number };
type Segment = { a: Vector3; b: Vector3 };

// Intersect a projected path segment with a label (including its clear space).
function crosses({ a, b }: Segment, { x, y, w, h }: Rect) {
  const u = b.x - a.x,
    v = b.y - a.y;
  return (
    Math.abs(x - (a.x + b.x) / 2) <= w + Math.abs(u) / 2 &&
    Math.abs(y - (a.y + b.y) / 2) <= h + Math.abs(v) / 2 &&
    Math.abs(u * (y - a.y) - v * (x - a.x)) <= Math.abs(u) * h + Math.abs(v) * w
  );
}

function isStand(label: Label) {
  return label.kind === "wheelchair" || label.kind === "trolley";
}

function icon(kind: Kind) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "#terminal-" + kind);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

export function mapLabels(
  host: HTMLElement,
  view: View,
  pick: (id: string) => void,
) {
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font =
    '650 12px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
  const widthOf = (text: string) => Math.ceil(measure.measureText(text).width);
  const points = view.t2.points.filter((p) => p.f === view.floor);
  const catalogue = new Map<string, Location>();
  const amenities: Label[] = [];
  const desks: Label[] = [];
  const priority = (p: Location) =>
    (rank[p.kind] ?? 70) +
    (p.ref === view.gate || landmarks.has(p.id) ? 10 : 0) -
    (p.id.startsWith("parking-access") ? 12 : 0);
  for (const p of points.sort((a, b) => priority(b) - priority(a))) {
    const id = "poi:" + p.id;
    catalogue.set(id, p);
    if (["wait", "board", "duty"].includes(p.kind)) continue;
    const point = new Vector3(p.x, 0, p.z);
    const desk =
      p.group?.length === 1 && (p.kind === "checkin" || p.kind === "bag");
    if (desk) {
      desks.push({
        point,
        id,
        desk: true,
        title: p.name,
        name: p.id,
        width: widthOf(p.id) + 12,
      });
      if (!p.label) continue;
    }
    const name = p.kind === "security" ? p.name : (p.label ?? p.name);
    amenities.push({
      point,
      id,
      title: p.name,
      name,
      kind: desk ? "checkin" : p.kind,
      width: widthOf(name) + 37,
    });
  }

  const stands = amenities.filter(isStand);
  const byDistance = desks.map((item) => ({ item, d: 0 }));
  function caption(tag: HTMLElement, item: Label) {
    tag.title = item.title;
    if (item.kind || item.desk)
      tag.setAttribute("aria-label", "查看" + item.title);
    if (item.count !== undefined) tag.dataset.count = String(item.count);
    else delete tag.dataset.count;
    tag.lastElementChild!.textContent = item.name;
  }

  function button(item: Label) {
    const { id, kind, desk } = item;
    const tag = document.createElement(id ? "button" : "span");
    if (id) {
      tag.setAttribute("type", "button");
      tag.onclick = () => pick(id);
    }
    tag.className = kind || desk ? "scene-poi" : "scene-pin route-pin";
    if (kind || desk) {
      tag.dataset.kind = desk ? "counter" : kind;
      if (kind) tag.append(icon(kind));
      if (selected.has(id!)) tag.classList.add("poi-selected");
    }
    tag.append(document.createElement("span"));
    caption(tag, item);
    host.append(tag);
    return tag;
  }

  let selected = new Set<string>();
  let pins: Label[] = [];
  let stockLabels = stands;
  let lastPins = "";
  let previousPins: Pin[] | undefined;
  const routePoints: { world: Vector3; pixel: Vector3 }[] = [];
  const segments: Segment[] = [];
  let visible = new Set<Label>();
  let carried: HTMLSpanElement | undefined;
  function updatePins(incoming: Pin[]) {
    if (incoming === previousPins) return false;
    previousPins = incoming;
    const key = JSON.stringify(incoming);
    if (key === lastPins) return false;
    lastPins = key;
    for (const pin of pins) pin.tag?.remove();
    selected = new Set(incoming.map((p) => p.id ?? ""));
    pins = [...incoming]
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      .map((p: Pin) => {
        const kind = catalogue.get(p.id ?? "")?.kind;
        return {
          point: new Vector3().fromArray(p.point),
          id: p.id,
          priority: p.priority,
          kind,
          title: p.name,
          name: p.name,
          width: widthOf(p.name) + (kind ? 40 : 22),
        };
      });
    stockLabels = [...stands, ...pins.filter(isStand)];
    return true;
  }
  function update(
    { pins: incoming, lines, equipment, traveler }: Overlay,
    reroute: boolean,
  ) {
    // Waypoints remain fixed during travel. Reuse their projected vectors
    // and the segment pairs, including when the camera follows the passenger.
    if (reroute) {
      routePoints.length = segments.length = 0;
      for (const line of lines) {
        let previous: Vector3 | undefined;
        for (const point of line) {
          const pixel = new Vector3();
          routePoints.push({ world: new Vector3().fromArray(point), pixel });
          if (previous) segments.push({ a: previous, b: pixel });
          previous = pixel;
        }
      }
    }
    let dirty = updatePins(incoming);
    for (const item of stockLabels) {
      const p = catalogue.get(item.id!)!;
      const count = available(equipment, p.id);
      if (item.count === count) continue;
      const chair = p.kind === "wheelchair";
      item.count = count;
      if (count === undefined) {
        item.name = p.label ?? p.name;
        item.title = p.name;
      } else {
        const total = count + (chair ? " 台" : " 辆");
        item.name = (chair ? "轮椅" : "行李车") + " · " + total;
        item.title = p.name + " · 可用 " + total;
      }
      item.width = widthOf(item.name) + 37;
      if (item.tag) caption(item.tag, item);
      dirty = true;
    }
    const device = traveler ? equipment?.carrying : undefined;
    if (device !== carried?.dataset.kind) {
      carried?.remove();
      carried = undefined;
      if (device) {
        carried = document.createElement("span");
        carried.className = "scene-carrying";
        carried.dataset.kind = device;
        carried.setAttribute("role", "img");
        carried.setAttribute(
          "aria-label",
          device === "wheelchair" ? "正在使用轮椅" : "正在使用行李车",
        );
        carried.append(icon(device));
        host.append(carried);
      }
      dirty = true;
    }
    return dirty;
  }

  const screen = new Vector3();
  function draw(
    camera: OrthographicCamera,
    width: number,
    height: number,
    traveler?: Vector3,
  ) {
    const project = (v: Vector3) => {
      const s = screen.copy(v).project(camera);
      return s.set(((1 + s.x) * width) / 2, ((1 - s.y) * height) / 2, 0);
    };
    for (const { pixel, world } of routePoints) pixel.copy(project(world));
    const next = new Set<Label>();
    const placed: Rect[] = [];
    if (traveler) {
      const { x, y } = project(traveler);
      placed.push({ x, y, w: 10, h: 10 });
      if (carried) {
        const gap = Math.max(27, camera.zoom * 2.6);
        const side = x + gap + 14 > width ? -1 : 1;
        const bx = Math.round(x + side * gap);
        carried.hidden = x < 0 || x > width || y < 0 || y > height;
        carried.style.transform = `translate(${bx - 12}px,${Math.round(y) - 12}px)`;
        placed.push({ x: bx, y, w: 12, h: 12 });
      }
    }
    if (width < 631) placed.push({ x: 76, y: height - 66, w: 76, h: 12 });
    if (width < 360) placed.push({ x: 65, y: 73, w: 65, h: 18 });
    const top = width < 631 ? 48 : 55;
    const detailed = camera.zoom >= 10;
    const overview = camera.zoom < 4;
    const count = new Map<Kind, number>();
    const cap = Math.max(
      5,
      Math.ceil((width * height) / (segments.length ? 63000 : 49000)),
    );
    const place = (item: Label, primary: boolean) => {
      const { x: sx, y: sy } = project(item.point);
      if (sx < 0 || sx > width || sy < top || sy > height - 48) return false;
      const w = Math.min(item.width, width * 0.62) / 2;
      const h = item.desk ? 10 : 13;
      const x = Math.min(width - w - 5, Math.max(w + 5, sx));
      const gap = primary ? 3 : item.desk ? 2 : 11;
      const offset = isStand(item)
        ? Math.max(17, 7.6 * camera.zoom)
        : item.desk
          ? 2
          : item.kind === "checkin"
            ? 28
            : primary
              ? 14
              : 9;
      const candidates = [{ x, y: sy - h - offset, w, h }];
      // Keep the passenger and the route visible, even when the first
      // two waypoints project into the same small area on a phone.
      if (primary) {
        candidates.push(
          { x, y: sy + h + 14, w, h },
          { x: sx - w - 14, y: sy, w, h },
          { x: sx + w + 14, y: sy, w, h },
        );
      }
      const available = candidates.filter(
        (box) =>
          box.y - h >= top &&
          box.y + h <= height - 54 &&
          box.x - w >= 5 &&
          box.x + w <= width - 5 &&
          !placed.some(
            (r) =>
              Math.abs(r.x - box.x) < w + r.w + gap &&
              Math.abs(r.y - box.y) < h + r.h + gap,
          ),
      );
      const clear = available.find(
        (box) =>
          !segments.some((line) =>
            crosses(line, { ...box, w: w + 6, h: h + 6 }),
          ),
      );
      const box =
        clear ?? ((item.priority ?? 0) > 1 ? available[0] : undefined);
      if (!box) return false;
      const tag = (item.tag ??= button(item));
      tag.hidden = false;
      tag.style.width = Math.ceil(2 * w) + "px";
      tag.style.transform = `translate(${Math.round(box.x - w)}px,${Math.round(box.y - h)}px)`;
      placed.push(box);
      next.add(item);
      return true;
    };
    for (const pin of pins) place(pin, true);
    const limit = next.size + cap;
    if (detailed) {
      // Controllers can pan from the middle of the hall towards any island.
      // Include both bag drops and staffed desks in the same spatial pass.
      for (const entry of byDistance) {
        const { x, y } = project(entry.item.point);
        entry.d = Math.abs(x - width / 2) + Math.abs(y - height / 2);
      }
      byDistance.sort((a, b) => a.d - b.d);
      for (const { item } of byDistance) {
        if (next.size >= limit * 2) break;
        if (!selected.has(item.id!)) place(item, false);
      }
    }
    // Balance repeated symbols across the hall instead of filling every
    // available slot on the first bank, especially in a compact viewport.
    const compact = width < 600 || height < 420;
    for (const item of amenities) {
      if (next.size >= limit) break;
      if (selected.has(item.id!) || (detailed && item.kind === "checkin"))
        continue;
      const kind = item.kind!;
      const n = count.get(kind) ?? 0;
      const max =
        kind === "gate" ? Math.ceil(cap / 3) : compact ? 1 : overview ? 2 : 5;
      if (overview && kind === "checkin") {
        if (!compact && !["D 岛", "H 岛", "L 岛", "P 岛"].includes(item.name))
          continue;
        if (compact && item.name !== "H 岛") continue;
      }
      if ((kind === "checkin" || n < max) && place(item, false))
        count.set(kind, n + 1);
    }
    for (const item of visible) if (!next.has(item)) item.tag!.hidden = true;
    visible = next;
  }
  return { update, draw };
}
