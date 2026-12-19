import osm from "./osm.json";
export { osm };
export { floorOutline, floorHoles } from "./terminal";
import { stands, airsideArea, walk, unitsPerMetre, type P } from "./terminal";
export type { P } from "./terminal";
export const floors = ["B2", "B1", "1F", "2F", "3F", "4F"] as const;
export type Floor = (typeof floors)[number];
export type View = Floor | "stack";
export const titles: Record<View, string> = {
  B2: "停车与换乘 · 示意层",
  B1: "机场北站 · 交通中心",
  "1F": "到达 · 接驳与远机位",
  "2F": "候机与中转",
  "3F": "出发大厅 · 值机与东指廊",
  "4F": "餐饮与候机",
  stack: "分层总览",
};
export type Gate = (typeof stands)[number];
export const gates = [...stands].sort((a, b) =>
  a.ref.localeCompare(b.ref, "en", { numeric: true }),
);
const byCode = new Map<string, Gate>();
for (const gate of gates) {
  byCode.set(gate.ref, gate);
  for (const part of gate.ref.split(",")) {
    byCode.set(/^\d/.test(part) ? gate.ref[0] + part : part, gate);
  }
}
export function lookup(query: string) {
  return byCode.get(query.trim().toUpperCase());
}
export function gateFloor(ref: string) {
  const gate = lookup(ref);
  if (!gate) throw new Error("Unknown T2 gate " + ref);
  return gate.floor;
}
export type Kind =
  | "parking"
  | "screen"
  | "stairs"
  | "wheelchair"
  | "trolley"
  | "taxi"
  | "carousel"
  | "walkway"
  | "train"
  | "bus"
  | "door"
  | "lift"
  | "escalator"
  | "checkin"
  | "bag"
  | "security"
  | "customs"
  | "border"
  | "cafe"
  | "food"
  | "shop"
  | "duty"
  | "lounge"
  | "wait"
  | "gate"
  | "board"
  | "family"
  | "water"
  | "wc"
  | "access"
  | "info"
  | "charge"
  | "ticket"
  | "pharmacy"
  | "kiosk";
export interface Location {
  id: string;
  name: string;
  f: Floor;
  x: number;
  z: number;
  kind: Kind;
  note: string;
  minutes: number;
  optional?: boolean;
  initiallyEmpty?: boolean;
  label?: string;
  group?: string;
  ref?: string;
}
export type Prefs = {
  gate: string;
  origin: "B2" | "B1" | "1F" | "3F";
  stairs?: boolean;
  // A trolley needs lifts, but does not imply a need for assistance.
  liftsOnly?: boolean;
  bag: boolean;
  online: boolean;
  accessible: boolean;
  counter: string;
  stops: string[];
  closed: string[];
};
export const defaults: Prefs = {
  gate: "A152",
  origin: "B1",
  bag: true,
  online: false,
  accessible: false,
  counter: "auto",
  stops: [],
  closed: [],
};

export type Step = {
  poi: Location;
  path: P[];
  m: number;
  start: number;
  end: number;
  name: string;
  desc: string;
  next?: Floor;
};
export type Area = {
  id: string;
  name: string;
  kind: Kind;
  f: Floor;
  x: number;
  z: number;
  w: number;
  d: number;
  entry: number;
  side?: boolean;
};
// Building and route coordinates share the same local frame. The supplied
// T2 study provides the island and doorway order, not surveyed distances.
export const islands = [..."CDEFGHJKLMNPQ"];
export const islandX = (bank: string) => (islands.indexOf(bank) - 6) * 19;
export const doorXs = [-124, -85.5, -60, -27, 0, 32, 67, 110];
export const splitXs = [10, 42, 75, 107];
export const lanes = [22, 57, 92, 124];
export const departureIslands = (international: boolean) =>
  international ? islands.slice(7) : islands.slice(0, 7);
// Demo assignment: keep adjacent gate numbers together, including shared stands.
// The graph exporter publishes this same lookup to the server.
export const gateIslands: Record<string, string> = {};
for (const area of ["A", "B"]) {
  // Preserve the islands on existing tickets when the Walk catalogue expands.
  const stands = gates.filter(
    (gate) =>
      gate.ref.startsWith(area) && osm.gates.some((g) => g.ref === gate.ref),
  );
  const banks = departureIslands(area === "A");
  stands.forEach(({ ref }, i) => {
    gateIslands[ref] = banks[Math.floor((i * banks.length) / stands.length)];
  });
}
for (const { ref } of gates) {
  if (gateIslands[ref]) continue;
  const n = Number(ref.slice(1));
  if (ref.startsWith("A")) gateIslands[ref] = n < 140 ? "K" : "L";
  else
    gateIslands[ref] =
      n < 100
        ? "C"
        : n < 160
          ? "D"
          : n < 168
            ? "E"
            : n < 200
              ? "C"
              : n < 244
                ? "H"
                : "J";
}
export const departureDoor = (international: boolean) =>
  international ? 48 : 42;
