import { useLayoutEffect, useRef } from "react";
import {
  ArrowRight,
  ArrowUpDown,
  BadgeCheck,
  Check,
  CircleParking,
  Clock3,
  Map,
  ScanLine,
  Sparkles,
  TrainFront,
  UserRound,
  View,
  X,
} from "lucide-react";
import type { Crowd } from "./Simulation";
import type { EntryFloor, EntryProgress } from "./entry";
import "./entry.css";

export type EntryAction = "staff" | "traveler" | "screen" | "transfer";
export const entryNames = { B1: "B1 地铁出站", B2: "B2 停车换乘" };
type Props = {
  floor: EntryFloor;
  station: string;
  action: EntryAction;
  choose: (action: EntryAction) => void;
  progress?: EntryProgress;
  spent: number;
  crowd: Crowd;
  setCrowd: (mode: Crowd) => void;
  flat: boolean;
  switchView: () => void;
  ask?: () => void;
  start?: () => void;
  returnToTrip?: () => void;
  advance: () => void;
  disabled?: string;
  close: () => void;
};

function duration(seconds: number) {
  const n = Math.ceil(seconds);
  return [n >= 60 && Math.floor(n / 60) + " 分", n % 60 > 0 && (n % 60) + " 秒"]
    .filter(Boolean)
    .join(" ");
}

export function EntryDialog(props: Props) {
  const { floor, station, action, choose, progress, spent, crowd, close } =
    props;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const metro = floor === "B1";
  const roles = [
    ["staff", metro ? "站务员" : "停车场管理员", BadgeCheck],
    ["traveler", "旅客", UserRound],
    ["screen", "初检员", ScanLine],
  ] as const;
  const { screen, transfer, screenState, transferState, next } = progress ?? {};
  const checked = screenState === "done";
  const hint = metro
    ? "出站后沿地铁连廊走，到入楼初检口后再换层。"
    : "记好停车分区，沿人行标线穿过车道，到同侧连廊初检。";
  const speech = {
    staff: checked
      ? "初检已完成。" + (next?.detail ?? "请按当前行程继续。")
      : screenState === "active" && next
        ? next.detail
        : hint,
    traveler: checked
      ? "我已取好物品，接下来跟着导航去出发大厅。"
      : metro
        ? "我刚从机场北站出来，正沿着 T2 指示牌找地铁连廊。"
        : "我先拍下停车区和车位号，再沿人行通道去连廊。",
    screen: checked
      ? "初检已通过。请带齐物品，登机前还要进行正式安检。"
      : next?.kind === "screen"
        ? next.detail
        : "先把随身行李放上传送带，检查后请核对并取回物品。",
    transfer:
      next?.kind === "transfer"
        ? next.detail
        : checked
          ? "请按当前行程继续。"
          : "从连廊进入航站楼要先完成入楼初检，再按路线换层。",
  };
  const blocked = props.disabled || progress?.blocked;
  return (
    <dialog
      className="sim-drawer entry-dialog"
      ref={dialog}
      aria-label={entryNames[floor]}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="sim-surface">
        <div className="sim-top">
          {metro ? <TrainFront /> : <CircleParking />}
          <div className="sim-title" role="heading" aria-level={2}>
            {entryNames[floor]}
          </div>
          <button type="button" aria-label="关闭地下层互动" onClick={close}>
            <X />
          </button>
        </div>
        <div className="sim-meta">
          {station}
          <span>{progress ? "行程模拟 · 已暂停" : "场景预览"}</span>
        </div>
        <div className="sim-caption">与谁交谈</div>
        <div className="sim-roles" role="group" aria-label="选择角色">
          {roles.map(([key, name, Icon]) => (
            <button
              type="button"
              key={key}
              aria-pressed={key === action}
              onClick={() => choose(key)}
            >
              <Icon />
              {name}
            </button>
          ))}
        </div>
        <div className="sim-speech" aria-live="polite">
          {speech[action]}
        </div>
        <div className="entry-tools">
          {props.ask && (
            <button type="button" onClick={props.ask}>
              <Sparkles />
              询问行程助手
            </button>
          )}
          <button type="button" onClick={props.switchView}>
            {props.flat ? (
              <>
                <View />
                看第一人称
              </>
            ) : (
              <>
                <Map />
                看二维路线
              </>
            )}
          </button>
        </div>
        <div className="sim-caption">
          场景人流<small>仅改变画面</small>
        </div>
        <div className="sim-switch" role="group" aria-label="旅客密度">
          {(["normal", "busy", "off"] as const).map((k, i) => (
            <button
              type="button"
              key={k}
              aria-pressed={crowd === k}
              onClick={() => props.setCrowd(k)}
            >
              {["日常", "繁忙", "精简"][i]}
            </button>
          ))}
        </div>
        {progress && (
          <div className="entry-steps" aria-label="入楼进度" aria-live="polite">
            {(
              [
                [screen, screenState, ScanLine, "screen"],
                [transfer, transferState, ArrowUpDown, "transfer"],
              ] as const
            ).map(
              ([s, state, Icon, key]) =>
                s && (
                  <button
                    type="button"
                    key={key}
                    data-state={state}
                    onClick={() => choose(key)}
                  >
                    {state === "done" ? <Check /> : <Icon />}
                    {s.name}
                    <small>
                      {state === "done"
                        ? "已完成"
                        : state === "active"
                          ? "进行中"
                          : "未到达"}
                    </small>
                  </button>
                ),
            )}
          </div>
        )}
        {blocked && (
          <div className="sim-hint" role="status">
            {blocked}
          </div>
        )}
        {progress ? (
          next && !blocked ? (
            <button
              type="button"
              className="sim-primary"
              onClick={props.advance}
            >
              {next.label}
              <span>
                <Clock3 />+{duration(next.target - spent)}
              </span>
            </button>
          ) : (
            <button type="button" className="sim-primary" onClick={close}>
              返回导航 <ArrowRight />
            </button>
          )
        ) : props.returnToTrip ? (
          <button
            type="button"
            className="sim-primary"
            onClick={props.returnToTrip}
          >
            回到当前行程 <ArrowRight />
          </button>
        ) : props.start ? (
          <button type="button" className="sim-primary" onClick={props.start}>
            从 {floor} 开始试走至 B268 <ArrowRight />
          </button>
        ) : (
          <p className="sim-copy">
            在行程中选择 {floor} 作为入口，即可按路线模拟初检和换层。
          </p>
        )}
      </div>
    </dialog>
  );
}
