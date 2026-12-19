import { memo } from "react";
import { Maximize2 } from "lucide-react";
import {
  doorXs,
  islands,
  islandX,
  lanes,
  layout,
  type Floor,
  type P,
} from "../indoor/plan";
import {
  corridorsFor,
  dist,
  floorHoles,
  floorOutline,
  projection,
  stands,
} from "../indoor/terminal";
import type { Timed } from "./trip";
import "./locator.css";

type Props = {
  floor: Floor;
  at: { x: number; z: number };
  stages: Timed[];
  index: number;
  progress: number;
  onMap: () => void;
};

// Keep north up, as in FloorMap. Moving the viewport doesn't rebuild the floor.
const MiniFloor = memo(function MiniFloor({ floor }: { floor: Floor }) {
  const outline = [floorOutline(floor), ...floorHoles(floor)]
    .map((ring) => "M" + ring.join("L") + "Z")
    .join("");
  const aisles = corridorsFor(floor)
    .map(([a, b]) => "M" + a + "L" + b)
    .join("");
  const { areas, points } = layout();
  const roads =
    floor === "B2"
      ? "M-130 -8H130M-130 22H130"
      : floor === "3F"
        ? "M-144 136H144"
        : floor === "1F"
          ? "M-144 127H144"
          : "";
  return (
    <g fill="#c8d7ea" strokeLinejoin="round">
      <path d={outline} fillRule="evenodd" fill="#f8fbff" stroke="#96afc9" />
      {roads && (
        <>
          <path d={roads} stroke="#cad6e5" strokeWidth="11" />
          <path d={roads} stroke="white" strokeDasharray="5 4" />
        </>
      )}
      {floor === "B2" && (
        <>
          {[-25, 8, 36].map((z) => (
            <path
              key={z}
              transform={"translate(0 " + z + ")"}
              d="M-125 0H-102M-90 0H90M102 0H125"
              stroke="#afc1d7"
              strokeWidth="10"
              strokeDasharray="4 1.6"
            />
          ))}
          <path d="M-96 -36V62M96 -36V62" stroke="#a9dfdc" strokeWidth="7" />
        </>
      )}
      {floor === "B1" && (
        <>
          <path d="M-125 -38H125" stroke="#d5e3ef" strokeWidth="15" />
          <path
            d="M-125 -41H125M-125 -35H125"
            stroke="#92a8c4"
            strokeWidth="2"
          />
        </>
      )}
      {floor === "3F" && (
        <>
          <path d="M-144 -43H144" stroke="#cfebee" strokeWidth="18" />
          {lanes
            .flatMap((x) => [-x, x])
            .map((x) => (
              <rect
                key={x}
                x={x - 7}
                y="-37"
                width="14"
                height="7"
                rx="2"
                fill="#83c4c9"
              />
            ))}
          {islands.map((name) => (
            <g key={name} transform={"translate(" + islandX(name) + " 19)"}>
              <rect x="-4" width="8" height="39" rx="2" />
              <text
                y="46"
                fill="#4e6986"
                fontSize="7"
                fontWeight="700"
                textAnchor="middle"
              >
                {name}
              </text>
            </g>
          ))}
          <path d="M-140 111H140" stroke="#a0b6ce" strokeWidth="2" />
          {doorXs.map((x) => (
            <rect
              key={x}
              x={x - 6}
              y="108"
              width="12"
              height="6"
              rx="1"
              fill="#7597ba"
            />
          ))}
        </>
      )}
      {aisles && (
        <path
          d={aisles}
          stroke="#dceaf8"
          strokeWidth="7"
          strokeLinecap="round"
          fill="none"
        />
      )}
      {stands
        .filter((s) => s.floor === floor)
        .map(({ ref, check }) => (
          <circle
            key={ref}
            cx={check[0]}
            cy={check[1]}
            r="2.4"
            fill="#88abc8"
          />
        ))}
      {areas
        .filter((a) => a.f === floor)
        .map(({ id, x, z, w, d }) => (
          <rect
            key={id}
            x={x - w / 2}
            y={z - d / 2}
            width={w}
            height={d}
            rx="1.5"
          />
        ))}
      {points
        .filter(
          (p) => p.f === floor && (p.kind === "lift" || p.kind === "escalator"),
        )
        .map((p) => (
          <rect
            key={p.id}
            x={p.x - 3}
            y={p.z - 3}
            width="6"
            height="6"
            rx="1"
            fill="#61b1b8"
          />
        ))}
    </g>
  );
});

