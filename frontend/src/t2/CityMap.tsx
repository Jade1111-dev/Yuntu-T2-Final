import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronRight, Minus, Plane, Plus, Route } from "lucide-react";
import type { AccessLeg, Place, Point } from "./Access";
import {
  avenues,
  highways,
  hills,
  lakes,
  neighbourhoods,
  parks,
  places,
  rivers,
} from "./guangzhou";
import "./city-map.css";

type XY = { x: number; y: number };
type Camera = XY & { s: number };
type Props = {
  leg: AccessLeg | null;
  origin?: Place | null;
  onEnter: () => void;
  progress?: number;
  gate: string;
  step?: number;
};

const ratio = Math.cos((23.25 * Math.PI) / 180);
const geo = ({ lng, lat }: Point) => ({
  x: (lng - 113) * 1000 * ratio,
  y: (23.5 - lat) * 1000,
});
const airport = geo({ lng: 113.3031, lat: 23.395 });
const downtown = geo({ lng: 113.264, lat: 23.116 });
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(x, b));
const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const center = (a: XY, b: XY) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// The basemap is a local illustration. Provider coordinates are projected
// directly above it. No point, address or account leaves the browser here.
const Terrain = memo(function Terrain({ detail }: { detail: boolean }) {
  const id = useId().replaceAll(":", "");
  const streets = "streets" + id;
  return (
    <>
      <defs>
        {detail && (
          <pattern
            id={streets + "-blocks"}
            patternUnits="userSpaceOnUse"
            width="4.5"
            height="3.6"
          >
            <rect width="4.5" height="3.6" fill="#fff" />
            <path
              fill="#eaeef2"
              d="M.08 .08H2.8V2.1H.08ZM2.9 .08H4.42V3.52H2.9ZM.08 2.2H2.8V3.52H.08Z"
            />
            <path
              fill="#dbe3e8"
              d="M.26 .25H1.6V.8H.26ZM.26 1.32H1.6V1.86H.26ZM1.82 .25H2.54V1.86H1.82ZM3.08 .25H4.22V.86H3.08ZM3.08 1.4H3.61V3.2H3.08ZM3.73 1.4H4.22V3.2H3.73ZM.32 2.47H.94V3.26H.32ZM1.14 2.47H2.63V3.26H1.14Z"
            />
          </pattern>
        )}
        <pattern
          id={streets}
          patternUnits="userSpaceOnUse"
          width="43"
          height="35"
          patternTransform="rotate(-8)"
        >
          <rect
            width="43"
            height="35"
            fill={detail ? `url(#${streets}-blocks)` : "#e9ecef"}
          />
          <path
            stroke="#fcfdfe"
            strokeWidth=".65"
            fill="none"
            d="M0 4H18L27 11H43M0 11H12V35M43 4H32V0M3 0V14L12 22H43M0 30H22V7M29 11V35M39 11V28L33 35M12 11V4M19 22V12M29 29H38"
          />
          <path
            fill="none"
            stroke="#fff"
            strokeWidth="1.15"
            d="M0 19H14L20 16H43M16 0V20L23 31V35"
          />
          <path fill="#d4e9dc" d="M30 24H38V27L35 30H30Z" />
        </pattern>
      </defs>
      <g transform={`scale(${ratio},1)`}>
        <path fill="#edf0e7" d="M-800 -800H1500V1400H-800Z" />
        <path
          fill="#e8eedf"
          d="M-40 96L190 67 320 151 520 174 395 370 10 486Z"
        />
        <path
          fill="#e4eadf"
          d="M67 229L131 166 184 202 205 303 159 318 133 292 87 309ZM257 7L387 17 375 132 312 119 277 93Z"
        />
        {neighbourhoods.map((d) => (
          <path key={d} fill={`url(#${streets})`} d={d} />
        ))}
        {hills.map((d) => (
          <path key={d} d={d} fill="#d4e9d6" />
        ))}
        {parks.map((d) => (
          <path key={d} d={d} fill="#bde2c9" />
        ))}
        {lakes.map((d) => (
          <path key={d} d={d} fill="#acd8ee" />
        ))}
        <g
          stroke="#a7d7ee"
          fill="none"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {rivers.map(([w, d]) => (
            <path key={d} d={d} strokeWidth={w} />
          ))}
        </g>
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {[
            ["#d6dad9", 3],
            ["#fff", 2.1],
          ].map(([stroke, width]) => (
            <path
              key={stroke}
              d={avenues.join(" ")}
              vectorEffect="non-scaling-stroke"
              stroke={String(stroke)}
              strokeWidth={width}
            />
          ))}
          {[
            ["#fff", 5.8],
            ["#efd29b", 3],
            ["#ffe2ae", 1.5],
          ].map(([stroke, width]) => (
            <path
              key={stroke}
              d={highways.join(" ")}
              vectorEffect="non-scaling-stroke"
              stroke={String(stroke)}
              strokeWidth={width}
            />
          ))}
        </g>
        <g transform="translate(303 104) rotate(4)">
          <path
            d="M-14 -25H9L20 -16V2L25 8V26H-3L-3 20H-15Z"
            fill="#d6dfe7"
            stroke="#ced6e0"
            strokeWidth=".4"
          />
          {[-12, -9, 9, 13, 22].map((x, i) => (
            <g key={x} transform={`translate(${x} ${i === 4 ? 10 : 0})`}>
              <rect x="-.63" y="-18" width="1.26" height="35" fill="#b2c1cd" />
              <path
                d="M0 -17V16"
                stroke="white"
                strokeWidth=".09"
                strokeDasharray=".62 .7"
              />
            </g>
          ))}
          <path
            d="M-2 28V8L-4 6V1L-2 -.3H2L4 1V6L2 8V28M0 28V1M-3 6H3M-3 4H3"
            fill="none"
            stroke="#fff"
            strokeWidth=".4"
          />
          <path
            d="M-1 0H1V-1L4 -3V-6M-1 0V-1L-4 -3V-6M-4 -3H-7M4 -3H7M0 10V13M-6 14L-3 12H3L6 14M-5 9L-3 11H3L5 9M16 14V20M14 15H19M14 19H19"
            stroke="#829db7"
            fill="none"
            strokeWidth=".8"
            strokeLinejoin="round"
          />
          <rect
            x="-1.9"
            y="-1.4"
            width="3.8"
            height="1.8"
            rx=".3"
            fill="#5696df"
          />
          {[-2.8, 1.1].map((x) => (
            <rect
              key={x}
              x={x}
              y="1"
              width="1.7"
              height="2.2"
              rx=".1"
              fill="#b3c5dc"
            />
          ))}
        </g>
      </g>
    </>
  );
});

