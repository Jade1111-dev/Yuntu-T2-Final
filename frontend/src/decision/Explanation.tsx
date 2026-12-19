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
import type { Result, Shop, Timed } from "../t2/trip";
import evaluation from "./phl-evaluation.json";
import { arrivalBudget, queueStress, securityState } from "./assessment";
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
  visits?: Result["schedule"]["visits"];
  shops?: Shop[];
  entered?: boolean;
  offline?: { preserved: number; start: number };
  decision?: Decision;
  preparation?: number;
  closure?: boolean;
  onClosure?: (v: boolean) => void;
};
export function stamp(seconds: number, offline = false, base = seconds) {
  const local = (s: number) => Math.floor(s) + (offline ? 0 : 28800);
  const date = new Date(local(seconds) * 1000).toISOString();
  const diff =
    Math.floor(local(seconds) / 86400) - Math.floor(local(base) / 86400);
  const prefix =
    diff === 0
      ? ""
      : diff === 1
        ? "次日 "
        : diff === -1
          ? "前日 "
          : date.slice(5, 10) + " ";
  return prefix + date.slice(11, 19);
}
function balance(b: ReturnType<typeof arrivalBudget>) {
  if (b.state === "late")
    return b.margin === 0
      ? "恰逢截止，无法登机"
      : "超过截止 " + duration(-b.margin);
  if (b.slack < 0) return "能赶上，距预留目标还差 " + duration(-b.slack);
  return b.slack === 0
    ? "刚好达标，没有额外时间"
    : "达标后还剩 " + duration(b.slack);
}
function duration(s: number) {
  const n = Math.abs(Math.round(s));
  return (
    (s < 0 ? "−" : "") +
    (n >= 60 ? Math.floor(n / 60) + (n % 60 ? " 分 " : " 分") : "") +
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
  now = cutoff,
}: {
  now?: number;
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
      模拟咖啡店出口关闭 {stamp(start, offline, now).slice(0, -3)}–
      {stamp(end, offline, now).slice(0, -3)}
    </label>
  );
}
export function Reason({
  policy: p,
  now,
  offline = false,
}: {
  policy: Decision;
  now?: number;
  offline?: boolean;
}) {
  const t = (s: number) => stamp(s, offline, now);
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
          {p.confirmBy !== undefined &&
            "按当前方案，最晚 " + t(p.confirmBy) + " 确认，超时需重新比较。"}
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
  const { stage: sec, locked: reached, resumed } = securityState(stages, spent);
  const budget = arrivalBudget(eta, cutoff, buffer);
  const stress = queueStress(stages, spent, eta, a, props.visits, props.shops);
  const projected =
    stress?.eta == null ? undefined : arrivalBudget(stress.eta, cutoff, buffer);
  const t = (s: number) => stamp(s, !!offline, now);
  const beforeEntry = spent <= 0 && !props.entered;
  const selected = decision?.rows.find((r) => r.minutes === decision.minutes);
  const dt = (v?: string | null) =>
    v ? t(Date.parse(v) / 1000) : "无可行时间";
  const latest =
    offline && !offline.preserved && beforeEntry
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
                {decision ? "原计划到达" : "预计到达"} {gate}
                <b>{t(budget.arrival)}</b>
              </div>
              <div>
                {budget.margin < 0
                  ? "晚于截止"
                  : budget.margin === 0
                    ? "恰逢截止"
                    : "距截止"}
                <b>{duration(Math.abs(budget.margin))}</b>
              </div>
            </div>
            <div className="gm-balance" data-state={budget.state}>
              <span>
                {t(cutoff)} 截止 · 目标提前 {buffer / 60} 分钟
              </span>
              <strong>{balance(budget)}</strong>
            </div>
            {selected && (
              <p className="gm-proposed">
                {decision?.ask ? "按无需收拾试算" : "建议方案"} ·{" "}
                {choice(selected.minutes)}，{t(selected.eta)} 到口，
                {balance(arrivalBudget(selected.eta, cutoff, buffer))}。
              </p>
            )}
            <section>
              <h3>
                <Clock3 />
                安检用时 <small>A3 · 情景模拟</small>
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
              {sec && sec.queue_s != null && (
                <div className="gm-stats">
                  <div>
                    模拟排队<strong>{duration(sec.queue_s)}</strong>
                  </div>
                  <div>
                    净办理
                    <strong>{duration(sec.service_s - sec.queue_s)}</strong>
                  </div>
                  <div>
                    {resumed ? "安检续办合计" : "安检合计"}
                    <strong>{duration(sec.service_s)}</strong>
                  </div>
                </div>
              )}
              {pending && <p role="status">正在重新规划…</p>}
              {error && <p role="alert">{error}</p>}
              {reached ? (
                <p>
                  {sec && sec.queue_s == null
                    ? "已按实际报告更新安检用时，停止叠加预测。"
                    : sec
                      ? "已进入或完成安检，保留进度，不再追加排队时间。"
                      : "当前行程没有待预测的安检。"}
                </p>
              ) : (
                stress && (
                  <div
                    className="gm-stress"
                    data-state={projected?.state ?? "tight"}
                  >
                    <strong>
                      同路线压力测试 · 再排 {duration(stress.extra)}
                    </strong>
                    {projected ? (
                      <p>
                        {stress.absorbed
                          ? "等开店抵消 " + duration(stress.absorbed) + "，"
                          : ""}
                        预计 {t(projected.arrival)} 到口，{balance(projected)}。
                        {projected.state !== "ok" &&
                          "建议减少可选停留并重新规划。"}
                      </p>
                    ) : (
                      <p>
                        需重新核对「{stress.conflict}」的营业时间，请重新规划。
                      </p>
                    )}
                  </div>
                )
              )}
              <p>
                参考费城机场 PHL 历史看板，白云 T2 尚无现场校准。
                {!reached &&
                  "排队按 P50 差值调整，压力测试另加 P90 与 P50 的差值。"}
              </p>
              <details className="gm-sample">
                <summary>
                  查看模型误差与数据来源 ·{" "}
                  {evaluation.rows.toLocaleString("en-US")} 条留出记录
                </summary>
                <p>
                  {a.station} 站 ·{" "}
                  {a.decision_at.slice(0, 16).replace("T", " ")}{" "}
                  当地时间。最近七次看板从新到旧为{" "}
                  {a.observations_min.join(" / ")} 分钟。LightGBM 预测{" "}
                  {a.horizon_min} 分钟后的看板中位数 P50 为 {duration(a.p50_s)}
                  ，P90 为 {duration(a.p90_s)}。本情景较常规排队增加{" "}
                  {duration(a.delta_s)}。
                </p>
                <p>
                  {evaluation.first} 至 {evaluation.last}
                  ，同站、同提前量的平均绝对误差为{" "}
                  {evaluation.p50_mae_s.toFixed(1)} 秒，沿用最新读数为{" "}
                  {evaluation.last_reading_mae_s.toFixed(1)} 秒。
                  {evaluation.days} 天中有 {evaluation.days_lower_mae}{" "}
                  天模型误差更低。
                </p>
                <p>
                  真实看板值不超过预测 P90 的占比为{" "}
                  {((evaluation.p90_covered * 100) / evaluation.rows).toFixed(
                    2,
                  )}
                  %。该比例无法推算个人准时登机概率。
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
                  {beforeEntry && !e.replanned && (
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
                预计剩余 {duration(Math.max(0, eta - now))}。
                {!beforeEntry
                  ? "已入楼，按当前位置计算后续行程。"
                  : "倒推只考虑登机截止，未核对航司值机或托运截止。"}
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
                  now={now}
                  offline
                  checked={!!props.closure}
                  set={props.onClosure}
                />
              )}
              {decision ? (
                <Reason policy={decision} now={now} offline={!!offline} />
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
