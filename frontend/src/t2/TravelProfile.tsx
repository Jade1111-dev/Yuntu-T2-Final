import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Footprints,
  Info,
  LockKeyhole,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { lan, request } from "../model";
import "./travel-profile.css";

export function ProfileEntry({
  configured,
  open,
  disabled,
}: {
  configured: boolean;
  open: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="travel-entry"
      aria-label="设置出行偏好"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={open}
    >
      <span className="travel-symbol">
        <SlidersHorizontal />
      </span>
      <span>
        <strong>{lan ? "模拟旅客 · 出行偏好" : "出行偏好"}</strong>
        <small>{configured ? "已应用偏好" : "选填"} · 自动估算步速</small>
      </span>
      <b>
        {configured ? "修改" : "设置"} <ChevronRight />
      </b>
    </button>
  );
}

type Patch = {
  age?: number | null;
  walk_mps: null;
  wheelchair?: boolean | null;
};

export function TravelProfile({
  guest,
  configured,
  close,
  applied,
}: {
  guest: boolean;
  configured: boolean;
  close: () => void;
  applied: (configured: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [age, setAge] = useState("");
  const [assistance, setAssistance] = useState<boolean>();
  const [clearing, clear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState("");
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const changed = !!age || assistance != null;
  async function save() {
    if (busy || (!clearing && !changed)) return;
    const patch: Patch = {
      age: clearing ? null : age ? Number(age) : undefined,
      wheelchair: clearing ? null : assistance,
      // Remove legacy manual speeds, even on a partial edit.
      walk_mps: null,
    };
    setBusy(true);
    warn("");
    try {
      const result = await request("account/travel-profile", patch);
      applied(result.configured);
    } catch {
      warn(
        (clearing ? "清除失败。" : "保存失败。") +
          (lan ? "请检查网络后重试。" : "请检查网络或登录状态后重试。"),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="travel-profile"
      ref={ref}
      aria-labelledby="travel-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <span className="travel-symbol">
          <SlidersHorizontal />
        </span>
        <div>
          <h2 id="travel-title">出行偏好</h2>
          {!clearing && (
            <p>
              {lan
                ? "请为模拟旅客填写虚构信息。"
                : configured
                  ? "原设置已隐藏，未填写的项目保持不变。"
                  : "两项均可选填，跳过也能规划行程。"}
            </p>
          )}
        </div>
        <button
          type="button"
          className="plain"
          disabled={busy}
          onClick={close}
          aria-label="关闭出行偏好"
        >
          <X />
        </button>
      </header>
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {clearing ? (
          <div className="travel-clear-note" role="alert">
            <strong>确定清除出行偏好？</strong>
            <p>
              {lan
                ? "将清除模拟旅客的年龄和轮椅需求，保留本次停留安排。"
                : "将清除年龄和轮椅需求，保留其他个人资料与本次停留安排。"}
            </p>
          </div>
        ) : (
          <fieldset disabled={busy} className="travel-fields">
            <p className="travel-pace">
              <Footprints aria-hidden />
              系统按年龄段和通行需求自动估算步速。未设置偏好时使用默认值。
            </p>
            <label className="travel-age">
              <span>
                年龄 <small>岁</small>
              </span>
              <input
                aria-label="年龄（岁）"
                type="number"
                min="1"
                max="120"
                step="1"
                inputMode="numeric"
                placeholder="选填"
                value={age}
                onChange={(e) => setAge(e.target.value)}
              />
            </label>
            <fieldset>
              <legend>需要轮椅协助吗？</legend>
              <div className="travel-options">
                {[true, false].map((value) => (
                  <button
                    key={String(value)}
                    type="button"
                    aria-pressed={assistance === value}
                    onClick={() =>
                      setAssistance(assistance === value ? undefined : value)
                    }
                  >
                    {assistance === value && <Check />}
                    {value ? "需要轮椅" : "不需要"}
                  </button>
                ))}
              </div>
              <p>
                选择需要时，规划会安排直梯和无台阶通道。实际轮椅服务需另向航司申请。
              </p>
            </fieldset>
            <p className="travel-notice">
              {lan ? (
                <>
                  <Info />
                  <span>
                    {window.location.protocol === "https:"
                      ? "跨网演示由第三方转发，请勿填写真实年龄或健康信息。"
                      : "校内演示使用未加密连接，请勿填写真实年龄或健康信息。"}
                  </span>
                </>
              ) : (
                <>
                  <LockKeyhole />
                  <span>
                    {guest
                      ? "访客偏好仅在本次会话内有效，切换账号后不保留。"
                      : "偏好会保存至当前账号，下次登录继续使用。"}
                    这两项资料由服务端加密保存，不发送给 AI。请使用演示数据。
                  </span>
                </>
              )}
            </p>
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          {configured && !clearing && (
            <button
              type="button"
              className="plain"
              disabled={busy}
              onClick={() => {
                warn("");
                clear(true);
              }}
            >
              清除偏好
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              warn("");
              if (clearing) clear(false);
              else close();
            }}
          >
            {configured ? "取消" : "跳过"}
          </button>
          <button
            type="submit"
            className="primary"
            disabled={busy || (!clearing && !changed)}
          >
            {clearing
              ? busy
                ? "清除中…"
                : "确认清除"
              : busy
                ? "保存中…"
                : "保存偏好"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
