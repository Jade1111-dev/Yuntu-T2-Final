// T2 Walk, simplified for the Web model. x points east, z south.
// A contiguous shell can contain several isolated passenger areas. Keep the
// polygons, concourse centerlines and the boarding positions in the same frame.
export type P = [number, number];
export type BoardingFloor = "1F" | "2F" | "3F" | "4F";
type Area = "A" | "B";
type Segment = [P, P];
export const unitsPerMetre = 0.4;
export const dist = (a: P, b: P) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const mix = (a: P, b: P, t: number): P => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
export function projection(a: P, b: P, p: P) {
  const t =
    ((b[0] - a[0]) * (p[0] - a[0]) + (b[1] - a[1]) * (p[1] - a[1])) /
    dist(a, b) ** 2;
  return mix(a, b, Math.max(0, Math.min(1, t)));
}

function ring(...p: P[]): P[] {
  return [...p, p[0]];
}
function rect(x0: number, z0: number, x1: number, z1: number) {
  return ring([x0, z0], [x1, z0], [x1, z1], [x0, z1]);
}
function hall(x: number, n: number, s: number) {
  return ring(
    [-x + 6, n],
    [x - 6, n],
    [x, n + 6],
    [x, s - 6],
    [x - 6, s],
    [-x + 6, s],
    [-x, s - 6],
    [-x, n + 6],
  );
}

// Adapted from assets/walk.json maps. The public hall is widened to fit the
// existing 13 staffed islands, approach roads and the accessible lift banks.
const shells: Record<string, P[]> = {
  B2: hall(135, -45, 110),
  B1: hall(126, -50, 110),
  "1F": hall(145, -74, 135),
  "2F": ring(
    [-225, -135],
    [-156, -135],
    [-108, -65],
    [109, -65],
    [156, -135],
    [225, -135],
    [225, -98],
    [173, -98],
    [136, -37],
    [136, 52],
    [154, 64],
    [225, 64],
    [225, 97],
    [154, 97],
    [136, 109],
    [136, 188],
    [154, 202],
    [225, 202],
    [225, 234],
    [154, 234],
    [132, 248],
    [114, 248],
    [114, 39],
    [91, 39],
    [91, 30],
    [12, 30],
    [12, 32],
    [35, 32],
    [35, 54],
    [46, 54],
    [46, 65],
    [-46, 65],
    [-46, 54],
    [-35, 54],
    [-35, 32],
    [-12, 32],
    [-12, 30],
    [-91, 30],
    [-91, 39],
    [-108, 39],
    [-108, 248],
    [-127, 248],
    [-149, 234],
    [-225, 234],
    [-225, 202],
    [-149, 202],
    [-131, 188],
    [-131, 109],
    [-149, 97],
    [-225, 97],
    [-225, 64],
    [-149, 64],
    [-131, 52],
    [-131, -37],
    [-170, -98],
    [-225, -98],
  ),
  "3F": ring(
    [-150, -92],
    [120, -92],
    [157, -150],
    [266, -150],
    [266, -115],
    [188, -115],
    [180, -85],
    [180, 51],
    [201, 64],
    [266, 64],
    [266, 96],
    [201, 96],
    [180, 110],
    [180, 189],
    [201, 202],
    [266, 202],
    [266, 234],
    [201, 234],
    [180, 245],
    [154, 245],
    [154, 29],
    [150, 29],
    [150, 131],
    [139, 142],
    [-139, 142],
    [-150, 131],
  ),
  "4F": ring(
    [-138, -81],
    [129, -81],
    [152, -126],
    [191, -112],
    [155, -65],
    [139, -53],
    [139, 58],
    [108, 58],
    [108, 39],
    [-132, 39],
    [-138, 33],
  ),
};
const voids: Record<string, P[][]> = {
  "2F": [rect(-84, -15, -9, 5), rect(9, -15, 84, 5), rect(-20, 37, 20, 53)],
  "4F": [rect(-109, -23, 109, 7)],
};
export const floorOutline = (f: string) => shells[f];
export const floorHoles = (f: string) => voids[f] ?? [];

export function airsideArea(f: string, x: number, z: number): Area | undefined {
  if (f === "1F" && z <= -34) return x < 0 ? "B" : "A";
  if (f === "2F") return "B";
  if (f === "3F" && (z < -32 || x >= 154)) return z <= -69 || x < 0 ? "B" : "A";
  if (f === "4F") return x >= 140 && z <= -65 ? "B" : "A";
}

