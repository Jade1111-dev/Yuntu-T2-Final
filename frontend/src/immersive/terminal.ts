import * as T from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import fixtures from "./fixtures.json";
import { life, type Crowd } from "./life.js";
import type { WalkStep } from "./route";
import { shopfronts } from "./shopfronts.js";
import { airside } from "./airside";
import { hall } from "./hall";
import { solidVert, solidFrag, skyShaders, floorShaders } from "./lighting";

// Collaboration model_T2@358ee06. All floors use local (east, up, south)
// coordinates. In particular, the 10 m spacing of Blender's F1–F4 roots is
// for viewing a stack of floors, and must not be added to the camera.
function materialCode(name: string, group: string) {
  if (name === "glass") return 6;
  if (group.includes("808")) return 7;
  if (fixtures.lights.includes(name)) return 5;
  if (name === "screen") return 1;
  if (["steel", "alum", "chrome", "frame"].includes(name)) return 2;
  if (["oak", "wood", "walnut"].includes(name)) return 3;
  return name === "roof" ? 4 : 0;
}

type Batch = {
  box: T.Box3;
  index: number[];
  glass: boolean;
};

// One vertex pool per floor, two materials, and small independent index
// regions. Adjacent regions can reuse vertices without rebuilding the 50 MB
// asset, and the renderer can discard whole bays behind the traveller.
function partition(
  root: T.Object3D,
  solid: T.ShaderMaterial,
  glass: T.ShaderMaterial,
  palette: T.Vector4[],
) {
  const meshes: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>[] = [];
  let count = 0;
  let plate: T.BufferGeometry | undefined;
  root.traverse((node) => {
    if (!(node instanceof T.Mesh)) return;
    if (node.material.name === "stone") {
      plate = node.geometry.clone().rotateX(Math.PI / 2);
      return;
    }
    if (node.material.name === "screen") {
      solid.uniforms.atlas.value = node.material.map;
      node.material.map.anisotropy = 4;
    }
    count += node.geometry.attributes.position.count;
    meshes.push(node);
  });
  if (!plate) throw new Error("Missing floor in the T2 model");

  const positions = new T.BufferAttribute(new Float32Array(count * 3), 3);
  const normals = new T.BufferAttribute(new Int16Array(count * 3), 3, true);
  // A material ID instead of repeated RGBA floats saves 27 MB on this GLB.
  // Only display panels have UVs and all are normalized atlas coordinates.
  const shadeIds = new T.BufferAttribute(new Uint8Array(count), 1);
  const uvs = new T.BufferAttribute(new Uint16Array(count * 2), 2, true);
  const batches = new Map<number, Batch>();
  const point = new T.Vector3();
  let base = 0;
  for (const node of meshes) {
    const { geometry, material } = node;
    const { position, normal, uv } = geometry.attributes;
    const indices = geometry.index!;
    const { r, g, b } = material.color;
    const kind = materialCode(
      material.name,
      node.userData.part || node.parent?.userData.part || "",
    );
    const tint = new T.Vector4(r, g, b, kind);
    let shadeId = palette.findIndex((value) => value.equals(tint));
    if (shadeId < 0) {
      if (palette.length >= 48) throw Error("Unrecognized T2 palette");
      shadeId = palette.push(tint) - 1;
    }
    for (let i = 0; i < position.count; i++) {
      positions.setXYZ(
        base + i,
        position.getX(i),
        position.getY(i),
        position.getZ(i),
      );
      normals.setXYZ(base + i, normal.getX(i), normal.getY(i), normal.getZ(i));
      shadeIds.setX(base + i, shadeId);
      if (uv) uvs.setXY(base + i, uv.getX(i), uv.getY(i));
    }
    for (let i = 0; i < indices.count; i += 3) {
      const first = indices.getX(i);
      const id =
        (Math.floor(position.getX(first) / 48) * 100 +
          Math.floor(position.getZ(first) / 48)) *
          2 +
        Number(kind === 6);
      let batch = batches.get(id);
      if (!batch) {
        batch = { box: new T.Box3(), index: [], glass: kind === 6 };
        batches.set(id, batch);
      }
      for (let j = i; j < i + 3; j++) {
        const k = indices.getX(j);
        batch.index.push(base + k);
        batch.box.expandByPoint(point.fromBufferAttribute(position, k));
      }
    }
    base += position.count;
  }

  const group = new T.Group();
  const cells = [];
  for (const { box, index, glass: isWindow } of batches.values()) {
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", positions);
    geo.setAttribute("normal", normals);
    geo.setAttribute("uv", uvs);
    geo.setAttribute("shadeId", shadeIds);
    geo.setIndex(new T.BufferAttribute(new Uint32Array(index), 1));
    geo.boundingBox = box;
    geo.boundingSphere = box.getBoundingSphere(new T.Sphere());
    const mesh = new T.Mesh(geo, isWindow ? glass : solid);
    mesh.matrixAutoUpdate = false;
    cells.push(mesh);
    group.add(mesh);
  }
  group.visible = false;
  return { group, plate, cells };
}

