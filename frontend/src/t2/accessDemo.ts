/** Illustrative GCJ-02 paths only. These never replace a failed Amap query. */
import type { AccessLeg, Place, Point, RoadStep } from "./Access";
import { china, local } from "./trip";

const point = (lng: number, lat: number): Point => ({ lng, lat });
const path = (...pairs: [number, number][]) =>
  pairs.map(([x, y]) => point(x, y));
const place = (name: string, location: Point): Place => ({
  name,
  location,
  address: "广州市",
  id: "demo-" + name,
});

const airportSouth = point(113.3022, 23.3864);
const airportNorth = place("机场北站 · B1 交通中心", point(113.3031, 23.3949));
const parking = place("白云机场 T2 · B2 停车区", point(113.3031, 23.3928));
const east = point(113.3245, 23.1506);
const west = point(113.3215, 23.1322);
const south = point(113.2694, 22.9896);
const campus = point(113.2945, 23.0937);
const tower = point(113.3246, 23.1064);
const cbd = point(113.3227, 23.1197);

// Shared approach via the Airport Expressway and Airport Avenue.
export const airportRoad = path(
  [113.258, 23.157],
  [113.2563, 23.1633],
  [113.2544, 23.168],
  [113.254, 23.1804],
  [113.2471, 23.192],
  [113.2472, 23.209],
  [113.2527, 23.225],
  [113.2555, 23.24],
  [113.2654, 23.2531],
  [113.2746, 23.2731],
  [113.2754, 23.2863],
  [113.284, 23.313],
  [113.2828, 23.3236],
  [113.288, 23.345],
  [113.2975, 23.356],
  [113.3002, 23.3696],
  [113.3002, 23.377],
);
const guangyuan = path(
  [113.3209, 23.1588],
  [113.3058, 23.1597],
  [113.2917, 23.1554],
  [113.2763, 23.1557],
  [113.2639, 23.1592],
);
const northbound = path(
  [113.3285, 23.1596],
  [113.3204, 23.1756],
  [113.326, 23.186],
  [113.3263, 23.1987],
  [113.3212, 23.212],
  [113.306, 23.2215],
  [113.2982, 23.2246],
);
const jiahe = point(113.2896, 23.237);
const airportLine = [
  jiahe,
  ...path(
    [113.2915, 23.253],
    [113.304, 23.283],
    [113.3028, 23.311],
    [113.295, 23.335],
    [113.302, 23.355],
    [113.3026, 23.374],
  ),
  airportSouth,
  airportNorth.location,
];

type Landmark = {
  place: Place;
  drive: Point[];
  driveMin: number;
  rail: Point[];
  railMin: number;
  transfer?: string;
  nearby?: boolean;
};
export const landmarks: Landmark[] = [
  {
    place: place("广州东站", east),
    drive: [point(113.3233, 23.1473), point(113.3197, 23.1487), ...guangyuan],
    driveMin: 47,
    rail: [...northbound, ...airportLine],
    railMin: 38,
  },
  {
    place: place("体育西路", west),
    drive: [point(113.318, 23.135), point(113.3183, 23.151), ...guangyuan],
    driveMin: 52,
    rail: [point(113.3219, 23.1414), east, ...northbound, ...airportLine],
    railMin: 43,
  },
  {
    place: place("珠江新城", cbd),
    drive: [point(113.3187, 23.12), point(113.318, 23.149), ...guangyuan],
    driveMin: 50,
    rail: [west, east, ...northbound, ...airportLine],
    railMin: 46,
  },
  {
    place: place("广州塔", tower),
    drive: [
      point(113.3188, 23.1054),
      point(113.318, 23.134),
      point(113.3183, 23.151),
      ...guangyuan,
    ],
    driveMin: 58,
    rail: [cbd, west, east, ...northbound, ...airportLine],
    railMin: 49,
  },
  {
    place: place("中山大学", campus),
    drive: path(
      [113.2793, 23.0946],
      [113.2671, 23.0933],
      [113.2608, 23.105],
      [113.261, 23.1296],
      [113.2549, 23.14],
    ),
    driveMin: 56,
    rail: [
      ...path([113.2989, 23.097], [113.316, 23.1001], [113.321, 23.099]),
      tower,
      cbd,
      west,
      east,
      ...northbound,
      ...airportLine,
    ],
    railMin: 62,
    transfer: "客村",
  },
  {
    place: place("广州南站", south),
    drive: path(
      [113.2638, 22.9986],
      [113.2564, 23.003],
      [113.2483, 23.027],
      [113.2254, 23.03],
      [113.207, 23.046],
      [113.205, 23.095],
      [113.2092, 23.139],
      [113.2215, 23.154],
    ),
    driveMin: 69,
    rail: [
      ...path(
        [113.277, 23.003],
        [113.2885, 23.0255],
        [113.2986, 23.039],
        [113.2984, 23.06],
        [113.2774, 23.083],
        [113.2704, 23.107],
        [113.2642, 23.131],
        [113.2573, 23.148],
        [113.2621, 23.1697],
        [113.27, 23.199],
      ),
      ...airportLine,
    ],
    railMin: 76,
    transfer: "嘉禾望岗",
  },
  {
    place: place("机场南站", airportSouth),
    drive: [point(113.2995, 23.3866)],
    driveMin: 6,
    rail: [airportNorth.location],
    railMin: 3,
    nearby: true,
  },
];

