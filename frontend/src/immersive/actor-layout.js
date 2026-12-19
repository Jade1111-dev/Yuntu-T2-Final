// Adapted for this particular GLB from T2-Live/people.mjs. Use the model's
// fixtures, not a second itinerary, to locate seats, queues and service desks.
import { spots } from "../../../backend/navigation/walk.json";
import { obstacles } from "./fixtures.json";

const { cos, sin, hypot, PI } = Math;
const floors = Array.from({ length: 5 }, () => ({
  people: [],
  routes: [],
  stations: [],
}));

export function buildPopulation() {
  if (floors[3].stations.length) return floors;
  let id = 0;
  const boxes = Object.fromEntries(
    Object.entries(obstacles).map(([f, floor]) => [
      f,
      floor.map(([x, z, w, d, a]) => [x, z, w / 2, d / 2, cos(a), sin(a)]),
    ]),
  );
  function clear(f, x, z, inset = 0.52) {
    for (const [u, v, w, h, c, s] of boxes[f]) {
      const dx = x - u,
        dz = z - v,
        radius = w + h + inset * 1.5;
      if (Math.abs(dx) > radius || Math.abs(dz) > radius) continue;
      if (
        Math.abs(dx * c + dz * s) < w + inset &&
        Math.abs(dz * c - dx * s) < h + inset
      )
        return false;
    }
    return true;
  }
  const point = (f, x, y, a, mode, role = "guest", station) =>
    floors[f].people.push({ x, y, a, mode, role, station, id: id++ });

  function guest(f, x, y, a, mode) {
    if (
      clear(f, x, y) &&
      !floors[f].people.some((actor) => hypot(actor.x - x, actor.y - y) < 0.96)
    )
      point(f, x, y, a, mode);
  }
  for (const station of spots) {
    const { f, t, n, x, y, a } = station;
    const offset = (u, v) => [
      x + u * cos(a) - v * sin(a),
      y + u * sin(a) + v * cos(a),
    ];
    const staff = (role, u, v, heading = PI - a) =>
      point(f, ...offset(u, v), heading, "work", role, station);
    if (t === "check" || t === "sec" || t === "gate" || t === "shop")
      floors[f].stations.push(station);
    if (t === "check" && n !== "自助值机") {
      // The agent stands beside the monitor, on the far side of the counter.
      staff("agent", 0.76, -1.6);
      if (
        n.includes("02 号") ||
        n.includes("05 号") ||
        n.includes("09 号") ||
        n.includes("11 号")
      ) {
        guest(f, ...offset(0.24, 1.06), -a, "wait");
        for (let j = 0; j < 4; j++)
          guest(f, ...offset(-1.61 * j, 2.9), -a, "line");
      }
    } else if (t === "sec") {
      staff("screen", -0.96, 1.37, PI + 0.36);
      staff("screen", 0.88, -4.75, -0.8);
      for (let j = 0; j < 6; j++)
        guest(f, x + 0.13 * (j % 2), y + 3.16 + j * 1.47, 0.08, "line");
    } else if (t === "gate") {
      staff("gate", 0.52, -1.63);
      guest(f, ...offset(1.61, 1.28), 0.12 - a, "line");
      for (let j = 0; j < 3; j++)
        guest(f, ...offset(-2.6 - j * 0.68, 3 + j * 0.94), -0.4 - a, "wait");
    } else if (t === "shop") {
      staff(
        ["coffee", "tea", "food"].includes(station.store)
          ? "barista"
          : "retail",
        -0.72,
        -1.28,
      );
      guest(f, ...offset(1.41, 1.28), 0.27 - a, "wait");
      guest(f, ...offset(-2.7, 4.38), -0.15 - a, "line");
    } else if (t === "seat" && n === "候机座椅") {
      for (const u of [-1.26, 1.26]) point(f, ...offset(u, 0), PI - a, "sit");
    } else if (t === "board") {
      for (const u of [-1, 1])
        guest(f, ...offset(u * 1.75, 3.42 + u * 0.6), -a + u * 0.21, "wait");
    } else if (t === "bag" && a === 0) {
      guest(f, x - 3, y + 1.46, -0.62, "line");
      guest(f, x + 2.86, y + 2.71, 0.49, "wait");
    }
  }
  for (let i = -6; i <= 6; i++) {
    const x = i * 35;
    for (const u of [-1.96, 1.96]) {
      guest(3, x + u, 130.83, 0, "wait");
      guest(3, x + u * 1.12, 132.23, 0.17, "line");
    }
    point(3, x + 3.2, 129.98, PI - 0.63, "work", "guide");
    for (let j = 0; j < 4; j++)
      guest(
        3,
        x + 5 + j * 0.88,
        134 + 0.88 * Math.sin(j + 1.26 * i),
        PI - j * 0.92,
        "line",
      );
  }
  for (const x of [-131, -119, -104, -95, 119, 151])
    point(3, x, -35.5, PI - 0.19, "work", "guide");

  // Walkers follow short, straight stretches. Split lanes at furniture and
  // pillars; allow room for a hand luggage case beside each traveller.
  function lane(f, x, z, u, v, n) {
    const d = hypot(u - x, v - z);
    let start = -1;
    for (let j = 0; j <= Math.ceil(d) + 1; j++) {
      const k = Math.min(1, j / d);
      if (j <= d && clear(f, x + (u - x) * k, z + (v - z) * k, 0.87)) {
        if (start < 0) start = j;
        continue;
      }
      if (start >= 0 && j - start >= 14) {
        const a = (start + 0.3) / d,
          b = (j - 1.3) / d;
        const count = Math.max(1, Math.round(n * (b - a)));
        for (let i = 0; i < count; i++)
          floors[f].routes.push({
            x: x + (u - x) * a,
            z: z + (v - z) * a,
            dx: (u - x) * (b - a),
            dz: (v - z) * (b - a),
            length: d * (b - a),
            a: Math.atan2(x - u, z - v),
            id: id++,
            phase: (2 * i) / count,
          });
      }
      start = -1;
    }
  }
  for (let j = 0; j < 12; j++)
    for (const a of [-1.9, 1.9])
      lane(3, -192.5 + j * 35 + a, 51, -192.5 + j * 35 + a, 147, 5);
  for (let j = 0; j < 4; j++) {
    lane(3, -215, 136.8 + j * 2.1, 216, 136.8 + j * 2.1, 22);
    lane(3, -212, 31 + j * 5.5, 212, 31 + j * 5.5, 19);
    lane(3, -269, -67 + j * 3, 217, -67 + j * 3, 17);
    lane(1, -210, 48 + j * 1.75, 205, 48 + j * 1.75, 20);
    lane(1, -205, 60 + j * 1.6, 211, 60 + j * 1.6, 16);
    lane(4, -220, -21.2 + j * 1.8, 221, -21.2 + j * 1.8, 20);
    for (const f of [2, 3]) {
      const d = f === 2 ? -1 : 1;
      for (const z of [159, 505, -303])
        lane(f, d * 360, z - 5 + j * 3, d * 522, z - 5 + j * 3, 9);
      lane(f, d * (291 + j * 1.3), 190, d * (291 + j * 1.3), 457, 12);
      lane(f, -265, -137 + j * 1.9, 264, -137 + j * 1.9, 24);
    }
  }
  for (const z of [-103, -100, -93, -91, -89]) lane(3, -259, z, 258, z, 11);
  for (const [x, z, u, v] of [
    [-288, -108, -354, -216.97],
    [-300, -132.78, -391, -283],
    [-358, -235, -385, -280],
    [-276, -108, -321, -182.29],
    [-273, -108, -340, -218.61],
    [-268, -109.65, -302, -165.78],
    [-259, -109.65, -302, -180.63],
  ]) {
    lane(2, x, z, u, v, 4);
    lane(3, -x, z, -u, v, 4);
  }
  for (const [x, z, u, v] of [
    [245, -140, 309, -165],
    [245, -137, 309, -162],
    [245, -131, 309, -156],
    [246, -122, 309, -147],
    [252, -108, 291, -156],
    [258, -108, 297, -156],
    [261, -108, 300, -156],
    [273, -108, 312, -156],
    [288, -108, 327, -156],
  ])
    lane(4, x, z, u, v, 2);
  return floors;
}

