import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { inFloor, type P } from "../indoor/terminal";
import type { Overlay } from "./Scene";
import "./traveler.css";

type Props = {
  overlay: Overlay;
  floor: string;
  screen?: P;
  marker?: RefObject<HTMLSpanElement>;
  takeOver: () => void;
  ground: (x: number, y: number) => P | undefined;
};
type Point = { x: number; y: number };
type Gesture = {
  host: HTMLElement;
  from: Point;
  pointer?: Point & { id: number };
  cancel?: () => void;
  events: AbortController;
};
type Preview = {
  at: Point;
  point?: P;
  width: number;
  height: number;
};

const arrows: Record<string, P> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};
const instructions = "拖动红点，或用方向键移动、回车确认、Esc 取消";
const limit = (n: number, max: number) => Math.min(max, Math.max(0, n));

// Both views use the same interaction. Only the inverse screen projection
// differs. Keep the confirmed position unchanged while previewing a drop.
export function Traveler({
  overlay,
  floor,
  screen,
  marker,
  takeOver,
  ground,
}: Props) {
  const enabled = !!(overlay.traveler && overlay.onDrop);
  const gesture = useRef<Gesture>();
  const [preview, show] = useState<Preview>();
  const latest = useRef({ ground, drop: overlay.onDrop });
  latest.current = { ground, drop: overlay.onDrop };

  function finish(point?: P) {
    const g = gesture.current;
    gesture.current = undefined;
    if (!g) return;
    g.events.abort();
    delete g.host.dataset.movingTraveler;
    show(undefined);
    if (point && latest.current.drop) latest.current.drop(point[0], point[1]);
    else g.cancel?.();
  }

  useLayoutEffect(() => {
    if (!enabled) return;
    const cancel = () => finish();
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [floor, enabled]);

  function prepare(dot: HTMLElement, pointer?: Gesture["pointer"]) {
    const host = dot.parentElement!;
    const map = host.getBoundingClientRect(),
      r = dot.getBoundingClientRect();
    const from = {
      x: r.left + r.width / 2 - map.left,
      y: r.top + r.height / 2 - map.top,
    };
    const events = new AbortController();
    const g: Gesture = {
      host,
      from,
      pointer,
      cancel: overlay.onDragCancel,
      events,
    };
    gesture.current = g;
    // Freeze on contact, before the next Live tick or camera animation.
    // Native capture runs before the SVG wheel listener and OrbitControls.
    host.dataset.movingTraveler = "";
    const options = { capture: true, passive: false, signal: events.signal };
    function block(e: Event) {
      e.preventDefault();
      e.stopPropagation();
    }
    host.addEventListener("wheel", block, options);
    if (pointer) {
      // Keep tracking the original contact if a browser releases capture
      // over an overlay. Do not let a second finger pan the map.
      host.addEventListener("pointerdown", block, options);
      window.addEventListener("pointermove", drag, options);
      window.addEventListener("pointerup", drag, options);
      window.addEventListener("pointercancel", drag, options);
    }
    takeOver();
    overlay.onDragStart?.();
    return g;
  }

  function move(g: Gesture, x: number, y: number) {
    const { width, height } = g.host.getBoundingClientRect();
    const at = { x: limit(x, width), y: limit(y, height) };
    const goal =
      at.x === x && at.y === y ? latest.current.ground(x, y) : undefined;
    const point = goal && inFloor(goal, floor) ? goal : undefined;
    show({ at, point, width, height });
    return point;
  }

  function drag(event: PointerEvent) {
    const g = gesture.current;
    if (!g?.pointer || g.pointer.id !== event.pointerId) return;
    if (
      event.type === "pointercancel" ||
      (event.type === "pointermove" &&
        event.pointerType === "mouse" &&
        !(event.buttons & 1))
    )
      return finish();
    event.stopPropagation();
    if (event.cancelable) event.preventDefault();
    const dx = event.clientX - g.pointer.x,
      dy = event.clientY - g.pointer.y;
    const release = event.type === "pointerup";
    if (release && Math.hypot(dx, dy) < 3) return finish();
    const point = move(g, g.from.x + dx, g.from.y + dy);
    if (release) finish(point);
  }

  function keyboard(e: KeyboardEvent<HTMLSpanElement>) {
    if (!enabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && gesture.current) {
      e.preventDefault();
      e.stopPropagation();
      finish();
      return;
    }
    if (gesture.current?.pointer) return;
    const confirm = e.key === "Enter" || e.key === " ";
    if (!confirm && !Object.hasOwn(arrows, e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (confirm && e.repeat) return;
    const g = gesture.current ?? prepare(e.currentTarget);
    const at = preview?.at ?? g.from;
    if (confirm) {
      if (!preview) move(g, at.x, at.y);
      else if (at.x === g.from.x && at.y === g.from.y) finish();
      else if (preview?.point) finish(preview.point);
      return;
    }
    const [dx, dy] = arrows[e.key];
    const step = e.shiftKey ? 1 : 8;
    move(g, at.x + dx * step, at.y + dy * step);
  }
  const g = gesture.current;
  return (
    <>
      <span
        ref={marker}
        className={
          (screen ? "fm-traveler" : "scene-traveler") +
          (enabled ? " traveler-drag-handle" : "")
        }
        style={screen ? { left: screen[0], top: screen[1] } : undefined}
        role={enabled ? "button" : "img"}
        tabIndex={enabled ? 0 : undefined}
        aria-label={
          enabled
            ? "移动旅客位置"
            : overlay.equipment?.carrying
              ? "旅客当前位置"
              : "所选路段起点"
        }
        aria-description={enabled ? instructions : undefined}
        title={enabled ? instructions : undefined}
        aria-pressed={enabled ? !!preview : undefined}
        onPointerDown={(e) => {
          if (!enabled || e.button !== 0 || !e.isPrimary || gesture.current)
            return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.focus({ preventScroll: true });
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Window listeners still cover browsers that reject capture.
          }
          const start = prepare(e.currentTarget, {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
          });
          move(start, start.from.x, start.from.y);
        }}
        onContextMenu={(e) => e.preventDefault()}
        onBlur={() => {
          if (!gesture.current?.pointer) finish();
        }}
        onKeyDown={keyboard}
        onClick={(e) => e.stopPropagation()}
      />
      {g && preview && (
        <div className="traveler-drag-layer" data-valid={!!preview.point}>
          <span
            className="traveler-drag-link"
            style={{
              left: g.from.x,
              top: g.from.y,
              width: Math.hypot(
                preview.at.x - g.from.x,
                preview.at.y - g.from.y,
              ),
              transform:
                "rotate(" +
                Math.atan2(preview.at.y - g.from.y, preview.at.x - g.from.x) +
                "rad)",
            }}
          />
          <span
            className="traveler-drag-ghost"
            style={{ left: preview.at.x, top: preview.at.y }}
          />
          <span
            className="traveler-drag-hint"
            role="status"
            style={{
              left: Math.max(102, Math.min(preview.at.x, preview.width - 102)),
              top:
                preview.at.y < 102
                  ? Math.min(preview.at.y + 52, preview.height - 32)
                  : preview.at.y - 47,
            }}
          >
            {!preview.point
              ? "请移回当前楼层内"
              : g.pointer
                ? "松开红点，更新路线"
                : "方向键移动 · 回车确认 · Esc 取消"}
          </span>
        </div>
      )}
    </>
  );
}