// Each edge belongs to just one secure zone on one floor. Vertical
// connections and mandatory checks are separate stages in plan.ts.
const networks: Record<string, Segment[]> = {};
function lane(key: string, ...path: P[]) {
  const list = (networks[key] ??= []);
  path.slice(1).forEach((p, i) => list.push([path[i], p]));
}
for (const side of [-1, 1]) {
  const key = side < 0 ? "1FB" : "1FA";
  lane(key, [side * 33, -37], [side * 33, -55]);
  lane(
    key,
    [side * 8, -37],
    [side * 33, -37],
    [side * 106, -37],
    [side * 106, -55],
  );
  lane(
    key,
    [side * 8, -55],
    [side * 33, -55],
    [side * 106, -55],
    [side * 138, -55],
  );
}
for (const z of [-36, 19])
  lane("2FB", ...[-119, -97, 0, 100, 125].map((x): P => [x, z]));
for (const x of [-119, -97, 0, 100, 125]) lane("2FB", [x, -36], [x, 19]);
lane(
  "2FB",
  [0, 19],
  [0, 34],
  [27, 34],
  [27, 59],
  [0, 59],
  [-27, 59],
  [-27, 34],
  [0, 34],
);
for (const x of [-119, 125]) {
  const s = Math.sign(x);
  lane("2FB", [x, -36], [s * 164, -114], [s * 210, -114]);
  lane("2FB", [x, 19], [x, 80], [x, 218], [x, 238]);
  for (const z of [80, 218]) lane("2FB", [x, z], [s * 209, z]);
}
lane("3FB", [-130, -37], [-104, -37], [-31, -37], [-10, -37]);
lane(
  "3FB",
  [-104, -37],
  [-104, -81],
  [-31, -81],
  [132, -81],
  [144, -96],
  [138, -106],
  [166, -132],
  [253, -132],
);
lane("3FB", [-31, -37], [-31, -81]);
lane("3FB", [144, -96], [176, -96]);
lane("3FA", [10, -37], [166, -37], [166, 80], [166, 218], [166, 236]);
for (const z of [80, 218]) lane("3FA", [166, z], [253, z]);
// Cross the upper gallery between shafts, without having to circle the
// entire atrium just to get from a lift to a nearby gate.
const gallery = [-122, -66, 0, 34, 96, 123];
for (const z of [-61, -36]) lane("4FA", ...gallery.map((x): P => [x, z]));
for (const x of gallery) lane("4FA", [x, -61], [x, -36]);
lane("4FA", [-122, -36], [-122, 23], [123, 23], [123, -36]);
lane("4FA", [123, 23], [123, 48]);
lane("4FB", [145, -96], [176, -96]);

export function corridorsFor(f: string): Segment[] {
  return [...(networks[f + "A"] ?? []), ...(networks[f + "B"] ?? [])];
}
function nearest(lines: Segment[], p: P) {
  let best = Infinity,
    foot: P = p,
    index = 0;
  lines.forEach(([a, b], i) => {
    const q = projection(a, b, p),
      d = dist(q, p);
    if (d < best) {
      best = d;
      foot = q;
      index = i;
    }
  });
  return { foot, index };
}

