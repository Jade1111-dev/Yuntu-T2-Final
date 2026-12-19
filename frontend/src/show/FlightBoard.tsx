import {
  ArrowRight,
  ChartNoAxesCombined,
  Check,
  Clock3,
  Coffee,
  CornerDownRight,
  CupSoda,
  Footprints,
  Plane,
  PlaneTakeoff,
  Route,
  ShieldCheck,
  Sparkles,
  Timer,
  TriangleAlert,
} from "lucide-react";
import { solveWindow, type Decision } from "../decision/policy";
import { arrivalBudget } from "../decision/assessment";
import { Preparation } from "../decision/Explanation";
import { type Scenario } from "../decision/forecast";
import {
  BUFFER,
  CUTOFF,
  START,
  clock,
  type Coffee as Minutes,
  type State,
  type frame,
} from "./engine";
import { CoffeeArt } from "./FlightArt";

type Frame = ReturnType<typeof frame>;
const span = (v: number) => {
  const n = Math.abs(Math.floor(v)),
    m = Math.floor(n / 60);
  return (
    (m ? m + " 分" : "") +
    (n % 60 || !m ? (m ? " " : "") + (n % 60) + " 秒" : "")
  );
};

export function FlightLine({ gate }: { gate: string }) {
  return (
    <div className="flight-line">
      <div className="ident">
        <PlaneTakeoff size={18} /> GM8306
      </div>
      <span>
        广州 <ArrowRight size={13} /> 上海
      </span>
      <div className="departure-gate">
        <span>{gate === "B268" ? "2F" : "4F"}</span>
        {gate}
      </div>
    </div>
  );
}

// Proportions use one time scale from entry to deadline, even when the
// passenger waits at a fixed position. The striped interval is the buffer.
export function Timing({
  f,
  initial,
  atGate,
  missed,
  comparing,
}: {
  f: Frame;
  initial: boolean;
  atGate: boolean;
  missed: boolean;
  comparing: boolean;
}) {
  const { eta, now } = f;
  const { state, margin } = arrivalBudget(eta, CUTOFF, BUFFER);
  const right = Math.max(CUTOFF, eta);
  const pos = (v: number) =>
    Math.min(100, Math.max(0, (100 * (v - START)) / (right - START))) + "%";
  const arrival = pos(eta);
  return (
    <div className="timing" data-state={missed ? "late" : state}>
      <div className="time-pair">
        <div>
          <span>
            {atGate
              ? "实际到口"
              : missed
                ? "当前时间"
                : initial
                  ? "直达预计到口"
                  : comparing
                    ? "喝 20 分钟咖啡后到口"
                    : "预计到口"}
          </span>
          <b>{clock(missed ? now : eta)}</b>
        </div>
        <div>
          <span>登机截止</span>
          <b>{clock(CUTOFF, true)}</b>
        </div>
      </div>
      {!missed && (
        <div
          className="scale"
          role="img"
          aria-label={
            "从 " +
            clock(START, true) +
            " 到 " +
            clock(CUTOFF, true) +
            "，目标 " +
            clock(CUTOFF - BUFFER, true) +
            " 前到口"
          }
        >
          <div
            className="reserve"
            style={{ left: pos(CUTOFF - BUFFER), width: pos(START + BUFFER) }}
          />
          <div className="used" style={{ width: arrival }} />
          <div className="cursor" style={{ left: arrival }}>
            <Plane fill="currentColor" />
          </div>
          <div className="limit" style={{ left: pos(CUTOFF) }} />
        </div>
      )}
      <div className="time-caption">
        <strong>
          {state === "late" || missed ? <TriangleAlert /> : <Clock3 />}
          {missed
            ? "未能在截止前到口"
            : margin === 0
              ? "到口时已截止"
              : (margin < 0 ? "预计晚 " : atGate ? "提前 " : "预计提前 ") +
                span(margin)}
        </strong>
        <span>
          {missed ? "请联系航司" : "目标提前 " + BUFFER / 60 + " 分钟"}
        </span>
      </div>
    </div>
  );
}
export function StartStory() {
  return (
    <div className="question">
      <CoffeeArt />
      <h1>
        想喝杯咖啡，
        <br />
        <em>还赶得上登机吗？</em>
      </h1>
      <p>
        计划休息 <b>20 分钟</b>，提前 <b>{BUFFER / 60} 分钟</b>到口。
      </p>
    </div>
  );
}

