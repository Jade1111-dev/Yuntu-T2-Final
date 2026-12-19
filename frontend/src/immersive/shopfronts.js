// Adapted from RBCC 4770b7d, frontend/src/walk/shopfronts.js
// Fits the Retail galleries stalls of model_T2@358ee06. The origin of each
// shop spot is 3.44 m forward of its centre, facing out of the shop along +Z.
// These removable displays never modify the GLB, its atlas or collision data.
import * as T from "three";

const signs = {
  云间咖啡: ["CLOUD COFFEE", "#14362f", "#e5c391"],
  时序腕表: ["MERIDIAN", "#0a2034", "#f0cb89"],
  书与旅行: ["BOOKS & TRAVEL", "#224b63", "#e1dbad"],
  云锦精品: ["YUNJIN", "#26352c", "#f2da9e"],
  棠革皮具: ["TANG  ATELIER", "#492616", "#ffcb94"],
  花屿香妆: ["FLEUR", "#572d43", "#fbcab8"],
  旅行用品: ["TRAVEL GOODS", "#163551", "#ffbc76"],
  岭南茶点: ["LINGNAN  DIM SUM", "#612526", "#eccd85"],
  榕荫烧味: ["CANTON  ROAST", "#652b1d", "#ffd696"],
  南风餐厅: ["SOUTHERN  TABLE", "#274141", "#edc8a4"],
  清晨面包房: ["RISE  BAKERY", "#7a4b31", "#ffe0b7"],
  竹升面馆: ["BAMBOO  NOODLES", "#8a3925", "#ffe2af"],
};
const tau = 2 * Math.PI;
const cn = '"PingFang SC","Noto Sans CJK SC",sans-serif';
const serif = 'Georgia,"Times New Roman",serif';