// Each row specifies the actual boarding level, independent of flight type.
// Order follows T2 Walk around each finger. The 21 Web-only labels have
// illustrative positions. The two pairs sharing scanners remain aliases.
type Row = [BoardingFloor, string, number, number, number, number];
const rows: Row[] = [
  ["1F", "B50 B51 B52", -66, -70, -30, 0],
  ["1F", "A50 A51 A60 A61 A62 A63 A64 A65 A66 A67 A68 A69 A70", 10, -70, 10, 0],
  ["2F", "B173 B172 B171 B170 B169 B168", -94, -63, 36, 0],
  ["2F", "B238 B239 B240", -166, 232, -22, 0],
  ["2F", "B241 B242", -223, 226, 0, -15],
  ["2F", "B243 B244 B245 B246", -205, 204, 18, 0],
  ["2F", "B247", -129, 174, 0, 0],
  ["2F", "B250", -129, 113, 0, 0],
  ["2F", "B251 B252 B253", -165, 95, -22, 0],
  ["2F", "B254 B255,B256", -223, 88, 0, -16],
  ["2F", "B257 B258 B259 B260", -207, 66, 18, 0],
  ["2F", "B261 B262 B263 B264", -129, 32, 0, -21],
  ["2F", "B265 B266", -142, -58, -14, -22],
  ["2F", "B267 B268", -183, -100, -23, 0],
  ["2F", "B269,270 B271 B272", -223, -105, 0, -12],
  ["2F", "B273 B274 B275 B276", -209, -133, 16, 0],
  ["2F", "B277 B278 B279", -149, -119, 14, 22],
  ["3F", "A135 A136 A137 A138", 205, 232, 17, 0],
  ["3F", "A139 A140", 264, 225, 0, -14],
  ["3F", "A141 A142 A143", 248, 204, -21, 0],
  ["3F", "A144", 178, 125, 0, 0],
  ["3F", "A145 A146 A147", 205, 94, 23, 0],
  ["3F", "A148", 264, 80, 0, 0],
  ["3F", "A149 A150 A151", 251, 66, -23, 0],
  ["3F", "A152 A153 A154", 178, 35, 0, -22],
  ["3F", "B156 B157", 208, -117, 34, 0],
  ["3F", "B158 B159 B160", 264, -120, 0, -12],
  ["3F", "B161 B162 B163 B164 B165 B166", 250, -148, -17, 0],
  [
    "4F",
    "A167 A166 A165 A164 A173 A172 A171 A170 A169 A168 A163 A162 A157 A156 A155",
    -118,
    -79,
    17,
    0,
  ],
  ["4F", "B155", 156, -73, 0, 0],
  ["4F", "B167", 185, -106, 0, 0],
];
export const stands = rows.flatMap(([floor, refs, x, z, dx, dz]) =>
  refs.split(" ").map((ref, i) => {
    const pos: P = [x + i * dx, z + i * dz];
    const { foot } = nearest(networks[floor + ref[0]], pos);
    const wait = mix(foot, pos, 0.36),
      check = mix(foot, pos, 0.74);
    const angle = Math.atan2(pos[0] - foot[0], pos[1] - foot[1]);
    return { ref, floor, pos, wait, check, foot, angle, bus: floor === "1F" };
  }),
);

export function inFloor(p: P, floor: string) {
  const [x, z] = p;
  function inside(polygon: P[]) {
    let hit = false;
    for (let i = 1; i < polygon.length; i++) {
      const a = polygon[i - 1],
        b = polygon[i];
      if (dist(projection(a, b, p), p) < 1e-6) return true;
      if (
        a[1] > z !== b[1] > z &&
        x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]
      )
        hit = !hit;
    }
    return hit;
  }
  return inside(floorOutline(floor)) && !floorHoles(floor).some(inside);
}

// Insert the projections onto the correct edge. Endpoints are joined by
// coordinate, including when a gate coincides with an existing junction.
const cache = new Map<string, P[]>();
export function walk(floor: BoardingFloor, area: Area, a: P, b: P): P[] {
  const network = floor + area,
    key = [network, ...a, ...b].join("/");
  const found = cache.get(key);
  if (found) return found;
  const lines = networks[network],
    start = nearest(lines, a),
    end = nearest(lines, b);
  const links = new Map<string, P[]>();
  function link(u: P, v: P) {
    const list = links.get(String(u)) ?? [];
    list.push(v);
    links.set(String(u), list);
  }
  lines.forEach(([u, v], index) => {
    const points = [u, v];
    for (const p of [start, end]) if (p.index === index) points.push(p.foot);
    points.sort((x, y) => dist(x, u) - dist(y, u));
    for (let i = 1; i < points.length; i++) {
      link(points[i - 1], points[i]);
      link(points[i], points[i - 1]);
    }
  });
  const visited = new Set<string>();
  const queue = [{ cost: 0, path: [start.foot] }];
  while (queue.length) {
    queue.sort((x, y) => y.cost - x.cost);
    const { cost, path } = queue.pop()!;
    const at = path.at(-1)!;
    if (visited.has(String(at))) continue;
    if (String(at) === String(end.foot)) {
      cache.set(key, path);
      return path;
    }
    visited.add(String(at));
    for (const v of links.get(String(at)) ?? []) {
      if (!visited.has(String(v)))
        queue.push({ cost: cost + dist(at, v), path: [...path, v] });
    }
  }
  throw Error("Disconnected boarding corridor " + key);
}
