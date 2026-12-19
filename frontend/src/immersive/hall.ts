import * as T from "three";
import survey from "./projection.json";

type Point = [number, number, number];

// Decorative fixtures share a single pre-lit vertex buffer per room. Coordinates
// are in the local frame of the model, independent of Live's distance scale.
function fittings(parent: T.Object3D) {
  const vertices: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  const paint = new T.Color();
  function quad(
    a: Point,
    b: Point,
    c: Point,
    d: Point,
    ink: number,
    bottom = 1,
    top = bottom,
  ) {
    const start = vertices.length / 3;
    vertices.push(...a, ...b, ...c, ...d);
    paint.setHex(ink);
    for (const k of [bottom, bottom, top, top])
      colors.push(paint.r * k, paint.g * k, paint.b * k);
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    ink: number,
  ) {
    const l = x - w / 2,
      r = x + w / 2,
      b = y - h / 2,
      t = y + h / 2,
      f = z + d / 2,
      k = z - d / 2;
    quad([l, b, f], [r, b, f], [r, t, f], [l, t, f], ink, 0.78, 1);
    quad([l, b, k], [r, b, k], [r, t, k], [l, t, k], ink, 0.58, 0.76);
    quad([l, b, k], [l, b, f], [l, t, f], [l, t, k], ink, 0.49, 0.72);
    quad([r, b, k], [r, b, f], [r, t, f], [r, t, k], ink, 0.6, 0.92);
    quad([l, t, k], [r, t, k], [r, t, f], [l, t, f], ink, 1.18);
    quad([l, b, k], [r, b, k], [r, b, f], [l, b, f], ink, 0.58);
  }
  function finish() {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute(
      "position",
      new T.Float32BufferAttribute(vertices, 3),
    );
    geometry.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    parent.add(
      new T.Mesh(
        geometry,
        new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }),
      ),
    );
  }
  return { box, quad, finish };
}

type Builder = ReturnType<typeof fittings>;
function enamel(
  parent: T.Object3D,
  width: number,
  height: number,
  y: number,
  z: number,
  gate?: string,
) {
  const page = document.createElement("canvas");
  page.width = 2048;
  page.height = Math.round((page.width * height) / width);
  const g = page.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, page.height);
  sky.addColorStop(0, "#233953");
  sky.addColorStop(0.38, "#10253d");
  sky.addColorStop(1, "#0c192b");
  g.fillStyle = sky;
  g.fillRect(0, 0, page.width, page.height);
  const gold = "#ffcf49";
  function label(
    text: string,
    x: number,
    y: number,
    size: number,
    color = "#fff",
    bold = 600,
  ) {
    g.fillStyle = color;
    g.font =
      bold +
      " " +
      size +
      'px "Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif';
    g.fillText(text, x, y);
  }
  if (gate) {
    g.fillStyle = gold;
    g.fillRect(0, 0, 30, page.height);
    label("登机口", 118, 412, 130);
    label("GATE", 118, 554, 109, "#b2d1e6");
    label(gate, 614, 626, 566, gold, 700);
  } else {
    // Straight ahead is the public concourse. The island assignment is
    // provided by the trip, so the permanent sign has no hard-coded desk.
    g.fillStyle = gold;
    g.beginPath();
    g.moveTo(218, 69);
    g.lineTo(345, 198);
    g.lineTo(309, 234);
    g.lineTo(245, 171);
    g.lineTo(245, 340);
    g.lineTo(191, 340);
    g.lineTo(191, 171);
    g.lineTo(127, 234);
    g.lineTo(91, 198);
    g.closePath();
    g.fill();
    g.fillRect(426, 64, 4, page.height - 128);
    g.fillStyle = "#61829d";
    g.fillRect(1358, 64, 4, page.height - 128);
    g.save();
    g.translate(623, 219);
    g.rotate(-0.42);
    g.fillStyle = "#fff";
    g.fill(
      new Path2D(
        "M -128 8 L -165 -48 L -144 -48 L -95 -18 L -45 -18 L -99 -124 L -69 -124 L 28 -18 L 107 -18 Q 162 -16 166 0 Q 164 17 107 18 L 28 18 L -70 120 L -99 120 L -47 18 L -104 18 Q -126 18 -128 8",
      ),
    );
    g.restore();
    label("出发", 839, 218, 164);
    label("Departures", 842, 319, 86, "#e0efff", 500);
    g.fillStyle = gold;
    g.beginPath();
    g.roundRect(1454, 168, 144, 119, 16);
    g.fill();
    g.lineWidth = 15;
    g.strokeStyle = gold;
    g.beginPath();
    g.roundRect(1499, 136, 55, 48, 8);
    g.stroke();
    g.fillRect(1430, 309, 192, 16);
    g.fillStyle = "#122842";
    g.fillRect(1484, 169, 10, 117);
    g.fillRect(1558, 169, 10, 117);
    label("值机", 1664, 216, 148);
    label("Check-in", 1665, 318, 77, "#e0efff", 500);
  }
  const texture = new T.CanvasTexture(page);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const screen = new T.Mesh(
    new T.PlaneGeometry(width, height),
    new T.MeshBasicMaterial({ map: texture }),
  );
  screen.position.set(0, y, z);
  parent.add(screen);
}

