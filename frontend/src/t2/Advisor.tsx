import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Clock3, Send, Sparkles, Trash2, X } from "lucide-react";
import { gateFloor } from "../indoor/plan";
import { ApiError } from "../model";
import type { AccessLeg } from "./Access";
import type { Position } from "./equipment";
import { forecast, gateRisk } from "./proposalClock";
import {
  PriorityPlace,
  RouteProposal,
  Sources,
  type Source,
} from "./RouteProposal";
import {
  type Result,
  type Settings,
  type Selection,
  china,
  fetchTrip,
  tripInput,
  time,
  mins,
} from "./trip";
import "./advisor.css";

export type Priority = {
  id: string;
  name: string;
  floor: string;
  kind: string;
  distance_m: number;
  walk_s: number;
  minutes: number;
};

export type Proposal = {
  candidate_id: string;
  summary: string;
  arrival: string;
  margin_s: number;
  delta_s: number;
  stages: string[];
  needs_confirmation: boolean;
  action?: "hold" | "resume" | "route";
  token: string;
  priority?: Priority;
};

type Props = {
  open?: boolean;
  entryFloor?: "B1" | "B2";
  position: Position;
  carrying: boolean;
  locate(id: string, fromAssistant?: boolean): void;
  settings: Settings;
  leg: AccessLeg | null;
  shops: Selection[];
  result?: Result;
  enabled: boolean;
  start: number;
  delay: number;
  apply: (minutes: number) => void;
  close: () => void;
  openShops: () => void;
  live?: { clock: number; eta: number; stage: string };
  findFacility?: (query: string) => void;
  progress?: { spent_s: number };
  holdForRefresh?: () => void;
  journeyKey: number;
  routeKey: string;
  askRequest: (body: object) => Promise<Reply>;
  onConfirm: (proposal: Proposal) => Promise<void>;
  busy?: boolean;
};

type Turn = {
  question: string;
  answer: string;
  station_id?: string;
  facility?: string;
  priority?: Priority;
  routeKey?: string;
  local?: boolean;
  sources?: Source[];
};

export type Reply = Omit<Turn, "question" | "routeKey"> & {
  kind?: string;
  proposals?: Proposal[];
  selected?: string;
  dismissed?: boolean;
  compared?: boolean;
};

type Preview = {
  choices: Proposal[];
  chosen: Proposal;
  compared: boolean;
  highlight: boolean;
  quotedSpent?: number;
};

export function Advisor(props: Props) {
  // Keep the passenger's sharing preference across trips. A new journey gets
  // its own log, draft, model context, outstanding requests and candidate cards.
  const [offline, setOffline] = useState(false);
  return (
    <Conversation
      key={props.journeyKey}
      {...props}
      cloud={props.enabled && !offline}
      setOffline={setOffline}
    />
  );
}

