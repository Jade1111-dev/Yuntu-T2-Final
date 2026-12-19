import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Clock3,
  ExternalLink,
  MapPin,
  RefreshCw,
  Route,
} from "lucide-react";
import type { Priority, Proposal } from "./Advisor";
import type { SyntheticEvent } from "react";
import { time } from "./trip";
import { forecast, gateRisk, type ProposalFrame } from "./proposalClock";

export type Source = { title: string; url?: string; excerpt: string };

function publicLink(raw?: string) {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && !url.username && !url.password)
      return url.href;
  } catch {
    // The title and excerpt remain available even without a valid link.
  }
}

function reveal({ currentTarget }: SyntheticEvent<HTMLDetailsElement>) {
  if (!currentTarget.open) return;
  const card = currentTarget.closest(".chat-proposal");
  (card ?? currentTarget).scrollIntoView({ block: "nearest" });
}

export function Sources({ items }: { items: Source[] }) {
  return (
    <details className="chat-sources" onToggle={reveal}>
      <summary>
        <BookOpen size={14} />
        参考资料 · {items.length}
        <ChevronRight size={13} />
      </summary>
      <ol>
        {items.map(({ title, url, excerpt }, i) => {
          const href = publicLink(url);
          return (
            <li key={i}>
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  {title} <ExternalLink size={12} />
                </a>
              ) : (
                <b>{title}</b>
              )}
              <div>{excerpt}</div>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function duration(seconds: number) {
  const total = Math.round(Math.abs(seconds));
  const mins = Math.floor(total / 60);
  const rest = total % 60;
  if (!mins) return rest + " 秒";
  return mins + (rest ? " 分 " + rest + " 秒" : " 分钟");
}

export function PriorityPlace({
  place,
  locate,
  disabled,
  proposed = false,
  live = false,
}: {
  place: Priority;
  locate: (id: string, fromAssistant: boolean) => void;
  disabled: boolean;
  proposed?: boolean;
  live?: boolean;
}) {
  return (
    <div className="priority-place" data-poi-id={place.id}>
      <div>
        <b>
          {place.floor} · {place.name}
        </b>
        <button
          type="button"
          disabled={disabled}
          onClick={() => locate(place.id, true)}
        >
          <MapPin aria-hidden /> 在地图上查看
        </button>
      </div>
      <span>
        步行约 {Math.round(place.distance_m)} 米 · {duration(place.walk_s)}
        {proposed && place.minutes > 0 && " · 停留 " + place.minutes + " 分钟"}
      </span>
      {place.kind === "pharmacy" && (
        <strong>身体不适请先联系现场工作人员，紧急时请拨打 120。</strong>
      )}
      {proposed && live && (
        <small>
          确认时按最新位置重算。
          {place.minutes > 0 && "停留可提前结束。"}
        </small>
      )}
    </div>
  );
}

function difference(delta: number) {
  if (!delta) return "用时不变";
  return (delta > 0 ? "晚 " : "早 ") + duration(delta);
}

function steps(stages: string[], priority: boolean) {
  if (!stages.length) return null;
  const list = (
    <ol className="proposal-stages" aria-label="沿途站点">
      {stages.map((stage, i) => (
        <li key={i}>
          {i > 0 && <ChevronRight size={12} />}
          {stage}
        </li>
      ))}
    </ol>
  );
  if (stages.length <= (priority ? 8 : 6)) return list;
  return (
    <details className="proposal-details" onToggle={reveal}>
      <summary>
        沿途 {stages.length} 站 · 终点 {stages.at(-1)}
      </summary>
      {list}
    </details>
  );
}

export function RouteProposal({
  choices,
  selected,
  eta,
  frame,
  start,
  buffer,
  disabled,
  confirming,
  highlight,
  compared,
  error,
  locate,
  live,
  select,
  dismiss,
  confirm,
  refresh,
}: {
  choices: Proposal[];
  selected: Proposal;
  eta: number;
  frame?: ProposalFrame;
  start: number;
  buffer: number;
  disabled: boolean;
  confirming: boolean;
  highlight: boolean;
  compared: boolean;
  error: string;
  locate: (id: string, fromAssistant: boolean) => void;
  live: boolean;
  select: (choice: Proposal) => void;
  dismiss: () => void;
  confirm: () => void;
  refresh: () => void;
}) {
  const { delta_s: delta, stages, needs_confirmation: actionable } = selected;
  const { margin, arrival, stale } = forecast(selected, frame);
  const closed = stale === "closed";
  const moved = stale === "progress";
  const tight = gateRisk(margin, buffer) !== "ok";
  const comparing = compared && choices.length > 1;
  const title =
    selected.action === "hold"
      ? "停留试算"
      : selected.action === "resume"
        ? "继续行程"
        : "路线试算";
  return (
    <section
      className="chat-proposal"
      aria-label="路线方案"
      aria-busy={confirming}
    >
      <div className="proposal-heading">
        <Route size={16} />
        {selected.priority ? "优先前往 · 最近可达" : title}
        <span>
          {closed
            ? "已截止"
            : stale
              ? "需重算"
              : actionable
                ? "待确认"
                : "仅预览"}
        </span>
      </div>
      {!closed && choices.length > 1 && (
        <div
          className="proposal-choices"
          role="group"
          aria-label="切换方案"
          data-compare={comparing}
        >
          {choices.map((choice, index) => {
            const option = forecast(choice, frame);
            return (
              <button
                type="button"
                key={choice.candidate_id}
                disabled={disabled}
                aria-label={"方案 " + (index + 1)}
                aria-pressed={choice === selected}
                onClick={() => select(choice)}
              >
                <span>方案 {index + 1}</span>
                {comparing && <span>{choice.summary}</span>}
                <b>
                  {option.stale === "progress"
                    ? "待重算"
                    : time(option.arrival, start)}
                  {comparing && option.stale !== "progress" && (
                    <small>{difference(choice.delta_s)}</small>
                  )}
                </b>
              </button>
            );
          })}
        </div>
      )}
      {selected.priority && !moved && !closed && (
        <PriorityPlace
          place={selected.priority}
          locate={locate}
          disabled={disabled}
          proposed
          live={live}
        />
      )}
      {!closed && !comparing && (!selected.priority || moved) && (
        <strong className="proposal-title">{selected.summary}</strong>
      )}
      {!closed && !moved && (
        <>
          <div className="proposal-times">
            <span>
              原计划抵达
              <b>{time(eta, start)}</b>
            </span>
            <span className="proposal-delta" data-later={delta > 0}>
              {difference(delta)}
              <ArrowRight size={16} />
            </span>
            <span>
              预计抵达<b>{time(arrival, start)}</b>
            </span>
          </div>
          {steps(stages, !!selected.priority)}
          <div className="proposal-margin" data-tight={tight}>
            {tight ? <AlertTriangle size={14} /> : <Clock3 size={14} />}
            {margin === 0
              ? "到达时已截止，请尽快联系航司。"
              : margin < 0
                ? "预计晚到 " + duration(margin) + "，请尽快联系航司。"
                : "距登机截止余 " +
                  duration(margin) +
                  (tight ? "，不足预留的 " + buffer + " 分钟。" : "")}
          </div>
        </>
      )}
      {stale && (
        <div className="proposal-error" role="status">
          {closed
            ? "已到模拟登机截止时间，请联系航司工作人员。"
            : moved
              ? "你已向前移动，需从当前位置重算。停步后仍会计时。"
              : "到达风险有变化，请重新试算后再确认。"}
        </div>
      )}
      {error && (
        <div className="proposal-error" role="alert">
          {error}
        </div>
      )}
      <div className="proposal-actions">
        <button type="button" disabled={disabled} onClick={dismiss}>
          {closed ? "关闭" : "保持原路线"}
        </button>
        {actionable &&
          !closed &&
          (stale ? (
            <button type="button" disabled={disabled} onClick={refresh}>
              <RefreshCw size={15} />
              {confirming ? "正在重算…" : moved ? "停下并重算" : "重新试算"}
            </button>
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={confirm}
              data-highlight={highlight}
            >
              <Check size={15} />
              {confirming ? "正在更新…" : "确认更新"}
            </button>
          ))}
      </div>
    </section>
  );
}