export const publicAisle = { B2: 63, B1: 63, "1F": 63, "3F": 70 };
export function addStop(s: Prefs, id: string) {
  return {
    ...s,
    stops: s.stops.includes(id)
      ? s.stops.filter((x) => x !== id)
      : [...s.stops, id],
  };
}
// All levels share the same horizontal coordinate system.
export function layout() {
  const points: Location[] = [],
    areas: Area[] = [];
  function add(
    f: Floor,
    id: string,
    name: string,
    kind: Kind,
    x: number,
    z: number,
    note: string,
    minutes = 0,
    extra: Partial<Location> = {},
  ) {
    const p = { id, name, kind, f, x, z, note, minutes, ...extra };
    points.push(p);
    return p;
  }
  function amenity(
    f: Floor,
    key: string,
    name: string,
    kind: Kind,
    x: number,
    z: number,
    w: number,
    d: number,
    mins: number,
    note: string,
    entry: 1 | -1 = 1,
  ) {
    const id = f + "-" + key;
    areas.push({ f, id, name, kind, x, z, w, d, entry });
    add(f, id, name, kind, x, z + entry * (d / 2 + 1.25), note, mins, {
      optional: true,
      label: name,
    });
  }
  // Each connector has a physical landing in the same place on every served level.
  for (const f of ["B2", "B1", "1F", "3F"] as const) {
    for (const side of [-1, 1]) {
      const n = side < 0 ? 1 : 2;
      const dir = side < 0 ? "西侧" : "东侧";
      for (const [prefix, kind, distance, title, duration] of [
        ["L", "lift", 54, "直梯", 1.5],
        ["S", "escalator", 21, "扶梯", 0.8],
        ["T", "stairs", 36, "楼梯", 1.5],
      ] as const) {
        const code = prefix + n;
        add(
          f,
          code + f,
          dir + title + " " + code,
          kind,
          side * distance,
          82,
          kind === "lift"
            ? "无台阶换乘，联通停车区、交通中心、到达层和出发层。"
            : "公共区" +
                title +
                "，经到达层前往出发大厅。需要无台阶通行请走直梯。",
          duration,
          { group: code, label: code + " " + title },
        );
      }
    }
  }
  function screening(
    f: Floor,
    id: string,
    title: string,
    x: number,
    z: number,
  ) {
    add(
      f,
      id,
      title + " · 入楼初检",
      "screen",
      x,
      z,
      "按现场指引通过入口检查，再前往出发大厅。模拟预留 1 分钟，值机后仍需正式安检。",
      1,
      { label: title + "初检" },
    );
  }
  function equipment(
    f: Floor,
    x: number,
    z: number,
    kind: "wheelchair" | "trolley",
    where: string,
    initiallyEmpty = false,
  ) {
    const chair = kind === "wheelchair";
    const title = chair ? "轮椅服务点" : "行李车取还点";
    add(
      f,
      [kind, f, x, z].join("-"),
      where + " · " + title,
      kind,
      x,
      z,
      chair
        ? "示意位置。请提前向承运航司申请轮椅协助，到场后联系工作人员。"
        : "示意位置。请在标记处取还行李车，数量以现场为准。",
      0,
      { label: title, initiallyEmpty },
    );
  }
  for (const side of [-1, 1]) {
    const zone = side < 0 ? "西" : "东";
    add(
      "3F",
      "hall" + zone,
      zone + "侧出发大厅",
      "door",
      side * 112,
      70,
      "沿大厅横向通道查看值机岛编号和航班信息。",
    );
    add(
      "B2",
      "parking" + zone,
      zone + "区停车场",
      "parking",
      side * 96,
      -23,
      "停车层为示意。沿标线人行通道前往交通中心，留意车流。",
      0,
      { label: zone + "区停车场" },
    );
    add(
      "B2",
      "parking-access" + zone,
      zone + "区无障碍停车位",
      "parking",
      side * 103,
      38,
      "靠近人行通道的示意泊位，实际位置及开放情况请现场确认。",
      0,
      { label: "无障碍车位" },
    );
    screening("B2", "screen-parking" + zone, zone + "区连廊", side * 96, 50);
    equipment("B2", side * 87, 43, "trolley", zone + "区连廊");
    equipment("B2", side * 62, 77, "wheelchair", zone + "区直梯旁");
    amenity(
      "B2",
      "pay" + zone,
      zone + "区停车缴费机",
      "kiosk",
      side * 76,
      86,
      14,
      9,
      2,
      "停车缴费与寻车服务示意点。",
      -1,
    );
    amenity(
      "B2",
      "help" + zone,
      zone + "区换乘服务台",
      "info",
      side * 9,
      86,
      12,
      9,
      2,
      "问询停车区域、接驳路线和直梯位置。",
      -1,
    );
    amenity(
      "B2",
      "wc" + zone,
      zone + "区无障碍卫生间",
      "wc",
      side * 118,
      86,
      15,
      9,
      3,
      "设宽门、扶手与求助按钮。",
      -1,
    );
    add(
      "1F",
      "taxi" + zone,
      zone + "侧出租车候车区",
      "taxi",
      side * 96,
      118,
      "到达旅客乘车示意区，出发旅客请选择 3F 下客点。",
      0,
      { label: "出租车候车" },
    );
    equipment("1F", side * 60, 107, "trolley", zone + "侧到达口");
    equipment("1F", side * 72, 74, "wheelchair", zone + "侧换乘区");
    equipment("B1", side * 66, 74, "wheelchair", zone + "侧换乘区");
    equipment("B1", side * 15, 3, "trolley", zone + "侧出站口");
    equipment("3F", side * 61, 77, "wheelchair", zone + "侧直梯旁");
    equipment("3F", side * 100, 77, "trolley", zone + "侧值机区");
    equipment("3F", side * 134, 1, "wheelchair", zone + "侧安检前");
  }
  add(
    "B1",
    "metro",
    "机场北站 · 地铁出站",
    "train",
    0,
    -29,
    "从地铁 3 号线机场北站出站，前往 T2 交通中心。",
    0,
    { label: "地铁 3 号线 · 机场北" },
  );
  add(
    "B1",
    "rail",
    "白云机场北 · 城际换乘",
    "train",
    95,
    0,
    "前往城际站的换乘方向示意，请以交通中心标识为准。",
    0,
    { label: "城际换乘" },
  );
  screening("B1", "screen-metro", "地铁连廊", 0, -13);
  add(
    "1F",
    "bus",
    "接驳车下客点",
    "bus",
    0,
    118,
    "从接驳站步行进入公共换乘大厅。",
    0,
    { label: "巴士下客点" },
  );
  add(
    "1F",
    "bus-hall",
    "交通中心换乘厅",
    "door",
    0,
    63,
    "沿换乘标识前往出发层，注意选择正确的垂直交通。",
  );
  screening("1F", "screen-bus", "接驳大厅", 0, 100);
  for (const [i, x] of [-112, -80, -48, -16, 16, 48, 80, 112].entries()) {
    const belt = 31 + i;
    add(
      "1F",
      "belt" + belt,
      belt + " 号行李转盘",
      "carousel",
      x,
      -14,
      "到达区行李提取示意点，请按到达航班屏确认转盘。",
      0,
      { label: belt + " 号转盘" },
    );
  }
  for (const [index, x] of doorXs.entries()) {
    const code = 41 + index;
    const name = code + " 号门";
    add(
      "3F",
      "taxi" + code,
      "出租车下客 · " + name,
      "taxi",
      x,
      128,
      "由出发车道下车，沿人行道进入 " + name + "。",
      0,
      { label: name + "下客" },
    );
    add(
      "3F",
      "door" + code,
      name,
      "door",
      x,
      111,
      "出发大厅入口。请按门内指示配合入口检查。",
      0,
      { label: name },
    );
    screening("3F", "screen" + code, name, x, 101);
    equipment("3F", x + 7, 118, "trolley", name);
  }

  // Keep the approach from the metro gates and the ground transport hall open at x=0.
  for (const f of ["B1", "1F"] as const) {
    const shops: [string, string, Kind, number, string][] =
      f === "B1"
        ? [
            ["wc", "无障碍卫生间", "wc", 4, "设无台阶入口与扶手。"],
            [
              "assist",
              "轮椅服务台",
              "access",
              5,
              "咨询轮椅服务和陪同会合位置。",
            ],
            ["mart", "便利店", "shop", 4, "饮料、零食及日常用品。"],
            ["help", "交通问询", "info", 2, "机场北站换乘和站内指引。"],
            ["coffee", "咖啡外带", "cafe", 6, "热饮和简餐。"],
            ["family", "母婴室", "family", 8, "哺乳区和婴儿护理台。"],
            ["water", "饮水点", "water", 2, "提供高低位饮水设施。"],
            [
              "first-aid",
              "急救 · AED",
              "pharmacy",
              1,
              "紧急求助和急救设备示意。",
            ],
          ]
        : [
            [
              "medical",
              "医疗急救 · AED",
              "pharmacy",
              1,
              "急救设备与紧急呼叫。",
            ],
            ["wc", "无障碍卫生间", "wc", 4, "设扶手与无台阶入口。"],
            ["pharm", "药房", "pharmacy", 5, "常用药品及急救用品。"],
            ["help", "接驳问询", "info", 2, "咨询机场巴士与接驳方式。"],
            ["snack", "轻食烘焙", "food", 8, "安检前可外带的简餐。"],
            ["baby", "母婴室", "family", 10, "哺乳区、护理台与洗手池。"],
            ["lost", "行李查询", "bag", 5, "行李延误和遗失物品咨询。"],
            ["assist", "无障碍接驳", "access", 4, "低地板车辆和轮椅坡板服务。"],
          ];
    shops.forEach(([id, title, kind, min, note], i) =>
      amenity(
        f,
        id,
        title,
        kind,
        [-107, -77, -47, -19, 19, 47, 77, 107][i],
        32,
        20,
        13,
        min,
        note,
      ),
    );
  }
  const hall: [string, string, Kind, number, number, string][] = [
    ["special", "特殊旅客服务", "access", -127, 5, "可申请陪同与轮椅协助。"],
    ["wc", "无障碍卫生间", "wc", -94, 4, "设有宽门和紧急呼叫装置。"],
    [
      "desk",
      "低位值机援助",
      "access",
      -73,
      4,
      "人工辅助、自助终端指导与陪同。",
    ],
    [
      "kiosk",
      "自助值机",
      "kiosk",
      -8,
      3,
      "自助打印登机牌，证件核查仍需按航司要求办理。",
    ],
    ["info", "航班问询", "info", 8, 2, "咨询柜台、值机时间与登机口。"],
    ["baby", "母婴室", "family", 73, 8, "婴儿护理和哺乳空间。"],
    ["care", "家庭卫生间", "wc", 94, 4, "宽门、无障碍卫生间及儿童护理台。"],
    ["oversize", "超规行李", "bag", 127, 6, "大件行李交运窗口。"],
  ];
  for (const [id, name, kind, x, min, note] of hall)
    amenity(
      "3F",
      id,
      name,
      kind,
      x,
      86,
      Math.abs(x) < 10 ? 12 : 16,
      10,
      min,
      note,
      -1,
    );

  add(
    "3F",
    "sky-stage",
    "天空舞台",
    "info",
    0,
    -14,
    "主厅中部的灯光装置，可作为会合地标。",
    0,
    { label: "天空舞台" },
  );
  for (const [x, name, kind, note] of [
    [-107, "行前便利店", "shop", "旅行用品与零食。"],
    [-74, "候检咖啡", "cafe", "外带咖啡与小食。"],
    [-39, "无障碍卫生间", "wc", "预留回转空间与紧急呼叫。"],
    [39, "证件咨询", "info", "咨询国际出发证件与办理流程。"],
    [74, "茶水间", "water", "设饮水机和低位取水口。"],
    [107, "医疗急救 · AED", "pharmacy", "急救设备与紧急求助。"],
  ] as const)
    amenity(
      "3F",
      "plaza" + x,
      name,
      kind,
      x,
      -14,
      14,
      10,
      kind === "cafe" ? 6 : 3,
      note,
    );

  for (const [k, bank] of islands.entries()) {
    const local = k < 7;
    for (let i = 1; i <= 24; i++) {
      const side = i <= 12 ? -1 : 1;
      const row = (i - 1) % 12;
      const id = bank + String(i).padStart(2, "0");
      const kind = row % 3 === 2 ? "bag" : "checkin";
      const role =
        kind === "bag" ? "行李托运" : row === 10 ? "低位值机" : "人工值机";
      const queue = 2 + ((k * 3 + i * 5) % 6);
      add(
        "3F",
        id,
        id + " " + role,
        kind,
        islandX(bank) + side * 5.7,
        22.5 + 3 * row,
        (local ? "国内" : "国际") +
          " · " +
          bank +
          " 岛" +
          role +
          "，模拟排队 " +
          queue +
          " 分钟，办理 2 分钟。柜台分配以航司为准。",
        queue + 2,
        { group: bank, label: i === 7 ? bank + " 岛" : undefined },
      );
    }
  }
  for (const [i, side] of [-1, 1].entries()) {
    const intl = side > 0;
    const f = intl ? "4F" : "2F";
    for (const [j, xx] of lanes.entries()) {
      const x = xx * side;
      const gate = intl ? "I" : "D";
      const lane = gate + (j + 1);
      // Return bays start empty. Park beside the approach, before the first control.
      equipment(
        "3F",
        x - 8,
        intl ? -4 : -24,
        "trolley",
        (intl ? "国际联检前 " : "国内安检前 ") + lane,
        true,
      );
      if (intl) {
        add(
          "3F",
          "custom" + j,
          "海关通道 " + (j + 1),
          "customs",
          x,
          -12,
          "按申报要求通过海关，有需申报物品时按现场指引办理。",
          2,
        );
        add(
          "3F",
          "exit" + j,
          "出境边检 " + (j + 1),
          "border",
          x,
          -22,
          "出示护照、登机凭证，完成出境查验。",
          4,
          { label: "出境边检 " + (j + 1) },
        );
      }
      add(
        "3F",
        "sec" + lane,
        (intl ? "国际" : "国内") + "安检 " + lane,
        "security",
        x,
        -32,
        "准备有效证件和登机凭证，按要求进行随身物品检查。",
        j === 0 ? 6 : 9,
        { label: intl ? "国际 " + lane : "国内安检 " + lane },
      );
    }
    for (const [k, xx] of (intl
      ? [19, 83, 53, 70]
      : [18, 83, 46, 70]
    ).entries()) {
      const code =
        k < 2 ? "L" + (3 + i * 2 + k) : (k === 2 ? "S" : "T") + (i + 3);
      const title = ["直梯", "直梯", "扶梯", "楼梯"][k];
      for (const l of ["1F", "3F", f] as const) {
        add(
          l,
          code + l,
          title + " " + code,
          k < 2 ? "lift" : k === 2 ? "escalator" : "stairs",
          xx * side,
          -40,
          "安检后专用" +
            title +
            "，连接 1F 远机位、3F 出发层与 " +
            f +
            "。" +
            (k < 2 ? "设无台阶入口。" : "如需无台阶通行，请使用直梯。"),
          k === 2 ? 0.7 : 1.4,
          { group: code, label: code + " " + title },
        );
      }
    }
    equipment(f, 23, 18, "wheelchair", "候机厅");
  }
  // This short upper branch boards domestic flights. It uses the East 6
  // landing on 3F, not the international elevators in the main hall.
  for (const [i, code] of ["L7", "L8", "S5", "T5"].entries()) {
    const name = ["直梯", "直梯", "扶梯", "楼梯"][i];
    for (const level of ["3F", "4F"] as const) {
      add(
        level,
        code + level,
        "东六指廊" + name + " " + code,
        i < 2 ? "lift" : i === 2 ? "escalator" : "stairs",
        146 + i * 10,
        -100,
        "连接东六指廊与 4F 国内候机区 B155、B167。",
        i === 2 ? 0.7 : 1.4,
        { group: code, label: code + " " + name },
      );
    }
  }
  equipment("3F", 91, -77, "wheelchair", "北连廊");
  equipment("3F", 161, 110, "wheelchair", "东五指廊");
  for (const [f, x] of [
    ["2F", -119],
    ["2F", 125],
    ["3F", 166],
  ] as const) {
    for (const z of [124, 159, 190]) {
      add(
        f,
        f + "-moving-" + x + "-" + z,
        (x < 0 ? "西" : "东") + "指廊自动步道",
        "walkway",
        x,
        z,
        "步道旁保留普通步行通道，使用轮椅或推车请遵守现场标识。",
        0,
        { label: "自动步道" },
      );
    }
  }
  // Entrances face a particular side of the corridor. Leave both atriums
  // open and the approach to every airside landing clear.
  function shop(
    f: Floor,
    key: string,
    name: string,
    kind: Kind,
    x: number,
    z: number,
    mins: number,
    entry: 1 | -1 = 1,
    w = 11,
    d = 6,
  ) {
    amenity(
      f,
      key,
      name,
      kind,
      x,
      z,
      w,
      d,
      mins,
      "候机区示意设施，请以现场服务和开放情况为准。",
      entry,
    );
  }
  for (const floor of ["2F", "4F"] as const) {
    const north = floor === "2F" ? -22 : -29,
      south = floor === "2F" ? 10 : 12;
    shop(floor, "book", "书与旅行", "shop", -76, north, 5, -1);
    shop(floor, "lounge", "贵宾休息室", "lounge", -51, north, 15, -1, 20);
    shop(floor, "wc", "无障碍卫生间", "wc", -20, north, 4, -1);
    shop(floor, "cafe", "云间咖啡", "cafe", 35, north, 8, -1, 18);
    shop(floor, "water", "茶水间", "water", 72, north, 2, -1);
    shop(floor, "baby", "母婴室", "family", -77, south, 8);
    shop(floor, "main", "岭南手信", "shop", -47, south, 6, 1, 18);
    shop(floor, "charge", "充电区", "charge", -21, south, 6);
    shop(floor, "mobility", "轮椅协助", "access", 15, south, 4);
    shop(floor, "food", "粤式茶餐厅", "food", 51, south, 16, 1, 20);
    shop(floor, "help", "低位问询台", "info", 79, south, 2);
  }
  shop("2F", "kiosk", "中转自助查询", "kiosk", 0, 62, 1, -1, 12, 4);
  shop("2F", "ne-info", "东北中转服务", "info", 188, -106, 3, -1);
  shop("2F", "e-cafe", "东六咖啡", "cafe", 182, -124, 7);
  shop("2F", "e-store", "东五便利店", "shop", 182, 90, 3, -1);
  shop("2F", "e-water", "东廊饮水点", "water", 148, 74, 1);
  shop("2F", "w-wc", "西廊无障碍卫生间", "wc", -144, 74, 4, 1, 7, 4);
  shop("2F", "w-cafe", "西廊茶点", "food", -145, 88, 6, -1, 10, 5);
  shop("2F", "south-east", "岭南面馆", "food", 190, 227, 14, -1, 20);
  shop("2F", "e-wc", "东廊卫生间", "wc", 155, 226, 4, -1);
  shop("2F", "e-aid", "西北急救站", "pharmacy", -171, -123, 3);
  shop("2F", "west-shop", "西四便利店", "shop", -154, 227, 3, -1, 7);
  shop("3F", "north-wc", "北连廊卫生间", "wc", -43, -88, 4);
  shop("3F", "north-cafe", "北连廊咖啡", "cafe", 48, -88, 8);
  shop("3F", "north-store", "北连廊商店", "shop", 90, -88, 6);
  shop("3F", "east-water", "东五饮水点", "water", 191, 74, 1, 1, 7, 4);
  shop("3F", "east-cafe", "东四咖啡", "cafe", 188, 224, 6, -1, 7, 4);
  shop("3F", "east-wc", "东四卫生间", "wc", 188, 212, 5, 1, 7, 4);
  shop("4F", "quiet", "中庭休息区", "lounge", -77, 34, 10, -1, 20);
  shop("4F", "dining", "南风餐厅", "food", -39, 34, 14, -1, 18);
  shop("4F", "kiosk", "自助查询", "kiosk", 0, 34, 1, -1);
  shop("4F", "bakery", "清晨面包房", "food", 38, 34, 6, -1, 17);
  shop("4F", "aid", "急救站 · AED", "pharmacy", 78, 34, 3, -1);
  for (const { floor: f, ref: r, wait, check, pos, bus } of stands) {
    add(
      f,
      "wait" + r,
      r + " 候机区",
      "wait",
      ...wait,
      "在登机口前的候机座席等候广播，留意电子屏与分组通知。",
      10,
      { ref: r },
    );
    add(
      f,
      "gate" + r,
      r + " 登机核验",
      "gate",
      ...check,
      "按分组排队，出示登机牌及所需证件。",
      3,
      { label: r, ref: r },
    );
    add(
      f,
      "board" + r,
      bus ? "摆渡车登机" : "经廊桥登机",
      "board",
      ...pos,
      bus
        ? "跟随工作人员乘摆渡车前往远机位。"
        : "通过廊桥，按机组指引进入客舱。",
      bus ? 7 : 3,
      { ref: r },
    );
  }
  return { points, areas };
}
export function plan(pref: Prefs) {
  const { points, areas } = layout(),
    intl = pref.gate.startsWith("A"),
    air = gateFloor(pref.gate),
    area = intl ? "A" : "B";
  const byId = (id: string) => points.find((p) => p.id === id)!;
  const steps: Step[] = [];
  let elapsed = 0,
    meters = 0,
    at: P | undefined;
  const hasCounter = !pref.online || pref.bag || intl;
  const bagOnly = pref.online && pref.bag && !intl;
  const side = intl ? 1 : -1;
  const banks = departureIslands(intl);
  const counters = points
    .filter(
      (p) =>
        p.f === "3F" &&
        p.group &&
        banks.includes(p.group) &&
        p.kind === (bagOnly ? "bag" : "checkin"),
    )
    .sort((a, b) => b.z - a.z || a.minutes - b.minutes);
  // A manual choice overrides the demo assignment, including for low desks.
  const bank = banks.includes(pref.counter)
    ? pref.counter
    : gateIslands[pref.gate];
  const counter =
    counters.find((p) => p.id === pref.counter) ??
    counters.find(
      (p) =>
        p.group === bank &&
        (bagOnly || pref.accessible === p.name.includes("低位")),
    )!;
  const targetX = hasCounter ? counter.x : side * 22;
  const channel = lanes.reduce(
    (best, x, i) =>
      Math.abs(x * side - targetX) < Math.abs(lanes[best] * side - targetX)
        ? i
        : best,
    0,
  );
  const lane = side * lanes[channel];
  const secure = (p: Location) => airsideArea(p.f, p.x, p.z);
  const possible = (p: Location) =>
    secure(p)
      ? p.f === air && secure(p) === area
      : p.f === "3F" ||
        p.f === pref.origin ||
        (p.f === "1F" && (pref.origin === "B1" || pref.origin === "B2"));
  function stops(f: Floor) {
    return pref.stops
      .map(byId)
      .filter((p) => p?.optional && possible(p) && p.f === f);
  }
  function add(
    poi: Location,
    via: P[] = [],
    name = poi.name,
    next?: Floor,
    desc = poi.note,
  ) {
    const path: P[] = [...(at ? [at] : []), ...via, [poi.x, poi.z] as P].filter(
      ([x, z], i, a) => !i || x !== a[i - 1][0] || z !== a[i - 1][1],
    );
    let m = 0;
    for (let i = 1; i < path.length; i++)
      m += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    m /= unitsPerMetre;
    const start = elapsed;
    elapsed += m / (pref.accessible ? 48 : 68) + poi.minutes;
    meters += m;
    steps.push({ poi, path, m, start, end: elapsed, name, desc, next });
    if (next) {
      const arrival = byId(poi.group + next);
      at = [arrival.x, arrival.z];
    } else at = [poi.x, poi.z];
  }
  function transfer(f: Floor, to: Floor, groups: string[], aisle: number) {
    const options = groups
      .map((g) => byId(g + f))
      .filter(
        (p) =>
          p &&
          !pref.closed.includes(p.group!) &&
          (!(pref.accessible || pref.liftsOnly) || p.kind === "lift"),
      );
    if (!options.length) return false;
    const p = options[0];
    add(
      p,
      at![0] === p.x && at![1] === p.z
        ? []
        : [
            [at![0], aisle],
            [p.x, aisle],
          ],
      p.name + " → " + to,
      to,
      p.note + " 到达后前往" + titles[to] + "。",
    );
    return true;
  }
  function visit(f: Floor, aisle: number) {
    for (const p of stops(f).filter(
      (p) => !secure(p) && (f !== "3F" || p.z > 0),
    ))
      add(p, [
        [at![0], aisle],
        [p.x, aisle],
      ]);
  }
  const result = (error = "") => ({
    points,
    areas,
    steps,
    elapsed,
    meters,
    counters,
    counter,
    hasCounter,
    possible,
    air,
    intl,
    error,
  });
  // Keep the public entrance checkpoint separate from the later airside
  // screening. Each approach starts on its own side of the entrance barrier.
  const origin = pref.origin;
  const door = departureDoor(intl);
  const zone = intl ? "东" : "西";
  const [startId, screenId] = {
    B2: ["parking" + zone, "screen-parking" + zone],
    B1: ["metro", "screen-metro"],
    "1F": ["bus", "screen-bus"],
    "3F": ["taxi" + door, "screen" + door],
  }[origin];
  add(byId(startId));
  if (origin === "3F") add(byId("door" + door));
  add(byId(screenId));
  const blocked = "所需的直梯已停用。请恢复一部直梯或联系现场人员协助。";
  const edge = side * 112;
  if (origin === "3F") {
    // Cross the entrance concourse before leaving the door bank. The aisle
    // between the end kiosks leads past the public lift bank to the islands.
    add(byId("hall" + zone), [
      [at![0], 95],
      [edge, 95],
    ]);
  } else {
    const order = side < 0 ? ["1", "2"] : ["2", "1"];
    const groups = (pref.stairs ? ["T", "L"] : ["S", "L"]).flatMap((prefix) =>
      order.map((n) => prefix + n),
    );
    const aisle = publicAisle[origin];
    if (origin === "1F") {
      add(byId("bus-hall"), [[0, 95]]);
    }
    visit(origin, aisle);
    if (origin === "B2" || origin === "B1") {
      const direct = (pref.accessible || pref.liftsOnly) && !stops("1F").length;
      if (!transfer(origin, direct ? "3F" : "1F", groups, aisle))
        return result(blocked);
      if (!direct) visit("1F", publicAisle["1F"]);
    }
    if (
      origin === "1F" ||
      steps.at(-1)?.next === "1F" ||
      steps.at(-1)?.poi.f === "1F"
    ) {
      if (!transfer("1F", "3F", groups, publicAisle["1F"]))
        return result(blocked);
    }
  }
  visit("3F", publicAisle["3F"]);
  // The longitudinal passage runs outside the entire bank. Enter and leave
  // the same side of the counter instead of walking through the bag belt.
  const center = islandX(counter.group!);
  const gap = hasCounter
    ? center + Math.sign(counter.x - center) * 9.5
    : side * 28.5;
  const approach: P[] = [
    [at![0], 70],
    [gap, 70],
  ];
  if (hasCounter) {
    const title = bagOnly
      ? "自助托运"
      : pref.online
        ? "证件核验"
        : counter.name.includes("低位")
          ? "低位值机"
          : "人工值机";
    add(
      counter,
      [...approach, [gap, counter.z]],
      counter.id + " " + title + (pref.bag && !bagOnly ? "与托运" : ""),
      undefined,
      counter.note +
        (pref.bag ? " 在此办理行李交运并保留行李凭条。" : " 无需托运。"),
    );
  }
  // Enter the correct queue through a break in the belt line. The shops
  // on the far side are served from the transverse aisle before security.
  const split = splitXs[channel] * side;
  const aisle: P[] = [
    ...(hasCounter ? [[gap, counter.z] as P] : approach),
    [gap, 11],
    [split, 11],
    [split, 0],
  ];
  for (const shop of stops("3F").filter((p) => !secure(p) && p.z < 0)) {
    add(shop, [...aisle, [shop.x, 0]]);
    aisle.splice(0, aisle.length, [shop.x, 0]);
  }
  aisle.push([lane, 0]);
  if (intl) {
    add(byId("custom" + channel), aisle);
    add(byId("exit" + channel));
  }
  const screening = byId("sec" + (intl ? "I" : "D") + (channel + 1));
  add(
    screening,
    intl ? [] : aisle,
    screening.name + (pref.accessible ? " · 无障碍通道" : ""),
    undefined,
    pref.accessible
      ? "请在宽通道入口示意工作人员，按现场指引完成检查。"
      : screening.note,
  );
  const eastSix = !intl && air === "4F";
  if (eastSix) {
    const options = [pref.stairs ? "T5" : "S5", "L7", "L8"]
      .map((g) => byId(g + "3F"))
      .filter(
        (p) =>
          !pref.closed.includes(p.group!) &&
          (!(pref.accessible || pref.liftsOnly) || p.kind === "lift"),
      );
    const up = options[0];
    if (!up) return result(blocked);
    add(up, walk("3F", "B", [lane, -37], [up.x, -96]), up.name + " → 4F", "4F");
  } else if (air !== "3F") {
    const lifts = intl ? ["L5", "L6"] : ["L3", "L4"];
    if (channel) lifts.reverse();
    const mover = (pref.stairs ? "T" : "S") + (intl ? "4" : "3");
    if (!transfer("3F", air, [mover, ...lifts], -37)) return result(blocked);
  }
  function via(p: Location) {
    const start: P = steps.at(-1)?.poi.kind === "security" ? [lane, -37] : at!;
    add(p, walk(air, area, start, [p.x, p.z]));
    const step = steps.at(-1)!;
    const branch =
      Math.abs(p.x) > 110
        ? (p.x > 0 ? "东" : "西") +
          (p.z < -38 ? "北" : p.z > 195 ? "南" : "") +
          "指廊"
        : "主厅";
    step.desc =
      "沿" + branch + "指引步行约 " + Math.round(step.m) + " 米。" + step.desc;
  }
  for (const p of stops(air).filter(secure)) via(p);
  const wait = byId("wait" + pref.gate);
  via(wait);
  add(byId("gate" + pref.gate));
  const board = byId("board" + pref.gate);
  if (pref.accessible) {
    const bus = board.name.startsWith("摆渡");
    add(
      { ...board, minutes: board.minutes + (bus ? 8 : 3) },
      [],
      bus ? "升降车协助登机" : "无台阶廊桥协助登机",
      undefined,
      "请在候机区提前联系航司，确认" +
        (bus ? "升降车" : "廊桥坡度和登机窄椅") +
        "可用。请提前向航司确认协助安排。",
    );
  } else add(board);
  return result();
}
export type Plan = ReturnType<typeof plan>;