function route(leg: AccessLeg | null) {
  if (!leg) return [];
  // Do not join endpoints across a break between different transit services.
  const sections = leg.steps.some((s) => s.polyline.length > 1)
    ? leg.steps
    : [leg];
  const timed = sections.every(
    (s) => s.duration_s != null && s.duration_s > 0 && s.polyline.length > 1,
  );
  let length = 0;
  return sections.map((section, index) => {
    const points = section.polyline.map(geo);
    const distance = points
      .slice(1)
      .reduce((sum, p, i) => sum + dist(p, points[i]), 0);
    // Use the itinerary clock when step durations exist for the complete
    // journey. Some providers return only a trip total, so then use distance.
    const weight = timed && distance ? section.duration_s! / distance : 1;
    const pieces = points.slice(1).map((b, i) => {
      const a = points[i],
        start = length;
      length += dist(a, b) * weight;
      return { a, b, start, end: length };
    });
    return {
      mode: section.mode,
      points,
      pieces,
      index,
      path: points.map((p) => p.x + "," + p.y).join(" "),
    };
  });
}
type Sections = ReturnType<typeof route>;
function along(parts: Sections[0]["pieces"], fraction: number) {
  const distance = (parts.at(-1)?.end ?? 0) * clamp(fraction, 0, 1);
  const piece = parts.find((p) => p.end >= distance);
  if (!piece) return;
  const { a, b, start, end } = piece;
  const t = (distance - start) / (end - start || 1);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

type Rect = XY & { w: number; h: number };
function crosses(a: XY, b: XY, r: Rect) {
  const u = b.x - a.x,
    v = b.y - a.y;
  return (
    Math.abs(r.x - (a.x + b.x) / 2) <= r.w + Math.abs(u) / 2 &&
    Math.abs(r.y - (a.y + b.y) / 2) <= r.h + Math.abs(v) / 2 &&
    Math.abs(u * (r.y - a.y) - v * (r.x - a.x)) <=
      Math.abs(u) * r.h + Math.abs(v) * r.w
  );
}
const clampCenter = (x: number, w: number, width: number) =>
  clamp(x, w / 2 + 7, width - w / 2 - 7);

function viewFor(points: XY[], w: number, h: number, compact: boolean): Camera {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  const top = compact ? 62 : 95,
    bottom = compact ? 72 : 110;
  const s = Math.max(
    0.01,
    Math.min(
      Math.max(1, w - (compact ? 132 : 220)) / Math.max(3, x1 - x0),
      Math.max(1, h - top - bottom) / Math.max(3, y1 - y0),
    ),
  );
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (bottom - top) / (2 * s), s };
}

