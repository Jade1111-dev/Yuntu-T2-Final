import { useRef, useState, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  ChartNoAxesCombined,
  X,
  Clock3,
  Route,
  MessagesSquare,
} from "lucide-react";
import { forecast, type Scenario } from "./forecast";
import { exitClosure, solveWindow, type Decision } from "./policy";
import type { Timed } from "../t2/trip";
import "./explanation.css";

export type Evidence = {
  latest_full_at: string | null;
  latest_flex_at: string | null;
  checked: number;
  tasks: number;
  searches: number;
  candidates: number;
  preserved: number;
  remaining_s: number;
  delay_s: number;
  queue_s: number;
  replanned: boolean;
};
type Props = {
  gate: string;
  now: number;
  eta: number;
  cutoff: number;
  buffer: number;
  stages: Timed[];
  spent: number;
  traffic: Scenario;
  change: (scenario: Scenario) => void | Promise<void>;
  onOpen: (open: boolean) => void;
  disabled?: boolean;
  evidence?: Evidence | null;
  offline?: { preserved: number; start: number };
  decision?: Decision;
  preparation?: number;
  closure?: boolean;
  onClosure?: (v: boolean) => void;
};
export function stamp(seconds: number, offline = false) {
  return new Date((Math.floor(seconds) + (offline ? 0 : 28800)) * 1000)
    .toISOString()
    .slice(11, 19);
}
function duration(s: number) {
  const n = Math.abs(Math.round(s));
  return (
    (s < 0 ? "−" : "") +
    (n >= 60 ? Math.floor(n / 60) + " 分 " : "") +
    (n % 60 || !n ? (n % 60) + " 秒" : "")
  );
}
export function Preparation({
  value,
  answer,
  policy,
  disabled,
}: {
  value?: number;
  answer: (v: 0 | 180) => void;
  policy: Decision;
  disabled?: boolean;
}) {
  if (!policy.ask && value === undefined) return null;
  return (
    <div className="gm-prepare">
      <strong>{policy.question}</strong>
      <div>
        {([0, 180] as const).map((v) => (
          <button
            key={v}
            aria-pressed={value === v}
            disabled={disabled}
            onClick={() => answer(v)}
          >
            {v ? "需要 3 分钟" : "可以直接走"}
          </button>
        ))}
      </div>
    </div>
  );
}
const choice = (v?: number) =>
  v === undefined ? "无法留足余量" : v === 0 ? "直达" : v + " 分钟咖啡";