// Reeded timber wave under the vaulted roof, suspended on tie rods. Keeping
// the centre clear preserves the G10 approach and the original island markers.
function canopy({ box, quad }: Builder) {
  const h = (x: number) => 8.31 + 2.55 * (x / 13) ** 2;
  const span = 13,
    bays = 52;
  for (let i = 0; i < bays; i++) {
    const a = -span + i * 0.5,
      b = a + 0.5,
      y = h(a),
      v = h(b);
    quad(
      [a, y, 151],
      [b, v, 151],
      [b, v, 142],
      [a, y, 142],
      0x533d31,
      0.55,
      0.83,
    );
    quad(
      [a, y - 0.11, 142],
      [b, v - 0.11, 142],
      [b, v + 0.17, 142],
      [a, y + 0.17, 142],
      0x6c5142,
    );
    const color = [0xc58b52, 0x9c6838, 0xb87c49, 0xc58d59][i % 4];
    for (let j = 0; j < 2; j++) {
      const x = a + 0.125 + j * 0.25;
      box(x, h(x) - 0.18, 146.5, 0.182, 0.3, 9, color);
    }
    quad(
      [a, y - 0.37, 142],
      [b, v - 0.37, 142],
      [b, v - 0.247, 142],
      [a, y - 0.247, 142],
      0xfff4cc,
      1.15,
    );
    quad(
      [a, y - 0.24, 142],
      [b, v - 0.24, 142],
      [b, v - 0.16, 142],
      [a, y - 0.16, 142],
      0x243f55,
    );
    quad(
      [a, y - 0.1, 151.04],
      [b, v - 0.1, 151.04],
      [b, v + 0.16, 151.04],
      [a, y + 0.16, 151.04],
      0xc79463,
    );
  }
  for (const x of [-11, -7, -3, 3, 7, 11]) {
    for (const z of [143, 150])
      box(x, (25 + h(x)) / 2, z, 0.047, 25 - h(x), 0.047, 0x99a1ae);
    box(x, h(x) - 0.37, 146.5, 0.12, 0.12, 8.8, 0xfff8df);
  }
  for (const x of [-3.45, 3.45]) {
    box(x, (6 + h(x)) / 2, 149, 0.073, h(x) - 6, 0.073, 0x34465b);
    box(x, 6.1, 149, 0.2, 0.18, 0.25, 0x516376);
  }
  box(0, 5.06, 149, 9.22, 1.98, 0.34, 0x132b43);
  box(0, 5.06, 149.176, 9.14, 1.89, 0.026, 0x496071);
  box(0, 4.06, 149, 9.16, 0.04, 0.308, 0xc2a16d);
  box(0, 4.035, 149.079, 8.87, 0.028, 0.089, 0xffecbe);
}

