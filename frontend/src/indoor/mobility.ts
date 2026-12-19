import type { Builder } from "./architecture";

const graphite = 0x193249,
  rubber = 0x142334,
  steel = 0x849bad,
  silver = 0xc9d9e5,
  porcelain = 0xf6fbff,
  glass = 0x86d5e3,
  blue = 0x1458ad,
  teal = 0x027d83,
  amber = 0xffc24b,
  stop = 0xb94039;
const sides = [-1, 1];
const halfPi = Math.PI / 2;

// All assets face +Z. The chair and cart have their origin below the seat/deck.
// Vertical connectors start at their public threshold and extend towards −Z.
function caster(b: Builder, x: number, z: number) {
  b.cyl(rubber, x, 0.16, z, 0.16, 0.11, halfPi);
  b.cyl(silver, x, 0.16, z, 0.065, 0.18, halfPi);
  b.box(steel, x, 0.33, z - 0.075, 0.085, 0.35, 0.085, 0, -0.42);
}

export function wheelchair(b: Builder) {
  b.box(blue, 0, 1, -0.09, 1.05, 0.14, 0.98);
  b.box(blue, 0, 1.52, -0.61, 1.06, 1, 0.12, 0, -0.1);
  b.box(0x459cf0, 0, 1.95, -0.65, 1.06, 0.11, 0.14, 0, -0.1);
  b.cyl(steel, 0, 0.7, -0.43, 0.055, 1.45, halfPi);
  for (const side of sides) {
    // Drive wheels and separate push rims share the axle.
    const x = side * 0.7;
    b.ring(rubber, x, 0.7, -0.43, 0.64, 0.06, halfPi);
    b.ring(silver, side * 0.82, 0.7, -0.43, 0.52, 0.028, halfPi);
    b.cyl(graphite, x, 0.7, -0.43, 0.108, 0.17, halfPi);
    for (let i = 0; i < 5; i++)
      b.box(steel, x, 0.7, -0.43, 0.03, 1.25, 0.03, 0, (i * Math.PI) / 5);
    for (const end of sides)
      b.box(steel, side * 0.76, 0.7 + end * 0.52, -0.43, 0.15, 0.045, 0.045);
    const rail = side * 0.54;
    b.box(silver, rail, 1.36, -0.6, 0.07, 1.54, 0.07, 0, -0.1);
    b.box(rubber, rail, 2.1, -0.88, 0.104, 0.1, 0.48);
    b.box(steel, rail, 0.69, -0.02, 0.09, 0.09, 1.12);
    b.box(steel, rail, 0.92, 0.39, 0.072, 1.01, 0.072, 0, -0.18);
    b.box(graphite, rail, 1.43, -0.06, 0.15, 0.1, 1.02);
    caster(b, rail, 0.57);
    b.box(silver, side * 0.42, 0.62, 0.66, 0.075, 0.98, 0.075, 0, -0.7);
    b.box(graphite, side * 0.3, 0.27, 1.03, 0.48, 0.08, 0.45);
  }
}

export function trolley(b: Builder) {
  caster(b, 0, 1);
  b.box(steel, 0, 0.48, 0.23, 1.31, 0.1, 1.88);
  for (let i = -2; i <= 2; i++)
    b.box(silver, i * 0.26, 0.56, 0.23, 0.2, 0.07, 1.86);
  b.box(amber, 0, 0.56, 1.19, 1.4, 0.15, 0.1);
  for (const side of sides) {
    const x = 0.69 * side;
    caster(b, x, -0.69);
    b.box(silver, x, 0.53, 0.17, 0.09, 0.15, 2.12);
    b.box(silver, x, 1.3, -0.82, 0.105, 1.7, 0.105, 0, -0.21);
    b.box(steel, x, 1.88, -0.52, 0.075, 0.075, 0.88);
    b.box(steel, x, 1.65, -0.46, 0.06, 0.5, 0.06);
  }
  b.box(silver, 0, 1.35, -0.44, 1.46, 0.08, 0.76);
  b.box(teal, 0, 1.64, -0.09, 1.45, 0.54, 0.06);
  b.box(porcelain, 0, 1.67, -0.052, 0.86, 0.085, 0.032);
  b.box(steel, 0, 1.85, -0.92, 1.46, 0.08, 0.08);
  b.cyl(teal, 0, 2.12, -1, 0.09, 1.67, halfPi);
}