function paintShadows(texture: T.CanvasTexture, level: number) {
  const sheet: HTMLCanvasElement = texture.image;
  const ctx = sheet.getContext("2d")!;
  ctx.resetTransform();
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  const scale = (sheet.width * 3.6) / 4096;
  ctx.setTransform(scale, 0, 0, scale, 550 * scale, 370 * scale);
  const boxes: Record<string, number[][]> = fixtures.obstacles;
  for (const [x, z, w, h, angle] of boxes[level]) {
    ctx.save();
    ctx.translate(x, z);
    ctx.rotate(angle);
    for (const [reach, opacity] of [
      [1.44, 0.07],
      [0.9, 0.09],
      [0.5, 0.14],
      [0.25, 0.17],
      [0.085, 0.28],
      [0, 0.32],
    ]) {
      const d = reach * Math.min(w * 1.6, h * 1.6, 1);
      ctx.fillStyle = "rgba(0,0,0," + opacity + ")";
      ctx.fillRect(-w / 2 - d, -h / 2 - d, w + 2 * d, h + 2 * d);
    }
    ctx.restore();
  }
  texture.needsUpdate = true;
}

export function terminal(
  scene: T.Scene,
  model: T.Group,
  renderer: T.WebGLRenderer,
) {
  const compact = renderer.domElement.clientWidth < 760;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 2048;
  const palette: T.Vector4[] = [];
  const uniforms = {
    palette: { value: palette },
    day: { value: 1 },
    clock: { value: 0 },
    pulse: { value: 1 },
    deck: { value: 0 },
    sky: { value: new T.Color(0xc1d5e1) },
    ao: { value: new T.CanvasTexture(canvas) },
    atlas: { value: null as T.Texture | null },
  };
  const solid = new T.ShaderMaterial({
    vertexShader: solidVert,
    fragmentShader: solidFrag,
    uniforms,
    side: T.DoubleSide,
  });
  const glass = new T.ShaderMaterial({
    vertexShader: solidVert,
    fragmentShader: solidFrag,
    uniforms,
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    forceSinglePass: true,
  });
  const floors = new Map<number, ReturnType<typeof partition>>();
  for (let f = 1; f <= 4; f++) {
    const root = model.getObjectByName("F" + f);
    if (!root) throw new Error("Missing T2 floor " + f);
    const level = partition(root, solid, glass, palette);
    floors.set(f, level);
    scene.add(level.group);
    root.clear();
  }
  while (palette.length < 48) palette.push(new T.Vector4());
  const floor = new Reflector(floors.get(3)!.plate, {
    textureWidth: compact ? 384 : 720,
    textureHeight: compact ? 320 : 416,
    multisample: 0,
    shader: {
      ...floorShaders,
      uniforms: {
        tDiffuse: { value: null },
        color: { value: null },
        textureMatrix: { value: null },
      },
    },
  });
  if (!renderer.extensions.has("EXT_color_buffer_float")) {
    floor.getRenderTarget().texture.type = T.UnsignedByteType;
  }
  floor.rotation.x = -Math.PI / 2;
  floor.renderOrder = -2;
  floor.frustumCulled = false;
  Object.assign((floor.material as T.ShaderMaterial).uniforms, uniforms);
  const sky = new T.Mesh(
    new T.SphereGeometry(760, 32, 16),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms,
      ...skyShaders,
    }),
  );
  scene.add(sky, floor);
  const ramp = airside(scene);
  const details = hall(scene);
  const actors = life(scene);
  const stores = shopfronts(scene, fixtures.spots, fixtures.pois);
  return {
    update(
      camera: T.PerspectiveCamera,
      step: WalkStep,
      time: number,
      crowd: Crowd,
      serviceProgress?: number,
    ) {
      const level = step.floor;
      const visible = floors.get(level);
      if (!visible) throw Error("Unknown T2 floor");
      if (uniforms.deck.value !== level) {
        const previous = floors.get(uniforms.deck.value);
        if (previous) previous.group.visible = false;
        visible.group.visible = true;
        uniforms.deck.value = level;
        floor.geometry = visible.plate;
        paintShadows(uniforms.ao.value, level);
      }
      uniforms.clock.value = time % 4096;
      sky.position.copy(camera.position);
      for (const cell of visible.cells) {
        cell.visible =
          cell.geometry.boundingBox!.distanceToPoint(camera.position) <
          (compact ? 145 : 215);
      }
      ramp(level, camera);
      details(level, camera);
      stores(level, camera, false);
      return actors(level, camera.position, time, step, crowd, serviceProgress);
    },
    dispose() {
      floor.dispose();
      for (const level of floors.values()) level.plate.dispose();
      uniforms.ao.value.dispose();
      const atlas = uniforms.atlas.value;
      atlas?.dispose();
      atlas?.image?.close?.();
      canvas.width = canvas.height = 1;
    },
  };
}

// Shared shop fixtures, materials and instanced crowds participate in the
// same scene. Dispose each resource once when leaving first-person mode.
export function releaseScene(scene: T.Object3D) {
  const resources = new Set<{ dispose: () => void }>();
  scene.traverse((node) => {
    if (!(node instanceof T.Mesh) || node instanceof Reflector) return;
    resources.add(node.geometry);
    if (node instanceof T.InstancedMesh) resources.add(node);
    for (const material of Array.isArray(node.material)
      ? node.material
      : [node.material]) {
      if (material.map) resources.add(material.map);
      resources.add(material);
    }
  });
  for (const item of resources) item.dispose();
  scene.clear();
}
