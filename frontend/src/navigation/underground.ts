import type { LocalPopulation } from "../immersive/life";
import type { Overlay, View } from "./Scene";

export type Hotspot = {
  kind: "staff" | "traveler" | "screen" | "transfer";
  x: number;
  z: number;
  title: string;
};

export function undergroundLayout({ floor, t2 }: View) {
  const population: LocalPopulation = { stations: [], people: [], routes: [] };
  const points = t2.points.filter((p) => p.f === floor);
  const entries = points.filter(
    (p) => p.id === "metro" || p.id === "parking西" || p.id === "parking东",
  );
  const facilities = points.filter((p) =>
    ["screen", "lift", "stairs", "escalator"].includes(p.kind),
  );
  function lane(x: number, z: number, dx: number, dz: number, count: number) {
    const length = Math.hypot(dx, dz);
    if (length < 4) return;
    for (let i = 0; i < count; ++i)
      population.routes.push({
        id: population.routes.length,
        x,
        z,
        dx,
        dz,
        length,
        a: Math.atan2(-dx, -dz),
        phase: (2 * i) / count,
      });
  }

  // life.js uses y for the second floor coordinate and a stable id to select
  // outfits and luggage. Leave the central navigation strip open.
  for (const { x, z } of entries) {
    population.people.push(
      { id: 3, role: "guide", mode: "work", x: x + 1.2, y: z + 4.55, a: 0.28 },
      {
        id: 12,
        role: "guest",
        mode: "wait",
        x: x - 1.29,
        y: z + 4.96,
        a: -0.35,
      },
    );
    const checkpoint = facilities.find((p) => p.kind === "screen" && p.x === x);
    if (!checkpoint) continue;
    for (const side of [-1, 1]) {
      // Stay inside the pedestrian stripes in B2, or between the turnstiles
      // in B1. The screening belts start 3.6 world units before the portal.
      lane(
        x + side * 1.95,
        z + 6,
        0,
        checkpoint.z - z - 10,
        floor === "B2" ? 6 : 2,
      );
      lane(
        x + side * 1.92,
        checkpoint.z + 6,
        0,
        58 - checkpoint.z - 6,
        floor === "B2" ? 2 : 6,
      );
    }
    population.people.push(
      {
        id: 6,
        role: "screen",
        mode: "work",
        x: x + 1.37,
        y: checkpoint.z + 3.65,
        a: 0.4,
      },
      {
        id: 15,
        role: "guest",
        mode: "wait",
        x: x - 1.7,
        y: checkpoint.z + 4.7,
        a: -0.6,
      },
    );
  }
  for (const { x, z, kind } of facilities) {
    if (kind === "screen") continue;
    population.people.push(
      { id: 9, role: "guide", mode: "work", x: x + 2.5, y: z - 3.3, a: 0.48 },
      { id: 21, role: "guest", mode: "wait", x: x - 2.4, y: z - 2.9, a: -1.2 },
    );
  }
  // Crossing traffic follows the two sides of the painted concourse.
  for (const side of [-1, 1]) lane(-102, 63 + side * 2, 204, 0, 24);
  if (floor === "B1")
    for (const side of [-1, 1]) lane(-81, 19 + side * 1.4, 162, 0, 16);
  function floorHeight(x: number, z: number) {
    if (
      floor === "B2" &&
      z < 48 &&
      entries.some((p) => Math.abs(p.x - x) < 3.1)
    )
      return 0.151;
    if (Math.abs(z - 63) < 3.6) return 0.05;
    if (floor === "B1" && Math.abs(z - 19) < 2.9) return 0.044;
    return 0;
  }
  return { population, facilities, floorHeight };
}

// Keep the label on the assigned connection even when another one is nearer.
// A zero-length stage can have a pin but no polyline.
export function facilityHotspots(
  facilities: ReturnType<typeof undergroundLayout>["facilities"],
  data: Overlay,
): Hotspot[] {
  const stops = [
    ...data.lines.map((line) => line.at(-1)),
    ...data.pins.filter((p) => p.id && /^\d+$/.test(p.id)).map((p) => p.point),
  ];
  const result: Hotspot[] = [];
  for (const p of facilities) {
    if (
      stops.length &&
      !stops.some((s) => s && Math.hypot(s[0] - p.x, s[2] - p.z) < 0.5)
    )
      continue;
    const entry = p.kind === "screen";
    // The passenger stands directly on the portal/landing while being served.
    // Put the projected marker just beyond it so it remains visible there.
    result.push({
      kind: entry ? "screen" : "transfer",
      title: entry ? "入楼初检" : (p.label ?? p.name),
      x: p.x,
      z: p.z + 2.8,
    });
  }
  return result;
}