// Only show the current visit to this floor. Later visits may follow a transfer.
function nearbyRoute(
  floor: Floor,
  at: P,
  stages: Timed[],
  index: number,
  progress: number,
) {
  // A service-only stop can be just one vertex. Keep its onward walk visible.
  let path: P[] = [];
  for (; index < stages.length; index++) {
    const s = stages[index];
    if (!s || s.floor !== floor || s.kind === "relocate") return;
    path = s.path_xz;
    if (path.some((p, i) => i > 0 && dist(path[i - 1], p) >= 0.001)) break;
    if (s.next_floor || !path.length || dist(at, path[0]) > 0.1) return;
    progress = 0;
  }
  // Resolve a crossing or a retraced segment using the same walked distance as Live.
  const lengths = path.slice(1).map((p, i) => dist(p, path[i]));
  let remaining = lengths.reduce((a, b) => a + b, 0) * progress;
  let next = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] > 0) {
      next = i + 1;
      if (remaining < lengths[i]) break;
    }
    remaining -= lengths[i];
  }
  if (!next || dist(at, projection(path[next - 1], path[next], at)) > 0.1)
    return;
  const a = path[next - 1],
    b = path[next];
  let ahead = "M" + [at, ...path.slice(next)].join("L");
  for (let i = index + 1; i < stages.length; i++) {
    const s = stages[i];
    if (stages[i - 1].next_floor || s.floor !== floor || s.kind === "relocate")
      break;
    if (s.path_xz.length > 1) ahead += "M" + s.path_xz.join("L");
  }
  return {
    ahead,
    behind: "M" + [...path.slice(0, next), at].join("L"),
    end: path[path.length - 1],
    angle: (Math.atan2(b[0] - a[0], a[1] - b[1]) * 180) / Math.PI,
  };
}

export function Locator({ floor, at, stages, index, progress, onMap }: Props) {
  const route = nearbyRoute(floor, [at.x, at.z], stages, index, progress);
  return (
    <button
      type="button"
      className="t2-locator"
      aria-label="打开二维路线图"
      title="打开二维路线图"
      onClick={onMap}
    >
      <svg
        aria-hidden="true"
        viewBox="-62 -43 124 86"
        preserveAspectRatio="xMidYMid slice"
      >
        <g transform={"translate(" + -at.x + " " + -at.z + ")"}>
          <MiniFloor floor={floor} />
          {route && (
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              <path
                d={route.behind}
                strokeWidth="2.4"
                stroke="#7898bc"
                strokeDasharray="3 4"
              />
              <path d={route.ahead} strokeWidth="6" stroke="white" />
              <path d={route.ahead} strokeWidth="3.4" stroke="#2362ee" />
              <circle
                cx={route.end[0]}
                cy={route.end[1]}
                r="3.6"
                stroke="#2362ee"
                strokeWidth="2.3"
                fill="white"
              />
            </g>
          )}
        </g>
        <circle
          r="13"
          fill="#1468ff"
          fillOpacity=".16"
          stroke="#1468ff"
          strokeOpacity=".3"
        />
        <g
          stroke="white"
          strokeWidth="1.9"
          fill="#125bea"
          strokeLinejoin="round"
        >
          {route ? (
            <path
              d="M0 -10L7.5 7L0 4L-7.5 7Z"
              transform={"rotate(" + route.angle + ")"}
            />
          ) : (
            <circle r="6.5" />
          )}
        </g>
      </svg>
      <span aria-hidden="true">{floor}</span>
      <span aria-hidden="true">
        2D
        <Maximize2 size={12} />
      </span>
    </button>
  );
}
