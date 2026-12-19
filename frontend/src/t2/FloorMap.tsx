import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Accessibility, Maximize, Minus, Plus } from "lucide-react";
import { icons } from "../navigation/MapSymbols";
import {
  doorXs,
  islands,
  islandX,
  splitXs,
  type Location,
  type Kind,
  type Floor,
  type P,
  type Plan,
} from "../indoor/plan";
import { stands, corridorsFor, floorOutline, floorHoles, inFloor } from "../indoor/terminal";
import type { Overlay, Pin } from "../navigation/Scene";
import { Traveler } from "../navigation/Traveler";
import "./floor-map.css";

type Props = {
  floor: Floor;
  model: Pick<Plan, "points" | "areas">;
  overlay: Overlay;
  onPick: (id: string) => void;
  focusPoint?: number[];
  walking?: boolean;
  frameLeg?: boolean;
};
type Camera = { x: number; z: number; zoom: number };
type MapPin = Pin & { kind?: Kind; below?: boolean };
type GateGroup = {
  gates: Stand[];
  x: number;
  z: number;
  w: number;
  h: number;
  label: string;
};
const priorities: Partial<Record<Kind, number>> = {
  security: -1,
  gate: -1,
  train: -1,
  bus: -1,
  parking: -1,
  screen: -2,
  taxi: -2,
  lift: -3,
  access: -3,
  stairs: -5,
  escalator: -5,
};
type Box = { x: number; y: number; w: number; h: number };
type Equipment = NonNullable<Overlay["equipment"]>;
type Device = NonNullable<Equipment["carrying"]>;
type Stand = (typeof stands)[number];

