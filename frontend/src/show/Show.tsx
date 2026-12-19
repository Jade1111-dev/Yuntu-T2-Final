import { useState, useEffect, useRef, useMemo } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowRight,
  ArrowUpDown,
  CircleCheck,
  Check,
  ChevronRight,
  Clock3,
  Coffee,
  Footprints,
  Map,
  Maximize,
  Minimize,
  Pause,
  PlaneTakeoff,
  Play,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  SkipForward,
  TriangleAlert,
  View,
  Waypoints,
  Ticket,
  Timer,
  Info,
  X,
} from "lucide-react";
import { Locator } from "../t2/Locator";
import { WalkView } from "../immersive/WalkView";
import { getModel } from "./model";
import { RouteMap } from "./RouteMap";
import { projectStages } from "../immersive/projection";
import { along } from "../t2/motion";
import { Simulation, type Crowd } from "../simulation/Simulation";
import { serviceAt, serviceState } from "../simulation/progress";
import {
  frame,
  perform,
  START,
  switchTraffic,
  decision,
  type Coffee as CoffeeMinutes,
  tick,
  choose,
  next,
  delayed,
  jump,
  initial,
  clock,
  gap,
  ended,
  isStop,
  CUTOFF,
  BUFFER,
  type Phase,
  type Leg,
} from "./engine";
import "./show.css";
import { Explanation, Preparation, cafeTiming } from "../decision/Explanation";

declare const __MAP_ONLY__: boolean;
const chapters: [Phase, string][] = [
  ["approach", "出发"],
  ["gate", "换口"],
  ["delay", "停留"],
  ["choice", "选择"],
  ["walk", "导航"],
  ["arrived", "到口"],
];
function icon(step: Leg) {
  switch (step.kind) {
    case "sec":
      return ShieldCheck;
    case "escalator":
    case "lift":
      return ArrowUpDown;
    case "check":
      return Ticket;
    case "gate":
      return PlaneTakeoff;
    case "shop":
      return Coffee;
    default:
      return Footprints;
  }
}
const action = (step: Leg) =>
  step.kind === "gate" ? "前往 " + step.name + "处" : step.name;
const duration = (seconds: number) =>
  Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
const explanation =
  "离线回放使用 Live 规划的白云 T2 路线。旅客位置、航班、店铺与时间均为模拟，不能用于实际乘机。";
