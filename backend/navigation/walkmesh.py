"""Same-floor navigation in the supplied T2 Walk model's local (east, south) metres.

The model supplies the walkable perimeter, holes and rotated collision boxes.
No landing, gate or security access is inferred from a nearby coordinate.
"""

from functools import lru_cache, reduce
from heapq import heappop, heappush
from itertools import pairwise
from math import cos, dist, isfinite, sin
from threading import Lock

import shapely as sh

XY = tuple[float, float]
Portal = tuple[XY, XY]


def _obstacle(x, y, width, depth, angle):
    # viewer.js valid() tests the local half-extents, not a circular buffer.
    a, b = width / 2 + 0.25, depth / 2 + 0.25
    c, s = cos(angle), sin(angle)
    return sh.Polygon([
        (x + u * c - v * s, y + u * s + v * c)
        for u, v in [(-a, -b), (-a, b), (a, b), (a, -b)]
    ])


def _midpoint(a, b):
    return (a[0] + b[0]) / 2, (a[1] + b[1]) / 2


def _turn(origin, a, b):
    return ((a[0] - origin[0]) * (b[1] - origin[1])
            - (a[1] - origin[1]) * (b[0] - origin[0]))


def _crossing(here, end, portal):
    # A direct crossing of a wide portal may be far from its midpoint. Using
    # the midpoint alone gives spurious detours, especially by security lanes.
    a, b = portal
    u, v = _turn(here, end, a), _turn(here, end, b)
    if u * v < 0 and _turn(a, b, here) * _turn(a, b, end) <= 0:
        t = u / (u - v)
        return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
    return a if dist(here, a) + dist(a, end) < dist(here, b) + dist(b, end) else b


def _funnel(start: XY, end: XY, portals: list[Portal]) -> list[XY]:
    """Pull a taut path through the ordered left/right triangle crossings."""
    path = [start]
    apex = left = right = start
    i = li = ri = 0
    while i <= len(portals):
        a, b = portals[i] if i < len(portals) else (end, end)
        if _turn(apex, right, b) >= 0:
            if right == apex or _turn(apex, left, b) < 0:
                right, ri = b, i
            else:
                path.append(left)
                apex = right = left
                i = li + 1
                continue
        if _turn(apex, left, a) <= 0:
            if left == apex or _turn(apex, right, a) > 0:
                left, li = a, i
            else:
                path.append(right)
                apex = left = right
                i = ri + 1
                continue
        i += 1
    if path[-1] != end:
        path.append(end)
    return path


class _Component:
    """One connected floor polygon. Adjacent triangles share a full edge."""

    def __init__(self, polygon):
        self.polygon = polygon
        self._lock = Lock()  # GEOS can lazily populate prepared geometry indexes.
        sh.prepare(polygon)
        triangles = sh.get_parts(sh.constrained_delaunay_triangles(polygon))
        self.index = sh.STRtree(triangles)
        self.links = [[] for _ in triangles]
        pending = {}
        # In clockwise order, the outgoing portal runs left to right.
        vertices = sh.get_coordinates(sh.orient_polygons(triangles, exterior_cw=True))
        for i, coords in enumerate(vertices.reshape(-1, 4, 2).tolist()):
            for a, b in pairwise(map(tuple, coords)):
                j = pending.pop((b, a), None)
                if j is None:
                    pending[a, b] = i
                    continue
                # Keep corners off the collision boundaries. Cap the inset
                # proportionally so even very narrow openings remain usable.
                fraction = min(0.2, 0.04 / dist(a, b))
                dx, dy = (b[0] - a[0]) * fraction, (b[1] - a[1]) * fraction
                left, right = (a[0] + dx, a[1] + dy), (b[0] - dx, b[1] - dy)
                self.links[i].append((j, (left, right)))
                self.links[j].append((i, (right, left)))

    def contains(self, p):
        with self._lock:
            return bool(sh.intersects_xy(self.polygon, *p))

    def clear(self, a, b):
        if a == b:
            return self.contains(a)
        with self._lock:
            return bool(self.polygon.covers(sh.LineString([a, b])))

    def _corridor(self, start, end):
        # A* over triangles with an estimated crossing for each portal.
        # One label per triangle keeps the search bounded, not globally optimal.
        sources = self.index.query(sh.Point(start), predicate="intersects")
        targets = set(self.index.query(sh.Point(end), predicate="intersects"))
        if not targets:
            return None
        score, parent, queue, visited = {}, {}, [], set()
        for source in sources:
            score[source] = dist(start, end)
            heappush(queue, (score[source], 0.0, source, start))
        while queue:
            _, spent, node, here = heappop(queue)
            if node in visited:
                continue
            visited.add(node)
            if node in targets:
                portals = []
                while node in parent:
                    node, portal = parent[node]
                    portals.append(portal)
                return portals[::-1]
            for other, portal in self.links[node]:
                if other in visited:
                    continue
                crossing = _crossing(here, end, portal)
                new = spent + dist(here, crossing)
                estimate = new + dist(crossing, end)
                if estimate < score.get(other, float("inf")):
                    score[other] = estimate
                    parent[other] = node, portal
                    heappush(queue, (estimate, new, other, crossing))
        return None

    def route(self, start, end):
        if self.clear(start, end):
            return (start, end)
        portals = self._corridor(start, end)
        if not portals:
            return None
        points = _funnel(start, end, portals)
        if not all(self.clear(a, b) for a, b in pairwise(points)):
            # Each pair of adjacent portal midpoints lies in a common triangle.
            points = [start, *(_midpoint(*portal) for portal in portals), end]
        # Shortcuts may cross triangles outside the original corridor. Verify
        # whole line segments, including holes and arbitrarily thin obstacles.
        result = [start]
        for i in range(1, len(points) - 1):
            if not self.clear(result[-1], points[i + 1]):
                result.append(points[i])
        result.append(end)
        return tuple(result) if all(self.clear(a, b) for a, b in pairwise(result)) else None


class WalkMesh:
    """Read-only floor geometry with a bounded, per-model path cache."""

    def __init__(self, data: dict):
        self._floors = {}
        for floor, contours in data["maps"].items():
            # Same even-odd fill rule as the original Path2D, including holes.
            rings = (sh.Polygon(ring) for group in contours for ring in group)
            outline = reduce(sh.symmetric_difference, rings, sh.Polygon())
            boxes = [_obstacle(*box) for box in data["obstacles"][floor]]
            free = outline.difference(sh.union_all(boxes))
            self._floors[int(floor)] = [
                _Component(p) for p in sh.get_parts(free) if p.area > 0
            ]
        self._cached = lru_cache(maxsize=512)(self._path)

    def valid(self, floor: int, point: XY) -> bool:
        return all(map(isfinite, point)) and any(
            region.contains(point) for region in self._floors.get(floor, ())
        )

    def clear(self, floor: int, start: XY, end: XY) -> bool:
        return all(map(isfinite, (*start, *end))) and any(
            region.clear(start, end) for region in self._floors.get(floor, ())
        )

    def _path(self, floor, start, end):
        for region in self._floors.get(floor, ()):
            if region.contains(start) and region.contains(end):
                return region.route(start, end)
        return None

    def path(self, floor: int, start: XY, end: XY) -> list[XY] | None:
        """Include the supplied endpoints exactly. Never snap or jump between areas."""
        if not all(map(isfinite, (*start, *end))):
            return None
        a, b = tuple(start), tuple(end)
        route = self._cached(floor, a, b) if a <= b else self._cached(floor, b, a)
        if route is None:
            return None
        return list(route) if a <= b else list(reversed(route))
