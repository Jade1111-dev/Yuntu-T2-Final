import { eyeLevel } from "./eye";
import { undergroundLayer } from "./underground-layer";
import { interior } from "./interior";
import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { View, Overlay, Engine } from "./Scene";
import { makeFloor } from "../indoor/architecture";
import { mapLabels } from "./map-labels";
import { equipmentLayer } from "./equipment";
import type { Floor } from "../indoor/plan";
import { floorOutline, type P } from "../indoor/terminal";

import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

function release(root: T.Object3D) {
  const resources = new Set<T.BufferGeometry | T.Material | T.Texture>();
  root.traverse((obj) => {
    if (
      obj instanceof T.Mesh ||
      obj instanceof T.Line ||
      obj instanceof T.Points
    ) {
      if (obj instanceof T.InstancedMesh) obj.dispose();
      resources.add(obj.geometry);
      const materials = Array.isArray(obj.material)
        ? obj.material
        : [obj.material];
      for (const material of materials) {
        if (resources.has(material)) continue;
        resources.add(material);
        for (const v of Object.values(material))
          if (v instanceof T.Texture) resources.add(v);
      }
      if (obj instanceof T.SkinnedMesh) obj.skeleton.dispose();
    }
  });
  for (const resource of resources) {
    if (
      resource instanceof T.Texture &&
      typeof ImageBitmap !== "undefined" &&
      resource.image instanceof ImageBitmap
    )
      resource.image.close();
    resource.dispose();
  }
  root.clear();
}

// Reuse the line buffers when a passenger selects another part of the trip.
function routeLayer(scene: T.Scene, highlight = false) {
  let positions = new Float32Array(6);
  let geometry = new LineSegmentsGeometry().setPositions(positions);
  geometry.instanceCount = 0;
  const strokes = [0xffffff, highlight ? 0x1657e8 : 0x79a7db].map(
    (color, i) => {
      const line = new LineSegments2(
        geometry,
        new LineMaterial({
          color,
          linewidth: i ? (highlight ? 5 : 3.5) : 8,
          depthTest: false,
          depthWrite: false,
        }),
      );
      line.frustumCulled = false;
      line.renderOrder = (highlight ? 4 : 2) + i;
      scene.add(line);
      return line;
    },
  );
  const bounds = new T.Box3();
  function update(lines: number[][][]) {
    const count = lines.reduce(
      (n, path) => n + Math.max(0, path.length - 1),
      0,
    );
    let changed = false;
    if (positions.length < count * 6) {
      geometry.dispose();
      positions = new Float32Array(count * 12);
      geometry = new LineSegmentsGeometry().setPositions(positions);
      for (const stroke of strokes) stroke.geometry = geometry;
      changed = true;
    }
    let offset = 0;
    for (const path of lines) {
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1],
          b = path[i];
        if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) continue;
        for (const point of [a, b]) {
          for (let j = 0; j < 3; j++) {
            const value = Math.fround(point[j]);
            if (positions[offset] !== value) changed = true;
            positions[offset++] = value;
          }
        }
      }
    }
    if (!changed && geometry.instanceCount === offset / 6) return false;
    geometry.instanceCount = offset / 6;
    const buffer = geometry.attributes
      .instanceStart as T.InterleavedBufferAttribute;
    buffer.data.needsUpdate = true;
    bounds.setFromArray(positions.subarray(0, offset));
    return true;
  }
  return {
    bounds,
    update,
    visible(v: boolean) {
      for (const stroke of strokes) stroke.visible = v;
    },
  };
}