function isStation(p: Location): p is Location & { kind: Device } {
  return p.kind === "wheelchair" || p.kind === "trolley";
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const top = 55,
  bottom = 32;
const maxZoom = 16;

function geometry(floor: Floor) {
  const points = floorOutline(floor);
  const xs = points.map((p) => p[0]),
    zs = points.map((p) => p[1]);
  const left = Math.min(...xs),
    right = Math.max(...xs);
  const near = Math.min(...zs),
    far = Math.max(...zs);
  const rim = "M" + points.join("L") + "Z";
  const holes = floorHoles(floor).map((ring) => "M" + ring.join("L") + "Z");
  return {
    rim,
    outline: rim + holes.join(""),
    gates: stands.filter((g) => g.floor === floor),
    aisles: corridorsFor(floor)
      .map(([a, b]) => `M${a}L${b}`)
      .join(""),
    left,
    right,
    near,
    far,
    fit: { x: (left + right) / 2, z: (near + far) / 2, zoom: 1 },
  };
}

// World-space fixtures stay fixed while screen-space wayfinding labels declutter.
const sequence = (n: number) => Array.from({ length: n }, (_, i) => i);
const sides = [-1, 1];
const pt = (x: number, z: number) => "translate(" + x + "," + z + ")";
const transferKinds = ["lift", "escalator", "stairs"];
// Place the pier names in the space between gates, as on a concourse sign.
// The map stays north-up, and a name never stands in for a gate number.
const regions: Partial<Record<Floor, [string, number, number][]>> = {
  "1F": [
    ["国内摆渡", -120, -44],
    ["国际摆渡", 120, -44],
  ],
  "2F": [
    ["西六", -193, -80],
    ["东六", 193, -80],
    ["西五", -183, 42],
    ["东五", 183, 42],
    ["西四", -183, 183],
    ["东四", 183, 183],
    ["北指廊", 0, -102],
    ["候机与中转", 0, 84],
  ],
  "3F": [
    ["东六", 217, -90],
    ["东五", 227, 43],
    ["东四", 227, 182],
    ["北指廊", 0, -107],
    ["国内值机", -61, 14],
    ["国际值机", 71, 14],
  ],
  "4F": [["中庭", 0, -8]],
};

function Symbols() {
  return (
    <defs>
      <pattern id="fm-tile" width="6" height="6" patternUnits="userSpaceOnUse">
        <path d="M0 6V0H6" fill="none" stroke="#dde6f0" strokeWidth=".15" />
      </pattern>
      <pattern id="fm-zebra" width="1.4" height="4" patternUnits="userSpaceOnUse">
        <rect width=".8" height="4" fill="#fafcff" />
      </pattern>
      <g id="fm-car">
        <rect
          x="-1.7"
          y="-3.5"
          width="3.4"
          height="7"
          rx="1"
          fill="currentColor"
          stroke="#687c90"
          strokeWidth=".25"
        />
        <rect x="-1.4" y="-2.2" width="2.8" height="4.5" rx=".8" fill="#607992" />
        <rect x="-1.2" y="-1.1" width="2.4" height="2.6" rx=".5" fill="currentColor" />
      </g>
      <g id="fm-green">
        <circle r="1.6" cy=".5" fill="#c0d8d6" />
        <circle r="1.6" fill="#8dcfb7" />
        <circle r=".85" cx="-.37" cy="-.43" fill="#b7e2c2" />
      </g>
      <g id="fm-seats" stroke="#a3b4ce" strokeWidth=".18" fill="#cfdaeb">
        {sequence(4).map((i) => (
          <rect key={i} x={i * 2.05 - 4} y="-1" rx=".4" width="1.7" height="2" />
        ))}
      </g>
      <g id="fm-scan">
        <rect
          x="-7"
          y="-3"
          rx="1.4"
          width="14"
          height="6"
          fill="#e3f3f6"
          stroke="#98c4d4"
          strokeWidth=".35"
        />
        {sides.map((k) => (
          <g key={k} transform={pt(k * 4.5, 0)}>
            <rect x="-1.3" y="-3.9" rx=".6" width="2.6" height="7.8" fill="#9ab7c7" />
            <rect x="-1.8" y="-1.2" rx=".5" width="3.6" height="2.4" fill="#3a8494" />
          </g>
        ))}
        <path d="M-1 1L0 -.5L1 1" fill="none" stroke="#1c8097" strokeWidth=".6" />
      </g>
      <path
        id="fm-airframe"
        d="M0 -12Q1.6 -11.4 1.6 -8V-3L10 2V4L1.4 1.8L1 7L4 9V10L0 9.3L-4 10V9L-1 7L-1.4 1.8L-10 4V2L-1.6 -3V-8Q-1.6 -11.4 0 -12Z"
      />
      <g id="fm-plane" stroke="#89a5bf" strokeWidth=".35">
        <path d="M-11 12V-9M11 12V-9" stroke="#fff" strokeWidth=".45" strokeDasharray="1.7 1.4" />
        <path d="M0 13V-14M-1.6 -14H1.6" stroke="#d9aa5b" strokeWidth=".5" />
        <use href="#fm-airframe" x=".75" y=".9" fill="#9bb1c6" opacity=".68" stroke="none" />
        <rect x="-5.15" y="-1.85" width="1.75" height="3.9" rx=".6" fill="#7d9cba" />
        <rect x="3.4" y="-1.85" width="1.75" height="3.9" rx=".6" fill="#7d9cba" />
        <use href="#fm-airframe" fill="white" />
        <path d="M-1 -9Q0 -9.7 1 -9M0 6V10" stroke="currentColor" fill="none" strokeWidth=".75" />
        <path d="M-1 -7V-3.7M1 -7V-3.7M-1 1V4M1 1V4" strokeDasharray=".2 .56" strokeWidth=".4" />
        <path d="M-9.4 2.3V3.5M9.4 2.3V3.5" stroke="currentColor" strokeWidth=".7" />
      </g>
      <g id="fm-jetway">
        <path d="M0 0V4L4 7V10L1.6 12" stroke="#88a6bf" strokeWidth="2.55" fill="none" />
        <path d="M0 0V4L4 7V10L1.6 12" stroke="#cfe1ec" strokeWidth="1.6" fill="none" />
        <circle cy="4" r="1.5" fill="#b4cbdc" stroke="#8cabc7" strokeWidth=".4" />
      </g>
      <g id="fm-apron-bus">
        <rect x="-2.3" width="4.6" height="6" fill="url(#fm-zebra)" />
        <rect
          x="-5.7"
          y="6.2"
          width="11.4"
          height="3.95"
          rx="1"
          fill="#fff"
          stroke="#8ea9c4"
          strokeWidth=".45"
        />
        <rect x="-4" y="6.7" width="8.4" height="2.95" rx=".5" fill="currentColor" />
        <path d="M-4 8.2H4" stroke="#fff" strokeWidth="1.6" strokeDasharray=".5 1.8" />
        <path d="M-6.5 12H6.5" stroke="#e1b76a" strokeWidth=".6" strokeDasharray="2 1" />
      </g>
      <g id="fm-desks">
        {sequence(12).map((i) => (
          <g key={i} transform={pt(0, i * 3)}>
            <rect
              x="-1.5"
              y="-1.25"
              width="3"
              height="2.5"
              rx=".38"
              fill="white"
              stroke="currentColor"
              strokeWidth=".2"
            />
            <rect x="-1.2" y="-.86" width="1" height="1.72" rx=".2" fill="currentColor" />
          </g>
        ))}
      </g>
    </defs>
  );
}

function Divider({ z, gaps, edge, width }: { z: number; gaps: number[]; edge: number; width: number }) {
  return (
    <g transform={pt(0, z)}>
      {[...gaps, edge + width / 2].map((x, i) => (
        <path
          key={x}
          d={"M" + (i ? gaps[i - 1] + width / 2 : -edge) + " 0H" + (x - width / 2)}
          stroke="#7da2b8"
          strokeWidth="1.1"
        />
      ))}
      {gaps.map((x) => (
        <path
          key={x}
          transform={pt(x, 0)}
          d="M-1.5 1L0 -1L1.5 1"
          fill="none"
          stroke="#177e89"
          strokeWidth=".8"
        />
      ))}
    </g>
  );
}

function DepartureHall({ points }: { points: Location[] }) {
  return (
    <>
      <rect x="-144" y="-54" width="288" height="18" rx="4" fill="#d4ecf1" />
      <rect x="-144" y="-34" width="288" height="38" rx="4" fill="#eaf2f9" />
      <path d="M-143 -32H143" stroke="#6da7b6" strokeWidth="1.1" strokeDasharray="3,1" />
      <Divider z={5} gaps={[...splitXs.map((x) => -x).reverse(), ...splitXs]} edge={140} width={8} />
      <g transform={pt(0, -19)} data-poi="sky-stage">
        <title>天空舞台</title>
        <rect x="-13" y="-5" width="26" height="11" rx="2" fill="#d6e6f7" />
        {sequence(3).map((j) => (
          <g key={j} transform={pt(0, (j - 1) * 3)}>
            {sequence(17).map((i) => (
              <circle
                key={i}
                cx={(i - 8) * 1.47}
                r=".64"
                fill={["#2da698", "#2d6eae", "#ecaa3a"][Math.abs(i - 8) % 3]}
              />
            ))}
          </g>
        ))}
      </g>
      {[false, true].map((intl) => (
        <g key={+intl} transform={pt(intl ? 71 : -61, 0)}>
          <rect
            x={intl ? -59 : -68}
            y="7"
            width={intl ? 118 : 136}
            height="61"
            fill={intl ? "#f1eefb" : "#e7f1ff"}
            rx="3"
          />
          <text
            className="fm-legible"
            y="15"
            fill={intl ? "#7356aa" : "#28659e"}
            fontSize="4.2"
            letterSpacing=".7"
          >
            {intl ? "国际值机   INTERNATIONAL" : "国内值机   DOMESTIC"}
          </text>
        </g>
      ))}
      {islands.map((name, i) => {
        const side = islandX(name);
        const color = i < 7 ? "#336ca9" : "#8068b5";
        const desks = points.filter((p) => p.group === name && (p.kind === "bag" || p.kind === "checkin"));
        return (
          <g key={name} color={color} transform={pt(side, 0)}>
            <rect x="-4" y="20" rx="1.6" width="8" height="39" fill="#cad5e4" />
            <rect
              x="-4"
              y="19"
              rx="1.6"
              width="8"
              height="39"
              fill="#f9fcff"
              stroke="currentColor"
              strokeWidth=".45"
            />
            <rect x="-.8" y="20" width="1.6" height="37" rx=".7" fill="#a8b8ca" />
            <use href="#fm-desks" x="-2.4" y="22.5" />
            <use href="#fm-desks" x="-2.4" y="22.5" transform="scale(-1 1)" />
            {desks.map((p) => {
              const k = Math.sign(p.x - side);
              return (
                <g key={p.id} data-poi={p.id} transform={pt(k * 4.3, p.z)}>
                  <title>{p.name}</title>
                  <rect
                    x="-3.6"
                    y="-1.45"
                    width="7.2"
                    height="2.9"
                    rx=".3"
                    fill="transparent"
                    className="fm-target"
                  />
                  <text
                    x={k * 1.7}
                    y=".6"
                    fill={p.kind === "bag" ? "#137858" : "#234468"}
                    fontSize="1.6"
                    className="fm-fine"
                  >
                    {p.id.slice(-2)}
                  </text>
                </g>
              );
            })}
            <g data-poi={desks[0]?.id}>
              <rect x="-4.8" y="58" width="9.6" height="8.5" rx="1.9" fill="currentColor" />
              <text y="64.4" fill="white" fontSize="6.2" className="fm-sign">
                {name}
              </text>
            </g>
          </g>
        );
      })}
      <path d="M-140 72H140 M-140 95H140" stroke="#d6e3ee" strokeDasharray="4 2" strokeWidth=".8" />
      <path d="M-140 111H140" stroke="#80a3c2" strokeWidth="1.3" />
      {doorXs.map((x, i) => (
        <g key={i} transform={pt(x, 111)} data-poi={points.find((p) => p.kind === "door" && p.x === x)?.id}>
          <rect x="-6" y="-3.2" width="12" height="6.4" rx="1.3" fill="#203e61" />
          <text y="1.65" fill="#ffdd89" fontSize="4.7" className="fm-sign">
            {i + 41}
          </text>
        </g>
      ))}
      {[-107, -74, -39].map((x) => (
        <g key={x} transform={pt(x, -26)}>
          <use href="#fm-seats" />
          <use href="#fm-seats" y="3" />
        </g>
      ))}
      {sequence(14).map((i) => (
        <g key={i} transform={pt(19 * i - 123.5, 61.5)}>
          <use href="#fm-green" />
          <use href="#fm-green" y="-40" />
        </g>
      ))}
    </>
  );
}

function DropOff({ taxi }: { taxi: boolean }) {
  return (
    <g transform={pt(0, taxi ? 130 : 120)}>
      <rect x="-153" y="0" width="306" height="15" fill="#b1c3d4" />
      <path d="M-150 7.5H150" stroke="#fff" strokeWidth=".5" strokeDasharray="6 3" />
      <path d="M-150 .6H150 M-150 14H150" stroke="#efce82" strokeWidth=".8" />
      {(taxi ? doorXs : [-98, -38, 0, 45, 93]).map((x) => (
        <rect key={x} x={x - 4} y="1" width="8" height="12" fill="url(#fm-zebra)" />
      ))}
      {taxi
        ? [-110, -76, -50, -11, 18, 48, 58, 87, 125].map((x, i) => (
            <use
              key={x}
              href="#fm-car"
              transform={pt(x, i % 3 === 0 ? 9.5 : 3.6) + " rotate(90)"}
              color={["#ffe0a3", "white", "#567b99"][i % 3]}
            />
          ))
        : [-66, -20, 22, 69].map((x) => (
            <g key={x} transform={pt(x, 5)}>
              <rect
                x="-10"
                y="-3"
                width="20"
                height="6"
                rx="1.2"
                stroke="#489896"
                strokeWidth=".4"
                fill="white"
              />
              <rect x="-8" y="-2" width="1.5" height="4" rx=".35" fill="#458083" />
              <rect x="-4" y="-1.7" width="7" height="3.4" rx=".45" fill="#a9d6d9" />
            </g>
          ))}
    </g>
  );
}

function CarPark() {
  return (
    <>
      <rect x="-130" y="-41" width="260" height="95" rx="4" fill="#d9e4ef" />
      {[-8, 22].map((z) => (
        <g key={z} transform={pt(0, z)}>
          <path d="M-128 0H128" stroke="#adbed1" strokeWidth="10.8" />
          <path d="M-126 0H126" stroke="white" strokeWidth=".65" strokeDasharray="5 3" />
        </g>
      ))}
      {sides.map((k) => (
        <g key={k}>
          {[-25, 8, 36].map((z) => (
            <g key={z}>
              {[...sequence(15), 18, 19, 20, 21].map((i) => {
                const x = k * (i < 18 ? 7.5 + i * 5.7 : 103 + (i - 18) * 6.7);
                const reserved = i === 14 || i === 18;
                const paint = Math.abs(i * 13 + z + k) % 5;
                return (
                  <g key={i} transform={pt(x, z)}>
                    <rect
                      x="-2.85"
                      y="-5.5"
                      width="5.7"
                      height="11"
                      stroke="white"
                      strokeWidth=".3"
                      fill={reserved ? "#5887bd" : "#bccbdd"}
                    />
                    {reserved
                      ? !(i === 18 && z === 36) && <Accessibility x="-2" y="-2" size="4" color="white" />
                      : (i * 41 + z + k) % 4 !== 0 && (
                          <use
                            href="#fm-car"
                            color={["white", "#7097ac", "#edc47c", "#83bdb4", "#436288"][paint]}
                          />
                        )}
                  </g>
                );
              })}
            </g>
          ))}
        </g>
      ))}
      {sides.map((k) => (
        <g key={k} transform={pt(k * 96, 0)}>
          <rect x="-3.3" y="-36" width="6.6" height="98" rx="2" fill="#fff4d3" />
          <path d="M0 -34V58" stroke="#dbb670" strokeWidth=".5" strokeDasharray="2 1.5" />
          {[-8, 22].map((z) => (
            <rect key={z} x="-3" y={z - 5} width="6" height="10" fill="url(#fm-zebra)" />
          ))}
          <text x={-45 * k} y="58" fill="#597898" fontSize="4" letterSpacing=".7">
            {k < 0 ? "西区   WEST" : "东区   EAST"}
          </text>
        </g>
      ))}
    </>
  );
}

function PublicHall({ floor }: { floor: Floor }) {
  const metro = floor === "B1";
  return (
    <>
      <path d="M-113 63H113" stroke="#e4eff4" strokeWidth="7" />
      <path d="M-113 65H113 M-54 65V82 M54 65V82" stroke="#e4c17d" strokeWidth=".55" />
      {floor !== "B2" && (
        <>
          <path d="M-112 19H112" stroke="#e4eff4" strokeWidth="6" />
          <path d={metro ? "M0 -10V59" : "M0 67V114"} stroke="#dcebf4" strokeWidth="9" />
          {metro ? (
            <>
              <path d="M-4 -10V59 M4 -10V59" stroke="#e9cc8e" strokeWidth=".5" />
              {[85, 90, 95, 100, 105].map((x) => (
                <rect key={x} x={x - 1} y="-8" width="2" height="4" rx=".6" fill="#87a6bc" />
              ))}
            </>
          ) : (
            <>
              <rect x="-134" y="-32" width="268" height="31" rx="4" fill="#e8f2f7" />
              <path d="M-144 -33H144M0 -74V-33" stroke="#94b4cb" strokeWidth="1" />
              <g transform="scale(1 -1)">
                <Divider z={0} gaps={[-96, -36, 36, 96]} edge={134} width={12} />
              </g>
              <text y="-6" fill="#406587" fontSize="4" letterSpacing=".6">
                行李提取 BAGGAGE CLAIM
              </text>
            </>
          )}
          {sides.map((k) => (
            <g key={k}>
              {(
                [
                  [7, [31, 58, 88, 110]],
                  [49, [32, 62, 92]],
                  [84, [86, 107]],
                ] as const
              ).map(([z, row]) => (
                <g key={z}>
                  {row.map((x) =>
                    metro && k > 0 && z === 7 && x >= 88 ? null : (
                      <g key={x} transform={pt(k * x, z)}>
                        <use href="#fm-seats" />
                        <use href="#fm-seats" y="2.8" />
                        <use href="#fm-green" x={z === 84 ? -7 : 6} y="1" />
                      </g>
                    ),
                  )}
                </g>
              ))}
            </g>
          ))}
        </>
      )}
    </>
  );
}

function RailPlatform() {
  return (
    <>
      <path d="M-130 -38H130" stroke="#bacbdc" strokeWidth="14" />
      <path d="M-130 -41H130M-130 -35H130" stroke="#75899c" strokeWidth="1" />
      {sequence(6).map((i) => (
        <g key={i} transform={pt((i - 2.5) * 30, -38)}>
          <rect
            x="-14.7"
            y="-4.5"
            width="29.4"
            height="9"
            rx="2"
            fill="#f2f8fd"
            stroke="#799bb3"
            strokeWidth=".55"
          />
          <rect x="-14.2" y="2.2" width="28.4" height="1.25" rx=".6" fill="#ea9e46" />
          {sequence(6).map((j) => (
            <rect
              key={j}
              x={j * 4.3 - 12.3}
              y="-2.55"
              width="3.1"
              height="3.8"
              rx=".6"
              fill={j % 3 === 1 ? "#a2bdd3" : "#536e8b"}
            />
          ))}
        </g>
      ))}
      <path d="M-98 -30H98" stroke="#eabe68" strokeWidth="1.4" />
      {sequence(12).map((i) => (
        <rect key={i} x={-23 + i * 4} y="-23" width="1.8" height="5" rx=".6" fill="#7697ac" />
      ))}
    </>
  );
}

type Geometry = ReturnType<typeof geometry>;
const bankColor = (g: Stand) => (g.ref.startsWith("A") ? "#7556ac" : "#2766a1");
const facing = (g: Stand) => pt(...g.pos) + " rotate(" + (-g.angle * 180) / Math.PI + ")";

// Draw the apron first. A short turn in the jet bridge leads to the aircraft
// door. Closely spaced doors share apron space, not their check-in marker.
function Apron({ gates }: Pick<Geometry, "gates">) {
  const parked: P[] = [];
  return (
    <g clipPath="url(#fm-apron)" pointerEvents="none">
      {gates.map((g) => {
        const offset = g.bus ? 8 : 20;
        const x = g.pos[0] + Math.sin(g.angle) * offset;
        const z = g.pos[1] + Math.cos(g.angle) * offset;
        const clear =
          !inFloor([x, z], g.floor) && !parked.some(([u, v]) => Math.hypot(x - u, z - v) < (g.bus ? 12 : 25));
        if (clear) parked.push([x, z]);
        return (
          <g key={g.ref} transform={facing(g)} color={bankColor(g)}>
            {g.bus ? (
              clear && <use href="#fm-apron-bus" />
            ) : clear ? (
              <>
                <use href="#fm-plane" y="20" />
                <use href="#fm-jetway" />
              </>
            ) : (
              <path d="M0 0V4" stroke="#9ebbd3" strokeWidth="2.4" />
            )}
          </g>
        );
      })}
    </g>
  );
}

function Gates({ gates, aisles }: Pick<Geometry, "gates" | "aisles">) {
  // Where several doors terminate the same aisle, leave the shared end clear.
  function roomForSeats(g: Stand) {
    return !gates.some((h) => h !== g && Math.hypot(h.foot[0] - g.foot[0], h.foot[1] - g.foot[1]) < 8);
  }
  return (
    <g className="fm-piers">
      <path d={aisles} fill="none" stroke="#dceaf4" strokeWidth="11" />
      <path d={aisles} fill="none" stroke="white" strokeWidth="7.8" />
      <path d={aisles} fill="none" stroke="#ddb56b" strokeWidth=".6" strokeDasharray="3 2" />
      {gates.map((g) => (
        <g key={g.ref} data-stand={g.ref} data-poi={"gate" + g.ref} color={bankColor(g)}>
          <title>
            {g.ref} · {g.bus ? "摆渡登机" : "登机口"}
          </title>
          <path d={"M" + g.foot + "L" + g.pos} fill="none" stroke="white" strokeWidth="3.2" />
          <g transform={facing(g)}>
            <rect x="-2.5" y="-1.25" width="5" height="2" rx=".45" fill="currentColor" />
            {roomForSeats(g) && sides.map((side) => (
              <g
                key={side}
                transform={
                  pt(side * 3.4, -0.58 * Math.hypot(g.pos[0] - g.foot[0], g.pos[1] - g.foot[1])) +
                  " rotate(90) scale(.48)"
                }
              >
                <use href="#fm-seats" />
              </g>
            ))}
            <rect x="-3.4" y="-5" width="6.8" height="6.2" className="fm-target" fill="transparent" />
          </g>
          <circle
            cx={g.check[0]}
            cy={g.check[1]}
            r="1.45"
            fill="currentColor"
            stroke="white"
            strokeWidth=".45"
          />
        </g>
      ))}
    </g>
  );
}

const colors: Partial<Record<Kind, string>> = {
  lift: "#007c76",
  escalator: "#34768a",
  stairs: "#596d86",
  wheelchair: "#097a71",
  access: "#007f75",
  wc: "#35639d",
  trolley: "#36719b",
  family: "#ab517c",
  cafe: "#a35a22",
  food: "#a35a22",
  shop: "#a35a22",
  parking: "#2d588d",
  taxi: "#946111",
  bus: "#286f9b",
  train: "#a35a22",
  pharmacy: "#a04452",
};

function Fixture({ poi: p }: { poi: Location }) {
  const { kind } = p;
  const Icon = p.id.startsWith("parking-access") ? Accessibility : icons[kind];
  if (kind === "carousel") {
    return (
      <g transform="scale(.56) translate(0 -16)">
        <rect
          x="-7.8"
          y="-12.8"
          width="15.6"
          height="25.6"
          rx="7.8"
          stroke="#68869e"
          strokeWidth="3.4"
          fill="#e5edf3"
        />
        <rect
          x="-7.8"
          y="-12.8"
          width="15.6"
          height="25.6"
          rx="7.8"
          stroke="white"
          strokeWidth=".35"
          strokeDasharray="1"
          fill="none"
        />
        {sides.map((k) => (
          <g key={k} transform={pt(k * 7.8, k * 3)}>
            <rect x="-1.1" y="-1.8" width="2.2" height="3.6" rx=".5" fill={k === 1 ? "#ffcc79" : "#e49278"} />
          </g>
        ))}
        <text y="2.4" fill="#3a5474" fontSize="7">
          {p.name.match(/\d+/)?.[0]}
        </text>
      </g>
    );
  }
  if (kind === "security" || kind === "screen") return <use href="#fm-scan" />;
  if (kind === "customs" || kind === "border")
    return (
      <>
        {sides.map((dir) => (
          <rect
            key={dir}
            x={dir * 3 - 1.6}
            y="-1.8"
            width="3.2"
            height="3.6"
            rx=".6"
            fill={kind === "border" ? "#9683bc" : "#95a8bb"}
          />
        ))}
      </>
    );
  if (kind === "walkway")
    return (
      <>
        <rect x="-1.45" y="-14" width="2.9" height="28" rx="1" fill="#b7cddf" />
        <path d="M0 -12V12" stroke="white" strokeDasharray="1 2" strokeWidth="1.5" />
      </>
    );
  if (!Icon) return null;
  const transfer = transferKinds.includes(kind);
  const dir = p.z < 0 ? -1 : 1;
  return (
    <g transform={pt(0, transfer ? dir * 5 : 0)}>
      {transfer && (
        <rect
          x="-4.2"
          y="-4.3"
          width="8.4"
          height="8.6"
          rx=".9"
          fill="#d3e4ed"
          stroke="#99b6c4"
          strokeWidth=".35"
        />
      )}
      <rect
        x="-3.15"
        y="-3.15"
        width="6.3"
        height="6.3"
        rx="1.4"
        fill={colors[kind] ?? "#496a8e"}
        stroke="white"
        strokeWidth=".45"
      />
      <Icon x="-2.1" y="-2.1" size="4.2" color="white" strokeWidth={2.25} />
    </g>
  );
}

function ShopsAndFacilities({
  model,
  floor,
  points,
}: {
  model: Props["model"];
  floor: Floor;
  points: Location[];
}) {
  const areas = new Map(model.areas.filter((a) => a.f === floor).map((a) => [a.id, a]));
  return (
    <>
      {points.map((p) => {
        const a = areas.get(p.id);
        if (
          !a &&
          ![
            ...transferKinds,
            "security",
            "screen",
            "customs",
            "border",
            "carousel",
            "taxi",
            "bus",
            "train",
            "parking",
            "walkway",
          ].includes(p.kind)
        )
          return null;
        const retail = ["shop", "cafe", "food", "duty"].includes(p.kind);
        return (
          <g data-poi={p.id} key={p.id} transform={pt(a?.x ?? p.x, a?.z ?? p.z)}>
            <title>{p.name}</title>
            {a && (
              <rect
                x={-a.w / 2}
                y={-a.d / 2}
                rx="1"
                width={a.w}
                height={a.d}
                fill={retail ? "#fae2bc" : "#dce8f6"}
                stroke={retail ? "#edc78b" : "#acc1d9"}
                strokeWidth=".4"
              />
            )}
            <g transform={a ? "scale(" + Math.min(1, a.w / 7, a.d / 7) + ")" : undefined}>
              <Fixture poi={p} />
            </g>
          </g>
        );
      })}
    </>
  );
}

const FloorArt = memo(function FloorArt({
  model,
  floor,
  shape,
}: Pick<Props, "floor" | "model"> & { shape: Geometry }) {
  const { outline, gates, aisles, rim } = shape;
  const points = model.points.filter((p) => p.f === floor);
  return (
    <g className="fm-art">
      <Symbols />
      <clipPath id="fm-boundary">
        <path d={outline} clipRule="evenodd" />
      </clipPath>
      <clipPath id="fm-apron">
        <path d={"M-500 -500H500V500H-500Z" + rim} clipRule="evenodd" />
      </clipPath>
      {gates.length > 0 && <Apron gates={gates} />}
      <path
        d={outline}
        fillRule="evenodd"
        fill="#b4c7d9"
        transform="translate(0 1.8)"
        stroke="#b4c7d9"
        strokeWidth="1.2"
      />
      <path d={outline} fillRule="evenodd" fill="#fcfdff" stroke="#86a6c4" strokeWidth="1.4" />
      <g clipPath="url(#fm-boundary)">
        <path d={outline} fillRule="evenodd" fill="url(#fm-tile)" />
        <path d={outline} fill="none" stroke="#c8d9e8" strokeWidth="2.4" strokeDasharray="2 .5" />
        {floor === "3F" && <DepartureHall points={points} />}
        {floor === "B2" && <CarPark />}
        {(floor === "B1" || floor === "B2" || floor === "1F") && <PublicHall floor={floor} />}
        {floor === "B1" && <RailPlatform />}
        {(floor === "3F" || floor === "1F") && <DropOff taxi={floor === "3F"} />}
        {gates.length > 0 && <Gates gates={gates} aisles={aisles} />}
        <ShopsAndFacilities model={model} floor={floor} points={points} />
      </g>
    </g>
  );
});

// Bounds and label spacing are screen pixels, independent of world zoom.
function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

// Cluster in screen units. Never invent missing numbers between non-contiguous
// gate codes. The full list remains in the tooltip and each group zooms in.
function gateNumbers(gate: Stand) {
  return gate.ref.split(",").map((s) => Number(s.replace(/^[AB]/, "")));
}

function groupGates(stands: Stand[], scale: number, pins: Pin[]) {
  const clusters: Stand[][] = [];
  for (const gate of stands) {
    if (pins.some(({ point }) => Math.hypot(point[0] - gate.check[0], point[2] - gate.check[1]) < 0.25))
      continue;
    const [x, z] = gate.check;
    const numbers = gateNumbers(gate);
    const group =
      scale < 6 &&
      clusters.find(
        (list) =>
          list[0].ref[0] === gate.ref[0] &&
          list[0].bus === gate.bus &&
          list.some((g) => gateNumbers(g).some((a) => numbers.some((b) => Math.abs(a - b) === 1))) &&
          list.every(({ check: [a, b] }) => Math.abs(x - a) * scale < 110 && Math.abs(z - b) * scale < 82) &&
          list.some(({ check: [a, b] }) => Math.abs(x - a) * scale < 53 && Math.abs(z - b) * scale < 30),
      );
    if (group) group.push(gate);
    else clusters.push([gate]);
  }
  return clusters
    .map((gates): GateGroup => {
      const xs = gates.map((g) => g.check[0]);
      const zs = gates.map((g) => g.check[1]);
      const x0 = Math.min(...xs),
        x1 = Math.max(...xs);
      const z0 = Math.min(...zs),
        z1 = Math.max(...zs);
      gates.sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }));
      const codes = gates.flatMap(gateNumbers);
      const label = gates[0].ref[0] + codes[0] + (codes.length > 1 ? "–" + codes.at(-1) : "");
      return { gates, x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, h: z1 - z0, label };
    })
    .sort((a, b) => b.gates.length - a.gates.length);
}