function garden(parent: T.Object3D, parts: Builder, x: number, z: number) {
  // Circular timber seat, steel foot, glazed stone bowl, soil and soft
  // foot shadow. Each leaf is a separate curved, folded blade with lighter
  // outer tips. A deterministic phyllotaxis avoids visible repeated clumps.
  const { quad } = parts;
  const tau = Math.PI * 2;
  const polar = (a: number, r: number, h: number): Point => [
    x + r * Math.cos(a),
    h,
    z + r * Math.sin(a),
  ];
  function ring(
    lo: number,
    hi: number,
    r: number,
    s: number,
    ink: number,
    slats = false,
  ) {
    for (let i = 0; i < 64; i++) {
      const a = (i * tau) / 64,
        b = ((i + (slats ? 0.94 : 1)) * tau) / 64;
      const shade = slats
        ? 0.86 + 0.12 * Math.cos(i * 47)
        : 0.75 + 0.2 * Math.sin(a + 0.34);
      quad(
        polar(a, r, lo),
        polar(b, r, lo),
        polar(b, s, hi),
        polar(a, s, hi),
        ink,
        shade * 0.78,
        shade * 1.21,
      );
    }
  }
  ring(0.014, 0.13, 1.25, 1.27, 0x2d3c49);
  ring(0.13, 0.416, 1.28, 1.47, 0xc3ccc8);
  ring(0.39, 0.42, 1.47, 1.476, 0xffdda2);
  ring(0.42, 0.485, 1.55, 1.55, 0x9c643d, true);
  ring(0.485, 0.493, 1.55, 0.93, 0xe1a66c, true);
  ring(0.49, 0.77, 0.91, 1, 0xfff8e8);
  ring(0.763, 0.803, 1, 1.002, 0xc29155);
  ring(0.803, 0.8, 1, 0.94, 0xeac083);
  ring(0.768, 0.77, 1, 0, 0x392b23);
  const sheet = document.createElement("canvas");
  sheet.width = sheet.height = 128;
  const ctx = sheet.getContext("2d")!;
  const radial = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  radial.addColorStop(0, "#081728df");
  radial.addColorStop(0.5, "#071932af");
  radial.addColorStop(0.68, "#0b1d392e");
  radial.addColorStop(1, "#03132600");
  ctx.fillStyle = radial;
  ctx.fillRect(0, 0, 128, 128);
  const shadow = new T.Mesh(
    new T.PlaneGeometry(4.7, 4.7),
    new T.MeshBasicMaterial({
      map: new T.CanvasTexture(sheet),
      transparent: true,
      depthWrite: false,
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(x, 0.018, z);
  parent.add(shadow);
  for (let m = 0; m < 88; m++) {
    const a = m * 2.39996 + x,
      tall = m < 24;
    const color = [0x2c7150, 0x499151, 0x21745a, 0x376e38, 0x72a74d, 0x438c60][
      m % 6
    ];
    const start = tall ? 0.2 : 0.55;
    const length = (0.7 + 0.21 * Math.sin(a * 77)) * (tall ? 1.58 : 0.88);
    const height = tall
      ? 1.7 + 0.66 * Math.sin(a * 3.53)
      : 0.32 + 0.28 * Math.cos(a * 5.83);
    const point = (k: number, side: number): Point => {
      const width =
        side * Math.sin(Math.PI * k) ** 0.69 * (tall ? 0.129 : 0.114);
      const p = polar(
        a,
        start + length * k * k,
        0.77 + k * height + Math.sin(k * Math.PI) * (tall ? 0.54 : 0.45),
      );
      p[0] += width * Math.sin(a);
      p[1] += Math.abs(width) * 0.46;
      p[2] -= width * Math.cos(a);
      return p;
    };
    for (let j = 0; j < 7; j++) {
      const f = j / 7,
        t = (j + 1) / 7;
      for (const side of [-1, 1]) {
        const shade = side < 0 ? 0.77 : 1.08;
        quad(
          point(f, 0),
          point(f, side),
          point(t, side),
          point(t, 0),
          color,
          shade * (0.34 + f),
          shade * (0.34 + t),
        );
      }
    }
  }
}

function departures() {
  const group = new T.Group();
  group.name = "42 · Departure concourse";
  group.position.x = survey.doors["42"];
  const parts = fittings(group);
  canopy(parts);
  enamel(group, 9, 1.78, 5.06, 149.195);
  for (const side of [-1, 1]) garden(group, parts, side * 6.29, 154.46);
  parts.finish();
  return group;
}

function boarding() {
  const group = new T.Group();
  const [, x, z, heading] = survey.gates.B155;
  group.name = "B155 · Boarding counter";
  group.position.set(x, 0, z);
  group.rotation.y = -heading;
  const { box, finish } = fittings(group);
  box(0, 3.5, -4.16, 4.98, 2.04, 0.2, 0x233947);
  enamel(group, 4.87, 1.936, 3.5, -4.052, "B155");
  for (const i of [-1, 1])
    box(i * 2.18, 6.25, -4.16, 0.056, 3.5, 0.069, 0x6b7c86);
  box(0, 2.487, -4.12, 4.88, 0.033, 0.11, 0xfff1c9);
  box(0, 0.613, -3.678, 4.96, 0.95, 0.102, 0x453023);
  for (let k = -30; k <= 30; k++)
    box(k * 0.08, 0.63, -3.604, 0.067, 0.93, 0.062, 0x9f6d4a);
  box(0, 1.1, -3.595, 5, 0.028, 0.092, 0xffdf99);
  box(0, 1.13, -3.605, 5, 0.041, 0.07, 0x394459);
  finish();
  return group;
}

// Window seating lies outside the path to the lift. Local +X is south,
// and the lightbox is mounted flush to the lift's blank west elevation.
function lounge() {
  const room = new T.Group();
  room.name = "2F · Airside seating";
  room.position.set(-270, 0, -97);
  room.rotation.y = -Math.PI / 2;
  const kit = fittings(room),
    { box, quad } = kit;
  const atlas = document.createElement("canvas");
  atlas.width = 768;
  atlas.height = 1280;
  const g = atlas.getContext("2d")!;
  const wash = g.createLinearGradient(0, 0, 170, 1280);
  for (const [p, c] of [
    [0, "#072553"],
    [0.37, "#0077a4"],
    [0.68, "#57c5dd"],
    [0.86, "#ffd79e"],
    [1, "#23405c"],
  ] as const)
    wash.addColorStop(p, c);
  g.fillStyle = wash;
  g.fillRect(0, 0, 768, 1280);
  g.fillStyle = "#fff";
  g.font = '600 138px "PingFang SC", sans-serif';
  g.fillText("广州", 60, 218);
  g.font = "600 71px Arial";
  g.fillText("GUANGZHOU", 66, 313);
  g.fillStyle = "#ffe8b3";
  g.beginPath();
  g.arc(251, 763, 139, 0, 2 * Math.PI);
  g.fill();
  for (let i = 0; i < 34; i++) {
    g.fillStyle = i % 2 ? "#32779b" : "#30658b";
    g.fillRect(i * 24, 891 + 85 * Math.sin(i * 3.62), 38, 296);
  }
  g.strokeStyle = "#f7f5e2";
  g.lineWidth = 7;
  g.beginPath();
  g.moveTo(525, 387);
  g.lineTo(525, 565);
  g.stroke();
  for (let i = 0; i < 20; i++) {
    g.beginPath();
    g.moveTo(525 + 65 * Math.sin(i * 0.314), 555);
    g.quadraticCurveTo(
      525 + 51 * Math.sin(i * 0.314 + 2.2),
      785,
      525 - 112 * Math.sin(i * 0.314),
      1094,
    );
    g.stroke();
  }
  g.fillStyle = "#163f69";
  g.fillRect(0, 1075, 768, 205);
  for (let i = 0; i < 4; i++) {
    g.beginPath();
    g.moveTo(-30, 1030 + i * 24);
    g.bezierCurveTo(270, 926 + i * 28, 386, 1234 + i * 21, 820, 962 + i * 17);
    g.strokeStyle = ["#ffcf7e", "#ffefcf", "#21aaca", "#327694"][i];
    g.lineWidth = 42;
    g.stroke();
  }
  g.fillStyle = "#fff";
  g.font = "bold 72px Arial";
  g.fillText("CAN   /   T2", 65, 1231);
  const texture = new T.CanvasTexture(atlas);
  texture.colorSpace = T.SRGBColorSpace;
  const face = new T.Mesh(
    new T.PlaneGeometry(2.55, 4.25),
    new T.MeshBasicMaterial({ map: texture }),
  );
  face.position.set(-5, 2.53, 2.617);
  room.add(face);
  box(-5, 2.53, 2.54, 2.73, 4.44, 0.128, 0x142d48);
  for (const x of [-6.32, -3.68])
    box(x, 2.53, 2.607, 0.04, 4.35, 0.04, 0xffe3aa);
  const shadow = document.createElement("canvas");
  shadow.width = shadow.height = 96;
  const s = shadow.getContext("2d")!;
  const shade = s.createRadialGradient(48, 48, 0, 48, 48, 48);
  shade.addColorStop(0, "#03132ad9");
  shade.addColorStop(0.58, "#0b244890");
  shade.addColorStop(1, "#05192e00");
  s.fillStyle = shade;
  s.fillRect(0, 0, 96, 96);
  const mat = new T.MeshBasicMaterial({
    map: new T.CanvasTexture(shadow),
    transparent: true,
    depthWrite: false,
  });
  const geo = new T.PlaneGeometry(5.8, 1.67);
  function bench(x: number, z: number) {
    const cast = new T.Mesh(geo, mat);
    cast.rotation.x = -Math.PI / 2;
    cast.position.set(x, 0.018, z);
    room.add(cast);
    box(x, 0.325, z, 3.65, 0.11, 0.128, 0x667486);
    for (const side of [-1, 1]) {
      box(x + side * 1.16, 0.18, z, 0.12, 0.35, 0.137, 0x627082);
      box(x + side * 1.16, 0.054, z, 0.18, 0.086, 0.8, 0xb3c1c5);
    }
    for (let i = -2; i <= 2; i++) {
      const a = x + i * 0.74;
      box(a, 0.4, z, 0.69, 0.07, 0.6, 0x95a3ab);
      box(a, 0.463, z + 0.025, 0.665, 0.092, 0.539, 0x275076);
      for (const u of [-1, 1]) {
        const b = a + 0.33 * u;
        quad(
          [a, 0.45, z - 0.15],
          [b, 0.45, z - 0.15],
          [b, 0.96, z - 0.29],
          [a, 1.036, z - 0.31],
          0x12365d,
          0.76,
          1.3,
        );
        quad(
          [a, 0.989, z - 0.293],
          [b, 0.937, z - 0.28],
          [b, 0.96, z - 0.29],
          [a, 1.036, z - 0.31],
          0x6f8ca4,
        );
      }
    }
    for (let i = 0; i < 6; i++) {
      const a = x + (i - 2.5) * 0.74;
      box(a, 0.527, z - 0.134, 0.049, 0.301, 0.055, 0xd2dce1);
      box(a, 0.675, z, 0.057, 0.052, 0.47, 0xb48155);
    }
  }
  bench(-5.33, 11.2);
  bench(7.02, 10.83);
  bench(-7.6, 5.46);
  bench(7.4, 5.46);
  for (const x of [-2.48, 9.84]) {
    const leaves = new T.Group();
    leaves.position.set(x, 0, 11.3);
    leaves.scale.setScalar(0.62);
    const branch = fittings(leaves);
    garden(leaves, branch, 0, 0);
    branch.finish();
    room.add(leaves);
  }
  kit.finish();
  return room;
}

export function hall(scene: T.Scene) {
  const entry = departures(),
    centre = entry.position.clone().setZ(150),
    gate = boarding();
  const waiting = lounge();
  scene.add(entry, gate, waiting);
  return (level: number, camera: T.PerspectiveCamera) => {
    entry.visible =
      level === 3 && camera.position.distanceToSquared(centre) < 90 * 90;
    gate.visible = level === 4;
    waiting.visible =
      level === 2 &&
      camera.position.distanceToSquared(waiting.position) < 110 * 110;
  };
}
