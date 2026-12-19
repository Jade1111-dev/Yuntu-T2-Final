import { useEffect, useRef, useState } from "react";
import {
  Crosshair,
  View as EyeIcon,
  Hand,
  Layers,
  LoaderCircle,
  LocateFixed,
  Maximize,
  Minus,
  Plus,
  Route,
} from "lucide-react";
import type { layout } from "../indoor/plan";
import { MapSymbols } from "./MapSymbols";
import { Traveler } from "./Traveler";
import type { P } from "../indoor/terminal";
import "./camera.css";
import "./underground.css";

export type Pin = {
  point: number[];
  name: string;
  id?: string;
  priority?: number;
};
export type Overlay = {
  lines: number[][][];
  stepName?: string;
  highlighted: number[][];
  pins: Pin[];
  traveler?: number[];
  /** Normalized arc length of the live traveler along highlighted. */
  progress?: number;
  onDragStart?: () => void;
  onDrop?: (x: number, z: number) => void;
  onDragCancel?: () => void;
  underground?: {
    crowd: "off" | "normal" | "busy";
    clock: number;
    paused: boolean;
  };
  equipment?: {
    counts: Record<string, number>;
    carrying?: "wheelchair" | "trolley";
  };
};
export type View = {
  floor: string;
  t2: ReturnType<typeof layout>;
  gate: string;
};
type Mode = "eye" | "free" | "route" | "follow";
export type Engine = {
  update: (data: Overlay) => void;
  dispose: () => void;
  resetLook: () => void;
  zoom: (factor: number) => void;
  pan: (enabled: boolean) => void;
  top: (enabled: boolean) => void;
  mode: (value: Mode) => void;
  focus: (point: number[]) => void;
  ground: (x: number, y: number) => P | undefined;
};