export async function mount(
  el: HTMLDivElement,
  dot: HTMLSpanElement,
  view: View,
  signal: AbortSignal,
  pick: (id: string) => void,
  manual: () => void,
  fail: (message: string) => void,
  onReady: () => void,
  onTurn: (turned: boolean) => void,
  dynamicPeople = false,
): Promise<Engine> {
  const model = makeFloor(
    view.floor as Floor,
    view.t2,
    view.gate,
    [],
    !dynamicPeople,
  );
  const bounds = new T.Box3().setFromObject(model);
  const center = bounds.getCenter(new T.Vector3());
  const scale = bounds.getSize(new T.Vector3()).length();
  if (signal.aborted || !scale || !Number.isFinite(scale)) {
    release(model);
    throw Error("Floor empty or cancelled");
  }
  let renderer: T.WebGLRenderer;
  try {
    renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  } catch (e) {
    release(model);
    throw e;
  }

  const scene = new T.Scene();
  const light = new T.DirectionalLight(0xfff7e7, 1.86);
  scene.add(model, new T.HemisphereLight(0xf9fcff, 0xc0d9fa, 1.69), light);
  {
    // The supplied architecture is static. Bake its shadows once per floor.
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    light.castShadow = true;
    // Centre the shadow frustum on this floor, including the extended plaza.
    const radius = scale * 0.56;
    light.target.position.copy(center);
    scene.add(light.target);
    light.position.set(-240, 525, 230).add(center);
    Object.assign(light.shadow.camera, {
      left: -radius,
      right: radius,
      top: radius,
      bottom: -radius,
      near: 1,
      far: 1100,
    });
    light.shadow.camera.updateProjectionMatrix();
    const size = el.clientWidth < 640 ? 1024 : 2048;
    light.shadow.mapSize.set(size, size);
    light.shadow.bias = -0.00012;
    light.shadow.normalBias = 0.1;
    const ground = new T.Mesh(
      new T.PlaneGeometry(scale * 1.5, scale * 1.5),
      new T.ShadowMaterial({ color: 0x365c89, opacity: 0.24 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(center.x, bounds.min.y - 5, center.z);
    ground.receiveShadow = true;
    scene.add(ground);
  }
  const route = routeLayer(scene);
  const selected = routeLayer(scene, true);
  const equipment = equipmentLayer(scene, view);
  const traveler = new T.Vector3();
  dot.hidden = true;

  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  const mapInstructions =
    "3D terminal. Drag to orbit, right-drag or use arrow keys to pan. Scroll or use + and − to zoom.";
  canvas.setAttribute("aria-label", mapInstructions);
  const labels = document.createElement("div");
  labels.className = "scene-labels";
  el.append(canvas, labels);
  const markers = mapLabels(labels, view, pick);

  const underground = dynamicPeople
    ? undergroundLayer(el, canvas, view, scene, pick, invalidate)
    : undefined;
  const eye = eyeLevel(
    canvas,
    invalidate,
    view.floor,
    onTurn,
    underground?.tap,
  );
  scene.add(eye.layer);
  let roof: T.Group | undefined;
  const sky = new T.Color(0xc7def6);
  const haze = new T.Fog(0xd8eafa, 90, 480);
  let immersive = false;
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, scale * 10);
  const ray = new T.Raycaster();
  const cursor = new T.Vector2();
  const ground = new T.Plane(new T.Vector3(0, 1, 0));
  const landing = new T.Vector3();
  const oblique = new T.Vector3(0.16, 1.14, 1).normalize();
  camera.position.copy(center).addScaledVector(oblique, scale * 3);
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(center);
  controls.cursor.copy(center);
  controls.maxTargetRadius = scale * 0.85;
  controls.minPolarAngle = 0.0001;
  controls.maxPolarAngle = 1.36;
  controls.rotateSpeed = 0.6;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = false;
  controls.keyPanSpeed = 28;
  controls.listenToKeyEvents(canvas);
  controls.update();

  let width = 0,
    height = 0,
    frame = 0,
    disposed = false;
  let panMode = false,
    overhead = false,
    follow = false;
  let fit: T.Box3 | null = bounds;
  let destination: T.Vector3 | null = null;
  let focusZoom = 1;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const screen = new T.Vector3();
  const delta = new T.Vector3();
  let lastFrame = 0;
  let redraw = true;
  function placeTraveler() {
    if (dot.hidden) return;
    screen.copy(traveler).project(camera);
    dot.style.transform =
      "translate(" +
      Math.round(((1 + screen.x) * width) / 2) +
      "px," +
      Math.round(((1 - screen.y) * height) / 2) +
      "px)";
  }
  function schedule() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw);
  }
  function invalidate() {
    redraw = true;
    schedule();
  }
  let ready = false;
  function render(camera: T.Camera) {
    try {
      if (immersive && previous) {
        eye.align(previous);
        underground?.draw(
          previous,
          eye.camera,
          width,
          height,
          reducedMotion.matches,
        );
      }
      renderer.render(scene, camera);
      if (!ready && !renderer.getContext().isContextLost()) {
        ready = true;
        onReady();
      }
    } catch {
      fail("三维画面未能加载，请重新打开当前楼层。");
    }
  }
  function draw(now: number) {
    frame = 0;
    if (!width || !height || disposed) return;
    if (immersive) {
      if (!previous?.traveler) return;
      render(eye.camera);
      return;
    }
    const target = follow && !dot.hidden ? traveler : destination;
    if (target) {
      redraw = true;
      delta.subVectors(target, controls.target);
      const zoomDelta = destination ? focusZoom - camera.zoom : 0;
      // Ease toward the latest position only while in motion.
      const moving =
        lastFrame > 0 &&
        now > lastFrame &&
        now - lastFrame < 170 &&
        !reducedMotion.matches &&
        (delta.length() * camera.zoom > 0.5 ||
          Math.abs(zoomDelta) * scale > 0.5);
      const fraction = moving ? 1 - Math.exp(-(now - lastFrame) / 62) : 1;
      camera.position.addScaledVector(delta, fraction);
      controls.target.addScaledVector(delta, fraction);
      if (zoomDelta) {
        camera.zoom += zoomDelta * fraction;
        camera.updateProjectionMatrix();
      }
      if (moving) schedule();
      else destination = null;
    }
    lastFrame = now;
    if (redraw) render(camera);
    placeTraveler();
    redraw = false;
    markers.draw(camera, width, height, dot.hidden ? undefined : traveler);
  }
  function centerOn(target: T.Vector3) {
    camera.position.add(delta.subVectors(target, controls.target));
    controls.target.copy(target);
    controls.update();
    invalidate();
  }
  // Fit the silhouette, including occupied stands. A rectangular bounding
  // box would leave a large empty corner opposite the eastern piers on 3F.
  const outline = floorOutline(view.floor);
  const apron: { pos: P; radius: number }[] = model.userData.apron ?? [];
  function projectFrame(box: T.Box3) {
    const inverse = camera.quaternion.clone().invert();
    if (box !== bounds)
      return box
        .clone()
        .applyMatrix4(new T.Matrix4().makeRotationFromQuaternion(inverse));
    const frame = new T.Box3();
    const p = new T.Vector3();
    for (const [x, z] of outline) {
      frame.expandByPoint(p.set(x, box.min.y, z).applyQuaternion(inverse));
      frame.expandByPoint(p.set(x, box.max.y, z).applyQuaternion(inverse));
    }
    for (const {
      pos: [x, z],
      radius,
    } of apron) {
      p.set(x, 3, z).applyQuaternion(inverse);
      frame.expandByPoint(p.addScalar(radius));
      frame.expandByPoint(p.subScalar(2 * radius));
    }
    return frame;
  }
  function fitZoom(box: T.Box3, frame = projectFrame(box)) {
    const size = frame.getSize(new T.Vector3());
    return Math.min(
      Math.max(1, width - (box === bounds ? 34 : 82)) /
        Math.max(scale * 0.06, size.x),
      Math.max(1, height - (box === bounds ? 112 : 128)) /
        Math.max(scale * 0.06, size.y),
    );
  }
  function setZoom(value: number) {
    camera.zoom = T.MathUtils.clamp(value, controls.minZoom, controls.maxZoom);
    camera.updateProjectionMatrix();
    invalidate();
  }
  function frameBox(box: T.Box3) {
    destination = null;
    fit = box;
    const frame = projectFrame(box);
    centerOn(
      frame.getCenter(new T.Vector3()).applyQuaternion(camera.quaternion),
    );
    setZoom(fitZoom(box, frame));
  }
  function resize() {
    width = el.clientWidth;
    height = el.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    eye.resize(width, height);
    camera.left = -width / 2;
    camera.right = width / 2;
    camera.top = height / 2;
    camera.bottom = -height / 2;
    camera.setViewOffset(width, height, 0, 0, width, height);
    controls.minZoom = (Math.min(width, height) * 0.35) / scale;
    controls.maxZoom = Math.max(22, (Math.max(width, height) * 12) / scale);
    if (fit && !fit.isEmpty()) frameBox(fit);
    else setZoom(camera.zoom);
  }
  function takeOver() {
    if (immersive) return;
    follow = false;
    destination = null;
    fit = null;
    manual();
  }
  function pan(enabled: boolean) {
    panMode = enabled;
    const usePan = enabled || overhead;
    controls.mouseButtons.LEFT = usePan ? T.MOUSE.PAN : T.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT =
      enabled && !overhead ? T.MOUSE.ROTATE : T.MOUSE.PAN;
    controls.touches.ONE = usePan ? T.TOUCH.PAN : T.TOUCH.ROTATE;
  }
  function top(enabled: boolean) {
    overhead = enabled;
    controls.enableRotate = !enabled;
    pan(panMode);
    const direction = enabled ? new T.Vector3(0, 1, 0.0001) : oblique;
    camera.position.copy(controls.target).addScaledVector(direction, scale * 3);
    controls.update();
    if (fit && !fit.isEmpty()) frameBox(fit);
    invalidate();
  }
  function zoom(factor: number) {
    destination = null;
    fit = null;
    if (!factor) {
      follow = false;
      pan(false);
      top(false);
      frameBox(bounds);
    } else setZoom(camera.zoom * factor);
  }
  function keydown(e: KeyboardEvent) {
    if (immersive) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.startsWith("Arrow")) takeOver();
    if (["+", "=", "-"].includes(e.key)) {
      e.preventDefault();
      zoom(e.key === "-" ? 1 / 1.3 : 1.3);
    }
  }
  function lost(e: Event) {
    e.preventDefault();
    if (!disposed) fail("三维画面已中断，请重新加载当前楼层。");
  }
  const observer = new ResizeObserver(resize);
  observer.observe(el);
  controls.addEventListener("change", invalidate);
  controls.addEventListener("start", takeOver);
  canvas.addEventListener("keydown", keydown);
  canvas.addEventListener("webglcontextlost", lost);
  resize();
  let previous: Overlay | undefined;
  function update(data: Overlay) {
    const reroute = previous?.lines !== data.lines && route.update(data.lines);
    if (reroute) invalidate();
    if (immersive && data.progress !== previous?.progress) invalidate();
    if (
      underground &&
      (data.underground?.clock !== previous?.underground?.clock ||
        data.underground?.crowd !== previous?.underground?.crowd ||
        data.underground?.paused !== previous?.underground?.paused)
    )
      invalidate();
    if (
      previous?.highlighted !== data.highlighted &&
      selected.update([data.highlighted])
    )
      invalidate();
    if (markers.update(data, reroute)) schedule();
    previous = data;
    if (data.traveler) {
      const [x, y, z] = data.traveler;
      if (
        dot.hidden ||
        traveler.x !== x ||
        traveler.y !== y ||
        traveler.z !== z
      ) {
        dot.hidden = false;
        traveler.set(x, y, z);
        schedule();
      }
    } else if (!dot.hidden) {
      dot.hidden = true;
      schedule();
    }
    if (equipment(data.equipment, dot.hidden ? undefined : traveler))
      invalidate();
  }
  function focus(point: number[]) {
    follow = false;
    fit = null;
    lastFrame = performance.now();
    destination = new T.Vector3().fromArray(point);
    focusZoom = Math.min(
      controls.maxZoom,
      Math.max(
        camera.zoom,
        fitZoom(bounds) * 2.2,
        Math.min(13, Math.max(7, Math.min(width, height) / 39)),
      ),
    );
    invalidate();
  }
  return {
    update,
    resetLook: eye.reset,
    zoom,
    pan,
    top,
    focus,
    ground(x, y) {
      if (!width || !height) return;
      // Intersect the floor at y=0, even when the view is rotated or tilted.
      cursor.set((2 * x) / width - 1, 1 - (2 * y) / height);
      ray.setFromCamera(cursor, camera);
      const hit = ray.ray.intersectPlane(ground, landing);
      if (hit) return [hit.x, hit.z];
    },
    mode(value) {
      immersive = value === "eye";
      if (immersive && !roof) {
        roof = interior(view);
        roof.traverse((object) => {
          object.castShadow = false;
        });
        scene.add(roof);
      }
      if (roof) roof.visible = immersive;
      eye.set(immersive);
      canvas.setAttribute(
        "aria-label",
        immersive
          ? "第一人称导航，拖动或使用方向键环视，双击或按 R 回正视角"
          : mapInstructions,
      );
      controls.enabled = !immersive;
      labels.hidden = immersive;
      route.visible(!immersive);
      selected.visible(!immersive);
      scene.background = immersive ? sky : null;
      scene.fog = immersive ? haze : null;
      if (immersive) controls.stopListenToKeyEvents();
      else {
        controls.stopListenToKeyEvents();
        controls.listenToKeyEvents(canvas);
      }
      destination = null;
      follow = false;
      if (value === "route" && !route.bounds.isEmpty()) frameBox(route.bounds);
      if (value === "follow" && !dot.hidden) {
        focus(traveler.toArray());
        follow = true;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("keydown", keydown);
      controls.removeEventListener("change", invalidate);
      controls.removeEventListener("start", takeOver);
      underground?.dispose();
      eye.dispose();
      controls.dispose();
      light.dispose();
      release(scene);
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      labels.remove();
      dot.hidden = true;
    },
  };
}