// One bilingual fascia, two lightboxes, a price list, a counter strip and
// terminal screens share a single atlas tile, regardless of the branch count.
function paint(g, shop, tile) {
  const [title, ink, gold] = signs[shop.name];
  const cream = "#fff5df";
  function box(x, y, w, h, color) {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  }
  function line(color, width, ...points) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    for (let i = 0; i < points.length; i += 2)
      g.lineTo(points[i], points[i + 1]);
    g.stroke();
  }
  function text(value, x, y, font, color, align = "center") {
    g.font = font;
    g.textAlign = align;
    g.fillStyle = color;
    g.fillText(value, x, y);
  }
  function ring(x, y, r, color, w = 1) {
    g.beginPath();
    g.arc(x, y, r, 0, tau);
    g.lineWidth = w;
    g.strokeStyle = color;
    g.stroke();
  }
  function arc(x, y, r, from, to, color, w) {
    g.beginPath();
    g.arc(x, y, r, from, to);
    g.lineWidth = w;
    g.strokeStyle = color;
    g.stroke();
  }
  g.save();
  g.translate((tile % 2) * 1024, Math.floor(tile / 2) * 340);
  g.lineCap = "round";
  box(0, 0, 1024, 340, ink);
  const wash = g.createLinearGradient(0, 0, 0, 90);
  wash.addColorStop(0, "#0004");
  wash.addColorStop(0.3, "#ffffff0c");
  wash.addColorStop(1, "#0005");
  box(1, 1, 1022, 89, wash);
  for (const y of [6, 84]) box(5, y, 1014, 1.6, gold);
  for (const x of [78, 946]) {
    ring(x, 45, 17, gold);
    line(gold, 1.6, x - 23, 45, x, 35, x + 23, 45, x, 55, x - 23, 45);
    box(x - 3, 42, 6, 6, cream);
  }
  line(gold, 1, 512, 21, 512, 69);
  text(
    shop.name.split("").join(" "),
    483,
    62,
    "600 41px " + cn,
    cream,
    "right",
  );
  text(
    title,
    542,
    56,
    (title.length > 11 ? "27px " : "35px ") + serif,
    gold,
    "left",
  );

  // Backlit pictograms on the two outer bays. They deliberately contain
  // no brand claims, and resolve to the same offer list used at checkout.
  for (const side of [0, 1]) {
    g.save();
    g.translate(66 + 130 * side, 213);
    const bg = side ? gold : ink,
      fg = side ? ink : gold;
    const grad = g.createLinearGradient(-60, -115, 62, 115);
    grad.addColorStop(0, bg);
    grad.addColorStop(0.55, side ? cream : ink);
    grad.addColorStop(1, bg);
    box(-63, -121, 126, 242, grad);
    g.strokeStyle = fg;
    g.lineWidth = 0.9;
    g.strokeRect(-56, -113, 112, 226);
    arc(0, -1, 47, Math.PI, tau, fg, 0.8);
    line(fg, 0.8, -47, -1, -47, 66, 47, 66, 47, -1);
    text(shop.name, 0, -78, "600 15px " + cn, fg);
    text(title, 0, 92, "bold 9px " + serif, fg);
    g.translate(0, 7);
    if (shop.category === "watch") {
      for (const y of [-52, 21]) {
        box(-13, y, 26, 31, fg);
        for (let j = 0; j < 6; j++) box(-12, y + j * 5, 24, 1, bg);
      }
      box(31, -5, 6, 10, fg);
      ring(0, 0, 31, fg, 4);
      ring(0, 0, 27, fg);
      for (let i = 0; i < 12; i++) {
        line(fg, i % 3 ? 1.5 : 3, 0, -24, 0, -20);
        g.rotate(tau / 12);
      }
      line(fg, 2, -13, -8, 0, 0, 15, -11);
      line(fg, 1, 0, 0, -7, 18);
      ring(0, 0, 2, fg, 2);
    } else if (shop.category === "luxury") {
      arc(0, -6, 16, Math.PI, tau, fg, 4);
      const bag = new Path2D("M-27 -8H27L34 31H-34Z");
      g.fillStyle = fg;
      g.fill(bag);
      line(bg, 1, -27, -7, 0, 13, 27, -7);
      box(-5, 8, 10, 7, bg);
      box(-2, 10, 4, 3, fg);
    } else if (shop.category === "beauty") {
      box(-10, -31, 20, 10, fg);
      box(-6, -19, 12, 6, fg);
      box(-22, -11, 44, 48, fg);
      box(-18, -8, 36, 41, bg);
      box(-14, 1, 28, 20, fg);
      text("F", 0, 17, "italic 19px " + serif, bg);
      line(fg, 1, 26, 14, 33, -11, 29, -23);
      for (const x of [25, 33, 37]) ring(x, x - 48, 4, fg);
    } else if (shop.category === "food" || shop.category === "coffee") {
      const mug = shop.category === "coffee";
      if (mug) arc(22, 6, 10, -tau / 4, tau / 4, fg, 3);
      arc(0, -2, mug ? 23 : 32, 0, Math.PI, fg, 3);
      line(fg, 3, -32, 31, 32, 31);
      line(fg, 3, mug ? -23 : -32, -2, mug ? 23 : 32, -2);
      for (const x of [-12, 0, 12]) line(fg, 2, x, -10, x - 3, -18, x + 1, -25);
      if (!mug) for (const y of [0, 6]) line(fg, 1.7, 12, -8, 35, -27 + y);
    } else if (shop.category === "book") {
      line(fg, 3, -34, -20, 0, -12, 34, -20, 34, 20, 0, 28, -34, 20, -34, -20);
      line(fg, 2, 0, -12, 0, 28);
      for (const y of [-10, -3, 4, 11])
        for (const x of [-1, 1]) line(fg, 1.4, 7 * x, y + 5, 27 * x, y);
    } else {
      line(fg, 3, -10, -18, -10, -32, 10, -32, 10, -18);
      box(-20, -17, 40, 44, fg);
      for (let x = -12; x <= 12; x += 8) box(x, -12, 1, 34, bg);
      for (const x of [-12, 12]) ring(x, 31, 2, fg, 3);
    }
    g.restore();
  }

  box(264, 92, 424, 244, ink);
  text("精选", 294, 137, "600 24px " + cn, gold, "left");
  text("SELECTION", 657, 137, "23px " + serif, gold, "right");
  line(gold, 1.4, 291, 155, 661, 155);
  shop.items.forEach(({ name, price }, i) => {
    const y = 196 + i * 49;
    text(name, 294, y, "500 26px " + cn, cream, "left");
    text("¥ " + price, 657, y, "bold 25px " + serif, gold, "right");
  });
  box(693, 93, 328, 36, ink);
  for (const y of [95, 126]) box(693, y, 328, 1, gold);
  text(title, 857, 117, "bold 16px " + serif, gold);
  box(693, 133, 213, 158, "#161b25");
  box(703, 143, 193, 138, ink);
  for (let i = 0; i < 4; i++) arc(780, 188, 9 + i * 10, -0.85, 0.85, cream, 4);
  text("收银台", 799, 255, "600 22px " + cn, gold);
  // Recessed lightboxes above the stock on the back wall.
  const halo = g.createRadialGradient(960, 155, 0, 960, 155, 48);
  halo.addColorStop(0, cream);
  halo.addColorStop(1, gold);
  box(910, 141, 108, 27, halo);
  g.restore();
}