export function Forecast({
  f,
  mode,
  change,
}: {
  f: Frame;
  mode: Scenario;
  change: (v: Scenario) => void;
}) {
  const sec = f.originalStages.find((s) => s.kind === "security");
  const latest = solveWindow({
    now: 0,
    cutoff: CUTOFF,
    buffer: BUFFER,
    preparation: 0,
    walk: Math.ceil(f.eta - START),
  }).latestWalk;
  return (
    <section className="prediction" aria-label="安检与入楼预测">
      <div className="prediction-top">
        <h2>
          <ChartNoAxesCombined />
          安检预测
        </h2>
        <div className="traffic" role="group" aria-label="模拟安检客流">
          {(["default", "busy"] as const).map((k) => (
            <button key={k} aria-pressed={mode === k} onClick={() => change(k)}>
              {k === "busy" ? "繁忙" : "常规"}
            </button>
          ))}
        </div>
      </div>
      <div className="predicted" aria-live="polite">
        <div>
          <span>
            <ShieldCheck />
            D2 排队
          </span>
          <strong>{sec?.queue_s == null ? "—" : span(sec.queue_s)}</strong>
        </div>
        <div>
          <span>
            <Timer />
            最晚入楼
          </span>
          <strong>
            {latest == null ? "—" : clock(Math.floor(latest / 60) * 60, true)}
          </strong>
        </div>
      </div>
    </section>
  );
}

export function GateUpdate({ f, delay }: { f: Frame; delay: boolean }) {
  const wait = f.now - f.switchAt;
  return (
    <div className="gate-alert">
      <div className="gate-title">
        {delay ? <Clock3 /> : <Route />}
        {delay ? "原地停留" : "登机口变更"}
      </div>
      {delay ? (
        <h1>
          已停留{" "}
          <em>
            {Math.floor(wait / 60)} 分 {String(wait % 60).padStart(2, "0")} 秒
          </em>
        </h1>
      ) : (
        <h1>
          <s>B268</s>
          <ArrowRight />
          <em>B155</em>
        </h1>
      )}
      <p>
        {delay
          ? "旅客位置不变，剩余时间持续减少。"
          : "目的地从 2F 改到 4F，已从当前位置重算。"}
      </p>
    </div>
  );
}

export function Rerouted({
  f,
  policy,
  delay,
}: {
  f: Frame;
  policy: Decision;
  delay: boolean;
}) {
  const ok = policy.best === 20;
  return (
    <div className="rerouted">
      <div className="stamp">
        <Check />
        值机已完成 <Check />
        安检已完成
      </div>
      <p>
        {delay
          ? ok
            ? "仍可保留 20 分钟咖啡。"
            : "咖啡时间需要调整，查看其他可行方案。"
          : `保留已走的 ${f.preserved} 段行程，` +
            (ok ? "仍能喝 20 分钟咖啡。" : "需调整咖啡计划。")}
      </p>
    </div>
  );
}