export function ClosureSwitch({
  cutoff,
  checked,
  set,
  offline = false,
}: {
  cutoff: number;
  checked: boolean;
  set: (v: boolean) => void;
  offline?: boolean;
}) {
  const { start, end } = exitClosure(cutoff);
  return (
    <label className="gm-closure">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => set(e.currentTarget.checked)}
      />
      模拟咖啡店出口关闭 {stamp(start, offline).slice(0, 5)}–
      {stamp(end, offline).slice(0, 5)}
    </label>
  );
}
export function Reason({
  policy: p,
  offline = false,
}: {
  policy: Decision;
  offline?: boolean;
}) {
  const t = (s: number) => stamp(s, offline);
  const selected = p.rows.find((r) => r.minutes === p.minutes);
  return (
    <div className="gm-reason">
      <p>
        {p.reason}{" "}
        {selected
          ? "建议" +
            choice(selected.minutes) +
            "，预计 " +
            t(selected.eta) +
            " 到口。"
          : "没有能按时到口的方案。"}
        {p.ask
          ? "无需收拾可选" +
            choice(p.ready) +
            "，需要收拾则选" +
            choice(p.packing) +
            "。"
          : ""}
      </p>
      {p.ask && (
        <p>
          追问最多可多休息 {duration(p.gain)}，打扰成本 {duration(p.cost)}
          ，净收益 {duration(p.net)}。未回答时先按无需整理试算。
          {p.reminder !== undefined &&
            "建议在 " + t(p.reminder) + " 前确认是否需要收拾。"}
        </p>
      )}
      {p.latestWalk !== undefined && p.latestPrep !== undefined && (
        <p>
          {p.minutes ? "最晚 " + t(p.latestPrep) + " 结束咖啡，" : ""}最晚{" "}
          {t(p.latestWalk)} 出发可留足余量。
        </p>
      )}
      {p.windows.length > 1 && (
        <p>
          可行时段{" "}
          {p.windows.map((w) => t(w.start) + "–" + t(w.end)).join(" / ")}
        </p>
      )}
    </div>
  );
}
// Compute the reminder from the current signed route, including live holds.
export function cafeTiming(
  stages: Timed[],
  spent: number,
  now: number,
  cutoff: number,
  buffer: number,
  packing: number,
) {
  const cafe = stages.find((s) => s.kind === "cafe" && s.end > spent);
  if (!cafe) return;
  const remaining = Math.max(0, Math.ceil(cafe.end - spent));
  const prep = Math.min(packing, remaining);
  const walk = (stages.at(-1)?.end ?? 0) - cafe.end;
  const w = solveWindow({
    now:
      Math.ceil(now) + Math.max(0, Math.ceil(cafe.start + cafe.walk_s - spent)),
    cutoff,
    buffer,
    walk,
    preparation: prep,
  });
  return {
    latest: w.latestPrep,
    walk: w.latestWalk,
    packing: packing > 0 && remaining <= packing,
    ending: now + remaining - prep,
  };
}
export function Explanation(props: Props) {
  const {
    gate,
    now,
    eta,
    buffer,
    cutoff,
    spent,
    stages,
    traffic,
    offline,
    evidence: e,
    decision,
    preparation = 0,
  } = props;
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => {
    props.onOpen(false);
    ref.current?.close();
  };
  const [pending, setPending] = useState(false),
    [error, warn] = useState("");
  const a = useMemo(() => forecast(traffic), [traffic]);
  const sec = stages.find((s) => s.kind === "security"),
    reached = !sec || spent >= sec.start + sec.walk_s;
  const t = (s: number) => stamp(s, !!offline);
  const dt = (v?: string | null) =>
    v ? t(Date.parse(v) / 1000) : "无可行时间";
  const latest =
    offline && !offline.preserved
      ? solveWindow({
          now: 0,
          cutoff,
          buffer,
          preparation: 0,
          walk: Math.ceil(eta - offline.start),
        }).latestWalk
      : undefined;
  const active = cafeTiming(stages, spent, now, cutoff, buffer, preparation);
  async function change(s: Scenario) {
    if (s === traffic || pending || reached) return;
    warn("");
    setPending(true);
    try {
      await props.change(s);
    } catch (err) {
      warn(
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "未能更新路线，请再试一次。",
      );
    } finally {
      setPending(false);
    }
  }
  const margin = Math.floor(cutoff - eta);
  return (
    <>
      <button
        className="gm-explain"
        aria-label="算法依据"
        onClick={() => {
          warn("");
          props.onOpen(true);
          ref.current?.showModal();
          ref.current?.scrollTo(0, 0);
        }}
      >
        <ChartNoAxesCombined size={17} />
        <span>算法依据</span>
      </button>
      {createPortal(
        <dialog
          ref={ref}
          className="gm-evidence"
          aria-label="行程算法依据"
          onCancel={() => props.onOpen(false)}
          onClick={(evt) => {
            if (evt.target === evt.currentTarget) close();
          }}
        >
          <div className="gm-content">
            <div className="gm-heading">
              <div>
                <small>
                  {offline ? "离线演示 · 浏览器计算" : "LIVE · 本机规划"}
                </small>
                <h2>行程依据</h2>
              </div>
              <button aria-label="关闭算法依据" onClick={close}>
                <X size={18} />
              </button>
            </div>
            <div className="gm-summary" aria-live="polite">
              <div>
                {decision ? "按原计划到达" : "预计到达"} {gate}
                <b>{t(eta)}</b>
              </div>
              <div>
                {margin >= 0 ? "距截止" : "晚于截止"}
                <b>{duration(Math.abs(margin))}</b>
              </div>
            </div>
            <section>
              <h3>
                <Clock3 />
                安检等待预测 <small>A3 · LightGBM</small>
              </h3>
              <div className="gm-switch">
                {(["default", "busy"] as const).map((s) => (
                  <button
                    key={s}
                    aria-pressed={s === traffic}
                    disabled={pending || reached || props.disabled}
                    onClick={() => change(s)}
                  >
                    {s === "busy" ? "繁忙客流" : "常规客流"}
                  </button>
                ))}
              </div>
              <div className="gm-stats">
                <div>
                  P50 中位数<strong>{duration(a.p50_s)}</strong>
                </div>
                <div>
                  P90 保守值<strong>{duration(a.p90_s)}</strong>
                </div>
                <div>
                  安检总用时
                  <strong>{sec ? duration(sec.service_s) : "—"}</strong>
                </div>
              </div>
              <p>
                {reached
                  ? "已进入或完成安检，保留本次进度。"
                  : pending
                    ? "正在重新规划…"
                    : "按 P50 变化量调整模拟排队，另计办理时间。"}
                {a.delta_s > 0
                  ? "繁忙比常规多 " + duration(a.delta_s) + "。"
                  : ""}
              </p>
              {error && <p role="alert">{error}</p>}
              <details>
                <summary>{a.label}</summary>
                <p>
                  {a.station} 站 ·{" "}
                  {a.decision_at.slice(0, 16).replace("T", " ")} 当地时间，预测{" "}
                  {a.horizon_min} 分钟后。最近七次看板读数从新到旧为{" "}
                  {a.observations_min.join(" / ")} 分钟。
                </p>
                <p>{a.attribution}</p>
              </details>
            </section>
            <section>
              <h3>
                <Route />
                路线与到站倒推 <small>{offline ? "离线路网" : "PAJP"}</small>
              </h3>
              {offline ? (
                <>
                  <p>
                    在内置 T2
                    子图上按耗时寻路，依次通过入口检查、值机与安检。当前路线{" "}
                    {stages.length} 段
                    {offline.preserved
                      ? "，保留换口前 " + offline.preserved + " 段"
                      : ""}
                    。
                  </p>
                  {latest !== undefined && (
                    <p>
                      保留 {buffer / 60} 分钟余量，最晚{" "}
                      {t(Math.floor(latest / 60) * 60)} 进入航站楼。
                    </p>
                  )}
                </>
              ) : e ? (
                <>
                  <p>
                    {e.tasks} 个任务 · {e.searches} 次搜索 · {e.candidates}{" "}
                    次评估。
                    {e.replanned
                      ? "已保留 " + e.preserved + " 个路段，从当前位置接续。"
                      : ""}
                  </p>
                  {!e.replanned && (
                    <p>
                      最晚入楼 {dt(e.latest_full_at)}，允许放弃可选停留时为{" "}
                      {dt(e.latest_flex_at)}。倒推核验 {e.checked} 次。
                    </p>
                  )}
                </>
              ) : (
                <p>该行程缺少求解记录，请重新规划。</p>
              )}
              <p>
                剩余 {duration(Math.max(0, eta - now))} · {t(cutoff)} 截止 ·
                目标提前 {buffer / 60} 分钟
                {sec?.queue_s != null
                  ? " · 预测排队 " + duration(sec.queue_s)
                  : ""}
              </p>
            </section>
            <section>
              <h3>
                <MessagesSquare />
                咖啡与出发提醒 <small>PA3</small>
              </h3>
              {props.onClosure && (
                <ClosureSwitch
                  cutoff={cutoff}
                  offline
                  checked={!!props.closure}
                  set={props.onClosure}
                />
              )}
              {decision ? (
                <Reason policy={decision} offline={!!offline} />
              ) : active ? (
                <p>
                  {active.packing ? "正在收拾行李。" : ""}
                  {active.latest !== undefined && active.walk !== undefined
                    ? "最晚 " +
                      t(active.latest) +
                      " 结束咖啡，" +
                      t(active.walk) +
                      " 出发。"
                    : "当前路线无法留足余量，请尽快出发。"}
                </p>
              ) : (
                <p>
                  {offline
                    ? "在「选择」节点比较三种方案，回答会改变推荐时才追问。"
                    : "进入 T2 后点「咖啡方案」，比较喝 20 分钟、5 分钟和直达。回答会改变推荐时才追问。"}
                </p>
              )}
            </section>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