// Coordinates are measured from the original shop POI. Small offsets keep
// the front panels in front of the old generic plaques at shallow angles.
function panels(tile) {
  const vertices = [],
    uv = [],
    indices = [];
  function panel(x, y, z, w, h, u, v, uw, vh) {
    const base = vertices.length / 3;
    for (const [i, j] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]) {
      vertices.push(x + (i - 0.5) * w, y + (j - 0.5) * h, z);
      uv.push(
        ((tile % 2) * 1024 + u + i * uw) / 2048,
        1 - (Math.floor(tile / 2) * 340 + v + (1 - j) * vh) / 2048,
      );
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  panel(0, 4.93, 0.105, 14.99, 1.145, 3, 3, 1018, 84);
  for (const s of [-1, 1])
    panel(s * 6.02, 2.14, 0.207, 2.08, 4.13, s < 0 ? 5 : 135, 94, 122, 238);
  panel(0, 3, -5.245, 3.76, 2.13, 266, 94, 420, 240);
  panel(0, 0.61, -0.093, 9.65, 0.92, 695, 94, 324, 34);
  for (let j = -2; j <= 2; j++)
    panel(j * 1.64, 1.41, -0.307, 0.651, 0.493, 694, 134, 211, 156);
  for (const side of [-1, 1]) {
    for (const y of [1.73, 2.35, 2.97, 3.59])
      panel(side * 4.35, y, -5.424, 4.76, 0.027, 916, 145, 96, 16);
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
  g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  return g;
}

// Low-poly counter stock is merged once for each category. Per-store geometry
// and lights would be expensive here because the mirrored floor draws twice.
function merchandise(category) {
  const box = new T.BoxGeometry(),
    tube = new T.CylinderGeometry(0.5, 0.5, 1, 16);
  const handle = new T.TorusGeometry(0.5, 0.055, 5, 14, Math.PI);
  const positions = [],
    colors = [],
    indices = [],
    normals = [];
  const point = new T.Vector3(),
    color = new T.Color();
  function part(shape, tint, x, y, z, w, h, d, turn = false) {
    const base = positions.length / 3;
    const { position, normal } = shape.attributes;
    color.set(tint);
    const scale = new T.Vector3(w, h, d);
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i);
      const u = w * point.x,
        v = h * point.y,
        q = d * point.z;
      positions.push(x + u, y + (turn ? -q : v), z + (turn ? v : q));
      point.fromBufferAttribute(normal, i).divide(scale).normalize();
      normals.push(
        point.x,
        turn ? -point.z : point.y,
        turn ? point.y : point.z,
      );
      colors.push(color.r, color.g, color.b);
    }
    for (const idx of shape.index.array) indices.push(base + idx);
  }
  const gold = 0xe8bb78,
    cream = 0xffefdc,
    black = 0x22202a;
  const palette = [0xb0553e, 0x2a5049, 0xb68b53, 0x865971, 0x465570, 0x95462e];
  // Stock the original shelves. Tea tins, bags, book spines and fragrance
  // boxes have different proportions; the light strip is part of the atlas.
  for (const sign of [-1, 1]) {
    for (let row = 0; row < 3; row++) {
      const shelf = 1.768 + row * 0.62;
      for (let col = 0; col < 8; col++) {
        const x = sign * (2.36 + col * 0.56);
        const accent = palette[(col + row * 2) % palette.length];
        const h = 0.29 + 0.05 * ((col + row) % 3);
        if (category === "luxury") {
          part(box, accent, x, shelf + 0.125, -5.7, 0.385, 0.25, 0.205);
          part(handle, accent, x, shelf + 0.244, -5.7, 0.2, 0.208, 0.21);
          part(box, gold, x, shelf + 0.126, -5.584, 0.052, 0.043, 0.015);
        } else if (category === "coffee" || category === "food") {
          if (col % 3 === 2 && row === 1) continue;
          part(tube, accent, x, shelf + h * 0.5, -5.72, 0.26, h, 0.26);
          part(tube, gold, x, shelf + h, -5.72, 0.275, 0.03, 0.275);
          part(box, cream, x, shelf + h * 0.47, -5.585, 0.12, 0.11, 0.015);
        } else {
          part(box, accent, x, shelf + h * 0.5, -5.7, 0.204, h, 0.25);
          part(box, gold, x, shelf + h * 0.38, -5.567, 0.124, 0.062, 0.014);
          part(
            box,
            col % 3 ? cream : gold,
            x + sign * 0.174,
            shelf + 0.137,
            -5.7,
            0.113,
            0.274,
            0.23,
          );
        }
      }
    }
  }
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 1.64,
      z = -0.5;
    const accent = palette[i];
    const block = (tint, offset, h, w, size, depth) =>
      part(box, tint, x + offset, h, z, w, size, depth);
    block(black, 0, 1.203, 0.73, 0.076, 0.52);
    block(gold, 0, 1.246, 0.72, 0.012, 0.51);
    if (category === "watch") {
      block(cream, 0, 1.39, 0.36, 0.28, 0.22);
      block(accent, 0, 1.47, 0.126, 0.43, 0.23);
      part(tube, gold, x, 1.48, z + 0.127, 0.275, 0.065, 0.275, true);
      part(tube, black, x, 1.48, z + 0.163, 0.23, 0.012, 0.23, true);
      part(box, gold, x, 1.515, z + 0.17, 0.014, 0.084, 0.01);
      part(box, gold, x + 0.032, 1.48, z + 0.17, 0.075, 0.013, 0.01);
    } else if (category === "luxury") {
      const w = i % 2 ? 0.39 : 0.5;
      block(accent, 0, 1.425, w, 0.35, 0.24);
      part(handle, accent, x, 1.594, z, w * 0.57, 0.35, 0.36);
      part(box, gold, x, 1.45, z + 0.126, 0.066, 0.048, 0.02);
    } else if (category === "beauty") {
      for (const j of [-1, 0, 1]) {
        const h = j === 0 ? 0.31 : 0.21;
        block(j ? accent : cream, j * 0.19, 1.25 + h / 2, 0.155, h, 0.12);
        block(gold, j * 0.19, 1.28 + h, 0.08, 0.06, 0.08);
        part(
          box,
          j ? cream : accent,
          x + j * 0.19,
          1.25 + h / 2,
          z + 0.065,
          0.095,
          0.085,
          0.014,
        );
      }
    } else if (category === "coffee" || category === "food") {
      const coffee = category === "coffee";
      part(tube, cream, x, 1.265, z, 0.49, 0.03, 0.49);
      part(
        tube,
        coffee ? accent : gold,
        x,
        1.36,
        z,
        coffee ? 0.22 : 0.39,
        0.16,
        coffee ? 0.22 : 0.39,
      );
      part(
        tube,
        coffee ? 0x603526 : cream,
        x,
        1.44,
        z,
        coffee ? 0.19 : 0.34,
        0.008,
        coffee ? 0.19 : 0.34,
      );
      if (coffee) part(handle, accent, x + 0.102, 1.345, z, 0.13, 0.118, 0.24);
      else
        for (const a of [-1, 0, 1])
          part(
            tube,
            0xe5b995,
            x + a * 0.085,
            1.47,
            z + a * 0.056,
            0.09,
            0.06,
            0.09,
          );
    } else if (category === "book") {
      for (let j = 0; j < 5; j++)
        block(
          j % 2 ? accent : cream,
          (j - 2) * 0.078,
          1.44,
          0.077,
          0.38 - 0.02 * (j % 3),
          0.23,
        );
    } else {
      block(accent, 0, 1.45, 0.29, 0.39, 0.19);
      part(handle, black, x, 1.64, z, 0.16, 0.14, 0.19);
      for (let j = -2; j < 3; j++)
        part(box, black, x + 0.051 * j, 1.45, z + 0.096, 0.008, 0.31, 0.009);
    }
  }
  for (const shape of [box, tube, handle]) shape.dispose();
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
  g.setAttribute("normal", new T.Float32BufferAttribute(normals, 3));
  g.setIndex(indices);
  return g;
}

