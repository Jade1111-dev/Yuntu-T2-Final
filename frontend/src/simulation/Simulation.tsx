import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  BriefcaseBusiness,
  Check,
  ChevronRight,
  CircleCheck,
  TrainFront,
  CircleParking,
  IdCard,
  Luggage,
  PlaneTakeoff,
  ScanLine,
  ShieldCheck,
  Ticket,
  UserRound,
  Users,
  X,
} from "lucide-react";
import "./simulation.css";

export type Crowd = "normal" | "busy" | "off";
export type ServiceKind = "check" | "sec";
export type SimStage = {
  name: string;
  state: "pending" | "active" | "done";
  progress: number;
};
export type SimulationProps = {
  crowd: Crowd;
  crowdAvailable?: boolean;
  entry?: { title: string; metro: boolean; note: string; open: () => void };
  onCrowd: (mode: Crowd) => void;
  gate: string;
  flight: string;
  bag?: boolean;
  trolley?: boolean;
  checkin?: SimStage;
  security?: SimStage;
  onSeek: (kind: ServiceKind, fraction: number) => void;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
};
type Panel = "menu" | "people" | ServiceKind;
const names = {
  menu: "场景模拟",
  people: "旅客与工作人员",
  check: "值机模拟",
  sec: "安检模拟",
};
const density = { normal: "日常", busy: "繁忙", off: "精简" };
const scenes = {
  normal: "旅客沿通道步行，工作人员在值机柜台和安检口提供服务。",
  busy: "更多旅客会拉着行李箱经过，排队用时不变。",
  off: "隐藏过往旅客，保留办理流程所需的工作人员。",
};

function status(stage?: SimStage) {
  if (!stage) return "无需办理";
  if (stage.state === "done") return "已完成";
  if (stage.state === "pending") return "未到达";
  return "办理中";
}

type Page = (panel: Panel) => void;
function People({ props, open }: { props: SimulationProps; open: Page }) {
  const [role, pick] = useState<"traveler" | "check" | "sec">("traveler");
  const { crowd, onCrowd, checkin, security, gate } = props;
  const needsDesk = checkin && checkin.state !== "done";
  const needsScreening = security && security.state !== "done";
  const roles = {
    traveler: [
      UserRound,
      "旅客",
      needsDesk
        ? `我还没办完值机，先去 ${checkin.name}。`
        : needsScreening
          ? "我准备好登机牌了，下一步去安检。"
          : `我要去 ${gate} 登机口，跟着地图走就好。`,
    ],
    check: [
      BadgeCheck,
      "值机员",
      needsDesk
        ? `请出示模拟证件。核对航班和行李后，就能领取登机牌。`
        : checkin
          ? "您的登机牌已经办好，可以查看模拟凭证。"
          : "当前行程无需前往柜台办理值机。",
    ],
    sec: [
      ShieldCheck,
      "安检员",
      needsDesk
        ? "请先办好值机，拿到登机牌后再来安检。"
        : needsScreening
          ? "请准备好模拟证件和登机牌，把随身行李放入托盘。"
          : security
            ? "已通过安检，请带好随身物品。"
            : "当前行程没有安检环节。",
    ],
  } as const;
  const target =
    role === "traveler"
      ? needsDesk
        ? "check"
        : needsScreening
          ? "sec"
          : null
      : role;
  return (
    <>
      {props.crowdAvailable === false ? (
        <div className="sim-speech">
          二维模式支持角色对话和模拟办理。第一人称模式还可调整人流。
        </div>
      ) : (
        <>
          <div className="sim-caption">3D 人流</div>
          <div className="sim-switch" role="group" aria-label="旅客密度">
            {(Object.keys(density) as Crowd[]).map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={crowd === k}
                onClick={() => onCrowd(k)}
              >
                {density[k]}
              </button>
            ))}
          </div>
          <div className="sim-copy" aria-live="polite">
            {scenes[crowd]}
          </div>
        </>
      )}
      <div className="sim-caption">与谁交谈</div>
      <div className="sim-roles" role="group" aria-label="选择角色">
        {(Object.keys(roles) as (keyof typeof roles)[]).map((k) => {
          const [Icon, name] = roles[k];
          return (
            <button
              type="button"
              key={k}
              aria-pressed={k === role}
              onClick={() => pick(k)}
            >
              <Icon />
              {name}
            </button>
          );
        })}
      </div>
      <div className="sim-speech" aria-live="polite">
        {roles[role][2]}
      </div>
      {target && (
        <button
          type="button"
          className="sim-primary"
          onClick={() => open(target)}
        >
          {names[target]} <ArrowRight />
        </button>
      )}
    </>
  );
}