export function Scene({
  view,
  overlay,
  onPick,
  back,
  focusPoint,
  enterDetailed,
  walking,
  immersive = false,
  onUnavailable,
  onReady,
}: {
  view: View;
  overlay: Overlay;
  onPick?: (id: string) => void;
  back?: () => void;
  focusPoint?: number[];
  enterDetailed?: () => void;
  walking?: boolean;
  immersive?: boolean;
  onUnavailable?: () => void;
  onReady?: (ready: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const dot = useRef<HTMLSpanElement>(null);
  const engine = useRef<Engine>();
  const [turned, showReset] = useState(false);
  const opening = "正在打开白云 T2 楼层…";
  const [status, setStatus] = useState(opening);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [pan, setPan] = useState(false);
  const [top, setTop] = useState(false);
  const [mode, setMode] = useState<Mode>("free");
  const latest = useRef({
    overlay,
    onPick,
    focusPoint,
    pan,
    top,
    mode,
    onUnavailable,
    onReady,
  });
  latest.current = {
    overlay,
    onPick,
    focusPoint,
    pan,
    top,
    mode,
    onUnavailable,
    onReady,
  };
  const { floor, t2, gate } = view;
  const dynamicPeople =
    immersive && !!overlay.underground && (floor === "B1" || floor === "B2");
  const hasRoute = overlay.lines.some((path) => path.length >= 2);
  const hasTraveler = !!overlay.traveler;

  useEffect(() => {
    const abort = new AbortController();
    const fail = (reason: string) => {
      if (abort.signal.aborted) return;
      engine.current?.dispose();
      engine.current = undefined;
      setError(reason);
      latest.current.onUnavailable?.();
    };
    const start = async () => {
      latest.current.onReady?.(false);
      showReset(false);
      setError("");
      setStatus(opening);
      const { mount } = await import("./terminal-engine");
      if (abort.signal.aborted) return;
      const instance = await mount(
        host.current!,
        dot.current!,
        { floor, t2, gate },
        abort.signal,
        (id) => latest.current.onPick?.(id),
        () => setMode("free"),
        fail,
        () => {
          if (abort.signal.aborted) return;
          setStatus("");
          latest.current.onReady?.(true);
        },
        showReset,
        dynamicPeople,
      );
      if (abort.signal.aborted) {
        instance.dispose();
        return;
      }
      engine.current = instance;
      const state = latest.current;
      instance.update(state.overlay);
      if (immersive) {
        instance.mode("eye");
        return;
      }
      instance.pan(state.pan);
      if (state.top) instance.top(true);
      if (state.focusPoint) instance.focus(state.focusPoint);
      else instance.mode(state.mode);
    };
    start().catch(() => fail("三维地图未能打开。请重试，或切至二维地图。"));
    return () => {
      abort.abort();
      engine.current?.dispose();
      engine.current = undefined;
    };
  }, [floor, t2, gate, attempt, immersive, dynamicPeople]);

  useEffect(() => engine.current?.update(overlay), [overlay]);
  useEffect(() => {
    // Start following when a leg is played. Manual camera controls can still take over.
    if (!immersive && walking && hasTraveler && mode !== "eye")
      changeMode("follow");
  }, [walking, hasTraveler, immersive]);
  useEffect(() => {
    if (immersive || !focusPoint) return;
    engine.current?.mode("free");
    setMode("free");
    engine.current?.focus(focusPoint);
  }, [focusPoint, floor, t2, gate, immersive]);
  useEffect(() => {
    if (immersive) return;
    if (
      ((mode === "follow" || mode === "eye") && !hasTraveler) ||
      (mode === "route" && !hasRoute)
    ) {
      setMode("free");
      engine.current?.mode("free");
    }
  }, [hasTraveler, hasRoute, mode, immersive]);

  function changeMode(next: Mode) {
    setMode(next);
    engine.current?.mode(next);
  }
  return (
    <>
      <MapSymbols />
      <div
        ref={host}
        className="scene-host"
        data-eye={immersive || mode === "eye"}
        aria-label={immersive ? floor + " · 第一人称导航" : "3D terminal model"}
        style={error || status ? { visibility: "hidden" } : undefined}
      >
        {immersive ? (
          <span ref={dot} className="scene-traveler" hidden />
        ) : (
          <Traveler
            marker={dot}
            overlay={overlay}
            floor={floor}
            takeOver={() => changeMode("free")}
            ground={(x, y) => engine.current?.ground(x, y)}
          />
        )}
      </div>
      {error || status ? (
        <div className="scene-status" role="status">
          {!error && (
            <LoaderCircle className="camera-spinner" aria-hidden="true" />
          )}
          {error || status}
          {error && (
            <div className="camera-recovery">
              <button
                type="button"
                onClick={() => retry((n) => n + 1)}
                aria-label="Retry 3D"
              >
                {"重新加载"}
              </button>
              {back && (
                <button type="button" onClick={back} aria-label="Return to 2D">
                  {"返回二维地图"}
                </button>
              )}
            </div>
          )}
        </div>
      ) : immersive ? (
        turned && (
          <button
            className="scene-reset"
            type="button"
            onClick={() => engine.current?.resetLook()}
            title="恢复路线朝向 (R)"
          >
            <LocateFixed size={17} aria-hidden />
            回正视角
          </button>
        )
      ) : (
        <div
          className="camera-toolbar"
          role="group"
          aria-label="3D camera"
          lang={"zh-CN"}
          data-eye={mode === "eye"}
        >
          {hasTraveler && (
            <button
              className="eye-button"
              type="button"
              aria-label="第一人称"
              title="沿当前行程第一人称导航"
              aria-pressed={mode === "eye"}
              onClick={() => {
                if (enterDetailed) enterDetailed();
                else if (mode === "eye") changeMode("follow");
                else {
                  setTop(false);
                  setPan(false);
                  engine.current?.top(false);
                  engine.current?.pan(false);
                  changeMode("eye");
                }
              }}
            >
              <EyeIcon />
              <span>{mode === "eye" ? "退出第一人称" : "第一人称"}</span>
            </button>
          )}
          {mode === "eye" && (
            <div className="eye-guide">
              {floor} · {overlay.stepName || "沿线前行"}
              <small>拖动画面环视</small>
            </div>
          )}
          {hasTraveler && (
            <button
              type="button"
              title="定位所选路段"
              aria-label="Follow traveler"
              aria-pressed={mode === "follow"}
              onClick={() => changeMode(mode === "follow" ? "free" : "follow")}
            >
              <Crosshair /> <span>定位</span>
            </button>
          )}
          {hasRoute && (
            <button
              type="button"
              title={"查看完整路线"}
              aria-label="Fit route"
              onClick={() => changeMode("route")}
            >
              <Route /> <span>{"全路线"}</span>
            </button>
          )}
          <button
            type="button"
            title={"俯视楼层"}
            aria-label="Top view"
            aria-pressed={top}
            onClick={() => {
              setTop(!top);
              engine.current?.top(!top);
            }}
          >
            <Layers /> <span>{"俯视"}</span>
          </button>
          <button
            type="button"
            title={"平移地图"}
            aria-label="Pan map"
            aria-pressed={pan || top}
            onClick={() => {
              if (top) {
                setTop(false);
                setPan(false);
                engine.current?.top(false);
                engine.current?.pan(false);
                return;
              }
              setPan(!pan);
              engine.current?.pan(!pan);
            }}
          >
            <Hand /> <span>{"平移"}</span>
          </button>
          <button
            type="button"
            title={"放大"}
            aria-label="Zoom in"
            onClick={() => engine.current?.zoom(1.3)}
          >
            <Plus />
          </button>
          <button
            type="button"
            title={"缩小"}
            aria-label="Zoom out"
            onClick={() => engine.current?.zoom(1 / 1.3)}
          >
            <Minus />
          </button>
          <button
            type="button"
            title={"恢复楼层全景"}
            aria-label="Reset 3D view"
            onClick={() => {
              setTop(false);
              setMode("free");
              setPan(false);
              engine.current?.zoom(0);
            }}
          >
            <Maximize />
          </button>
        </div>
      )}
    </>
  );
}