export function shopfronts(scene, spots, pois) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2048;
  const g = canvas.getContext("2d");
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  const signMaterial = new T.MeshBasicMaterial({ map, toneMapped: false });
  const stockMaterial = new T.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.45,
    metalness: 0.12,
  });
  const layouts = new Map(),
    stocks = new Map(),
    stores = [];
  for (const [id, shop] of Object.entries(pois)) {
    const spot = spots[id];
    if (!layouts.has(shop.name)) {
      const tile = layouts.size;
      paint(g, shop, tile);
      layouts.set(shop.name, panels(tile));
    }
    if (!stocks.has(shop.category))
      stocks.set(shop.category, merchandise(shop.category));
    const front = new T.Mesh(layouts.get(shop.name), signMaterial);
    const products = new T.Mesh(stocks.get(shop.category), stockMaterial);
    front.position.set(spot.x, 0, spot.y);
    front.rotation.y = -spot.a;
    front.add(products);
    front.visible = false;
    scene.add(front);
    stores.push({ spot, front, products });
  }
  return function update(floor, camera, playing) {
    const { x, z } = camera.position;
    for (const { spot, front, products } of stores) {
      const d2 = (x - spot.x) ** 2 + (z - spot.y) ** 2;
      front.visible = !playing && floor === spot.f && d2 < 150 * 150;
      products.visible = d2 < 42 * 42;
    }
  };
}