function placeGate(group: GateGroup, x: number, y: number, width: number, height: number, occupied: Box[]) {
  const first = group.gates[0];
  const w = Math.max(42, 14 + group.label.length * 7.4);
  const h = 22;
  const dx = Math.sign(Math.sin(first.angle)) || 1;
  const dz = Math.sign(Math.cos(first.angle)) || 1;
  const across = [dx * (w / 2 + 8), 0];
  const along = [0, dz * (h / 2 + 8)];
  // Prefer the side facing the aircraft so a label does not cover the aisle.
  const order = Math.abs(Math.sin(first.angle)) > 0.7 ? [across, along] : [along, across];
  for (const [u, v] of [...order, ...order.map(([a, b]) => [-a, -b])]) {
    const box = { x: clamp(x + u - w / 2, 6, width - w - 6), y: y + v - h / 2, w, h };
    if (box.y < top || box.y + h > height - bottom) continue;
    if (occupied.some((r) => overlaps({ ...box, x: box.x - 3, y: box.y - 3, w: w + 6, h: h + 6 }, r)))
      continue;
    occupied.push(box);
    return box;
  }
}

// Keep the number legible at floor scale. Move the badge off a route or a
// selected waypoint, linking it to the actual station with a short leader.
function stationMarker(
  p: Location & { kind: Device },
  raw: number | undefined,
  x: number,
  y: number,
  scale: number,
  occupied: Box[],
  width: number,
  height: number,
) {
  if (x < 0 || x > width || y < 0 || y > height) return null;
  const count = raw != null && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  const unit = p.kind === "wheelchair" ? "台" : "辆";
  const title = p.name + (count == null ? "，可用数量未知" : "，可用 " + count + " " + unit);
  const Icon = icons[p.kind]!;
  const compact = scale < 1.7;
  const tiny = scale < 1.35 && p.f === "3F";
  const size = tiny ? 10 : compact ? 12 : 15;
  const h = size + 6;
  const w =
    count == null ? h : size + (tiny ? 5 : compact ? 7 : 10) + String(count).length * (compact ? 6 : 8);
  const dx = w / 2 + 13,
    dy = h / 2 + 13;
  // On small screens move the curbside row below the door numbers.
  const curb = compact && p.kind === "trolley" && p.f === "3F" && p.z > 111;
  const candidates = [
    [0, curb ? (y + 36 < height - 74 ? 26 : 15) : 0],
    [dx, 0],
    [-dx, 0],
    [0, -dy],
    [0, dy],
  ];
  const boxes = candidates.map(([a, b]) => ({ x: x + a - w / 2, y: y + b - h / 2, w, h }));
  const box =
    boxes.find(
      (b) =>
        b.x >= 0 &&
        b.y >= 0 &&
        b.x + w <= width &&
        b.y + h <= height &&
        !occupied.some((r) => overlaps(b, r)),
    ) ?? boxes[0];
  occupied.push(box);
  return (
    <g
      className="fm-station"
      data-count={count}
      data-poi={p.id}
      key={p.id}
      tabIndex={0}
      role="button"
      aria-label={title}
      transform={pt(box.x, box.y)}
    >
      <title>{title}</title>
      {(curb || box !== boxes[0]) && (
        <path
          d={"M" + (x - box.x) + " " + (y - box.y) + "L" + w / 2 + " " + h / 2}
          stroke="#6784a0"
          strokeWidth="1.5"
        />
      )}
      <rect width={w} height={h} rx="5" fill={colors[p.kind]} stroke="white" strokeWidth="1.4" />
      <Icon x={3} y={3} size={size} strokeWidth={2.4} />
      {count != null && (
        <text x={size + (compact ? 3 : 4)} y={h / 2} dy=".35em" fontSize={size - 1}>
          {count}
        </text>
      )}
    </g>
  );
}

