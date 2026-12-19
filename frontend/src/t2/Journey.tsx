import { useState, useEffect } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  AlertTriangle,
  CarFront,
  Check,
  ChevronRight,
  CircleDot,
  Footprints,
  MapPin,
  MapPinned,
  Navigation,
  Pause,
  PlaneTakeoff,
  Play,
  Radio,
  RotateCcw,
  Settings2,
  TrainFront,
  X,
} from "lucide-react";
import { gateFloor } from "../indoor/plan";
import type { AccessLeg } from "./Access";
import type { useLive } from "./live";
import { gateRisk } from "./proposalClock";
import {
  china,
  entrances,
  mins,
  time,
  type Result,
  type Settings,
  type Timed,
} from "./trip";

const modes = {
  taxi: { label: "打车", Icon: Navigation },
  driving: { label: "自驾", Icon: CarFront },
  transit: { label: "公交地铁", Icon: TrainFront },
  walking: { label: "步行", Icon: Footprints },
};
const km = (value: number) =>
  value >= 1000
    ? (value / 1000).toFixed(1) + " 公里"
    : Math.round(value) + " 米";
type Live = ReturnType<typeof useLive>;

export function Overview({
  settings,
  leg,
  options,
  unavailable,
  start,
  result,
  select,
  edit,
  skipExtras,
  indoor,
  step,
  focus,
  begin,
  changeOrigin,
  live,
  follow,
}: {
  settings: Settings;
  leg: AccessLeg;
  options: AccessLeg[];
  unavailable: string[];
  start: number;
  result?: Result;
  select: (leg: AccessLeg) => void;
  edit: () => void;
  skipExtras: () => void;
  indoor: () => void;
  step: number;
  focus: (index: number) => void;
  begin: () => void;
  changeOrigin: () => void;
  live?: Live;
  follow: () => void;
}) {
  const departure = Date.parse(leg.departure_at),
    arrival = Date.parse(leg.arrival_at);
  const transfer = (start - arrival) / 1000;
  const schedule = result?.schedule;
  const eta = live?.eta ?? (schedule && Date.parse(schedule.arrival_at));
  const { Icon, label } = modes[leg.travel];
  const level = gateFloor(settings.gate);
  const fastest = options[0]?.travel === leg.travel;
  const failures = unavailable
    .map((k) => modes[k as keyof typeof modes]?.label)
    .filter(Boolean);
  const margin = eta ? Math.floor((china(settings.cutoff_at) - eta) / 1000) : 0;
  const status = gateRisk(margin, settings.buffer_min);
  const late = status === "late";
  const canSkipExtras =
    settings.stops?.some(
      (s) => !s.urgent && (s.kind === "cafe" || s.kind === "food"),
    ) || result?.stages.some((s) => s.kind === "shop" && !s.stop_id);
  const lag = live ? live.eta - start - (schedule?.elapsed_s || 0) * 1000 : 0;
  return (
    <section className="journey" aria-label="全程总览">
      <div className="journey-heading">
        <div className="t2-row">
          <span>
            {settings.flight_number && settings.flight_number + " · "}广州白云
            T2
          </span>
          <button onClick={edit}>
            <Settings2 />
            调整行程
          </button>
        </div>
        <div className="journey-title">
          <strong title={leg.origin.name}>{leg.origin.name}</strong>
          <ArrowRight />
          <b>{settings.gate}</b>
          <span className="gate-level">{level}</span>
        </div>
        <div className="journey-times">
          <div>
            <span>出发</span>
            <strong>{time(departure)}</strong>
          </div>
          <div>
            <span>预计到登机口</span>
            <strong>{eta ? time(eta, departure) : "计算中"}</strong>
          </div>
          <div>
            <span>登机截止{settings.cutoff_estimate_min ? " · 估算" : ""}</span>
            <strong>{time(china(settings.cutoff_at), departure)}</strong>
          </div>
        </div>
        {schedule && eta && (
          <div className="journey-slack" data-status={status}>
            <span>全程约 {mins((eta - departure) / 1000)}</span>
            <b>
              {margin === 0
                ? "到达时已截止"
                : late
                  ? "预计晚到 " + mins(-margin)
                  : "剩余 " + Math.floor(margin / 60) + " 分钟"}
            </b>
          </div>
        )}
      </div>
      {schedule &&
        !live &&
        (schedule.visits.length > 0 || schedule.excluded.length > 0) && (
          <section className="journey-visits" aria-label="计划停留">
            <div className="t2-row">
              <strong>计划停留</strong>
              {schedule.dwell_s > 0 && (
                <span>共 {mins(schedule.dwell_s)} · 已计入全程</span>
              )}
            </div>
            {schedule.visits.map((visit, i) => (
              <div key={i} className="t2-row">
                <span>
                  {time(Date.parse(visit.start_at), departure)}　{visit.name}
                </span>
                <span>
                  {visit.duration_s ? mins(visit.duration_s) : "仅途经"}
                </span>
              </div>
            ))}
            {schedule.excluded.length > 0 && (
              <span>
                {schedule.excluded.length}{" "}
                家免税店未排入，可在「免税店」查看原因。
              </span>
            )}
          </section>
        )}
      {schedule && status !== "ok" && (
        <p className="t2-warn">
          {!live && canSkipExtras ? (
            <>
              {late
                ? "预计晚到，可取消餐饮和免税停留后重新计算。"
                : "剩余时间不足预留目标，可减少停留。"}
              <button className="t2-quiet" onClick={skipExtras}>
                取消餐饮和免税停留
              </button>
            </>
          ) : late ? (
            "预计赶不上登机，请尽快联系航司确认改签。"
          ) : !live ? (
            "剩余时间不足预留目标，建议提前出发。"
          ) : settings.stops?.some((stop) => stop.urgent) ? (
            "时间紧张，请联系航司说明情况。"
          ) : (
            "时间紧张，请优先前往登机口。"
          )}
        </p>
      )}
      <div className="journey-actions">
        <button
          disabled={!result}
          className="start-live"
          onClick={live ? follow : begin}
        >
          <Radio />
          {live ? "定位当前位置" : "开始 Live"}
        </button>
        <button disabled={!result} onClick={indoor}>
          查看航站楼路线
          <ArrowUpRight />
        </button>
      </div>
      <div className="t2-row journey-label">
        <h2>前往机场</h2>
        <button onClick={changeOrigin} className="t2-quiet">
          更换起点或时间
          <ChevronRight />
        </button>
      </div>
      <div className="journey-modes" aria-label="到机场用时比较">
        {options.map((option, i) => {
          const { label, Icon } = modes[option.travel];
          return (
            <button
              key={option.travel}
              aria-label={"选择" + label}
              aria-pressed={option.travel === leg.travel}
              onClick={() => option !== leg && select(option)}
            >
              <span>
                <Icon />
                {label}
              </span>
              <strong>{mins(option.duration_s)}</strong>
              {i === 0 && options.length > 1 && <small>最快</small>}
            </button>
          );
        })}
      </div>
      <p className="journey-caption">
        {leg.provider === "amap" ? "高德路线" : "本地演示 · 非实时路况"} ·{" "}
        {fastest ? "已选最快可用方案" : "手动选择"}
        {failures.length > 0 && " · 暂无" + failures.join("、") + "路线"}
      </p>
      <ol className="journey-path">
        <li>
          <MapPin />
          <div>
            <b>{leg.origin.name}</b>
            <small>{time(departure)}</small>
          </div>
          <details
            onToggle={(event) => {
              if (!event.currentTarget.open) focus(-1);
            }}
          >
            <summary>
              <Icon />
              {label} · {km(leg.distance_m)} · {mins(leg.duration_s)}
              <ChevronRight />
            </summary>
            <button aria-pressed={step < 0} onClick={() => focus(-1)}>
              显示全程
            </button>
            {leg.steps.map((road, i) => (
              <button
                key={i}
                aria-pressed={step === i}
                onClick={() => focus(i)}
              >
                <span>{i + 1}</span>
                {road.instruction}
                {road.distance_m != null && " · " + km(road.distance_m)}
              </button>
            ))}
          </details>
        </li>
        <li>
          <CircleDot />
          <div>
            <b>{leg.destination.name}</b>
            <small>
              {time(arrival + (live?.phase === "outdoor" ? lag : 0), departure)}
            </small>
          </div>
          <p>
            换乘{transfer > settings.transfer * 60 ? "与延误" : ""} ·{" "}
            {mins(transfer)}
          </p>
        </li>
        <li>
          <MapPinned />
          <div>
            <b>
              {leg.travel === "walking"
                ? "3F 步行 · 出发层入口"
                : entrances[settings.origin]}
            </b>
            <small>
              {time(
                start +
                  (live &&
                  (live.phase === "outdoor" || live.phase === "transfer")
                    ? lag
                    : 0),
                departure,
              )}
            </small>
          </div>
          <button className="journey-enter" onClick={indoor} disabled={!result}>
            <span>
              {result
                ? "室内 " +
                  km(result.distance_m) +
                  " · " +
                  mins(result.schedule.elapsed_s)
                : "正在规划室内路线…"}
            </span>
            <ChevronRight />
          </button>
        </li>
        <li>
          <PlaneTakeoff />
          <div>
            <b>
              {settings.gate} 登机口 · {level}
              {level === "1F" && " 摆渡车"}
            </b>
            <small>{eta && time(eta, departure)}</small>
          </div>
        </li>
      </ol>
    </section>
  );
}