function step(
  mode: RoadStep["mode"],
  instruction: string,
  polyline: Point[],
  minutes: number,
): RoadStep {
  const distance = polyline
    .slice(1)
    .reduce(
      (m, b, i) =>
        m +
        Math.hypot(
          (b.lng - polyline[i].lng) * 102200,
          (b.lat - polyline[i].lat) * 111200,
        ),
      0,
    );
  return {
    mode,
    instruction,
    polyline,
    distance_m: Math.round(distance),
    duration_s: minutes * 60,
  };
}

export function demoRoutes(
  landmark: Landmark,
  departure: string,
  international: boolean,
): AccessLeg[] {
  const {
    place: origin,
    drive,
    driveMin,
    rail,
    railMin,
    transfer,
    nearby,
  } = landmark;
  const start = origin.location;
  const drop = place(
    international ? "T2 国际出发 · 48 号门" : "T2 国内出发 · 42 号门",
    point(international ? 113.3047 : 113.3017, 23.3956),
  );
  const options: AccessLeg[] = [];
  function add(
    travel: AccessLeg["travel"],
    entry: AccessLeg["entry"],
    destination: Place,
    steps: RoadStep[],
  ) {
    const duration_s = steps.reduce((n, s) => n + (s.duration_s ?? 0), 0);
    options.push({
      provider: "demo",
      crs: "GCJ-02",
      mode: travel === "taxi" ? "driving" : travel,
      travel,
      origin,
      destination,
      entry,
      steps,
      duration_s,
      distance_m: steps.reduce((m, s) => m + (s.distance_m ?? 0), 0),
      departure_at: departure + "+08:00",
      arrival_at: local(china(departure) + duration_s * 1000) + "+08:00",
      polyline: steps.flatMap((s, i) => (i ? s.polyline.slice(1) : s.polyline)),
    });
  }
  const approach = [
    start,
    ...drive,
    ...(nearby ? [] : airportRoad),
    point(113.2996, 23.3883),
  ];
  for (const taxi of [true, false]) {
    const destination = taxi ? drop : parking;
    const junction = approach.at(-1)!;
    const steps = [
      step(
        "driving",
        nearby ? "沿机场大道前往 T2" : "沿机场高速向北，转入机场大道",
        approach,
        driveMin - 3,
      ),
    ];
    steps.push(
      step(
        "driving",
        taxi
          ? "驶入出发层，在" + drop.name + "下车"
          : "进入 T2 停车区，停车后前往 B2 直梯厅",
        [
          junction,
          point(113.3001, 23.3907),
          point(destination.location.lng, 23.3919),
          destination.location,
        ],
        taxi ? 3 : 9,
      ),
    );
    add(taxi ? "taxi" : "driving", taxi ? "3F" : "B2", destination, steps);
  }
  const station = point(start.lng + 0.0009, start.lat - 0.0006);
  const train = [station, ...rail];
  const journeys = [
    step(
      "walking",
      "步行至地铁站，安检进站候车",
      [start, station],
      nearby ? 3 : 6,
    ),
  ];
  if (transfer) {
    const i = transfer === "客村" ? 3 : train.indexOf(jiahe);
    const first = transfer === "客村" ? 10 : 48;
    journeys.push(
      step(
        "transit",
        "乘地铁" +
          (transfer === "客村" ? "8" : "2") +
          "号线，在" +
          transfer +
          "站换乘",
        train.slice(0, i + 1),
        first,
      ),
    );
    journeys.push(
      step(
        "transit",
        "换乘地铁 3 号线至机场北站",
        train.slice(i),
        railMin - first,
      ),
    );
  } else
    journeys.push(step("transit", "乘地铁 3 号线至机场北站", train, railMin));
  add("transit", "B1", airportNorth, journeys);
  if (nearby) {
    const walk = step(
      "walking",
      "按现场步行指引前往 T2 出发层",
      [
        start,
        point(113.303, 23.387),
        point(113.3031, 23.3912),
        airportNorth.location,
        drop.location,
      ],
      16,
    );
    if ((walk.distance_m ?? Infinity) <= 2000)
      add("walking", "3F", drop, [walk]);
  }
  return options;
}