function App() {
  const [s, set] = useState(initial);
  const [full, setFull] = useState(false),
    [info, openInfo] = useState(false);
  const [mapMode, setMap] = useState(location.hash === "#map");
  const [failed, setFailed] = useState(""),
    [ready, setReady] = useState(false);
  const [started, startModel] = useState(!mapMode);
  const details = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [crowd, setCrowd] = useState<Crowd>("normal");
  const [simOpen, setSimOpen] = useState(false);
  const [evidenceOpen, showEvidence] = useState(false);
  const f = frame(s);
  const { originalStages } = f;
  const projection = useMemo(() => {
    if (__MAP_ONLY__) return [];
    const original = projectStages(originalStages);
    return f.stages === originalStages
      ? original
      : projectStages(f.stages, original);
  }, [f.stages]);
  const view = projection[f.live.stageIndex];
  const map = __MAP_ONLY__ || mapMode || !!failed || !view;
  const position = along(f.stage, f.progress);
  const canRun = map || ready;

  const { step, now, margin, eta } = f;
  const chapter = isStop(s)
    ? 5
    : chapters.findIndex(([phase]) => phase === s.phase);
  const launch = () =>
    set({ ...initial, traffic: s.traffic, running: true, rate: s.rate });
  const play = () =>
    set((prev) =>
      ended(prev)
        ? { ...initial, traffic: prev.traffic, running: true, rate: prev.rate }
        : { ...prev, running: !prev.running },
    );
  const goto = (phase: Phase) => set((prev) => jump(prev, phase));
  const skip = () => set((prev) => next(prev));
  const toggleMap = () => {
    if (map) startModel(true);
    setMap(!map);
  };
  useEffect(() => {
    panel.current?.scrollTo({ top: 0 });
  }, [s.phase]);
  useEffect(() => {
    if (!canRun || !s.running || info || simOpen || evidenceOpen) return;
    let raf = 0,
      last = performance.now();
    const update = (ms: number) => {
      if (ms - last >= 24) {
        const dt = Math.max(0, (ms - last) / 1000);
        if (!document.hidden) set((prev) => tick(prev, dt));
        last = ms;
      }
      raf = requestAnimationFrame(update);
    };
    const resume = () => {
      last = performance.now();
    };
    document.addEventListener("visibilitychange", resume);
    raf = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [canRun, s.running, info, simOpen, evidenceOpen]);
  useEffect(() => {
    const fullscreen = () => setFull(!!document.fullscreenElement);
    const key = (e: KeyboardEvent) => {
      if (
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        info ||
        simOpen ||
        evidenceOpen ||
        e.repeat ||
        e.defaultPrevented ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        play();
      }
      if (e.key === "0") set(initial);
      if (e.key === "a" || e.key === "A") launch();
      if (e.key === "m" || e.key === "M") {
        if (!__MAP_ONLY__ && !failed) toggleMap();
      }
      if (/^[1-6]$/.test(e.key)) goto(chapters[+e.key - 1][0]);
    };
    document.addEventListener("fullscreenchange", fullscreen);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", fullscreen);
      document.removeEventListener("keydown", key);
    };
  });
  const countdown =
    s.phase === "choice" && s.running && s.auto
      ? Math.ceil((f.advance - s.elapsed) / s.rate)
      : 0;
  const initialView =
    s.phase === "approach" && s.index === 0 && !s.elapsed && !s.running;
  const offer = s.phase === "choice";
  const missed = s.phase === "missed";
  const done = s.phase === "boarded";
  const atGate = isStop(s) && !missed;
  const passage = s.phase === "walk" || s.phase === "approach";
  const timedOut = margin <= 0;
  const delay = s.phase === "delay",
    changed = s.phase === "gate";
  const onSite = f.progress >= 1 && step.service_s > 0 && passage;
  const alarm = cafeTiming(
    f.stages,
    f.live.spent,
    now,
    CUTOFF,
    BUFFER,
    s.preparation ?? 0,
  );
  const Current = missed
    ? TriangleAlert
    : atGate
      ? CircleCheck
      : offer
        ? Coffee
        : delay
          ? Clock3
          : changed
            ? Waypoints
            : icon(step);
  const showTime = (g: number) =>
    g === 0
      ? "已截止"
      : (g < 0 ? "晚 " : "余 ") +
        Math.floor(Math.abs(g) / 60) +
        "分" +
        String(Math.abs(g) % 60).padStart(2, "0") +
        "秒";
  const title = initialView
    ? "从 42 号门出发"
    : changed
      ? "登机口已变更"
      : delay
        ? "旅客临时停留"
        : offer
          ? "还来得及喝咖啡吗？"
          : missed
            ? "登机已截止"
            : done
              ? "已完成模拟登机"
              : s.phase === "checked"
                ? "登机牌核验通过"
                : atGate
                  ? "已到达 B155"
                  : onSite
                    ? step.kind === "shop"
                      ? alarm?.packing
                        ? "正在收拾行李"
                        : "正在喝咖啡"
                      : step.kind === "sec"
                        ? "正在通过安检"
                        : step.kind === "check"
                          ? "正在办理值机"
                          : step.to_floor
                            ? "正在前往 " + step.to_floor + "F"
                            : action(step)
                    : action(step);
  const policy = useMemo(
    () => decision(now, s),
    [
      now,
      s.traffic,
      s.preparation,
      s.closure,
      s.running,
      s.auto,
      Math.floor(s.wait),
    ],
  );
  const recommendation = policy.rows.find((r) => r.minutes === policy.best);
  const text = initialView
    ? "旅客想在安检后喝 20 分钟咖啡，提前 10 分钟到口。当前预计时间按直达计算。"
    : changed
      ? recommendation?.minutes === 20
        ? "已保留值机和安检进度。前往 4F 的 B155，现在仍可喝 20 分钟咖啡。"
        : "值机和安检进度已保留。20 分钟咖啡会占用登机余量，建议缩短停留。"
      : delay
        ? "位置不变，时钟继续走。云途会重新计算到达登机口的时间。"
        : offer
          ? recommendation?.minutes === 20
            ? "时间充足，可以保留 20 分钟咖啡。"
            : recommendation?.minutes === 5
              ? "改为 5 分钟，仍能留足 10 分钟登机余量。"
              : recommendation
                ? "建议直达，保留 10 分钟余量。"
                : policy.rows[2].margin <= 0
                  ? "直达也可能晚到，请联系航司。"
                  : "建议直达，预计余量已不足 10 分钟。"
          : missed
            ? "未在截止前完成核验。请向航司工作人员出示航班信息，确认下一步安排。"
            : done
              ? "模拟行程结束，祝您旅途愉快。"
              : s.phase === "checked"
                ? "登机牌已核验，等待确认登机。"
                : atGate
                  ? "到达登机口后，请在此核验登机牌。"
                  : onSite
                    ? "剩余 " +
                      duration(f.service) +
                      " · " +
                      step.floor +
                      "F " +
                      step.name
                    : (step.to_floor ? "前往换层点 · " : "") +
                      step.floor +
                      "F · 沿引导线前进约 " +
                      f.distance +
                      " 米";
  const label = missed
    ? "已过截止"
    : atGate
      ? done
        ? "已登机"
        : s.phase === "checked"
          ? "已核验"
          : "到达登机口"
      : onSite
        ? "正在办理"
        : changed
          ? "换口提醒"
          : delay || offer
            ? "原地停留"
            : "当前指引";
  const future = f.route
    .slice(f.i)
    .filter(
      (leg, i) => i === 0 || !["door", "screen", "walk"].includes(leg.kind),
    )
    .slice(0, 3);
  return (
    <main
      className="show"
      data-phase={s.phase}
      data-traffic={s.traffic}
      data-eta={eta}
      data-preparation={s.preparation}
      data-view={map ? "map" : "detail"}
      data-stage={f.live.stageIndex}
      data-clock={f.live.clock}
      data-spent={f.live.spent}
      data-progress={f.progress}
      data-position={[position.floor, position.x, position.z].join(",")}
    >
      <header>
        <div className="brand">
          <i>
            <PlaneTakeoff size={22} />
          </i>
          Yuntu 云途
        </div>
        <div className="airport">
          广州白云 <b>T2</b>
        </div>
        <div className="mode">
          <i />
          终评演示
        </div>
        <Explanation
          gate={f.gate}
          now={now}
          eta={eta}
          cutoff={CUTOFF}
          buffer={BUFFER}
          stages={f.stages}
          spent={f.live.spent}
          traffic={s.traffic}
          onOpen={showEvidence}
          offline={{ preserved: f.preserved, start: START }}
          preparation={s.preparation}
          decision={offer || changed ? policy : undefined}
          closure={s.closure}
          onClosure={
            offer
              ? (closure) => set((prev) => ({ ...prev, closure }))
              : undefined
          }
          change={(traffic) => set((prev) => switchTraffic(prev, traffic))}
        />
        <Simulation
          crowd={crowd}
          crowdAvailable={!__MAP_ONLY__ && !failed}
          onCrowd={(mode) => {
            setCrowd(mode);
            startModel(true);
            setMap(false);
          }}
          gate={f.gate}
          flight="GM8306"
          checkin={serviceState(f.stages, "check", f.live.spent)}
          security={serviceState(f.stages, "sec", f.live.spent)}
          onSeek={(kind, part) => set((prev) => perform(prev, kind, part))}
          onOpenChange={setSimOpen}
          disabled={missed}
          disabledReason="登机已截止，点击重播可重新办理。"
        />
        <div className="topTools">
          <button
            title="演示说明与快捷键"
            aria-label="演示说明"
            onClick={() => {
              openInfo(true);
              details.current?.showModal();
            }}
          >
            <Info />
          </button>
          <button
            title="重置行程（0）"
            aria-label="重置行程"
            onClick={() => set(initial)}
          >
            <RotateCcw />
            <span>重置</span>
          </button>
          {document.fullscreenEnabled && (
            <button
              title="全屏"
              aria-label="切换全屏"
              onClick={() => {
                if (full) document.exitFullscreen();
                else
                  document.documentElement.requestFullscreen().catch(() => {});
              }}
            >
              {full ? <Minimize /> : <Maximize />}
            </button>
          )}
        </div>
      </header>
      <div className="content">
        <section className="viewport" aria-label="航站楼导航">
          {!__MAP_ONLY__ && started && !failed && view && (
            <div
              className="model"
              style={{ visibility: map ? "hidden" : "visible" }}
              aria-hidden={map}
            >
              <WalkView
                model={getModel}
                step={view}
                progress={f.progress}
                simTime={f.live.clock / 1000}
                serviceProgress={serviceAt(f.stage, f.live.spent)}
                crowd={crowd}
                onFail={setFailed}
                onReady={() => setReady(true)}
              />
            </div>
          )}
          {map && (
            <RouteMap
              key={f.stage.floor}
              stages={f.stages}
              index={f.live.stageIndex}
              progress={f.progress}
              walking={s.running && !simOpen && !info && !evidenceOpen}
            />
          )}
          {!map && (
            <Locator
              floor={f.stage.floor}
              at={position}
              progress={f.progress}
              stages={f.stages}
              index={f.live.stageIndex}
              onMap={() => setMap(true)}
            />
          )}
          <div className="floatTools">
            <span className="floor">
              {step.floor}F{" "}
              <small>
                {step.floor === 3
                  ? "出发大厅"
                  : step.floor === 2
                    ? "国内候机区"
                    : "东六指廊"}
              </small>
            </span>
            {__MAP_ONLY__ ? (
              <span className="floor">
                <Map size={16} />
                2D 地图
              </span>
            ) : (
              <div className="viewPick">
                <button
                  aria-label="3D"
                  disabled={!!failed}
                  onClick={() => {
                    startModel(true);
                    setMap(false);
                  }}
                  aria-pressed={!map}
                >
                  <View />
                  3D 第一人称
                </button>
                <button
                  aria-label="2D"
                  onClick={() => setMap(true)}
                  aria-pressed={map}
                >
                  <Map />
                  2D 地图
                </button>
              </div>
            )}
          </div>
          <div className="over">
            {failed && (
              <div className="fallback">
                3D 暂不可用，已切至同路线的二维导航。
              </div>
            )}
            <div className="guide">
              <i>
                <Current size={24} />
              </i>
              <div>
                <small>{label}</small>
                <b>
                  {passage
                    ? onSite
                      ? title
                      : action(step)
                    : atGate
                      ? "B155 · 4F"
                      : missed
                        ? "请联系航司工作人员"
                        : changed
                          ? "B268 → B155"
                          : delay
                            ? "已停留 " + duration(now - f.switchAt)
                            : "等待选择"}
                </b>
              </div>
              {passage && (
                <strong>
                  {onSite ? duration(f.service) : f.distance + " m"}
                </strong>
              )}
            </div>
            <small className="disclaimer">
              {map
                ? "© OpenStreetMap contributors · 示意地图"
                : "模拟行程 · 非现场导航"}
            </small>
          </div>
        </section>
        <aside ref={panel}>
          <div className="ticket">
            <div className="flight">
              <PlaneTakeoff size={17} /> GM8306 <span>广州 → 上海</span>
              <small>模拟航班</small>
            </div>
            <div className="ticketRow">
              <div>
                <small>登机口</small>
                <b>
                  {f.gate}
                  <em>{f.gate === "B155" ? "4F" : "2F"}</em>
                </b>
              </div>
              <div>
                <small>
                  {atGate
                    ? "实际到口"
                    : missed
                      ? "当前时间"
                      : offer
                        ? "原计划到口"
                        : "预计到口"}
                </small>
                <b>{clock(missed ? now : eta)}</b>
              </div>
              <div>
                <small>登机截止</small>
                <b>{clock(CUTOFF, true)}</b>
              </div>
            </div>
            <div
              className="margin"
              data-level={
                missed || timedOut
                  ? "red"
                  : margin < BUFFER
                    ? "orange"
                    : "green"
              }
            >
              {missed || timedOut ? (
                <TriangleAlert size={16} />
              ) : (
                <Clock3 size={16} />
              )}
              {missed
                ? "已截止 · 尚未核验"
                : (atGate ? "到口" : "预计") + gap(margin)}
            </div>
          </div>
          <div className="show-progress" aria-label="行程进度">
            <div>
              <span>
                <i /> Live · {f.stage.floor}
              </span>
              <span>
                第 {f.live.stageIndex + 1} / {f.stages.length} 段
              </span>
            </div>
            <progress
              value={f.live.spent}
              max={f.live.duration}
              aria-label="已完成路程和办理时间"
            />
          </div>
          <div className="brief">
            <h1>
              {title}
              {countdown > 0 && (
                <small className="auto-hint">{countdown} 秒后自动选择</small>
              )}
            </h1>
            <p>
              {text}
              {s.phase === "walk" &&
                alarm &&
                !alarm.packing &&
                (alarm.latest !== undefined
                  ? " · 最晚 " +
                    clock(alarm.latest) +
                    (s.preparation ? " 开始收拾" : " 离开咖啡店")
                  : " · 余量不足，建议尽快出发")}
            </p>
          </div>
          {offer ? (
            <>
              <Preparation
                policy={policy}
                value={s.preparation}
                answer={(preparation) =>
                  set((prev) => ({
                    ...prev,
                    preparation,
                    auto: false,
                    running: false,
                  }))
                }
              />
              <div className="offers">
                {policy.rows.map((q) => (
                  <button
                    key={q.minutes}
                    data-id={q.minutes}
                    data-best={q.minutes === recommendation?.minutes}
                    data-late={q.margin <= 0 || q.blocked}
                    disabled={q.blocked}
                    onClick={() =>
                      set((prev) => choose(prev, q.minutes as CoffeeMinutes))
                    }
                  >
                    <b>
                      {q.minutes === 20
                        ? "保留 20 分钟"
                        : q.minutes === 5
                          ? "改为 5 分钟"
                          : "直达 B155"}
                      {q.minutes === recommendation?.minutes && (
                        <small>推荐</small>
                      )}
                    </b>
                    <span>{clock(q.eta)}</span>
                    <em>{q.blocked ? "出口关闭" : showTime(q.margin)}</em>
                  </button>
                ))}
              </div>
              <div className="wait-controls">
                <small>模拟停留</small>
                {[0, 15, 20, 30].map((n) => (
                  <button
                    key={n}
                    aria-pressed={s.delay === n * 60}
                    onClick={() => set((prev) => delayed(prev, n * 60))}
                  >
                    {n} 分
                  </button>
                ))}
              </div>
              <p className="note">
                {countdown
                  ? policy.ask
                    ? "自动演示按可直接走计算，" + countdown + " 秒后出发。"
                    : "自动演示将在 " + countdown + " 秒后采用推荐方案"
                  : "点击方案继续。切换停留时长可复测同一位置。"}
              </p>
            </>
          ) : changed || delay ? (
            <div className="reroute">
              <div>
                <span>原登机口</span>
                <b>B268 · 2F</b>
              </div>
              <ArrowRight />
              <div>
                <span>新登机口</span>
                <b>B155 · 4F</b>
              </div>
            </div>
          ) : isStop(s) ? (
            <div className="outcome" data-missed={missed}>
              {missed ? <TriangleAlert /> : <CircleCheck />}
              <div>
                <b>
                  {missed
                    ? "GM8306 · B155"
                    : done
                      ? "登机完成"
                      : s.phase === "checked"
                        ? "核验完成"
                        : "登机口已抵达"}
                </b>
                <span>
                  {missed
                    ? "广州白云 T2 · 14:45 截止"
                    : "咖啡停留 " +
                      s.coffee +
                      " 分钟" +
                      (s.coffee && s.preparation ? "，收拾 3 分钟" : "") +
                      " · " +
                      clock(eta) +
                      " 到口"}
                </span>
              </div>
            </div>
          ) : (
            <ol className="journey">
              {future.map((leg, index) => {
                const I = icon(leg);
                return (
                  <li key={index} data-active={!index}>
                    <i>
                      <I size={16} />
                    </i>
                    <span>{leg.name}</span>
                    <small>
                      {leg.floor}F
                      {leg.to_floor
                        ? " → " + leg.to_floor + "F"
                        : leg.kind === "shop"
                          ? " · " + s.coffee + " 分钟"
                          : ""}
                    </small>
                  </li>
                );
              })}
            </ol>
          )}
          {!offer && (
            <div className="main-action">
              {initialView ? (
                <button className="cta" onClick={launch}>
                  <Play fill="currentColor" />
                  一键演示全程
                </button>
              ) : ended(s) ? (
                <>
                  <button
                    className="cta"
                    onClick={() =>
                      set((prev) => delayed(jump(prev, "choice"), prev.delay))
                    }
                  >
                    <Coffee />
                    回到咖啡选择
                  </button>
                  <button className="ghost" onClick={launch}>
                    重播全程
                  </button>
                </>
              ) : atGate ? (
                <button className="cta" onClick={skip}>
                  {s.phase === "checked" ? (
                    <>
                      <PlaneTakeoff />
                      确认登机
                    </>
                  ) : (
                    <>
                      <ScanLine />
                      模拟扫描登机牌
                    </>
                  )}
                </button>
              ) : changed ? (
                <button
                  className="cta"
                  onClick={() => set((prev) => delayed(prev, 900))}
                >
                  <Timer />
                  模拟多停 15 分钟
                </button>
              ) : delay ? (
                <button className="cta" onClick={skip}>
                  查看三种方案
                  <ArrowRight />
                </button>
              ) : s.phase === "approach" ? (
                <button className="ghost" onClick={() => goto("gate")}>
                  <Waypoints />
                  快进至换口
                  <ChevronRight />
                </button>
              ) : (
                <button className="ghost" onClick={skip}>
                  <SkipForward />
                  快进至下一站
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
      <footer>
        <div className="controls">
          <button
            className="run"
            onClick={play}
            aria-label={s.running ? "暂停演示" : "播放演示"}
          >
            {s.running ? (
              <Pause fill="currentColor" />
            ) : (
              <Play fill="currentColor" />
            )}
          </button>
          <time>{clock(now)}</time>
          <select
            aria-label="回放速度"
            value={s.rate}
            onChange={(e) => set({ ...s, rate: Number(e.target.value) })}
          >
            {[0.5, 1, 2, 4].map((r) => (
              <option key={r} value={r}>
                {r}×
              </option>
            ))}
          </select>
        </div>
        <nav aria-label="演示节点">
          {chapters.map(([p, name], i) => (
            <button
              key={p}
              onClick={() => goto(p)}
              data-status={
                chapter === i ? "active" : chapter > i ? "past" : "next"
              }
              aria-current={chapter === i ? "step" : undefined}
              title={"跳至" + name + "（" + (i + 1) + "）"}
            >
              <i>{chapter > i ? <Check size={14} /> : i + 1}</i>
              {name}
            </button>
          ))}
        </nav>
        <button
          className="again"
          aria-label="一键重播全程"
          title="一键重播全程（A）"
          onClick={launch}
        >
          <RotateCcw />
          重播全程
        </button>
      </footer>
      <dialog ref={details} onCancel={() => openInfo(false)}>
        <button
          className="close"
          onClick={() => {
            details.current?.close();
            openInfo(false);
          }}
          aria-label="关闭说明"
        >
          <X />
        </button>
        <h2>演示说明</h2>
        <p>
          打开「场景模拟」可与工作人员交谈，或手动完成值机和安检。面板打开时暂停播放，每一步计入同一行程。
          {!__MAP_ONLY__ && !failed && "3D 第一人称还可调整人流密度。"}
        </p>
        <p>
          点击“一键演示全程”，自动完成值机、安检、换口、咖啡选择和登机。演示会压缩步行与办理时间。选择下方节点可以暂停并从该处操作。
        </p>
        <p>
          模拟航班截止时间为 14:45。推荐方案先保证预留 10
          分钟，再尽量保留咖啡。更改停留时长可以对比不同结果。
        </p>
        <p>
          <b>A</b> 重播　<b>1–6</b> 切换节点　<b>0</b> 重置　
          {!__MAP_ONLY__ && (
            <>
              <b>M</b> 切换视图　
            </>
          )}
          <b>空格</b> 播放或暂停
        </p>
        <p>{explanation}</p>
      </dialog>
    </main>
  );
}
createRoot(document.getElementById("show")!).render(<App />);
