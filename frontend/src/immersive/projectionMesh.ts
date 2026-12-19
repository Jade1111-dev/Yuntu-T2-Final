// Geometric camera placement for the GLB. Triangles are the walkable part
// of one side of one floor. There are no destination choices, links to other
// floors, times or simulation state here. All come from the signed Live trip.
import data from "./projection.json";

export type XY = number[];
export type Surface = keyof typeof data.surfaces;
type Edge = [XY, XY];
type Cell = { vertices: XY[]; center: XY; links: [number, Edge][] };
export const distance = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mix = (a: XY, b: XY, t: number) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
const turn = (a: XY, b: XY, c: XY) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

// Tighten the path through successive triangle edges. This is the same
// funnel as backend/navigation/walkmesh.py with portals in left/right order.
function tighten(start: XY, end: XY, portals: Edge[]) {
  const path = [start];
  let apex = start,
    left = start,
    right = start,
    li = 0,
    ri = 0;
  for (let i = 0; i <= portals.length; i++) {
    const [a, b] = portals[i] ?? [end, end];
    if (turn(apex, right, b) >= 0) {
      if (right === apex || turn(apex, left, b) < 0) {
        right = b;
        ri = i;
      } else {
        path.push(left);
        apex = right = left;
        i = li;
        continue;
      }
    }
    if (turn(apex, left, a) <= 0) {
      if (left === apex || turn(apex, right, a) > 0) {
        left = a;
        li = i;
      } else {
        path.push(right);
        apex = left = right;
        i = ri;
      }
    }
  }
  if (path.at(-1) !== end) path.push(end);
  return path;
}

function geometry(key: Surface) {
  const { points, faces } = data.surfaces[key];
  const count = points.length / 2;
  const vertices = Array.from({ length: count }, (_, i) => [
    points[2 * i] / 1000,
    points[2 * i + 1] / 1000,
  ]);
  const cells: Cell[] = [];
  const pending = new Map<number, number>();
  for (let i = 0; i < faces.length; i += 3) {
    const tri = faces.slice(i, i + 3).map((id) => vertices[id]);
    const center = [0, 1].map((k) => (tri[0][k] + tri[1][k] + tri[2][k]) / 3);
    const links: Cell["links"] = [];
    for (let j = 0; j < 3; j++) {
      const a = faces[i + j],
        b = faces[i + ((j + 1) % 3)];
      const other = pending.get(b * count + a);
      if (other === undefined) {
        pending.set(a * count + b, cells.length);
        continue;
      }
      pending.delete(b * count + a);
      // Exported triangles are counter-clockwise. Inset each portal so
      // that glancing an obstacle corner cannot place the eye on a wall.
      const u = vertices[a],
        v = vertices[b];
      const inset = Math.min(0.2, 0.08 / distance(u, v));
      const left = mix(v, u, inset),
        right = mix(u, v, inset);
      links.push([other, [left, right]]);
      cells[other].links.push([cells.length, [right, left]]);
    }
    cells.push({ vertices: tri, center, links });
  }
  const walls = Array.from(
    pending.keys(),
    (e) => [vertices[Math.floor(e / count)], vertices[e % count]] as Edge,
  );
  const cellAt = (p: XY) =>
    cells.findIndex(
      ({ vertices: [a, b, c] }) =>
        turn(a, b, p) >= -1e-7 &&
        turn(b, c, p) >= -1e-7 &&
        turn(c, a, p) >= -1e-7,
    );
  function clear(a: XY, b: XY) {
    const minX = Math.min(a[0], b[0]),
      maxX = Math.max(a[0], b[0]),
      minY = Math.min(a[1], b[1]),
      maxY = Math.max(a[1], b[1]);
    for (const [u, v] of walls) {
      if (
        (u[0] < minX && v[0] < minX) ||
        (u[0] > maxX && v[0] > maxX) ||
        (u[1] < minY && v[1] < minY) ||
        (u[1] > maxY && v[1] > maxY)
      )
        continue;
      if (
        turn(u, v, a) * turn(u, v, b) <= 0 &&
        turn(a, b, u) * turn(a, b, v) <= 0
      )
        return false;
    }
    return true;
  }
  // An adjustment on the Web map can be inside a fixture of the higher
  // detail model. Project just that pose to the nearest walkable triangle.
  function surfacePoint(p: XY) {
    if (cellAt(p) >= 0) return p;
    let closest = Infinity,
      result: XY | undefined;
    for (const [u, v] of walls) {
      const dx = v[0] - u[0],
        dy = v[1] - u[1];
      const t = Math.max(
        0,
        Math.min(
          1,
          ((p[0] - u[0]) * dx + (p[1] - u[1]) * dy) / (dx * dx + dy * dy),
        ),
      );
      const point = mix(u, v, t),
        d = distance(p, point);
      if (d < closest) {
        result = point;
        closest = d;
      }
    }
    if (!result) return;
    const cell = cellAt(result);
    if (cell >= 0) return mix(result, cells[cell].center, 0.015);
  }
  // Trace one Live polyline on the GLB surface between corresponding
  // anchors. A triangle corridor prevents the ribbon crossing a wall,
  // atrium or platform. No walking time is derived from its visual length.
  function trace(start: XY, end: XY) {
    const first = cellAt(start),
      last = cellAt(end);
    if (first < 0 || last < 0) return;
    if (first === last || clear(start, end)) return [start, end];
    const parent = new Map<number, [number, Edge]>();
    const cost = new Float64Array(cells.length).fill(Infinity);
    const score = cost.slice(),
      closed = new Uint8Array(cells.length);
    const open = new Set([first]);
    cost[first] = score[first] = 0;
    while (open.size) {
      let node = -1;
      for (const i of open) if (node === -1 || score[i] < score[node]) node = i;
      if (node === last) break;
      open.delete(node);
      closed[node] = 1;
      const here = cells[node];
      for (const [next, edge] of here.links) {
        if (closed[next]) continue;
        const center = cells[next].center;
        const spent = cost[node] + distance(here.center, center);
        if (spent >= cost[next]) continue;
        parent.set(next, [node, edge]);
        cost[next] = spent;
        score[next] = spent + distance(center, end);
        open.add(next);
      }
    }
    const portals: Edge[] = [];
    for (let i = last; i !== first; ) {
      const via = parent.get(i);
      if (!via) return;
      portals.push(via[1]);
      i = via[0];
    }
    portals.reverse();
    let path = tighten(start, end, portals);
    if (path.some((p, i) => i > 0 && !clear(path[i - 1], p))) {
      // Successive portal midpoints always belong to one convex triangle.
      path = [start, ...portals.map(([a, b]) => mix(a, b, 0.5)), end];
    }
    const result = [start];
    for (let i = 1; i < path.length - 1; i++) {
      if (!clear(result.at(-1)!, path[i + 1])) result.push(path[i]);
    }
    result.push(end);
    return result;
  }
  return { trace, surfacePoint };
}
const loaded = new Map<Surface, ReturnType<typeof geometry>>();
export function surface(key: Surface) {
  let mesh = loaded.get(key);
  if (!mesh) {
    mesh = geometry(key);
    loaded.set(key, mesh);
  }
  return mesh;
}