export function nearestStation(stations, step) {
  const [x, z] = step.path_xy.at(-1);
  let station,
    distance = 7;
  // Match in the final view direction. Adjacent desks on the same island bear
  // duplicate numbers on their opposite sides, so matching by name is unsafe.
  for (const s of stations) {
    if (s.t !== step.kind || cos(s.a - step.yaw) < 0.75) continue;
    const gap = hypot(x - s.x, z - s.y);
    if (gap < distance) {
      station = s;
      distance = gap;
    }
  }
  return station;
}

export function onRoute(x, z, points) {
  for (let i = 1; i < points.length; i++) {
    const [u, v] = points[i - 1],
      [a, b] = points[i];
    if (
      x < Math.min(u, a) - 1 ||
      x > Math.max(u, a) + 1 ||
      z < Math.min(v, b) - 1 ||
      z > Math.max(v, b) + 1
    )
      continue;
    const dx = a - u,
      dz = b - v;
    const t = Math.max(
      0,
      Math.min(1, ((x - u) * dx + (z - v) * dz) / (dx * dx + dz * dz || 1)),
    );
    if (hypot(u + t * dx - x, v + t * dz - z) < 0.95) return true;
  }
  const [tx, tz] = points.at(-1);
  return hypot(x - tx, z - tz) < 1.4;
}