export function liveStage(
  live: Live,
  leg: AccessLeg | null,
  active: Timed | undefined,
) {
  if (live.phase === "outdoor" && leg)
    return modes[leg.travel].label + "前往白云机场 T2";
  if (live.phase === "transfer")
    return "已抵达机场 · 前往" + (leg?.entry ?? "") + "入口";
  if (live.phase === "arrived") return "已到达登机口";
  if (live.blocked) return "请先归还行李车";
  if (!active) return "准备出发";
  // A stage includes the walk to its destination. Reaching the named
  // counter or checkpoint is a different event from starting that walk.
  const floor = active.floor + " · ";
  if (live.progress < 1) {
    const target = active.kind === "walk" ? "" : "前往 " + active.name + " · ";
    return floor + target + (live.holding ? "途中停留" : "步行中");
  }
  const here = floor + active.name;
  if (!active.service_s) return here;
  if (active.stop_id || active.kind === "shop") return here + " · 停留中";
  if (active.next_floor) return here + " · 换层中";
  if (active.kind === "wait") return here + " · 等候中";
  return here + " · 办理中";
}

const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function LiveBar({
  finish,
  busy,
  live,
  leg,
  start,
  stages,
  settings,
  follow,
  replay,
  restart,
  close,
  ask,
}: {
  finish: () => void;
  replay: () => void;
  restart?: () => void;
  busy: boolean;
  live: Live;
  leg: AccessLeg | null;
  start: number;
  stages: Timed[];
  settings: Settings;
  follow: () => void;
  close: () => void;
  ask: () => void;
}) {
  const done = live.phase === "arrived";
  const closed = live.clock >= china(settings.cutoff_at);
  const [board, setBoard] = useState<"gate"|"checked"|"boarded">("gate");
  useEffect(() => {setBoard("gate")}, [done, settings.gate, live.seekRevision, closed]);
  const level = gateFloor(settings.gate);
  const current = stages[live.stageIndex];
  const margin = Math.floor((china(settings.cutoff_at) - live.eta) / 1000);
  const risk = gateRisk(margin, settings.buffer_min);
  const late = risk === "late",
    tight = risk !== "ok";
  const label = liveStage(live, leg, current);
  const atStop =
    live.phase === "indoor" &&
    live.progress >= 1 &&
    current?.service_s > 0 &&
    (!!current.stop_id || current.kind === "shop");
  const remaining = atStop
    ? Math.ceil(current.end - (live.spent - live.indoor))
    : 0;
  const depart = leg ? Date.parse(leg.departure_at) : start;
  function seek(value: number) {
    if (busy) return;
    live.seek(value);
    follow();
  }
  return (
    <footer className="journey-live" aria-label="Live 行程" aria-busy={busy}>
      {closed && (
        <section className="final-status missed" role="alert">
          <AlertTriangle/><strong>已过模拟登机截止</strong>
          <span>{settings.flight_number} · {settings.gate} · {time(china(settings.cutoff_at))} 截止。请联系航司工作人员。</span>
          <button onClick={replay}>重新演示</button>
        </section>
      )}
      {done && !closed && (
        <section className="final-status" role="status">
          <Check/><strong>{board === "gate" ? "已到口，等待核验" : board==="checked" ? "已核验登机牌" : "已完成模拟登机"}</strong>
          <span>{settings.flight_number} · {settings.gate} · {level}</span>
          {board!=="boarded" && <button onClick={() => setBoard(board==="gate" ? "checked" : "boarded")}>
            {board==="gate" ? "模拟扫描登机牌" : "确认登机"}</button>}
        </section>
      )}
      {!closed && restart && (
        <div className="live-break" role="alert">
          <span>原路线已失效</span>
          <button onClick={restart}>保留机票，从起点重新规划</button>
        </div>
      )}
      {!closed && atStop && (
        <div className="live-break">
          <b>{current.name}</b>
          <span>
            {live.holding ? "停留计时已暂停" : "剩余"}{" "}
            {Math.floor(remaining / 60)}:
            {String(remaining % 60).padStart(2, "0")}
          </span>
          <button disabled={busy} onClick={finish}>
            结束停留
          </button>
        </div>
      )}
      <div className="live-readout">
        <span className="live-label">
          <Radio />
          Live · 模拟
        </span>
        <time>{clock.format(live.clock)}</time>
        <button className="live-locate" onClick={follow} title="定位当前行程">
          <MapPin />
          {closed ? "请前往航司服务柜台" : board==="boarded" ? "行程结束" : (done ? level + " · " : "") + label}
        </button>
        <span className="live-eta">
          {closed ? "截止 " + time(china(settings.cutoff_at)) : (done ? "到达 " : "预计 ") + time(live.eta, depart)} · {settings.gate}
        </span>
        <button className="live-close" onClick={close} aria-label="结束 Live">
          <X />
        </button>
      </div>
      {!closed && <div className="live-lower">
        <div className="live-controls">
          <button
            disabled={busy}
            className="run"
            onClick={done ? replay : live.togglePause}
          >
            {done ? <RotateCcw /> : live.running ? <Pause /> : <Play />}
            {done ? "重播" : live.running ? "暂停时间" : "继续时间"}
          </button>
          <button
            disabled={busy || done || live.blocked}
            onClick={live.toggleHold}
            aria-pressed={live.holding}
            title="时间继续流动"
          >
            {live.holding ? <Play /> : <Footprints />}
            {live.holding ? "继续赶路" : "停留"}
          </button>
          <select
            aria-label="时间倍速"
            value={live.speed}
            onChange={(e) => live.setSpeed(+e.target.value)}
          >
            {[1, 5, 10, 30, 60, 120, 300].map((n) => (
              <option key={n} value={n}>
                {n}×
              </option>
            ))}
          </select>
        </div>
        <div className="live-seek">
          <input
            disabled={busy}
            type="range"
            aria-label="全程进度"
            min="0"
            step="any"
            max={live.duration}
            value={live.spent}
            onChange={(e) => seek(+e.target.value)}
          />
          <div>
            {leg && (
              <button onClick={() => seek(0)}>{time(depart)} 出发</button>
            )}
            <button onClick={() => seek((start - depart) / 1000)}>
              {time(start, depart)} 进入 T2
            </button>
            <button
              onClick={() => seek(live.duration)}
              aria-label={settings.gate + " 登机口"}
              title={"登机口所在楼层 " + level}
            >
              {settings.gate} 登机口 · {level}
            </button>
          </div>
        </div>
        <button className="live-risk" disabled={done} data-tight={tight} onClick={ask}>
          {tight && !done ? <AlertTriangle /> : <Check />}
          {done ? "提前 " + Math.floor(margin / 60) + " 分钟到达" : late
            ? (margin === 0 ? "到达时已截止" : "预计晚 " + mins(-margin)) + " · 查看建议"
            : tight
              ? settings.stops?.some((stop) => stop.urgent)
                ? "时间紧张 · 联系航司"
                : "时间紧张 · 优先登机"
              : (live.holding ? "停留中 · " : "") +
                "余 " +
                Math.floor(margin / 60) +
                " 分钟"}
        </button>
      </div>}
    </footer>
  );
}
