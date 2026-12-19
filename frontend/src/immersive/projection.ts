import type { Timed } from "../t2/trip";
import type { WalkStep } from "./route";
import data from "./projection.json";
import { distance, surface, type Surface, type XY } from "./projectionMesh";

type Pose = { point: XY; yaw: number; kind: string; name?: string };
const desks: Record<string, number[]> = data.desks;
const doors: Record<string, number> = data.doors;
const lanes: Record<string, number> = data.lanes;
const gates: Record<string, number[]> = data.gates;
const lifts = data.lifts;
const sources = new WeakMap<WalkStep, Timed>();
const total = (path: XY[]) =>
  path.reduce((n, p, i) => (i ? n + distance(p, path[i - 1]) : n), 0);
const level = (name?: string) => Number(name?.[0]);
function floorKey(floor: number, air: boolean, west: boolean): Surface {
  if (floor === 1) return !air ? "public" : west ? "west" : "east";
  if (floor === 2) return "2";
  if (floor === 4) return "4";
  return air ? "3" : "hall";
}
const walk = (point: XY, yaw = 0): Pose => ({ point, yaw, kind: "walk" });
const transfer = (point: XY): Pose => ({ point, yaw: 0, kind: "lift" });

function door(s: Timed) {
  const number = s.name.match(/(4[1-8])\s*号门/)?.[1];
  return number ? doors[number] : undefined;
}
function gate(s: Timed) {
  const ref = s.name.match(/^[AB]\d+/)?.[0];
  if (!ref || !gates[ref]) return;
  const [floor, x, z, yaw, ax, az] = gates[ref];
  if (floor !== level(s.floor)) return;
  return s.kind === "wait"
    ? walk([ax, az], yaw)
    : { point: [x, z], yaw, kind: "gate", name: ref };
}
function target(s: Timed, air: boolean, key: Surface): Pose | undefined {
  const [u, v] = s.path_xz.at(-1)!;
  if (s.kind === "wait" || s.kind === "gate") return gate(s);
  const x = key === "hall" ? door(s) : undefined;
  if (x != null)
    return walk([x, s.kind === "screen" ? 152 : s.kind === "taxi" ? 164 : 159]);
  if (s.kind === "door" && key === "hall")
    return walk([u < 0 ? -184 : 207, 140], u < 0 ? 1.28 : -1.28);
  if (key === "public") {
    if (s.kind === "bus") return walk([0, 145]);
    if (s.kind === "screen") return walk([0, 128]);
    if (s.kind === "door") return walk([0, 93]);
  }
  if (s.kind === "checkin" || (s.kind === "bag" && !s.stop_id)) {
    const desk = desks[s.name.slice(0, 3)];
    if (desk) return { point: desk.slice(0, 2), yaw: desk[2], kind: "check" };
  }
  if (s.kind === "security" || s.kind === "border" || s.kind === "customs") {
    const id =
      s.name.match(/[DI][1-4]/)?.[0] ?? "I" + (s.name.match(/[1-4]/)?.[0] ?? 1);
    return {
      point: [
        lanes[id],
        s.kind === "security" ? -40.3 : s.kind === "border" ? -31 : -22,
      ],
      yaw: 0,
      kind: s.kind === "security" ? "sec" : "walk",
    };
  }
  if (s.next_floor) {
    const to = level(s.next_floor);
    if (key === "public") return transfer([u < 0 ? -35 : 35, 73]);
    if (key === "east") return transfer(lifts.东五指廊电梯);
    if (key === "west") return transfer(lifts.西五指廊电梯);
    if (to === 1)
      return transfer(
        key === "2"
          ? lifts.西五指廊电梯
          : u < 0
            ? lifts.国内候机区电梯
            : lifts.东五指廊电梯,
      );
    if (to === 2 || key === "2") return transfer(lifts.国内候机区电梯);
    return transfer(u >= 130 ? lifts.东六指廊电梯 : lifts.北指廊电梯);
  }
  if (s.kind === "cafe") {
    // Match the same side of the checkpoint and the same concourse.
    const raw = [u * 2.5, v * 2.5];
    const candidates = Object.values(data.cafes).filter(
      ([f, , , , secure]) => f === level(s.floor) && !!secure === air,
    );
    const cafe =
      s.stop_id === "3F-north-cafe"
        ? data.cafes.p957
        : candidates.sort(
            (a, b) => distance(raw, a.slice(1)) - distance(raw, b.slice(1)),
          )[0];
    if (cafe) return { point: cafe.slice(1, 3), yaw: cafe[3], kind: "shop" };
  }
  return;
}

