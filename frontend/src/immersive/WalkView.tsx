import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LocateFixed, LoaderCircle } from "lucide-react";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { terminal, releaseScene } from "./terminal";
import { route, guide, angle, type WalkStep } from "./route";
import type { Crowd } from "./life.js";
import "./walk.css";

export type { WalkStep } from "./route";
export type WalkViewProps = {
  model: () => Promise<ArrayBuffer>;
  step: WalkStep;
  progress: number;
  crowd?: Crowd;
  /** Undefined in transit. A fraction in [0,1] at the counter or scanner. */
  serviceProgress?: number;
  /** Simulation clock in seconds shared by every view. */
  simTime?: number;
  onFail: (message: string) => void;
  onReady?: () => void;
};

function matchesStep(previous: WalkStep | undefined, step: WalkStep) {
  return (
    previous?.floor === step.floor &&
    previous.name === step.name &&
    previous.kind === step.kind &&
    (previous.path_xy === step.path_xy ||
      JSON.stringify(previous.path_xy) === JSON.stringify(step.path_xy)) &&
    previous.yaw === step.yaw
  );
}

export function WalkView(props: WalkViewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  const [status, showStatus] = useState("正在加载白云 T2 航站楼");
  const [turned, showReset] = useState(false);
  const offset = useRef({ yaw: 0, pitch: 0 });
  function reset() {
    offset.current.yaw = 0;
    offset.current.pitch = 0;
    showReset(false);
  }
  // Commit the step and reset before accepting input on the new floor.
  // A delayed WebGL frame must never discard a turn the user just made.
  useLayoutEffect(() => {
    if (!matchesStep(latest.current.step, props.step)) reset();
    latest.current = props;
  });
  function shift(dx: number, dy: number) {
    const o = offset.current;
    o.yaw = angle(o.yaw + dx);
    o.pitch = T.MathUtils.clamp(o.pitch + dy, -1, 1);
    showReset(Math.abs(o.yaw) + Math.abs(o.pitch) > 0.035);
  }
  const pointer = useRef<{ x: number; y: number; id: number }>();

  useEffect(() => {
    const node = canvas.current!;
    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(69, 1, 0.065, 1000);
    let gpu: T.WebGLRenderer | undefined,
      env: ReturnType<typeof terminal> | undefined;
    let observer: ResizeObserver | undefined;
    let finished = false,
      frame = 0,
      exposed = false,
      lastTime = -Infinity;
    let previous: WalkStep | undefined,
      shape: ReturnType<typeof route> | undefined;
    let look = NaN,
      tilt = 0;
    let dirty = true;
    let baseFov = 69;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    let previousProgress = NaN;
    let previousCrowd: Crowd | undefined, previousService: number | undefined;
    let previousClock: number | undefined;
    let offsetYaw = 0,
      offsetPitch = 0;
    const line = guide(scene);
    function close() {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      node.removeEventListener("webglcontextlost", failed);
      env?.dispose();
      releaseScene(scene);
      gpu?.dispose();
    }
    function failed() {
      if (finished) return;
      close();
      const message = "第一人称场景暂不可用，请使用路线图。";
      showStatus(message);
      latest.current.onFail(message);
    }
    function resize() {
      const { clientWidth: w, clientHeight: h } = node;
      if (!gpu || !w || !h) return;
      camera.aspect = w / h;
      // Keep both floor signs and paths visible on a portrait phone.
      baseFov = T.MathUtils.clamp(69 + (1.1 - camera.aspect) * 13, 63, 81);
      camera.fov = baseFov;
      camera.updateProjectionMatrix();
      gpu.setPixelRatio(
        Math.min(1.6, window.devicePixelRatio, Math.sqrt(2_000_000 / (w * h))),
      );
      gpu.setSize(w, h, false);
      dirty = true;
    }
    function draw(ms: number) {
      if (!gpu || !env || finished) return;
      frame = requestAnimationFrame(draw);
      if (document.hidden || !node.clientWidth || !node.clientHeight) return;
      if (exposed && node.closest('[aria-hidden="true"]')) return;
      const {
        step,
        progress,
        crowd = "normal",
        serviceProgress,
        simTime,
      } = latest.current;
      const delta = ms - lastTime;
      const sameStep = matchesStep(previous, step);
      const changed =
        !sameStep ||
        progress !== previousProgress ||
        crowd !== previousCrowd ||
        serviceProgress !== previousService;
      if (
        !changed &&
        !dirty &&
        offset.current.yaw === offsetYaw &&
        offset.current.pitch === offsetPitch &&
        (reduced ||
          delta < 100 ||
          (simTime !== undefined && simTime === previousClock))
      )
        return;
      try {
        if (!sameStep || !shape) {
          shape = route(step);
          line.set(shape);
          if (previous && previous.floor !== step.floor && !reduced) {
            node.animate?.([{ opacity: 0.45 }, { opacity: 1 }], {
              duration: 300,
              easing: "ease-out",
            });
          }
        }
        const pose = shape.pose(progress);
        // Keep both the staff member and service equipment in the frame.
        const width =
          step.kind === "sec"
            ? 0.84
            : step.kind === "check"
              ? 0.7
              : step.kind === "gate"
                ? 0.57
                : 0;
        const signFov = width
          ? Math.min(
              115,
              T.MathUtils.radToDeg(2 * Math.atan(width / camera.aspect)),
            )
          : step.kind === "shop"
            ? 76
            : baseFov;
        const field = T.MathUtils.lerp(
          baseFov,
          Math.max(baseFov, signFov),
          pose.align,
        );
        if (field !== camera.fov) {
          camera.fov = field;
          camera.updateProjectionMatrix();
        }
        const jump =
          !sameStep ||
          !Number.isFinite(look) ||
          Math.abs(previousProgress - progress) * shape.length > 6;
        const mix = jump || reduced ? 1 : 1 - Math.exp(-delta / 58);
        const aim =
          step.kind === "sec" ? 0.19 : step.kind === "check" ? 0.135 : 0;
        const target = pose.yaw + offset.current.yaw + pose.align * aim;
        const servicePitch =
          step.kind === "sec"
            ? -0.14
            : step.kind === "check"
              ? -0.07
              : pose.pitch;
        const pitch =
          T.MathUtils.lerp(pose.pitch, servicePitch, pose.align) +
          offset.current.pitch;
        look = jump ? target : look + angle(target - look) * mix;
        tilt = jump ? pitch : tilt + (pitch - tilt) * mix;
        dirty = Math.abs(angle(look - target)) + Math.abs(tilt - pitch) > 0.001;
        offsetYaw = offset.current.yaw;
        offsetPitch = offset.current.pitch;
        if (!sameStep || !previous) previous = step;
        previousCrowd = crowd;
        previousService = serviceProgress;
        previousClock = simTime;
        previousProgress = progress;
        lastTime = ms;
        camera.position.set(pose.x, 1.66, pose.z);
        camera.rotation.set(tilt, -look, 0, "YXZ");
        line.advance(pose.s);
        const counts = env.update(
          camera,
          previous,
          reduced ? 0 : (simTime ?? ms * 0.001),
          crowd,
          serviceProgress,
        );
        node.dataset.guests = String(counts.guests);
        node.dataset.staff = String(counts.staff);
        gpu.render(scene, camera);
        if (!exposed && !finished) {
          exposed = true;
          node.dataset.ready = "yes";
          showStatus("");
          latest.current.onReady?.();
        }
      } catch (error) {
        console.warn("Unable to render T2 view", error);
        failed();
      }
    }
    async function start() {
      const gl = node.getContext("webgl2", {
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
      });
      if (!gl) {
        failed();
        return;
      }
      gpu = new T.WebGLRenderer({ canvas: node, context: gl, antialias: true });
      node.addEventListener("webglcontextlost", failed);
      gpu.debug.onShaderError = () => {
        throw new Error("T2 shader compilation failed");
      };
      resize();
      observer = new ResizeObserver(resize);
      observer.observe(node);
      const bytes = await latest.current.model();
      if (finished) return;
      const parsed = await new GLTFLoader().parseAsync(bytes, "");
      if (finished) {
        releaseScene(parsed.scene);
        return;
      }
      env = terminal(scene, parsed.scene, gpu);
      frame = requestAnimationFrame(draw);
    }
    start().catch((error) => {
      if (finished) return;
      console.warn("Unable to load T2 view", error);
      failed();
    });
    return close;
  }, []);

  return (
    <div className="t2-walkview">
      <canvas
        ref={canvas}
        data-crowd={props.crowd ?? "normal"}
        tabIndex={0}
        aria-label={
          "第一人称导航 · " +
          props.step.floor +
          "F " +
          props.step.name +
          "。拖动或用方向键环视，按 R 恢复朝向。"
        }
        onPointerDown={(e) => {
          if (pointer.current || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const origin = pointer.current;
          if (!origin || origin.id !== e.pointerId) return;
          const gain = 2 / Math.min(580, e.currentTarget.clientHeight || 580);
          shift((origin.x - e.clientX) * gain, (e.clientY - origin.y) * gain);
          origin.x = e.clientX;
          origin.y = e.clientY;
        }}
        onLostPointerCapture={(e) => {
          if (pointer.current?.id === e.pointerId) pointer.current = undefined;
        }}
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey) return;
          switch (e.code) {
            case "KeyR":
              reset();
              break;
            case "ArrowLeft":
              shift(-0.16, 0);
              break;
            case "ArrowRight":
              shift(0.16, 0);
              break;
            case "ArrowDown":
              shift(0, -0.12);
              break;
            case "ArrowUp":
              shift(0, 0.12);
              break;
            default:
              return;
          }
          e.preventDefault();
          e.stopPropagation();
        }}
        onDoubleClick={reset}
      />
      {status && (
        <div className="t2-walkstatus" role="status">
          {status.startsWith("正在") && <LoaderCircle size={24} aria-hidden />}
          {status}
        </div>
      )}
      {turned && !status && (
        <button
          className="t2-walkreset"
          type="button"
          onClick={reset}
          title="恢复路线朝向 (R)"
        >
          <LocateFixed size={17} aria-hidden />
          回正视角
        </button>
      )}
    </div>
  );
}
