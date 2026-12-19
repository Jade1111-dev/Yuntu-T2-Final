import { useEffect, useRef, useState } from "react";
import { ArrowRight, Coffee, PlaneTakeoff, X } from "lucide-react";
import { gates, gateFloor } from "../indoor/plan";
import type { useLive } from "./live";
import type { useRecalculate, CoffeeOption } from "./recalculate";
import { china, time, type Settings, type Timed } from "./trip";
import "./live-options.css";
import { decide, exitClosure } from "../decision/policy";
import {
  ClosureSwitch,
  Preparation,
  Reason,
  cafeTiming,
} from "../decision/Explanation";

type Props = {
  live: ReturnType<typeof useLive>;
  replan: ReturnType<typeof useRecalculate>;
  settings: Settings;
  stages: Timed[];
  overlayOpen: boolean;
};

function message(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "暂时无法连接行程服务，原安排未改变。";
}

function duration(seconds: number) {
  const amount = Math.abs(seconds);
  return (
    Math.floor(amount / 60) +
    " 分 " +
    String(amount % 60).padStart(2, "0") +
    " 秒"
  );
}

function stamp(ms: number, base: number) {
  return time(ms, base) + ":" + new Date(ms).toISOString().slice(17, 19);
}

function CoffeePanel({
  live,
  replan,
  settings,
  stages,
  close,
  holdAfter,
  urgent,
}: Props & { close: () => void; holdAfter: boolean; urgent: boolean }) {
  const [options, setOptions] = useState<CoffeeOption[]>();
  const [error, setError] = useState("");
  const [preparation, answer] = useState<0 | 180 | undefined>(
    settings.pack_min === 3 ? 180 : undefined,
  );
  const [wait, changeWait] = useState("15"),
    [closure, toggleClosure] = useState(false);
  const pack = preparation ? 3 : 0;
  const [revision, retry] = useState(0);
  const request = useRef(replan.compareCoffee);
  request.current = replan.compareCoffee;
  useEffect(() => {
    let current = true;
    setOptions(undefined);
    setError("");
    request.current(pack).then(
      (reply) => {
        if (current) setOptions(reply.options);
      },
      (reason) => {
        if (current) setError(message(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [revision, pack]);

  const cutoff = china(settings.cutoff_at);
  const reserve = settings.buffer_min * 60;
  const active = stages[live.stageIndex];
  const atCafe = active?.kind === "cafe" && live.progress >= 1;
  const alreadySpent = atCafe
    ? Math.max(0, live.spent - live.indoor - active.start - active.walk_s)
    : 0;
  const minutes = settings.stops?.find((s) => s.kind === "cafe")?.minutes ?? 0;
  // The comparison holds the dot. Only the delay changes; walking and
  // service durations came from the same signed cursor for all choices.
  const rows = options?.map((option) => {
    if ("error" in option)
      return { error: option.error, minutes: option.minutes };
    if (option.minutes && alreadySpent >= option.minutes * 60)
      return { error: "已超过这一停留时长", minutes: option.minutes };
    const delta =
      option.minutes === minutes &&
      (!minutes || pack === (settings.pack_min ?? 0))
        ? 0
        : option.elapsed_s - (live.duration - live.indoor);
    const eta = Math.ceil(live.eta / 1000 + delta) * 1000;
    return { ...option, eta, margin: (cutoff - eta) / 1000 };
  });
  const policy = decide({
    now: Math.ceil(live.clock / 1000),
    cutoff: cutoff / 1000,
    buffer: reserve,
    replyDelay: live.running ? undefined : 0,
    preparation,
    options:
      rows?.flatMap((row) =>
        "error" in row
          ? []
          : [
              {
                minutes: row.minutes,
                eta: row.eta / 1000 - (row.minutes ? pack * 60 : 0),
                approach: row.approach_s,
                closures:
                  closure && row.minutes ? [exitClosure(cutoff / 1000)] : [],
                consumed: Math.floor(alreadySpent),
              },
            ],
      ) ?? [],
  });
  const best = rows?.find((row) => row.minutes === policy.best);
  const reachable = policy.minutes !== undefined;
  async function apply(token: string) {
    try {
      await replan.chooseCoffee(token, holdAfter);
    } catch (reason) {
      setOptions(undefined);
      setError(message(reason));
    }
  }
  return (
    <section
      className="live-coffee-card"
      aria-label="咖啡方案比较"
      aria-busy={replan.busy}
    >
      <header>
        <div>
          <strong>
            {urgent ? "时间紧张，调整咖啡停留" : "还能停下来喝咖啡吗？"}
          </strong>
          <p>
            {settings.gate} · {time(cutoff, live.clock)} 截止 · 预留{" "}
            {settings.buffer_min} 分钟
          </p>
        </div>
        <button
          aria-label="关闭咖啡比较"
          onClick={close}
          disabled={replan.busy}
        >
          <X />
        </button>
      </header>
      {error ? (
        <p role="alert">
          {error} <button onClick={() => retry((n) => n + 1)}>重新试算</button>
        </p>
      ) : !rows ? (
        <p role="status">正在从当前位置比较路线…</p>
      ) : (
        <>
          <Preparation
            policy={policy}
            value={preparation}
            answer={(v) => {
              if (!!v !== !!preparation) setOptions(undefined);
              answer(v);
            }}
            disabled={replan.busy}
          />
          <div className="live-coffee-row live-coffee-head">
            <span>{atCafe ? "总停留时间" : "咖啡停留"}</span>
            <span>预计到口</span>
            <span>距截止</span>
            <i />
          </div>
          {rows.map((row) => {
            const title = row.minutes
              ? row.minutes + " 分钟"
              : atCafe
                ? "结束停留"
                : "不喝咖啡";
            if ("error" in row)
              return (
                <p key={row.minutes}>
                  {title} · {row.error}
                </p>
              );
            const chosen =
              row.minutes === minutes &&
              (!minutes || pack === (settings.pack_min ?? 0));
            const blocked = policy.rows.find(
              (r) => r.minutes === row.minutes,
            )?.blocked;
            const late = row.margin <= 0;
            return (
              <button
                className="live-coffee-row"
                key={row.minutes}
                data-recommended={best === row}
                data-risk={
                  late ? "late" : row.margin < reserve ? "tight" : "ok"
                }
                disabled={replan.busy || late || blocked}
                onClick={() => (chosen ? close() : apply(row.token))}
              >
                <span>
                  {title}
                  {chosen && <small>当前</small>}
                </span>
                <span>{stamp(row.eta, live.clock)}</span>
                <span>
                  {blocked
                    ? "出口关闭"
                    : row.margin === 0
                      ? "恰好截止"
                      : (late ? "晚 " : "余 ") + duration(row.margin)}
                </span>
                <ArrowRight />
              </button>
            );
          })}
          <p>
            {!reachable
              ? "均赶不上登机截止，请联系航司工作人员。"
              : best?.minutes && "margin" in best
                ? "咖啡安排 " +
                  best.minutes +
                  " 分钟，仍能提前 " +
                  Math.floor(best.margin / 60) +
                  " 分钟到口。"
                : best
                  ? "建议跳过咖啡，保留充足时间。"
                  : "没有方案能满足预留时间，建议尽快前往登机口。"}
          </p>
          <details className="gm-rationale">
            <summary>模拟耽搁、出口关闭与追问依据</summary>
            <div className="gm-dwell">
              原地等待
              <input
                aria-label="原地等待分钟数"
                type="number"
                min={1}
                max={180}
                step={1}
                value={wait}
                onChange={(e) => changeWait(e.currentTarget.value)}
              />
              分钟
              <button
                disabled={
                  replan.busy ||
                  !Number.isInteger(+wait) ||
                  +wait < 1 ||
                  +wait > 180
                }
                onClick={() => live.addWait(+wait * 60)}
              >
                计入行程
              </button>
            </div>
            <ClosureSwitch
              cutoff={cutoff / 1000}
              now={live.clock / 1000}
              checked={closure}
              set={toggleClosure}
            />
            <Reason policy={policy} now={live.clock / 1000} />
          </details>
        </>
      )}
      <footer>
        <span>{live.running ? "原地停留 · 时间继续" : "模拟时间已暂停"}</span>
        <button disabled={replan.busy} onClick={close}>
          保留当前安排
        </button>
      </footer>
    </section>
  );
}

export function LiveOptions(props: Props) {
  const { live, settings, replan, stages, overlayOpen } = props;
  const { gate } = settings;
  const [destination, select] = useState(() =>
    gate.startsWith("B")
      ? gate === "B155"
        ? "B268"
        : "B155"
      : gate === "A168"
        ? "A145"
        : "A168",
  );
  const [panel, show] = useState<{ key: string; hold: boolean }>();
  const [error, warn] = useState("");
  const dismissed = useRef("");
  const elapsed = live.spent - live.indoor;
  const cafe = stages.find((s) => s.kind === "cafe" && s.end > elapsed);
  const alarm = cafeTiming(
    stages,
    elapsed,
    live.clock / 1000,
    china(settings.cutoff_at) / 1000,
    settings.buffer_min * 60,
    (settings.pack_min ?? 0) * 60,
  );
  const completed =
    !cafe && stages.some((s) => s.kind === "cafe" && s.end <= elapsed);
  const urgent =
    !!cafe &&
    china(settings.cutoff_at) - live.eta <
      Math.max(1, settings.buffer_min * 60000);
  const disabled =
    replan.busy || replan.expired || live.blocked || !replan.progress;
  const open = panel?.key === replan.key && live.holding && !replan.dragging;
  function compare() {
    warn("");
    show({ key: replan.key, hold: live.holding });
    live.setHolding(true);
  }
  function close() {
    dismissed.current = replan.key;
    if (panel && panel.key === replan.key && !panel.hold && live.holding)
      live.setHolding(false);
    show(undefined);
  }
  useEffect(() => {
    if (panel && (!open || overlayOpen)) {
      if (open) close();
      else {
        dismissed.current = panel.key;
        show(undefined);
      }
      return;
    }
    if (!urgent) dismissed.current = "";
    if (
      !panel &&
      urgent &&
      !disabled &&
      !overlayOpen &&
      dismissed.current !== replan.key
    ) {
      compare();
    }
  }, [urgent, disabled, replan.key, overlayOpen, open, panel]);
  async function change() {
    warn("");
    try {
      await replan.changeGate(destination, open ? panel.hold : live.holding);
    } catch (reason) {
      warn(message(reason));
    }
  }

  return (
    <section className="live-options" aria-label="Live 行程调整">
      <span className="live-options-origin">
        {gate} · {gateFloor(gate)}
      </span>
      <div className="live-options-event">
        <button disabled={disabled || destination === gate} onClick={change}>
          <PlaneTakeoff /> 模拟换口 <ArrowRight />
        </button>
        <select
          aria-label="模拟新登机口"
          disabled={disabled}
          value={destination === gate ? "" : destination}
          onChange={(e) => {
            warn("");
            select(e.target.value);
          }}
        >
          {destination === gate && (
            <option value="" disabled>
              另选新口
            </option>
          )}
          {gates
            .filter((g) => g.ref[0] === gate[0])
            .map((g) => (
              <option key={g.ref} value={g.ref} disabled={g.ref === gate}>
                {g.ref} · {g.floor}
              </option>
            ))}
        </select>
      </div>
      {alarm && alarm.latest !== undefined && (
        <small className="gm-alarm">
          {alarm.packing
            ? "正在收拾行李"
            : "最晚 " +
              stamp(alarm.latest * 1000, live.clock) +
              (settings.pack_min ? " 收拾行李" : " 离开咖啡店")}
        </small>
      )}
      {!completed && (
        <button
          className="live-options-coffee"
          data-urgent={urgent}
          aria-label="咖啡方案"
          aria-expanded={open}
          onClick={open ? close : compare}
          disabled={disabled || overlayOpen}
        >
          <Coffee /> {urgent ? "调整咖啡" : "咖啡方案"}
        </button>
      )}
      {error && (
        <div className="live-options-error" role="alert">
          {error}
          <button onClick={() => warn("")} aria-label="关闭换口提示">
            <X />
          </button>
        </div>
      )}
      {open && !completed && !overlayOpen && (
        <CoffeePanel
          {...props}
          key={replan.key}
          close={close}
          holdAfter={panel.hold}
          urgent={urgent}
        />
      )}
    </section>
  );
}