function Conversation(
  props: Props & { cloud: boolean; setOffline: (offline: boolean) => void },
) {
  const {
    open = true,
    position,
    carrying,
    locate,
    settings,
    leg,
    shops,
    result,
    enabled,
    start,
    close,
    live,
    findFacility,
    progress,
    routeKey,
    askRequest,
    cloud,
    setOffline,
    onConfirm,
    busy,
  } = props;
  const [question, write] = useState("");
  const [turns, update] = useState<Turn[]>([]);
  const [pending, wait] = useState("");
  const [failure, setFailure] = useState<Pick<Turn, "question" | "answer">>();
  const [trial, toggle] = useState(true);
  const [preview, show] = useState<Preview>();
  const [confirming, confirmBusy] = useState(false);
  const [error, warn] = useState("");
  const [notice, notify] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const revision = useRef(0);
  const disabled = !!pending || confirming || !!busy;
  const frame = live && {
    clock: live.clock,
    eta: live.eta,
    cutoff: china(settings.cutoff_at),
    buffer: settings.buffer_min,
    quotedSpent: preview?.quotedSpent,
    spent: progress?.spent_s,
  };
  const stale = preview && forecast(preview.chosen, frame).stale;

  // Closing the panel and rerouting both preserve this journey's conversation.
  // Only requests and actions for the current route can still be used.
  useLayoutEffect(() => {
    show(undefined);
    setFailure(undefined);
    warn("");
    notify("");
    wait("");
    confirmBusy(false);
    return () => {
      revision.current++;
    };
  }, [routeKey]);

  useEffect(() => {
    if (open && log.current && (turns.length || pending || failure))
      log.current.scrollTop = log.current.scrollHeight;
  }, [open, turns, pending, failure, preview, error, notice, stale]);

  function dismiss(message: string) {
    show(undefined);
    warn("");
    notify(message);
  }

  async function confirm() {
    if (disabled || stale || !preview?.chosen.needs_confirmation) return;
    const current = revision.current;
    confirmBusy(true);
    warn("");
    try {
      await onConfirm(preview.chosen);
      if (revision.current === current) dismiss("已更新行程。");
    } catch (e) {
      if (revision.current === current)
        warn(
          e instanceof Error && !(e instanceof TypeError)
            ? e.message
            : "更新失败，请稍后重试。",
        );
    } finally {
      if (revision.current === current) confirmBusy(false);
    }
  }

  // Re-evaluate the same signed alternatives at the new cursor. The local
  // comparison must never confirm a different choice, send chat to a model,
  // or overwrite an unsent question.
  async function refresh() {
    if (disabled || !preview || !live || !stale || stale === "closed") return;
    const current = revision.current;
    if (stale === "progress") props.holdForRefresh?.();
    confirmBusy(true);
    warn("");
    try {
      const response = await askRequest({
        question: "比较方案",
        candidates: preview.choices.map((choice) => choice.token),
        selected: preview.chosen.candidate_id,
        progress,
        live,
        share_with_model: false,
      });
      if (current !== revision.current) return;
      const choices = response.proposals ?? [];
      const chosen = choices.find(
        (item) => item.candidate_id === preview.chosen.candidate_id,
      );
      if (response.dismissed || !chosen) {
        dismiss("原方案已失效，请重新说明你的需要。");
        return;
      }
      show({
        ...preview,
        choices,
        chosen,
        quotedSpent: progress?.spent_s,
        highlight: false,
      });
    } catch (e) {
      if (current === revision.current)
        warn(
          e instanceof ApiError && e.status === 429
            ? "试算次数较多，请等一分钟后重试。"
            : "暂时无法重算，请重试或保留原路线。",
        );
    } finally {
      if (current === revision.current) confirmBusy(false);
    }
  }

  async function send(text: string) {
    const prompt = text.trim();
    if (!prompt || disabled) return;
    const current = revision.current;
    write("");
    wait(prompt);
    setFailure(undefined);
    warn("");
    notify("");
    toggle(false);
    // Only the last four opted-in model exchanges can become model context.
    // Equipment answers, private profile data and road addresses stay out.
    const history = cloud
      ? turns
          .filter((t) => !t.local && !t.station_id && !t.priority)
          .slice(-4)
          .map((t) => ({
            question: t.question,
            answer: t.answer.slice(0, 1200),
          }))
      : [];
    try {
      const response = await askRequest({
        ...(result && { trip: tripInput(settings, start, shops) }),
        flight_number: settings.flight_number || undefined,
        progress,
        candidates: preview?.choices.map((p) => p.token) ?? [],
        selected: preview?.chosen.candidate_id,
        ...(result &&
          live && {
            live: { clock: live.clock, eta: live.eta, stage: live.stage },
          }),
        ...(leg && {
          road: {
            mode: leg.travel,
            duration_s: Math.round(leg.duration_s),
          },
        }),
        question: prompt,
        history,
        position: { floor: position.floor, x: position.x, z: position.z },
        share_with_model: cloud,
      });
      if (current !== revision.current) return;
      const { answer, station_id, facility, sources, priority } = response;
      update((old) => [
        ...old,
        {
          question: prompt,
          answer,
          station_id,
          facility,
          priority: response.proposals?.length ? undefined : priority,
          routeKey,
          sources,
          local: !cloud || !!response.local || !!response.kind || !!priority,
        },
      ]);
      const choices = response.proposals ?? preview?.choices;
      if (response.dismissed || !choices?.length) {
        show(undefined);
      } else {
        const selected = response.selected ?? preview?.chosen.candidate_id;
        show({
          choices,
          quotedSpent: response.proposals
            ? progress?.spent_s
            : preview?.quotedSpent,
          chosen:
            choices.find((choice) => choice.candidate_id === selected) ??
            choices[0],
          compared: !!response.compared,
          // A message can select or highlight a candidate but never apply it.
          highlight: /^(确认|采用|同意|就用|好的|应用|可以|yes|ok)/i.test(
            prompt,
          ),
        });
      }
    } catch (e) {
      if (current !== revision.current) return;
      const detail =
        e instanceof Error && !(e instanceof TypeError) ? e.message : "";
      setFailure({
        question: prompt,
        answer: detail.includes("Too many")
          ? "提问有些频繁，请稍等一分钟。"
          : detail || "暂时连不上行程助手，请稍后再试。",
      });
    } finally {
      if (current === revision.current) wait("");
    }
  }

  const eta =
    live?.eta ?? (result ? Date.parse(result.schedule.arrival_at) : 0);
  const seconds = result
    ? Math.floor((china(settings.cutoff_at) - eta) / 1000)
    : 0;
  const margin = Math.floor(seconds / 60);
  const risk = gateRisk(seconds, settings.buffer_min);
  const urgent = preview?.chosen.priority;
  const prompts = urgent
    ? [
        ...[5, 10, 15]
          .filter((minutes) => minutes !== urgent.minutes)
          .map((minutes) => "停留" + minutes + "分钟"),
        ...(preview && preview.choices.length > 1 ? ["比较方案"] : []),
        ...(urgent.kind === "pharmacy" ? [] : ["找急救点"]),
      ]
    : preview
      ? [
          "比较方案",
          preview.chosen.stages.some((stage) => stage.includes("咖啡"))
            ? "取消咖啡"
            : "加一站咖啡，停留10分钟",
          "改走直梯",
          "找洗手间",
          "找急救点",
          "来得及登机吗？",
        ]
      : [
          ...(props.entryFloor
            ? [
                props.entryFloor === "B1"
                  ? "B1 地铁出站怎么走？"
                  : "B2 停车后怎么走？",
                props.entryFloor + " 入楼初检怎么办？",
                props.entryFloor + " 我该坐哪部电梯？",
              ]
            : []),
          ...(result
            ? [
                "加一站咖啡，停留10分钟",
                "改走直梯",
                "来得及登机吗？",
                "还能喝咖啡吗？",
              ]
            : ["打车还是地铁？", "怎么开始规划？"]),
          ...(leg ? ["路上要多久？"] : []),
          "找洗手间",
          "找急救点",
          ...(carrying ? ["最近归还点"] : ["最近的行李车", "最近的轮椅"]),
        ];
  return (
    <section
      hidden={!open}
      className="t2-info t2-advisor gm-chat"
      aria-label="行程助手"
    >
      <header>
        <span className="chat-logo">
          <Sparkles size={19} />
        </span>
        <div>
          <h2>行程助手</h2>
          <small>
            {live ? "随行中 · " + time(live.clock) : "广州白云 T2"} ·{" "}
            {cloud ? "AI 问答" : "本地问答"}
          </small>
        </div>
        {(turns.length > 0 || failure) && (
          <button
            className="t2-quiet"
            type="button"
            aria-label="清空对话"
            title="清空对话"
            disabled={disabled}
            onClick={() => {
              update([]);
              setFailure(undefined);
              write("");
              dismiss("");
              toggle(true);
            }}
          >
            <Trash2 size={16} />
          </button>
        )}
        <button
          className="t2-quiet"
          type="button"
          aria-label="关闭助手"
          onClick={close}
        >
          <X size={20} />
        </button>
      </header>
      {result && (
        <div className="chat-status" data-tight={risk !== "ok"}>
          <b>
            {settings.gate} · {gateFloor(settings.gate)}
          </b>
          预计 {time(eta, start)} 抵达
          <strong>
            {seconds === 0
              ? "到达时已截止"
              : (margin < 0 ? "预计晚 " + -margin : "距截止余 " + margin) +
                " 分钟"}
          </strong>
          {live && <small>当前 · {live.stage}</small>}
        </div>
      )}
      <div className="t2-question">
        <div className="chat-log" ref={log} role="log" aria-label="对话记录">
          {!turns.length && !pending && !failure && (
            <div className="chat-welcome">
              {result
                ? risk === "late"
                  ? "时间很紧，请先联系航司确认登机或改签。"
                  : "想加一站或换条路线？先看看抵达时间的变化，确认后再更新行程。"
                : props.entryFloor
                  ? "可以问我从" +
                    (props.entryFloor === "B1" ? "机场北站" : "停车场") +
                    "怎么进楼、在哪里初检或换层。"
                  : "你好，准备去白云机场吗？可以先聊聊怎么去 T2，或问我在哪里找设施。"}
            </div>
          )}
          {turns.map((turn, i) => (
            <div className="chat-turn" key={i}>
              <p className="chat-mine">{turn.question}</p>
              <p className="chat-reply">{turn.answer}</p>
              {i === turns.length - 1 &&
                !failure &&
                turn.priority &&
                turn.routeKey === routeKey &&
                !urgent && (
                  <PriorityPlace
                    place={turn.priority}
                    locate={locate}
                    disabled={disabled}
                  />
                )}
              {!!turn.sources?.length && <Sources items={turn.sources} />}
              {cloud && turn.local && !turn.station_id && (
                <small>本地参考</small>
              )}
              {i === turns.length - 1 &&
                turn.routeKey === routeKey &&
                !disabled &&
                !failure && (
                  <>
                    {turn.station_id && (
                      <button
                        className="chat-action"
                        onClick={() => locate(turn.station_id!)}
                      >
                        在地图上查看 <ArrowRight size={15} />
                      </button>
                    )}
                    {turn.facility && findFacility && (
                      <button
                        className="chat-action"
                        onClick={() => findFacility(turn.facility!)}
                      >
                        查找{turn.facility} <ArrowRight size={15} />
                      </button>
                    )}
                  </>
                )}
            </div>
          ))}
          {preview && (
            <RouteProposal
              choices={preview.choices}
              selected={preview.chosen}
              compared={preview.compared}
              highlight={preview.highlight}
              eta={eta}
              frame={frame}
              start={start}
              buffer={settings.buffer_min}
              disabled={disabled}
              confirming={confirming}
              error={error}
              locate={locate}
              live={!!progress}
              select={(chosen) => {
                warn("");
                show({ ...preview, chosen, highlight: false });
              }}
              dismiss={() =>
                dismiss(stale === "closed" ? "" : "已保留原路线。")
              }
              confirm={confirm}
              refresh={refresh}
            />
          )}
          {notice && (
            <div className="chat-notice" role="status">
              {notice}
            </div>
          )}
          {failure && (
            <div className="chat-turn">
              <p className="chat-mine">{failure.question}</p>
              <p className="chat-reply">{failure.answer}</p>
              <button
                className="chat-action"
                disabled={disabled}
                onClick={() => send(failure.question)}
              >
                重试
              </button>
            </div>
          )}
          {pending && (
            <div className="chat-turn">
              <p className="chat-mine">{pending}</p>
              <div role="status">正在查看行程…</div>
            </div>
          )}
        </div>
      </div>
      {result && !live && !preview && !pending && (
        <div className="chat-trial">
          <button
            className="t2-quiet"
            aria-expanded={trial}
            onClick={() => toggle(!trial)}
          >
            <Clock3 size={15} /> 晚到机场会怎样？{" "}
            <span>{trial ? "收起" : "试算"}</span>
          </button>
          {open && trial && <Delay {...props} result={result} />}
        </div>
      )}
      <div className="chat-prompts">
        {prompts.map((q) => (
          <button key={q} disabled={disabled} onClick={() => send(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          send(question);
        }}
      >
        <input
          maxLength={600}
          aria-label="询问行程"
          placeholder={
            preview ? "继续调整或比较方案…" : "问路线、时间或附近设施…"
          }
          value={question}
          onChange={(e) => write(e.target.value)}
        />
        <button aria-label="发送" disabled={disabled || !question.trim()}>
          <Send size={16} />
        </button>
      </form>
      <footer>
        {enabled && (
          <label>
            <input
              type="checkbox"
              checked={cloud}
              onChange={(e) => setOffline(!e.target.checked)}
            />{" "}
            AI
          </label>
        )}
        <small>
          {cloud
            ? "发送问题、近 4 轮 AI 对话与行程摘要。查询机票时可能发送航班号。请勿输入隐私信息。"
            : "本地估算，不含实时航班和排队信息。"}
        </small>
      </footer>
    </section>
  );
}

function Delay({
  settings,
  shops,
  start,
  delay,
  result,
  apply,
  openShops,
  leg,
}: Props & { result: Result }) {
  const [test, setTest] = useState(delay || 15);
  const [preview, show] = useState<Result>();
  const [error, warn] = useState("");
  useEffect(() => {
    warn("");
    if (test === delay) {
      show(result);
      return;
    }
    const abort = new AbortController();
    show(undefined);
    const id = setTimeout(async () => {
      try {
        const next = await fetchTrip(
          settings,
          start + (test - delay) * 60000,
          shops,
          abort.signal,
        );
        if (!abort.signal.aborted) show(next);
      } catch {
        if (!abort.signal.aborted) warn("暂时无法试算，请检查登机时间。");
      } finally {
        clearTimeout(timeout);
      }
    }, 120);
    const timeout = setTimeout(() => {
      abort.abort();
      warn("等待超时，请重新试算。");
    }, 20000);
    return () => {
      clearTimeout(id);
      clearTimeout(timeout);
      abort.abort();
    };
  }, [test, settings, start, delay, shops, result]);
  const trial = preview?.schedule;
  const lost = result.schedule.visits.filter((v) =>
    trial?.excluded.some((e) => e.id === v.id),
  );
  const base = start - delay * 60000;
  return (
    <>
      {leg && (
        <p>
          室外与室内合计约{" "}
          {mins(
            leg.duration_s +
              (settings.transfer + delay) * 60 +
              result.schedule.elapsed_s,
          )}
          。
        </p>
      )}
      {settings.gate.startsWith("A") && (
        <button onClick={openShops} className="t2-quiet">
          {result.schedule.visits.length
            ? "已安排 " + result.schedule.visits.map((v) => v.name).join("、")
            : "查看商店"}{" "}
          <ArrowRight size={14} />
        </button>
      )}
      <div className="t2-tests">
        {[0, 15, 30, 60].map((n) => (
          <button
            key={n}
            onClick={() => {
              show(undefined);
              setTest(n);
            }}
            disabled={test === n}
            aria-pressed={test === n}
          >
            {n ? "+" + n + " 分" : "准时"}
          </button>
        ))}
      </div>
      <p aria-live="polite">
        {error ||
          (trial
            ? time(base + test * 60000, base) +
              " 进楼，" +
              time(Date.parse(trial.arrival_at), base) +
              " 到登机口。" +
              (trial.margin_s === 0
                ? "到达时已截止。"
                : trial.margin_s < 0
                  ? "预计晚到 " + mins(-trial.margin_s) + "。"
                  : "距截止还有 " +
                    Math.floor(trial.margin_s / 60) +
                    " 分钟。") +
              (lost.length
                ? "将跳过 " + lost.map((v) => v.name).join("、") + "。"
                : "")
            : "正在重新计算…")}
      </p>
      <button
        className="t2-submit"
        disabled={!preview || delay === test}
        onClick={() => apply(test)}
      >
        {delay === test
          ? "已使用此方案"
          : test
            ? "将到达时间延后 " + test + " 分钟"
            : "恢复原到达时间"}
      </button>
    </>
  );
}