export function lift(b: Builder, id: string, off: boolean) {
  const accent = off ? stop : teal;
  b.box(graphite, 0, 3.68, -3.3, 7.6, 7.36, 5.4);
  b.box(glass, 0, 3.72, -3.46, 7.78, 6.88, 4.6);
  for (const side of sides) {
    for (const z of [-5.73, -3.43, -1.12])
      b.box(silver, side * 3.87, 3.7, z, 0.18, 7.4, 0.25);
    b.box(silver, side * 3.21, 3.05, -0.61, 1.3, 6.1, 0.72);
    b.box(accent, side * 2.53, 2.88, -0.35, 0.17, 5.76, 0.18);
    b.box(steel, side * 1.23, 2.8, -0.58, 2.38, 5.6, 0.32);
    b.box(silver, side * 1.23, 2.9, -0.4, 2.2, 5.4, 0.06);
    b.box(0xa2bdcf, side * 1.23, 1.65, -0.35, 2.21, 0.41, 0.07);
    b.box(graphite, side * 1.24, 3.86, -0.33, 1.03, 1.46, 0.11);
    b.box(glass, side * 1.24, 3.86, -0.26, 0.86, 1.27, 0.06);
  }
  b.box(graphite, 3.15, 2.14, -0.21, 0.57, 1.32, 0.14);
  for (const i of sides)
    b.cyl(
      off ? stop : porcelain,
      3.15,
      2.14 + i * 0.28,
      -0.11,
      0.14,
      0.08,
      0,
      halfPi,
    );
  b.box(accent, 0, 6.56, -0.66, 7.82, 1.55, 0.92);
  b.sign(off ? "停用" : id + "  直梯 ↕", 0, 6.58, -0.01, 7.3, 1.42, accent);
  b.box(porcelain, 0, 7.6, -3, 8, 0.47, 6);
  b.sign(
    off ? "停用" : id + " ↕",
    0,
    7.86,
    -3,
    7.48,
    5.4,
    accent,
    porcelain,
    true,
  );
  b.box(amber, 0, 0.09, -0.16, 4.9, 0.16, 0.3);
}

// The handrail follows the same incline and landings as the treads.
function rail(
  b: Builder,
  x: number,
  z: number,
  y: number,
  run: number,
  rise: number,
  solid: boolean,
) {
  const angle = Math.atan2(rise, run);
  const length = Math.hypot(run, rise);
  if (solid) {
    b.box(steel, x, y, z, 0.31, 0.48, length, 0, angle);
    b.box(glass, x, y + 0.57, z, 0.13, 1, length, 0, angle);
  } else {
    for (const t of [-0.48, 0, 0.48])
      b.box(steel, x, y + 0.45 + rise * t, z - run * t, 0.095, 1.27, 0.095);
    b.box(silver, x, y + 0.58, z, 0.075, 0.07, length, 0, angle);
  }
  b.box(
    solid ? rubber : graphite,
    x,
    y + 1.09,
    z,
    0.21,
    0.15,
    length + 0.05,
    0,
    angle,
  );
}

export function escalator(b: Builder, id: string, off: boolean) {
  const accent = off ? stop : blue;
  b.box(graphite, 0, 0.1, -5, 6, 0.2, 10);
  b.box(steel, 0, 1.7, -9.26, 6, 3.4, 1.48);
  for (let i = 0; i < 12; i++) {
    const h = 0.18 + ((i + 1) * 3.22) / 12;
    const z = -1.6 - i * 0.6;
    b.box(0x4e6980, 0, h / 2, z, 5.8, h, 0.61);
    b.box(0x9cb1c2, 0, h, z, 5.8, 0.045, 0.53);
    b.box(amber, 0, h + 0.02, z + 0.25, 5.8, 0.04, 0.066);
  }
  for (const x of [-2.84, 0, 2.84]) {
    rail(b, x, -0.65, 0.2, 1.3, 0, true);
    rail(b, x, -4.9, 1.8, 7.2, 3.2, true);
    rail(b, x, -9.25, 3.4, 1.5, 0, true);
  }
  for (const side of sides) {
    b.box(off ? stop : 0x21ba91, side * 1.42, 0.23, -0.69, 2.45, 0.05, 1.15);
    for (const j of sides)
      b.box(
        porcelain,
        side * 1.42 + j * 0.25,
        0.28,
        -0.69,
        0.16,
        0.05,
        0.78,
        side * j * 0.78,
      );
  }
  b.sign(
    off ? "停用" : id + " 扶梯",
    0,
    3.46,
    -9.25,
    5.36,
    1.38,
    accent,
    porcelain,
    true,
  );
}

export function stairs(b: Builder, id: string, off: boolean) {
  const accent = off ? stop : graphite;
  b.box(steel, 0, 0.9, -5, 6, 1.8, 1.4);
  for (const side of sides) rail(b, side * 2.79, -5, 1.8, 1.4, 0, false);
  for (const flight of [0, 1]) {
    const z = -0.7 - flight * 5,
      base = 0.2 + flight * 1.6;
    for (let i = 0; i < 7; i++) {
      const step = base + ((i + 1) * 1.6) / 7;
      const center = z - ((i + 0.5) * 3.6) / 7;
      b.box(steel, 0, step / 2, center, 6, step, 3.6 / 7);
      b.box(
        i === 0 || i === 6 ? amber : porcelain,
        0,
        step,
        center,
        6,
        0.06,
        0.49,
      );
    }
    for (const side of sides)
      rail(b, side * 2.79, z - 1.8, base + 0.8, 3.6, 1.6, false);
  }
  b.box(silver, 0, 0.1, -0.35, 6, 0.2, 0.7);
  b.box(silver, 0, 1.7, -9.65, 6, 3.4, 0.7);
  b.sign(
    off ? "停用" : id + " 楼梯",
    0,
    1.85,
    -5,
    5.34,
    1.3,
    accent,
    porcelain,
    true,
  );
}