type ChoicesProps = {
  state: State;
  policy: Decision;
  countdown: number;
  answer: (v: 0 | 180) => void;
  choose: (n: Minutes) => void;
  wait: (n: number) => void;
};
export function Choices({
  state,
  policy,
  countdown,
  answer,
  choose,
  wait,
}: ChoicesProps) {
  const selected = policy.rows.find((r) => r.minutes === policy.minutes);
  const direct = policy.rows.find((r) => !r.minutes)!;
  const slack = (selected ?? direct).margin - BUFFER;
  const ready = policy.best !== undefined;
  const reason = !selected ? (
    "所有方案均无法在 " + clock(CUTOFF, true) + " 前到口。"
  ) : !ready ? (
    "直达可提前 " + span(direct.margin) + " 到口，未达预留目标。"
  ) : selected.minutes === 0 ? (
    policy.rows.find((r) => r.minutes === 5)?.blocked ? (
      "咖啡店出口关闭，绕行方案不可用。"
    ) : state.preparation === 180 ? (
      "计入 3 分钟收拾时间，喝咖啡会挤占预留。"
    ) : (
      "再停留 5 分钟就无法留足 " + BUFFER / 60 + " 分钟。"
    )
  ) : (
    <>
      扣除 {BUFFER / 60} 分钟预留，
      {slack === 0 ? (
        "刚好达标"
      ) : (
        <>
          {slack < 60 ? "只剩 " : "还剩 "}
          <b>{span(slack)}</b>
        </>
      )}
      。
    </>
  );
  return (
    <>
      <div className="recommendation" data-risk={!ready}>
        <div className="agent-line">
          <Sparkles />
          云途行程助手
          <span>
            {countdown
              ? countdown + " 秒后自动选择"
              : "登机截止 " + clock(CUTOFF, true)}
          </span>
        </div>
        <h1>
          {!selected
            ? "请立即联系航司"
            : !selected.minutes
              ? "直接前往 B155"
              : selected.minutes === 20
                ? "保留 20 分钟咖啡"
                : "咖啡缩短至 5 分钟"}
        </h1>
        <p>{reason}</p>
      </div>
      <div className="offers">
        <div className="offer-head">
          <span>可选方案</span>
          <span>预计到口</span>
          <span>距截止</span>
        </div>
        {policy.rows.map((q) => {
          const best = q.minutes === policy.best;
          const Icon =
            q.minutes === 20 ? Coffee : q.minutes === 5 ? CupSoda : Footprints;
          return (
            <button
              key={q.minutes}
              data-id={q.minutes}
              data-best={best}
              data-late={q.margin <= 0 || q.blocked}
              data-tight={!q.meetsBuffer}
              disabled={q.blocked}
              onClick={() => choose(q.minutes as Minutes)}
            >
              <b>
                <Icon />
                {q.minutes === 20
                  ? "喝 20 分钟"
                  : q.minutes === 5
                    ? "喝 5 分钟"
                    : "直接走"}
                {best && <small>推荐</small>}
              </b>
              <span>{clock(q.eta)}</span>
              <em>
                {q.blocked
                  ? "出口关闭"
                  : q.margin === 0
                    ? "已截止"
                    : (q.margin < 0 ? "晚 " : "余 ") +
                      Math.floor(Math.abs(q.margin) / 60) +
                      "分" +
                      String(Math.abs(q.margin) % 60).padStart(2, "0") +
                      "秒"}
              </em>
            </button>
          );
        })}
      </div>
      <Preparation policy={policy} value={state.preparation} answer={answer} />
      <div className="wait-controls">
        <span>
          <Clock3 />
          模拟停留
        </span>
        {[0, 15, 20, 30].map((n) => (
          <button
            key={n}
            aria-pressed={state.delay === n * 60}
            onClick={() => wait(n * 60)}
          >
            {n} 分
          </button>
        ))}
      </div>
      <p className="note">
        <CornerDownRight />
        {countdown
          ? "自动采用当前建议，点击方案可手动选择。"
          : "点选方案继续导航，也可调整停留时间再比较。"}
      </p>
    </>
  );
}

// Compare the executed trip with the original café request at the same
// decision time, including any seconds spent waiting for the reply.
export function ArrivalResult({
  policy,
  state,
  f,
}: {
  policy: Decision;
  state: State;
  f: Frame;
}) {
  const original = policy.rows.find((row) => row.minutes === 20);
  const compare =
    original && !original.blocked && original.eta > f.eta && state.coffee < 20;
  return (
    <div>
      <b>
        {compare
          ? (state.coffee
              ? "喝了 " + state.coffee + " 分钟咖啡"
              : "直接去登机口") +
            "，省下 " +
            span(original.eta - f.eta)
          : state.coffee
            ? "咖啡停留 " + state.coffee + " 分钟"
            : "直达登机口"}
      </b>
      <span>
        {compare
          ? "若仍喝 20 分钟，预计 " + clock(original.eta) + " 到口"
          : original?.blocked
            ? "原咖啡计划遇到出口关闭"
            : "实际到口 " + clock(f.eta)}
      </span>
    </div>
  );
}