function companion(
  x: number,
  y: number,
  kind: Device,
  obstacles: Box[],
  labels: Box[],
  symbols: Box[],
  width: number,
  height: number,
) {
  if (x < 0 || x > width || y < 0 || y > height) return null;
  const Icon = icons[kind]!;
  const offsets = [
    [20, -18],
    [-20, -18],
    [20, 18],
    [-20, 18],
    [24, 0],
    [-24, 0],
    [0, -24],
    [0, 24],
  ];
  const candidates = offsets
    .map(([dx, dy]) => ({ x: x + dx - 12, y: y + dy - 12, w: 24, h: 24 }))
    .filter((b) => b.x >= 0 && b.y >= 0 && b.x + 24 <= width && b.y + 24 <= height);
  const clear = candidates.filter((b) => !obstacles.some((r) => overlaps(b, r)));
  const free = clear.filter((b) => !labels.some((r) => overlaps(b, r)));
  const box = free.find((b) => !symbols.some((r) => overlaps(b, r))) ?? free[0] ?? clear[0] ?? candidates[0];
  if (!box) return null;
  return (
    <span
      className="fm-carrying"
      data-kind={kind}
      role="img"
      aria-label={kind === "wheelchair" ? "随行轮椅" : "随行行李车"}
      style={{ left: box.x, top: box.y }}
    >
      <Icon size={15} strokeWidth={2.5} />
    </span>
  );
}