export function CityMap({
  leg,
  origin,
  onEnter,
  progress,
  gate,
  step = -1,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [[w, h], size] = useState([880, 660]);
  const compact = w < 590 || h < 440;
  const start = leg?.origin ?? origin;
  const from = useMemo(() => start && geo(start.location), [start]);
  const end = useMemo(
    () => (leg ? geo(leg.destination.location) : airport),
    [leg],
  );
  const paths = useMemo(() => route(leg), [leg]);
  const pieces = useMemo(() => paths.flatMap((p) => p.pieces), [paths]);
  const part = paths[step];
  const all = useMemo(
    () =>
      viewFor(
        [from || downtown, end, ...paths.flatMap((p) => p.points)],
        w,
        h,
        compact,
      ),
    [from, end, paths, w, h, compact],
  );
  const initial = useMemo(
    () => (part?.points.length ? viewFor(part.points, w, h, compact) : all),
    [all, part, w, h, compact],
  );
  const [camera, setCamera] = useState(initial);
  const current = useRef(initial);
  const frame = useRef(0);
  const pointers = useRef(new Map<number, XY>());
  const actions = useRef({ zoom: (factor: number, anchor: XY) => {} });
  const enter = useRef(onEnter);
  enter.current = onEnter;
  const entering = useRef(false);
  function move(c: Camera) {
    current.current = c;
    setCamera(c);
  }
  function stop() {
    cancelAnimationFrame(frame.current);
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) => {
      if (r.width && r.height) size([r.width, r.height]);
    });
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      stop();
    };
  }, []);
  useLayoutEffect(() => {
    stop();
    entering.current = false;
    move(initial);
  }, [initial]);
  function indoors() {
    if (entering.current) return;
    entering.current = true;
    enter.current();
  }
  function adjust(next: Camera, smooth = false, canEnter = false) {
    stop();
    const before = current.current;
    const near = Math.hypot(
      (end.x - next.x) * next.s,
      (end.y - next.y) * next.s,
    );
    const auto =
      canEnter &&
      next.s >= Math.min(w, h) * 0.085 &&
      near < Math.min(w, h) * 0.42;
    if (
      !smooth ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      move(next);
      if (auto) indoors();
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const t = 1 - Math.pow(1 - clamp((now - start) / 245, 0, 1), 3);
      // Interpolate screen translations so that the chosen zoom anchor is stable.
      const s = before.s + (next.s - before.s) * t;
      const mix = (a: number, b: number) =>
        (a * before.s * (1 - t) + b * next.s * t) / s;
      move({ s, x: mix(before.x, next.x), y: mix(before.y, next.y) });
      if (t < 1) frame.current = requestAnimationFrame(tick);
      else if (auto) indoors();
    };
    frame.current = requestAnimationFrame(tick);
  }
  function zoom(factor: number, anchor: XY, smooth = false, previous = anchor) {
    const c = current.current;
    const s = clamp(
      c.s * factor,
      Math.min(all.s, 0.6),
      Math.max(initial.s, 240),
    );
    const x = c.x + (previous.x - w / 2) / c.s - (anchor.x - w / 2) / s;
    const y = c.y + (previous.y - h / 2) / c.s - (anchor.y - h / 2) / s;
    adjust({ x, y, s }, smooth, factor > 1);
  }
  actions.current.zoom = zoom;
  useEffect(() => {
    const el = host.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dy =
        e.deltaY * (e.deltaMode === 1 ? 17 : e.deltaMode === 2 ? r.height : 1);
      actions.current.zoom(Math.exp(-clamp(dy, -240, 240) / 350), {
        x: e.clientX - r.left,
        y: e.clientY - r.top,
      });
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const pos = (p: XY) => ({
    x: (p.x - camera.x) * camera.s + w / 2,
    y: (p.y - camera.y) * camera.s + h / 2,
  });
  const airportXY = pos(end);
  const startXY = from && pos(from);
  const moving = progress != null ? along(pieces, progress) : undefined;
  const live = moving && pos(moving);
  const visible = (p: XY) => p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h;
  function buttonZoom(factor: number) {
    // The zoom-in control progressively brings a visible airport to the
    // centre. Wheel and pinch always stay under the passenger's pointer.
    if (factor > 1 && visible(airportXY)) {
      const c = current.current;
      const s = Math.min(Math.max(240, initial.s), c.s * factor);
      adjust(
        { x: end.x + (c.x - end.x) * 0.38, y: end.y + (c.y - end.y) * 0.38, s },
        true,
        true,
      );
    } else zoom(factor, { x: w / 2, y: h / 2 }, true);
  }
  const tagWidth = compact ? 132 : 166;
  const tagHeight = compact ? 34 : 53;
  let ax = clampCenter(airportXY.x, tagWidth, w);
  let ay = clamp(airportXY.y - tagHeight - 15, 6, h - tagHeight - 6);
  if (ay < 56 && ax + tagWidth / 2 > w - 113) {
    if (airportXY.x < w - 106) ax = w - 113 - tagWidth / 2;
    else if (airportXY.y > 56) ay = airportXY.y + 16;
    else ax = Math.max(tagWidth / 2 + 6, w - 113 - tagWidth / 2);
  }
  const originWidth = Math.min(
    compact ? 126 : 196,
    Math.max(74, (start?.name.length ?? 0) * 14 + 26),
  );
  const right =
    startXY &&
    startXY.x + originWidth + 16 < w - (startXY.y > h - 158 ? 61 : 6) &&
    startXY.y > 60;
  const above = part?.mode === "walking" && part.index === 0;
  const ox = startXY
    ? clampCenter(
        startXY.x + (right && !above ? 16 + originWidth / 2 : 0),
        originWidth,
        w,
      )
    : 0;
  const oy = startXY
    ? clamp(startXY.y + (above ? -43 : right ? -14 : 14), 5, h - 36)
    : 0;
  const baseLabel = leg
    ? leg.provider === "amap"
      ? "高德路线"
      : "模拟路线"
    : "";
  const scale = 111200 / 1000 / camera.s;
  const meters =
    [
      1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000,
      100000,
    ]
      .filter((n) => n / scale <= (compact ? 66 : 95))
      .at(-1) ?? 1;
  const mapElements = useMemo(() => {
    const lines = pieces.map(({ a, b }) => ({ a: pos(a), b: pos(b) }));
    const used: Rect[] = [
      { x: 30, y: 30, w: 30, h: 30 },
      { x: w - 57, y: 27, w: 57, h: 27 },
      { x: w - 29, y: h - 79, w: 32, h: 79 },
      { x: 89, y: h - 24, w: 89, h: 26 },
    ];
    if (visible(airportXY))
      used.push({
        x: ax,
        y: ay + tagHeight / 2,
        w: tagWidth / 2,
        h: tagHeight / 2 + 12,
      });
    if (startXY && visible(startXY)) {
      used.push({ x: ox, y: oy + 7, w: originWidth / 2, h: 29 });
      used.push({ ...startXY, w: 13, h: 13 });
    }
    const texts = places.map(([x, y, name, kind, min = 0]) => {
      if (camera.s < min) return null;
      const at = pos({ x: x * ratio, y });
      const size =
        kind === "city"
          ? compact
            ? 18
            : 24
          : kind === "district"
            ? compact
              ? 13
              : 16
            : kind === "road"
              ? 10
              : compact
                ? 11
                : 12;
      const r = { ...at, w: (name.length * size) / 2 + 7, h: size / 2 + 5 };
      const collides = () =>
        r.x - r.w < 3 ||
        r.x + r.w > w - 3 ||
        r.y - r.h < 3 ||
        r.y + r.h > h - 3 ||
        used.some(
          (b) =>
            Math.abs(b.x - r.x) < b.w + r.w + 3 &&
            Math.abs(b.y - r.y) < b.h + r.h + 3,
        ) ||
        lines.some(({ a, b }) => crosses(a, b, r));
      if (collides()) {
        // Large administrative names can sit either side of a route.
        // Keep point landmarks fixed at their actual coordinates.
        if (kind !== "city" && kind !== "district") return null;
        const shift = Math.min(r.w + 4, camera.s * 75);
        r.x = at.x - shift;
        if (collides()) r.x = at.x + shift;
        if (collides()) return null;
      }
      used.push(r);
      const road = kind === "road";
      return (
        <g
          key={name}
          className={"cm-" + kind}
          transform={`translate(${r.x} ${r.y})`}
        >
          {road && (
            <rect
              rx="3"
              y="-8"
              x={-name.length * 3.35 - 4}
              width={name.length * 6.7 + 8}
              height="16"
            />
          )}
          <text fontSize={size} textAnchor="middle" dy=".35em">
            {name}
          </text>
        </g>
      );
    });
    const arrows = [];
    let gap = 55;
    for (const p of paths) {
      if (p.mode === "walking" || (part && part !== p)) continue;
      for (const piece of p.pieces) {
        const a = pos(piece.a),
          b = pos(piece.b);
        const length = dist(a, b);
        for (; gap < length; gap += compact ? 56 : 82) {
          if (!length) break;
          const x = a.x + ((b.x - a.x) * gap) / length,
            y = a.y + ((b.y - a.y) * gap) / length;
          if (visible({ x, y }))
            arrows.push(
              <path
                key={arrows.length}
                d="M-2 -2.5L1 0L-2 2.5"
                transform={`translate(${x} ${y}) rotate(${(Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI})`}
              />,
            );
        }
        gap -= length;
      }
    }
    return (
      <svg width="100%" height="100%" aria-hidden="true" className="cm-canvas">
        <g
          transform={`translate(${w / 2} ${h / 2}) scale(${camera.s}) translate(${-camera.x} ${-camera.y})`}
        >
          <Terrain detail={camera.s > 12} />
          {["halo", "line"].map((style) => (
            <g
              key={style}
              className={"cm-" + style}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {paths.map((p) => (
                <polyline
                  key={p.index}
                  points={p.path}
                  className={(part && part !== p ? "muted " : "") + p.mode}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          ))}
        </g>
        <g className="cm-labels">{texts}</g>
        <g
          fill="none"
          stroke="#fff"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {arrows}
        </g>
        {paths.map((p) => {
          if (!p.points.length) return null;
          const startPoint = pos(p.points[0]);
          if (part === p)
            return [startPoint, pos(p.points.at(-1)!)].map(({ x, y }, i) => (
              <circle
                key={i}
                cx={x}
                cy={y}
                r="5"
                fill="#fff"
                stroke="#174dbd"
                strokeWidth="3"
              />
            ));
          if (
            !part &&
            p.index > 0 &&
            p.mode === "transit" &&
            paths[p.index - 1].mode === "transit"
          )
            return (
              <circle
                key={p.index}
                cx={startPoint.x}
                cy={startPoint.y}
                r="4"
                fill="#fff"
                stroke="#174dbd"
                strokeWidth="3"
              />
            );
        })}
      </svg>
    );
  }, [camera, w, h, paths, pieces, part, originWidth]);

  const local = (event: React.PointerEvent<HTMLDivElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - r.left, y: event.clientY - r.top };
  };
  return (
    <div className="city-map" ref={host}>
      {mapElements}
      <div
        className="cm-touch"
        role="region"
        aria-label="广州市至白云机场路线图"
        tabIndex={0}
        onDoubleClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          zoom(2, { x: e.clientX - r.left, y: e.clientY - r.top }, true);
        }}
        onKeyDown={(e) => {
          const c = current.current;
          if (e.key === "+" || e.key === "=") buttonZoom(1.7);
          else if (e.key === "-") buttonZoom(1 / 1.7);
          else if (e.key === "Home") adjust(all, true);
          else if (e.key.startsWith("Arrow"))
            adjust({
              ...c,
              x:
                c.x +
                (e.key === "ArrowLeft"
                  ? -70
                  : e.key === "ArrowRight"
                    ? 70
                    : 0) /
                  c.s,
              y:
                c.y +
                (e.key === "ArrowUp" ? -70 : e.key === "ArrowDown" ? 70 : 0) /
                  c.s,
            });
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          stop();
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, local(e));
        }}
        onPointerMove={(e) => {
          const active = pointers.current;
          const before = active.get(e.pointerId);
          if (!before) return;
          const after = local(e);
          const other = [...active.entries()].find(
            ([id]) => id !== e.pointerId,
          )?.[1];
          if (other)
            zoom(
              dist(other, after) / Math.max(1, dist(other, before)),
              center(other, after),
              false,
              center(other, before),
            );
          else zoom(1, after, false, before);
          active.set(e.pointerId, after);
        }}
        onLostPointerCapture={(e) => pointers.current.delete(e.pointerId)}
      />
      <div className="cm-north" aria-hidden="true">
        <b>N</b>
        <svg viewBox="0 0 22 21">
          <path fill="#193862" d="M11 1L2 20L11 16L20 20Z" />
          <path fill="#6686ab" d="M11 1V16L20 20Z" />
        </svg>
      </div>
      {startXY && visible(startXY) && (
        <>
          <span
            className="cm-dot cm-from"
            style={{ left: startXY.x, top: startXY.y }}
          />
          <span
            className="cm-origin"
            title={start!.name}
            style={{ left: ox, top: oy, width: originWidth }}
          >
            {start!.name}
          </span>
        </>
      )}
      {visible(airportXY) && (
        <>
          <button
            type="button"
            className="cm-dot cm-to"
            aria-label="进入 T2 室内地图"
            onClick={indoors}
            style={{ left: airportXY.x, top: airportXY.y }}
          />
          <button
            className="cm-terminal"
            aria-label={"白云机场 T2 · 进入室内地图 " + gate}
            type="button"
            onClick={indoors}
            style={{ left: ax, top: ay, width: tagWidth, height: tagHeight }}
          >
            <Plane aria-hidden="true" />
            <span>
              白云机场 T2
              {!compact && (
                <small>进入室内地图{gate ? " · " + gate : ""}</small>
              )}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        </>
      )}
      {live && visible(live) && (
        <span
          className="cm-live"
          role="img"
          aria-label="当前模拟位置"
          style={{ left: live.x, top: live.y }}
        />
      )}
      <div className="cm-credit">
        <div style={{ width: meters / scale }}>
          {meters >= 1000 ? meters / 1000 + " km" : meters + " m"}
        </div>
        广州示意底图{baseLabel && " · " + baseLabel}
      </div>
      <div className="cm-controls">
        <button
          type="button"
          aria-label="放大市区地图"
          title="放大"
          onClick={() => buttonZoom(1.7)}
        >
          <Plus />
        </button>
        <button
          type="button"
          aria-label="缩小市区地图"
          title="缩小"
          onClick={() => buttonZoom(1 / 1.7)}
        >
          <Minus />
        </button>
        <button
          type="button"
          aria-label="查看全程"
          title="全程"
          onClick={() => adjust(all, true)}
        >
          <Route />
        </button>
      </div>
    </div>
  );
}
