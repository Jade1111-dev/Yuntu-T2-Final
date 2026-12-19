"""Optional moving-walkway edges in the original T2 departure graph.

The exported belts are solid obstacles for normal walking. Each has two
interaction poses, with an exit 2 m past the opposite end of the belt.
"""

from collections import defaultdict
from dataclasses import dataclass
from itertools import pairwise
from math import ceil, dist

# Simulation assumptions. The traveller keeps walking on the moving surface.
BOOST_MPS = 0.8
BOARD_AND_EXIT_S = 2


@dataclass(frozen=True)
class _Belt:
    poi_id: str
    name: str
    yaw: float
    entry: tuple[float, float]
    exit: tuple[float, float]

    def crossing(self, path):
        """Return position along the ordinary path where it crosses this pier.

        The two lanes run along y in a 32 m wide pier. Using both lanes as
        candidates only at a forward crossing avoids spuriously travelling
        to another pier to get on a belt. It also works on trips between
        piers where the walk can go north first and south afterwards.
        """
        x, y = self.entry
        mid = (y + self.exit[1]) / 2
        for i, ((a, b), (u, v)) in enumerate(pairwise(path)):
            if (v - b) * (self.exit[1] - y) <= 0:
                continue
            t = (mid - b) / (v - b)
            if 0 <= t <= 1 and abs(a + t * (u - a) - x) <= 32:
                return i + t
        return None


class BeltRouter:
    def __init__(self, spots):
        self.by_floor = defaultdict(list)
        endpoints = {
            (s["f"], s["x"], s["y"], s["end"]): (index, s)
            for index, s in enumerate(spots) if s["t"] == "walkway"
        }
        for (floor, x, y, end), (index, s) in endpoints.items():
            direction = 1 if end > y else -1
            start = y - 2 * direction
            if (floor, x, end - 2 * direction, start) not in endpoints:
                continue  # Never infer a ride to a missing landing.
            self.by_floor[floor].append(
                _Belt(f"p{index}", s["n"], s["a"], (x, start), (x, end))
            )

    def connect(self, graph, src, dst, path, speed):
        """Offer alternatives alongside an existing same-floor walking edge.

        Leave all walking, riding, changing lanes or skipping a belt choices
        to PAJP's router. Transfer nodes belong only to this directed leg,
        so none can shortcut a security, shopping or gate guard.
        """
        floor, start = graph.pose(src)
        _, goal = graph.pose(dst)
        candidates = []
        for belt in self.by_floor.get(floor, ()):
            crossing = belt.crossing(path)
            if crossing is not None:
                candidates.append((crossing, belt))
        exits = []
        for crossing, belt in sorted(candidates, key=lambda item: item[0]):
            approach = graph.mesh.path(floor, start, belt.entry)
            onward = graph.mesh.path(floor, belt.exit, goal)
            if not approach or not onward:
                continue
            metres = dist(belt.entry, belt.exit)
            ride_s = ceil(metres / (speed + BOOST_MPS)) + BOARD_AND_EXIT_S
            entry = graph.add(
                f"belt{len(graph.nodes)}", floor, belt.entry, kind="walkway",
                name=belt.name, poi_id=belt.poi_id, yaw=belt.yaw,
                exit_xy=belt.exit, ride_m=metres, service_s=ride_s,
            )
            landing = graph.add(entry + "out", floor, belt.exit)
            graph.edge(src, entry, approach)
            # As with lift transfers, the ride has time cost but no unassisted
            # walk distance. Its exact extent is provided by exit_xy and ride_m.
            graph.edge(entry, landing, delay=ride_s)
            graph.edge(landing, dst, onward, graph.actions[dst].get("delay", 0))
            for previous, node, point in exits:
                if previous < crossing and (link := graph.mesh.path(floor, point, belt.entry)):
                    graph.edge(node, entry, link)
            exits.append((crossing, landing, belt.exit))