function TicketStub({
  props,
  checked,
}: {
  props: SimulationProps;
  checked: boolean;
}) {
  return (
    <div className="sim-pass">
      <div className="sim-pass-title">
        <PlaneTakeoff />
        模拟登机牌<span>仅供演示</span>
      </div>
      <div className="sim-pass-body">
        <div>
          航班<b>{props.flight || "—"}</b>
        </div>
        <div>
          登机口<b>{props.gate || "—"}</b>
        </div>
        <div className="sim-bars" aria-hidden="true" />
      </div>
      <div className="sim-receipt">
        <CircleCheck />
        {checked ? "安检已通过" : "值机已完成"}
      </div>
    </div>
  );
}

function Service({
  props,
  kind,
  open,
  close,
}: {
  props: SimulationProps;
  kind: ServiceKind;
  open: Page;
  close: () => void;
}) {
  const check = kind === "check";
  const stage = check ? props.checkin : props.security;
  const nextCheck = !check && !!props.checkin && props.checkin.state !== "done";
  const nextSec = check && !!props.security && props.security.state !== "done";
  const advance = () => (
    <button
      type="button"
      className="sim-primary"
      onClick={nextSec ? () => open("sec") : close}
    >
      {nextSec ? "继续安检" : "返回导航"}
      <ArrowRight />
    </button>
  );
  if (!stage)
    return (
      <>
        <div className="sim-hint">
          当前行程没有{check ? "柜台值机" : "安检"}环节。
        </div>
        {advance()}
      </>
    );
  if (stage.state === "done")
    return (
      <>
        <TicketStub props={props} checked={!check} />
        <div className="sim-copy" role="status">
          {check
            ? nextSec
              ? "登机牌已领取，请前往安检。"
              : "登机牌已领取，请按行程继续。"
            : "已通过" + stage.name + "，请带好随身物品。"}
        </div>
        {advance()}
      </>
    );
  if (nextCheck)
    return (
      <>
        <div className="sim-hint">请先完成值机，领取模拟登机牌后再来安检。</div>
        <button
          type="button"
          className="sim-primary"
          onClick={() => open("check")}
        >
          先去值机
          <ArrowRight />
        </button>
      </>
    );
  const steps = check
    ? ([
        [
          IdCard,
          "核验证件",
          "请在读卡区放置模拟证件，核对本次航班。",
          "扫描模拟证件",
        ],
        [
          Luggage,
          "核对行李",
          props.bag
            ? "本次行程包含行李托运，请在柜台确认行李安排。"
            : "本次行程只带随身行李，确认后可领取登机牌。",
          props.bag ? "确认托运安排" : "确认无需托运",
        ],
        [
          Ticket,
          "领取登机牌",
          `航班 ${props.flight}，当前登机口 ${props.gate}。请领取模拟登机牌。`,
          "领取登机牌",
        ],
      ] as const)
    : ([
        [
          ScanLine,
          "验证登机牌",
          "请将模拟证件和登机牌放在验证区。",
          "核验登机牌",
        ],
        [
          BriefcaseBusiness,
          "放置行李",
          "请把随身行李放入托盘，准备通过安检。",
          "将行李放入托盘",
        ],
        [
          ShieldCheck,
          "通过安检",
          "请走过模拟安检门，并取回随身行李。",
          "通过安检并取回行李",
        ],
      ] as const);
  // The trip cursor is the only source of truth, including after a rewind,
  // a passive walkthrough or re-opening the dialog partway through a service.
  const disabled = props.disabled || (!check && props.trolley);
  const pending = stage.state === "pending";
  const i = Math.min(2, Math.floor(stage.progress * 3 + 1e-9));
  const [Icon, title, detail, label] = steps[i];
  return (
    <>
      <div className="sim-station">
        {check ? <Ticket /> : <ShieldCheck />}
        <div>
          {stage.name}
          <small>
            {props.flight} · {props.gate} 登机口
          </small>
        </div>
      </div>
      <div className="sim-steps" aria-label="办理步骤">
        {steps.map(([, text], idx) => (
          <div
            key={text}
            aria-current={!pending && idx === i ? "step" : undefined}
            data-pass={idx < i}
          >
            <span>{idx < i ? <Check /> : idx + 1}</span>
            {text}
          </div>
        ))}
      </div>
      {!disabled && (
        <div className="sim-task" aria-live="polite">
          <div className="sim-task-title">
            {pending ? <ArrowRight /> : <Icon />}
            {pending ? (check ? "前往值机柜台" : "前往安检口") : title}
          </div>
          <div className="sim-copy">
            {pending
              ? "快进至 " + stage.name + "。位置和行程时间会同步更新。"
              : detail}
          </div>
        </div>
      )}
      {disabled && (
        <div role="status" className="sim-hint">
          {props.disabledReason ||
            (!check && props.trolley
              ? "请先归还行李车，再前往安检。"
              : "当前行程暂不能快进，请返回导航查看进度。")}
        </div>
      )}
      <button
        className="sim-primary"
        type="button"
        disabled={disabled}
        onClick={() => props.onSeek(kind, pending ? 0 : (i + 1) / 3)}
      >
        {pending ? (check ? "前往值机柜台" : "前往安检口") : label}
        <ArrowRight />
      </button>
    </>
  );
}