function place(
  pin: MapPin,
  gap: number,
  x: number,
  y: number,
  width: number,
  height: number,
  occupied: Box[],
) {
  const primary = (pin.priority ?? 0) > 0;
  const w = Math.min(
    width * 0.53,
    184,
    Array.from(pin.name).reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 8 : 13), 18),
  );
  const h = primary ? 27 : 23;
  const cx = clamp(x - w / 2, 6, width - w - 6);
  const candidates = [
    [cx, pin.below ? y + gap : y - h - gap],
    [cx, pin.below ? y - h - gap : y + gap],
    [x + gap + 2, y - h / 2],
    [x - w - gap - 2, y - h / 2],
  ];
  if (primary && (pin.priority ?? 0) >= 5) {
    for (const dx of [gap, -w - gap]) {
      candidates.push([x + dx, y - h - gap], [x + dx, y + gap]);
    }
  }
  // A shifted label could appear to be attached to the neighbouring lane.
  if (pin.kind === "security") candidates.length = 1;
  for (const [a, b] of candidates) {
    if (a < 5 || a + w > width - 5 || b < top || b + h > height - bottom) continue;
    if (occupied.some((r) => a < r.x + r.w + 4 && a + w + 4 > r.x && b < r.y + r.h + 3 && b + h + 3 > r.y))
      continue;
    const rect = { x: a, y: b, w, h };
    occupied.push(rect);
    return rect;
  }
}