// Project a manually dragged cursor or the start of a local walking leg
// into the same connected floor region. This never alters the Web cursor.
function approximate(key: Surface, [x, z]: XY) {
  const point =
    key === "hall"
      ? [(x * 35) / 19, z < 0 ? z * 1.24 : Math.min(163, z * 1.36 + 32)]
      : key === "east" || key === "west"
        ? [Math.sign(x) * (395 + Math.abs(x) * 0.5), 164 + (z + 40) * 0.5]
        : key === "public"
          ? [x * 1.6, z * 1.28]
          : [x * 2.45, z * 2.45];
  return surface(key).surfacePoint(point);
}
function landing(s: Timed, key: Surface) {
  const [x, z] = s.path_xz[0],
    dx = door(s);
  if (dx != null && key === "hall")
    return [dx, s.kind === "screen" ? 159 : 164];
  if (key === "public" && (s.kind === "screen" || s.kind === "bus"))
    return [0, 145];
  if (key === "west" && z === -40) return lifts.西五指廊电梯;
  if (key === "east" && z === -40) return lifts.东五指廊电梯;
  if (key === "2" && z === -40) return lifts.国内候机区电梯;
  if (key === "4" && z === -100) return lifts.东六指廊电梯;
  if (key === "4" && z === -40) return lifts.北指廊电梯;
  if (key === "hall" && z === 82) return [x < 0 ? -55 : 55, 144];
  return approximate(key, [x, z]);
}

// The replan endpoint is an exact cut in the old Web polyline. The server
// changes the interrupted leg to "walk" rather than claiming its destination.
// Cut the corresponding display line at that *same fraction*, including the
// fractional second that was not rounded into walk_s. Do not reproject the
// cut as an unrelated landmark or the camera could jump on a gate change.
function prefix(s: Timed, previous: WalkStep | undefined | null) {
  if (!previous || s.kind !== "walk") return;
  const old = sources.get(previous);
  if (!old || old.floor !== s.floor || s.path_xz.length > old.path_xz.length)
    return;
  const i = s.path_xz.length - 1;
  if (
    !s.path_xz.slice(0, i).every((p, j) => distance(p, old.path_xz[j]) < 1e-5)
  )
    return;
  const p = s.path_xz[i],
    a = old.path_xz[Math.max(0, i - 1)],
    b = old.path_xz[i];
  if (Math.abs(distance(a, p) + distance(p, b) - distance(a, b)) > 1e-5) return;
  const path = previous.path_xy;
  const ratio = total(s.path_xz) / (total(old.path_xz) || 1);
  if (ratio >= 1 - 1e-10) return path;
  let left = total(path) * ratio;
  const result = [path[0]];
  for (let j = 1; j < path.length; j++) {
    const from = path[j - 1],
      to = path[j],
      length = distance(from, to);
    if (left < length) {
      result.push(from.map((v, k) => v + ((to[k] - v) * left) / length));
      break;
    }
    result.push(to);
    left -= length;
  }
  return result;
}

// Index, floor, ordered milestones, service state, walking progress and
// timing belong to Live. The result only supplies the camera and ribbon.
export function projectStages(
  stages: Timed[],
  previous: (WalkStep | null)[] = [],
): (WalkStep | null)[] {
  let air = false;
  let last: XY | undefined;
  let lastKey: Surface | undefined;
  const west = !stages.at(-1)?.name.startsWith("A");
  return stages.map((s, i) => {
    const floor = level(s.floor),
      to = level(s.next_floor);
    if (!(floor >= 1 && floor <= 4) || !s.path_xz.length) {
      last = undefined;
      return null;
    }
    const key = floorKey(floor, air, west);
    const start = lastKey === key && last ? last : landing(s, key);
    let pose = target(s, air, key);
    let path = prefix(s, previous[i]);
    if (s.kind === "security") air = true;
    // A history cut or manual position correction has no named POI.
    // A named facility missing from this model stays in the Live view.
    if (!pose && (s.kind === "walk" || s.kind === "relocate")) {
      const point = path?.at(-1) ?? approximate(key, s.path_xz.at(-1)!);
      if (point) pose = walk(point);
    }
    if (!path && pose && start) path = surface(key).trace(start, pose.point);
    if (!pose || !path) {
      last = undefined;
      lastKey = undefined;
      return null;
    }
    const end = path.at(-1)!;
    let exit: XY | undefined;
    if (to) {
      const nextKey = floorKey(to, air, west);
      exit =
        nextKey === "hall"
          ? [end[0] < 0 ? -55 : 55, 144]
          : nextKey === "west"
            ? lifts.西五指廊电梯
            : nextKey === "east"
              ? lifts.东五指廊电梯
              : key === "west" && to === 3
                ? lifts.国内候机区电梯
                : end;
      lastKey = nextKey;
    } else lastKey = s.kind === "security" ? "3" : key;
    last = exit ?? end;
    const step: WalkStep = {
      floor,
      kind: pose.kind,
      name: pose.name ?? s.name,
      yaw: pose.yaw,
      path_xy: path,
      ...(to ? { to_floor: to, exit_xy: exit } : {}),
    };
    sources.set(step, s);
    return step;
  });
}
