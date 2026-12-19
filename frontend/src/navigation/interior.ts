// The floor models are cut away from above. Only close the roof and add
// passenger-facing wayfinding when the camera is inside the terminal.
import * as T from "three";
import { Builder } from "../indoor/architecture";
import { floorOutline } from "../indoor/terminal";
import type { View } from "./Scene";

function ceiling(outline: number[][], height: number, garage: boolean) {
  const shape = new T.Shape(outline.map(([x, z]) => new T.Vector2(x, -z)));
  const tile = document.createElement("canvas");
  tile.width = tile.height = 512;
  const c = tile.getContext("2d")!;
  c.fillStyle = garage ? "#96a3af" : "#dbe1e6";
  c.fillRect(0, 0, 512, 512);
  c.fillStyle = garage ? "#7d8f9e" : "#bdc7ce";
  for (let i = 0; i < 512; i += 64) c.fillRect(i, 0, 3, 512);
  for (let j = 0; j < 512; j += 256) {
    c.fillRect(0, j, 512, 4);
    c.fillStyle = "#657787";
    c.fillRect(231, j + 30, 50, 192);
    c.fillStyle = "#ffffff";
    c.shadowBlur = 48;
    c.shadowColor = "#ffffff";
    c.fillRect(235, j + 34, 42, 184);
    c.shadowBlur = 0;
    c.fillStyle = garage ? "#7d8f9e" : "#bdc7ce";
  }
  const map = new T.CanvasTexture(tile);
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.repeat.set(1 / 9, 1 / 16);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  const roof = new T.Mesh(
    new T.ShapeGeometry(shape),
    new T.MeshBasicMaterial({ map, side: T.BackSide }),
  );
  roof.rotation.x = -Math.PI / 2;
  roof.position.y = height;
  return roof;
}

function placard(title: string, subtitle: string, bg: string) {
  const board = document.createElement("canvas");
  board.width = 1024;
  board.height = 204;
  const c = board.getContext("2d")!;
  c.fillStyle = bg;
  c.fillRect(0, 0, 1024, 204);
  c.textBaseline = "middle";
  c.textAlign = "center";
  c.fillStyle = "#ffdb58";
  c.font = "bold 144px sans-serif";
  c.fillText("↑", 108, 95);
  c.fillRect(210, 31, 3, 142);
  c.fillStyle = "#fff";
  c.font = "bold 91px sans-serif";
  c.fillText(title, 610, 76, 742);
  c.font = "bold 44px sans-serif";
  c.fillText(subtitle, 610, 157, 730);
  const map = new T.CanvasTexture(board);
  map.colorSpace = T.SRGBColorSpace;
  return new T.MeshBasicMaterial({ map });
}

export function interior({ floor, t2 }: View) {
  const b = new Builder();
  const garage = floor === "B2";
  const underground = garage || floor === "B1";
  const outline = floorOutline(floor);
  const height = garage ? 7.05 : floor === "3F" ? 16 : 10.7;
  b.group.add(ceiling(outline, height, garage));
  if (underground) {
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i],
        end = outline[(i + 1) % outline.length];
      b.strip(a, end, (height + 2.25) / 2, 0.3, height - 2.25, 0xe7eef4);
      b.strip(a, end, 3.56, 0.42, 0.44, 0x26789f);
    }
    for (let z = -36; z < 109; z += 16) {
      b.box(0x8d9dab, 0, height - 0.32, z, garage ? 268 : 248, 0.66, 0.55);
      if (garage) {
        b.cyl(0xb05849, 0, height - 0.8, z + 0.69, 0.09, 268, Math.PI / 2);
        b.cyl(0x70818c, 0, height - 0.82, z - 0.65, 0.13, 268, Math.PI / 2);
      }
    }
    const entry = placard("入楼初检", "Entry screening", "#00616a");
    const departure = placard(
      "T2 航站楼 · 出发",
      "Terminal 2   Departures",
      "#12243d",
    );
    for (const p of t2.points.filter(
      (p) => p.f === floor && p.kind === "screen",
    )) {
      // The original sign is on the opposite face of the screening portal.
      const sign = new T.Mesh(new T.PlaneGeometry(8, 1.38), entry);
      sign.rotation.y = Math.PI;
      sign.position.set(p.x, 4.89, p.z - 1.28);
      b.group.add(sign);
      for (const u of [-1, 1]) {
        b.box(0x27e7c9, p.x + 2.16 * u, 2.5, p.z - 0.76, 0.21, 3.1, 0.08);
        b.box(0x142b3c, p.x + 3.83 * u, 2.62, p.z - 1.48, 2.23, 2.16, 0.1);
      }
      for (const z of garage ? [-9, 22] : [9, 46]) {
        const y = garage ? 4.83 : 6;
        b.box(0x273344, p.x, y, z, 8.2, 1.7, 0.34);
        const sign = new T.Mesh(new T.PlaneGeometry(8, 1.58), departure);
        sign.rotation.y = Math.PI;
        sign.position.set(p.x, y, z - 0.18);
        b.group.add(sign);
        for (const u of [-1, 1])
          b.box(
            0x4f6173,
            p.x + 3.32 * u,
            (height + y) / 2,
            z,
            0.09,
            height - y,
            0.09,
          );
      }
      if (garage) {
        // Cover the low-resolution overhead arrows. The live ribbon stays
        // above the paint and only appears when a trip is selected.
        b.box(0xa7dedb, p.x, 0.144, 10, 6.2, 0.012, 76);
        const color = p.x < 0 ? 0x2464aa : 0x087778;
        for (const u of [-1, 1]) {
          b.box(0xf7ffff, p.x + u * 2.82, 0.151, 10, 0.13, 0.012, 76);
          for (const z of [-17, 1, 14, 30, 43]) {
            const x = p.x + u * 3.81;
            b.box(0xd8e1e5, x, height / 2, z, 1.07, height, 1.07);
            b.box(color, x, 3.47, z, 1.11, 2.93, 1.11);
            b.box(0x36495d, x, 0.54, z, 1.15, 1.08, 1.15);
            b.box(0xffc440, x, 0.79, z, 1.18, 0.34, 1.18);
            b.frame(x, z, 1, Math.PI, () =>
              b.sign("B2", 0, 3.49, 0.57, 1.05, 0.66, color),
            );
          }
        }
      } else {
        for (let i = -5; i <= 5; i++)
          if (i) {
            b.box(0x173e52, i * 3.7, 2.58, -21.32, 1.09, 0.76, 0.05);
            b.frame(i * 3.7, -21.36, 1, Math.PI, () =>
              b.sign("↑", 0, 2.58, 0, 1, 0.72, 0x173e52, 0x52fcce),
            );
          }
      }
    }
  }
  return b.finish();
}