export function FloorMap({ floor, model, overlay, onPick, focusPoint, walking, frameLeg }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const shape = useMemo(() => geometry(floor), [floor]);
  const [[width, height], resize] = useState<P>([0, 0]);
  const [camera, setCamera] = useState(shape.fit);
  const current = useRef(camera);
  const frame = useRef(0);
  const pointers = useRef(new Map<number, P>());
  const tap = useRef<{ id: string; x: number; y: number }>();
  // On narrow departure maps leave the credit line clear of the curbside station row.
  const inset = floor === "3F" && width <= 630 && height > 320 ? 62 : bottom;
  const centerX = width / 2,
    centerY = (height + top - inset) / 2;
  const fitScale = Math.max(
    0.01,
    Math.min(
      (width - 36) / (shape.right - shape.left),
      (height - top - inset - 28) / (shape.far - shape.near),
    ),
  );
  const scale = camera.zoom * fitScale;
  const groups = useMemo(() => groupGates(shape.gates, scale, overlay.pins), [shape, scale, overlay.pins]);
  const offsetX = centerX - camera.x * scale,
    offsetY = centerY - camera.z * scale;
  const [fx, , fz] = focusPoint ?? [];

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: r }]) => resize([r.width, r.height]));
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);

  const move = useCallback(
    (target: Camera, smooth = false) => {
      cancelAnimationFrame(frame.current);
      const start = current.current;
      const end = {
        x: clamp(target.x, shape.left, shape.right),
        z: clamp(target.z, shape.near, shape.far),
        zoom: target.zoom,
      };
      function apply(next: Camera) {
        current.current = next;
        setCamera(next);
      }
      if (!smooth || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return apply(end);
      const begin = performance.now();
      function update(now: number) {
        const t = 1 - (1 - clamp((now - begin) / 230, 0, 1)) ** 3;
        apply({
          x: start.x + (end.x - start.x) * t,
          z: start.z + (end.z - start.z) * t,
          zoom: start.zoom + (end.zoom - start.zoom) * t,
        });
        if (t < 1) frame.current = requestAnimationFrame(update);
      }
      frame.current = requestAnimationFrame(update);
    },
    [shape],
  );

  useLayoutEffect(() => {
    pointers.current.clear();
    tap.current = undefined;
    move(shape.fit);
    return () => cancelAnimationFrame(frame.current);
  }, [shape, move]);
  // A whole terminal shrinks to a few pixels on a short story panel. Keep
  // the current leg visible there. The full-floor control still fits the plate.
  const leg = frameLeg && height < 425 && fx == null ? overlay.highlighted : undefined;
  const legCamera = useMemo(() => {
    if (!leg?.length || !width || !height) return;
    const xs = leg.map((p) => p[0]), zs = leg.map((p) => p[2]);
    const x = Math.min(...xs), z = Math.min(...zs);
    const dx = Math.max(...xs) - x, dz = Math.max(...zs) - z;
    const detail = Math.min(5, (width - 88) / Math.max(1, dx), Math.max(40, height - 132) / Math.max(1, dz));
    return { x: x + dx / 2, z: z + dz / 2, zoom: clamp(detail / fitScale, 1, maxZoom) };
  }, [leg, width, height, fitScale]);
  useLayoutEffect(() => {
    if (!frameLeg) return;
    move(legCamera ?? shape.fit);
  }, [frameLeg, legCamera, shape, move]);
  useLayoutEffect(() => {
    // Restore the route on play so that a previous POI zoom cannot hide the traveler.
    if (walking) move(legCamera ?? shape.fit, true);
  }, [walking, shape, move, legCamera]);
  useLayoutEffect(() => {
    if (fx != null && fz != null && width) {
      const desk = floor === "3F" && Math.abs(fx) <= 124 && fz >= 20 && fz <= 58;
      const gate = shape.gates.some((g) => Math.hypot(fx - g.check[0], fz - g.check[1]) < 2);
      const detail = Math.min(maxZoom, (desk ? 7 : gate ? 6 : 3) / fitScale);
      move({ x: fx, z: fz, zoom: Math.max(2.7, detail, current.current.zoom) }, true);
    }
  }, [fx, fz, move, fitScale, width, floor, shape]);

  // Keep the world point under the pointer fixed while zooming or pinching.
  const adjust = useCallback(
    (factor: number, dx = 0, dy = 0, anchorX = 0, anchorY = 0, smooth = false) => {
      const start = current.current;
      const zoom = clamp(start.zoom * factor, 0.8, maxZoom);
      const oldScale = start.zoom * fitScale,
        newScale = zoom * fitScale;
      move(
        {
          x: start.x + anchorX / oldScale - (anchorX + dx) / newScale,
          z: start.z + anchorY / oldScale - (anchorY + dy) / newScale,
          zoom,
        },
        smooth,
      );
    },
    [fitScale, move],
  );

  useLayoutEffect(() => {
    const el = host.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      adjust(
        Math.exp(-clamp(delta, -160, 160) * 0.002),
        0,
        0,
        e.clientX - rect.left - centerX,
        e.clientY - rect.top - centerY,
      );
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [adjust, centerX, centerY]);

  function drag(e: PointerEvent<SVGSVGElement>) {
    const pts = pointers.current,
      old = pts.get(e.pointerId);
    if (!old) return;
    if (tap.current && Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) > 5)
      tap.current = undefined;
    const next: P = [e.clientX, e.clientY];
    pts.set(e.pointerId, next);
    const dx = next[0] - old[0],
      dy = next[1] - old[1];
    if (pts.size === 1) return adjust(1, dx, dy);
    const other = [...pts.values()].find((p) => p !== next)!;
    const dist = (p: P) => Math.hypot(other[0] - p[0], other[1] - p[1]);
    const rect = e.currentTarget.getBoundingClientRect();
    if (dist(old) > 2)
      adjust(
        dist(next) / dist(old),
        dx / 2,
        dy / 2,
        (old[0] + other[0]) / 2 - rect.left - centerX,
        (old[1] + other[1]) / 2 - rect.top - centerY,
      );
  }

  const pins = useMemo(() => {
    const items: MapPin[] = overlay.pins.filter(
      (pin) =>
        // The waiting seats and scanner share a dock. At overview scale use one
        // label unless the passenger is currently waiting at the seats.
        (pin.priority ?? 0) > 1 || !/^[AB][\d,AB]+ 候机区$/.test(pin.name),
    );
    const areas = new Map(model.areas.filter((a) => a.f === floor).map((a) => [a.id, a]));
    // Allow the caller to replace a catalog label with an itinerary action.
    for (const p of model.points) {
      if (
        p.f !== floor ||
        isStation(p) ||
        p.kind === "gate" ||
        p.kind === "wait" ||
        p.kind === "board" ||
        p.kind === "duty" || // Only the current catalog locates duty-free shopping.
        (p.group && (p.kind === "checkin" || p.kind === "bag")) ||
        (!p.label && !["door", "train", "bus"].includes(p.kind))
      )
        continue;
      if (
        overlay.pins.some(
          (pin) =>
            pin.id === p.id ||
            pin.id === "poi:" + p.id ||
            Math.hypot(pin.point[0] - p.x, pin.point[2] - p.z) < 0.25,
        )
      )
        continue;
      const area = areas.get(p.id);
      const z = area?.z ?? (transferKinds.includes(p.kind) ? p.z + Math.sign(p.z) * 5 : p.z);
      items.push({
        point: [area?.x ?? p.x, 0, z],
        kind: p.kind,
        below:
          area?.entry === 1 || p.id === "sky-stage" || (floor === "B2" && (p.z >= 80 || p.kind === "screen")),
        name: p.label ?? p.name,
        id: "poi:" + p.id,
        priority: priorities[p.kind] ?? -4,
      });
    }
    return items.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  }, [floor, model.areas, model.points, overlay.pins]);
  const { counts, carrying } = overlay.equipment ?? {};
  const traveler = overlay.traveler;
  const tx = offsetX + (traveler?.[0] ?? 0) * scale;
  const ty = offsetY + (traveler?.[2] ?? 0) * scale;
  const devices = useMemo(
    () => model.points.filter(isStation).filter((p) => p.f === floor),
    [model.points, floor],
  );
  // Reserve space at pickup points in eight-pixel steps to avoid redrawing
  // all fixed markers on every movement frame.
  const near =
    traveler &&
    devices.some((p) => Math.abs(p.x - traveler[0]) * scale < 30 && Math.abs(p.z - traveler[2]) * scale < 21);
  const avoidX = near ? Math.round(tx / 8) * 8 : null;
  const avoidY = near ? Math.round(ty / 8) * 8 : null;
  const { route, stations, blocked, symbols } = useMemo(() => {
    const route = overlay.lines
      .filter((line) => line.length > 1)
      .map((line) => "M" + line.map(([x, , z]) => x + "," + z).join("L"))
      .join("");
    const blocked: Box[] = [
      { x: width - 141, y: height - 57, w: 141, h: 57 },
      { x: 0, y: 0, w: width, h: top },
    ];
    blocked.push(
      width <= 630 ? { x: 6, y: height - 74, w: 160, h: 20 } : { x: 0, y: height - 76, w: 213, h: 76 },
    );
    for (const path of overlay.lines) {
      for (let i = 1; i < path.length; i++) {
        const [x, , z] = path[i - 1],
          [u, , v] = path[i];
        // A diagonal only occupies a thin strip, not its entire bounding box.
        const dx = (u - x) * scale,
          dy = (v - z) * scale;
        const n = Math.max(1, Math.ceil(Math.min(Math.abs(dx), Math.abs(dy)) / 16));
        for (let j = 0; j < n; j++) {
          const bx = offsetX + x * scale + (dx * j + Math.min(0, dx)) / n - 4;
          const by = offsetY + z * scale + (dy * j + Math.min(0, dy)) / n - 4;
          const w = Math.abs(dx) / n + 8,
            h = Math.abs(dy) / n + 8;
          if (bx < width && bx + w > 0 && by < height && by + h > 0) blocked.push({ x: bx, y: by, w, h });
        }
      }
    }
    const symbols = pins.map((pin) => {
      const r = pin.kind ? 3.2 * scale : 7;
      const box = {
        x: offsetX + pin.point[0] * scale - r,
        y: offsetY + pin.point[2] * scale - r,
        w: 2 * r,
        h: 2 * r,
      };
      if (!pin.kind) blocked.push(box);
      return box;
    });
    if (avoidX != null && avoidY != null) blocked.push({ x: avoidX - 12, y: avoidY - 12, w: 24, h: 24 });
    const stations = devices.map((p) =>
      stationMarker(
        p,
        counts?.[p.id],
        offsetX + p.x * scale,
        offsetY + p.z * scale,
        scale,
        blocked,
        width,
        height,
      ),
    );
    return { route, stations, blocked, symbols };
  }, [width, height, offsetX, offsetY, scale, devices, avoidX, avoidY, overlay.lines, pins, counts]);
  const occupied = [...blocked];
  if (traveler) occupied.push({ x: tx - 8, y: ty - 8, w: 16, h: 16 });
  const dots = [];
  const labels = [];
  const leaders: React.ReactNode[] = [];
  let gatesDrawn = false;
  function gateCaptions() {
    gatesDrawn = true;
    for (const group of groups) {
      const x = offsetX + group.x * scale,
        y = offsetY + group.z * scale;
      if (x < 0 || y < top || x > width || y > height - bottom) continue;
      const box = placeGate(group, x, y, width, height, occupied);
      if (!box) continue;
      const first = group.gates[0],
        groupZoom = group.gates.length > 1;
      const key = "gate-" + first.ref;
      const title =
        (groupZoom ? "放大查看登机口 " : "查看登机口 ") + group.gates.map((g) => g.ref).join("、");
      const color = bankColor(first);
      leaders.push(
        <line
          key={key}
          x1={x}
          y1={y}
          x2={box.x + box.w / 2}
          y2={box.y + box.h / 2}
          stroke={color}
          strokeWidth="1.2"
        />,
      );
      labels.push(
        <button
          type="button"
          key={key}
          aria-label={title}
          title={title}
          className="fm-gate"
          data-bank={first.ref[0]}
          data-cluster={groupZoom || undefined}
          style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
          onClick={() => {
            if (!groupZoom) return onPick("poi:gate" + first.ref);
            const detail = Math.min(6.5, (width - 80) / (group.w || 1), (height - 135) / (group.h || 1));
            move(
              {
                x: group.x,
                z: group.z,
                zoom: Math.min(maxZoom, Math.max(camera.zoom * 1.7, detail / fitScale)),
              },
              true,
            );
          }}
        >
          {group.label}
        </button>,
      );
    }
    if (scale > 4) return;
    for (const [name, x, z] of regions[floor] ?? []) {
      if (name.endsWith("值机") && scale >= 2.4) continue;
      const w = name.length * 14 + 6,
        h = 20;
      const box = { x: offsetX + x * scale - w / 2, y: offsetY + z * scale - h / 2, w, h };
      if (
        box.x < 0 ||
        box.y < top ||
        box.x + w > width ||
        box.y + h > height - bottom ||
        occupied.some((b) => overlaps(b, box))
      )
        continue;
      occupied.push(box);
      labels.push(
        <span key={name} className="fm-region" style={{ left: box.x, top: box.y, width: w }}>
          {name}
        </span>,
      );
    }
  }
  let ambient = Math.max(3, Math.floor((width * (height - top - bottom)) / 35000));
  const seen = new Set<string>();
  const overview = scale < 4.5;
  for (const [i, pin] of pins.entries()) {
    const x = offsetX + pin.point[0] * scale,
      y = offsetY + pin.point[2] * scale;
    if (x < 0 || x > width || y < top || y > height - bottom) continue;
    const primary = (pin.priority ?? 0) > 0;
    const background = (pin.priority ?? 0) < 0;
    const key = pin.id ?? pin.name + i;
    if (background && pin.kind) {
      if (!gatesDrawn) gateCaptions();
      if (ambient <= 0) break;
      if (overview && seen.has(pin.name)) continue;
      if (overview && pin.kind === "carousel") continue;
      if (floor === "B2" && overview && ["info", "stairs", "escalator", "kiosk"].includes(pin.kind)) continue;
      // Numbers and facility icons are already drawn in the SVG. Leave
      // the check-in signs readable until zoom reveals individual counters.
      if (floor === "3F" && overview && pin.point[2] >= -54 && pin.point[0] <= 150) {
        const general = pin.kind === "security" || pin.id === "poi:sky-stage" || pin.id === "poi:taxi45";
        if (!general) continue;
        if (scale < 1.8 && pin.id !== "poi:secD2" && pin.id !== "poi:secI2") continue;
      }
    }
    const gap = background ? Math.max(10, 3.4 * scale + 3) : 11;
    let caption = pin.name;
    let box = place(pin, gap, x, y, width, height, occupied);
    if (!box && primary) {
      const short = pin.name.match(/^([AB][\d,AB]+|[C-HJ-NPQ]\d{2})\s/)?.[1];
      if (short) {
        caption = short;
        box = place({ ...pin, name: short }, gap, x, y, width, height, occupied);
      }
    }
    if (!background)
      dots.push(
        <span key={key} className={primary ? "fm-dot fm-active" : "fm-dot"} style={{ left: x, top: y }} />,
      );
    if (!box) continue;
    if (background) {
      ambient--;
      seen.add(pin.name);
    }
    const style = { left: box.x, top: box.y, width: box.w, height: box.h };
    const className =
      (pin.priority ?? 0) >= 5 ? "fm-caption fm-active" : background ? "fm-caption fm-ambient" : "fm-caption";
    labels.push(
      pin.id ? (
        <button
          type="button"
          key={key}
          className={className}
          style={style}
          title={pin.name}
          aria-label={pin.name}
          onClick={() => onPick(pin.id!)}
        >
          {caption}
        </button>
      ) : (
        <span key={key} className={className} style={style}>
          {caption}
        </span>
      ),
    );
  }
  if (!gatesDrawn) gateCaptions();

  return (
    <div className="t2-floor-map" ref={host}>
      <svg
        className={
          scale >= 6.6 ? "fm-detailed" : scale >= 2.4 ? "fm-medium" : scale < 1.5 ? "fm-small" : undefined
        }
        tabIndex={0}
        aria-label={`${floor} 平面图，可拖动或使用方向键平移，按加减号缩放，按 0 复位`}
        onKeyDown={(e) => {
          const id = (e.target as SVGElement).dataset.poi;
          if (id && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onPick("poi:" + id);
            return;
          }
          const keys: Record<string, () => void> = {
            ArrowRight: () => adjust(1, -50),
            ArrowLeft: () => adjust(1, 50),
            ArrowUp: () => adjust(1, 0, 50),
            ArrowDown: () => adjust(1, 0, -50),
            "+": () => adjust(1.4),
            "=": () => adjust(1.4),
            "-": () => adjust(1 / 1.4),
            "0": () => move(shape.fit, true),
            Home: () => move(shape.fit, true),
          };
          if (Object.hasOwn(keys, e.key)) {
            e.preventDefault();
            keys[e.key]();
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || pointers.current.size >= 2) return;
          const node = (e.target as Element).closest<SVGGElement>("[data-poi]");
          tap.current =
            node?.dataset.poi && !pointers.current.size
              ? { id: node.dataset.poi, x: e.clientX, y: e.clientY }
              : undefined;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
        }}
        onPointerMove={drag}
        onPointerUp={() => {
          if (tap.current) onPick("poi:" + tap.current.id);
          tap.current = undefined;
        }}
        onLostPointerCapture={(e) => {
          pointers.current.delete(e.pointerId);
          tap.current = undefined;
        }}
      >
        <g
          transform={`translate(${offsetX} ${offsetY}) scale(${scale})`}
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          <FloorArt model={model} floor={floor} shape={shape} />
        </g>
        <g pointerEvents="none">{leaders}</g>
        {stations}
        <g
          transform={`translate(${offsetX} ${offsetY}) scale(${scale})`}
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {route && (
            <g fill="none" pointerEvents="none">
              <path d={route} stroke="white" strokeWidth={8} vectorEffect="non-scaling-stroke" />
              <path d={route} stroke="#79a7db" strokeWidth={3.5} vectorEffect="non-scaling-stroke" />
              {overlay.highlighted.length > 1 && (
                <path
                  d={"M" + overlay.highlighted.map(([x, , z]) => x + "," + z).join("L")}
                  stroke="#1657e8"
                  strokeWidth={5}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          )}
        </g>
      </svg>
      {dots}
      {labels}
      {traveler && (
        <Traveler
          floor={floor}
          overlay={overlay}
          screen={[tx, ty]}
          takeOver={() => {
            cancelAnimationFrame(frame.current);
            pointers.current.clear();
            tap.current = undefined;
          }}
          ground={(x, y) => [(x - offsetX) / scale, (y - offsetY) / scale]}
        />
      )}
      {traveler && carrying && companion(tx, ty, carrying, blocked, occupied, symbols, width, height)}
      <div className="fm-tools" role="group" aria-label="平面图控制">
        <button
          type="button"
          title="缩小"
          aria-label="缩小"
          onClick={() => adjust(1 / 1.5, 0, 0, 0, 0, true)}
        >
          <Minus />
        </button>
        <button type="button" title="放大" aria-label="放大" onClick={() => adjust(1.5, 0, 0, 0, 0, true)}>
          <Plus />
        </button>
        <button type="button" title="全层视图" aria-label="全层视图" onClick={() => move(shape.fit, true)}>
          <Maximize />
        </button>
      </div>
    </div>
  );
}