export function Simulation(props: SimulationProps) {
  const [panel, setPanel] = useState<Panel>("menu");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const label = useId();
  const id = useId();
  const close = () => {
    // Native close events can arrive a frame after the next keyboard seek.
    dialog.current?.close();
    props.onOpenChange?.(false);
  };
  useLayoutEffect(() => {
    if (dialog.current?.open) {
      dialog.current.scrollTop = 0;
      title.current?.focus({ preventScroll: true });
    }
  }, [panel]);
  function row(
    key: Exclude<Panel, "menu">,
    icon: ReactNode,
    note: string,
    stage?: SimStage,
  ) {
    return (
      <button
        type="button"
        aria-label={names[key]}
        className="sim-row"
        onClick={() => {
          if (key === "people" && props.entry) {
            close();
            props.entry.open();
          } else setPanel(key);
        }}
      >
        <span className="sim-symbol" data-key={key}>
          {icon}
        </span>
        <span className="sim-line">
          {names[key]}
          <small>{note}</small>
        </span>
        <span className="sim-tag" data-state={stage?.state}>
          {key === "people"
            ? props.crowdAvailable === false
              ? "对话"
              : density[props.crowd]
            : status(stage)}
        </span>
        <ChevronRight />
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="sim-open"
        aria-haspopup="dialog"
        aria-controls={id}
        onClick={() => {
          setPanel("menu");
          dialog.current?.showModal();
          props.onOpenChange?.(true);
        }}
      >
        <Users />
        场景模拟
      </button>
      <dialog
        className="sim-drawer"
        id={id}
        ref={dialog}
        aria-labelledby={label}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        onCancel={() => props.onOpenChange?.(false)}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="sim-surface">
          <div className="sim-top">
            {panel !== "menu" && (
              <button
                type="button"
                aria-label="返回场景模拟"
                onClick={() => setPanel("menu")}
              >
                <ArrowLeft />
              </button>
            )}
            <div
              className="sim-title"
              role="heading"
              aria-level={2}
              id={label}
              tabIndex={-1}
              ref={title}
            >
              {names[panel]}
            </div>
            <button type="button" aria-label="关闭场景模拟" onClick={close}>
              <X />
            </button>
          </div>
          {panel === "menu" ? (
            <>
              <div className="sim-meta">
                <PlaneTakeoff />
                模拟航班 · {props.flight || "—"}
                <span>{props.gate || "—"} 登机口</span>
              </div>
              <div className="sim-list">
                {props.entry && (
                  <button
                    type="button"
                    className="sim-row"
                    aria-label={props.entry.title}
                    onClick={() => {
                      close();
                      props.entry?.open();
                    }}
                  >
                    <span className="sim-symbol" data-key="sec">
                      {props.entry.metro ? <TrainFront /> : <CircleParking />}
                    </span>
                    <span className="sim-line">
                      {props.entry.title}
                      <small>{props.entry.note}</small>
                    </span>
                    <ChevronRight />
                  </button>
                )}
                {row(
                  "people",
                  <Users />,
                  props.crowdAvailable === false
                    ? "与现场角色交谈"
                    : "调整人流，和现场角色交谈",
                )}
                {row(
                  "check",
                  <Ticket />,
                  props.checkin?.name || "行程未安排柜台值机",
                  props.checkin,
                )}
                {row(
                  "sec",
                  <ShieldCheck />,
                  props.security?.name || "行程未安排安检",
                  props.security,
                )}
              </div>
              <button type="button" className="sim-return" onClick={close}>
                返回导航
                <ArrowRight />
              </button>
            </>
          ) : panel === "people" ? (
            <People props={props} open={setPanel} />
          ) : (
            <Service props={props} kind={panel} open={setPanel} close={close} />
          )}
        </div>
      </dialog>
    </>
  );
}
