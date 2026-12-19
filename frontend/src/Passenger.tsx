import React, { useEffect, useRef, useState } from "react";
import {
  Accessibility,
  ArrowUpRight,
  Footprints,
  Luggage,
  TicketCheck,
  Clock3,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  CircleUserRound,
  Eye,
  EyeOff,
  LockKeyhole,
  LogOut,
  PlaneTakeoff,
  ShieldCheck,
  X,
} from "lucide-react";
import type { Settings } from "./t2/trip";
import { campus, lan, request } from "./model";
import "./passenger.css";

interface Preferences {
  gender: string;
  prefer: string;
  frequency: string;
}
interface Support {
  age_group: string | null;
  disability: boolean | null;
  pregnant: boolean | null;
  wheelchair: boolean | null;
}
export interface Passenger extends Preferences {
  user_id: string | null;
  guest: boolean;
}
export interface SessionProps {
  passenger: Passenger;
  setPassenger: (p: Passenger | null) => void;
  startNew: () => void;
}
const initialPrefs = {
  gender: "unspecified",
  prefer: "time",
  frequency: "unspecified",
};
const ages: Record<string, string> = {
  under16: "16 岁以下",
  young: "16–24",
  adult: "25–59",
  senior: "60+",
};
const supportLabels = {
  disability: "行动或其他障碍",
  pregnant: "孕期",
  wheelchair: "需要轮椅协助",
};
const supportKeys = Object.keys(
  supportLabels,
) as (keyof typeof supportLabels)[];
const errText = (e: unknown) =>
  e instanceof Error ? e.message : "操作未完成，请重试。";

function PreferencesForm({
  value,
  change,
}: {
  value: Preferences;
  change: (p: Preferences) => void;
}) {
  const field = (
    k: keyof Preferences,
    title: string,
    options: Record<string, string>,
  ) => (
    <label>
      {title}
      <select
        value={value[k]}
        onChange={(e) => change({ ...value, [k]: e.target.value })}
      >
        {Object.entries(options).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="passenger-fields">
      {field("gender", "性别", {
        unspecified: "不透露",
        female: "女",
        male: "男",
        other: "其他",
      })}
      {field("frequency", "乘机经验", {
        unspecified: "不填写",
        first: "首次乘机",
        occasional: "偶尔乘机",
        frequent: "经常乘机",
      })}
      {field("prefer", "路线偏好记录", {
        time: "时间更短",
        walk: "少走路",
        wait: "少排队",
      })}
    </div>
  );
}

function SupportForm({
  data,
  update,
}: {
  data: Support;
  update: (p: Support) => void;
}) {
  return (
    <details className="support-form">
      <summary>
        <ShieldCheck />
        出行协助（选填）
        <ChevronDown />
      </summary>
      <p>
        仅填写演示数据。
        {campus
          ? "校内试用期间不提供档案查看入口。"
          : "提交后需工作人员密钥才能查看。"}
        选择需要轮椅协助后，系统会安排无台阶路线。
      </p>
      <div className="support-fields">
        <label>
          年龄段
          <select
            value={data.age_group || ""}
            onChange={(e) =>
              update({ ...data, age_group: e.target.value || null })
            }
          >
            <option value="">未填写</option>
            {Object.entries(ages).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {supportKeys.map((k) => (
          <label key={k}>
            {supportLabels[k]}
            <select
              value={data[k] === null ? "" : String(data[k])}
              onChange={(e) =>
                update({
                  ...data,
                  [k]: e.target.value === "" ? null : e.target.value === "true",
                })
              }
            >
              <option value="">未填写</option>
              <option value="true">是</option>
              <option value="false">否</option>
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

export function Entry({ done }: { done: (p: Passenger) => void }) {
  const [signup, register] = useState(false),
    [visible, reveal] = useState(false);
  const [prefs, update] = useState<Preferences>(initialPrefs);
  const [support, setSupport] = useState<Support>({
    age_group: null,
    pregnant: null,
    disability: null,
    wheelchair: null,
  });
  const [error, warn] = useState(""),
    [busy, wait] = useState(false);
  async function authenticate(action: string, body: object) {
    wait(true);
    warn("");
    try {
      done(await request("auth/" + action, body));
    } catch (e) {
      warn(errText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <form
      key={String(signup)}
      className="entry-form"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const credentials = {
          user_id: fields.get("user_id"),
          password: fields.get("password"),
        };
        authenticate(
          signup ? "register" : "login",
          signup
            ? { ...credentials, preferences: prefs, support }
            : credentials,
        );
      }}
    >
      <div className="entry-label">
        <span /> 旅客账户
      </div>
      <h1>{signup ? "注册账号" : "登录账号"}</h1>
      <p>{signup ? "设置登录 ID 和旅客档案。" : "登录后可管理旅客档案。"}</p>
      <label>
        旅客 ID
        <div className="input-icon">
          <CircleUserRound />
          <input
            name="user_id"
            autoComplete="username"
            placeholder={signup ? "设置旅客 ID" : "输入旅客 ID"}
            required
            pattern="[a-zA-Z0-9_\-]{3,32}"
            title="请输入 3 至 32 位字母、数字、下划线或连字符。"
            maxLength={32}
          />
        </div>
      </label>
      <label>
        密码
        <div className="input-icon">
          <LockKeyhole />
          <input
            name="password"
            required
            type={visible ? "text" : "password"}
            minLength={8}
            maxLength={128}
            placeholder={signup ? "至少 8 个字符" : "输入密码"}
            autoComplete={signup ? "new-password" : "current-password"}
          />
          <button
            className="plain"
            aria-label={visible ? "隐藏密码" : "显示密码"}
            type="button"
            onClick={() => reveal(!visible)}
          >
            {visible ? <EyeOff /> : <Eye />}
          </button>
        </div>
      </label>
      {signup && (
        <>
          <PreferencesForm value={prefs} change={update} />
          <SupportForm data={support} update={setSupport} />
        </>
      )}
      {error && (
        <p className="passenger-error" role="alert">
          {error}
        </p>
      )}
      <button className="primary entry-action" disabled={busy}>
        {signup ? "注册账号" : "登录"}
        <ArrowRight />
      </button>
      <div className="entry-switch">
        {signup ? "已有账号？" : "没有账号？"}{" "}
        <button
          type="button"
          disabled={busy}
          className="plain"
          onClick={() => {
            register(!signup);
            reveal(false);
            warn("");
            setSupport({
              age_group: null,
              pregnant: null,
              disability: null,
              wheelchair: null,
            });
          }}
        >
          {signup ? "登录" : "注册账号"}
        </button>
      </div>
    </form>
  );
}

function StaffReview({ back }: { back: () => void }) {
  const [data, show] = useState<Support | null>(null),
    [error, warn] = useState("");
  useEffect(() => {
    if (!data) return;
    const timer = setTimeout(back, 45000);
    const hide = () => {
      if (document.hidden) back();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [data, back]);
  return (
    <div className="staff-review">
      {data ? (
        <>
          <p>以下为注册时填写的信息。45 秒后将自动锁定。</p>
          <dl>
            <dt>年龄段</dt>
            <dd>{data.age_group ? ages[data.age_group] : "未填写"}</dd>
            {supportKeys.map((k) => (
              <React.Fragment key={k}>
                <dt>{supportLabels[k]}</dt>
                <dd>{data[k] === null ? "未填写" : data[k] ? "是" : "否"}</dd>
              </React.Fragment>
            ))}
          </dl>
        </>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            warn("");
            const key = new FormData(e.currentTarget).get("key");
            e.currentTarget.reset();
            try {
              show(await request("account/staff", { key }));
            } catch (e) {
              warn(errText(e));
            }
          }}
        >
          <p>输入本地工作人员密钥，查看该旅客自愿提供的出行协助信息。</p>
          <label>
            工作人员密钥
            <input
              name="key"
              autoComplete="off"
              type="password"
              required
              maxLength={256}
            />
          </label>
          {error && (
            <p role="alert" className="passenger-error">
              {error}
            </p>
          )}
          <button className="primary entry-action">
            <LockKeyhole />
            解锁并查看
          </button>
        </form>
      )}
      <button onClick={back} className="plain entry-back">
        {data ? <LockKeyhole /> : <ArrowLeft />}
        {data ? "立即锁定" : "返回档案"}
      </button>
    </div>
  );
}

function Profile({ passenger, setPassenger, startNew }: SessionProps) {
  const [prefs, update] = useState<Preferences>({
    gender: passenger.gender,
    prefer: passenger.prefer,
    frequency: passenger.frequency,
  });
  const [staff, review] = useState(false);
  const [error, warn] = useState("");
  const [saved, notify] = useState(false);
  return (
    <>
      <div className="passenger-id">
        <CircleUserRound />
        <div>
          <small>旅客 ID</small>
          <strong>{passenger.user_id}</strong>
        </div>
      </div>
      {staff ? (
        <StaffReview back={() => review(false)} />
      ) : (
        <>
          <PreferencesForm
            value={prefs}
            change={(p) => {
              notify(false);
              update(p);
            }}
          />
          <p>此处仅记录偏好。要更改本次行程，请打开「个人需求」。</p>
          <button
            className="primary entry-action"
            onClick={async () => {
              try {
                setPassenger(await request("account/preferences", prefs));
                notify(true);
                warn("");
              } catch (e) {
                warn(errText(e));
              }
            }}
          >
            {saved ? (
              <>
                <Check />
                已保存
              </>
            ) : (
              "保存档案"
            )}
          </button>
          <div className="profile-actions">
            <button onClick={startNew}>
              <PlaneTakeoff />
              新行程
            </button>
            {!campus && (
              <button onClick={() => review(true)}>
                <ShieldCheck />
                工作人员
              </button>
            )}
            <button
              onClick={async () => {
                try {
                  await request("auth/logout", {});
                  setPassenger(null);
                } catch (e) {
                  warn(errText(e));
                }
              }}
            >
              <LogOut />
              {campus ? "退出校内试用" : "退出登录"}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="passenger-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

type AccountProps = SessionProps & {
  profileEntry: React.ReactNode;
  settings: Settings;
  locked: boolean;
  apply: (next: Settings) => void;
  close: () => void;
};

const modes = [
  { id: "auto", title: "扶梯优先", Icon: ArrowUpRight },
  { id: "lift", title: "无台阶直梯", Icon: Accessibility },
  { id: "stairs", title: "步行楼梯", Icon: Footprints },
];
const checklist = [
  { key: "online", title: "已线上值机", Icon: TicketCheck },
  { key: "bag", title: "有托运行李", Icon: Luggage },
] as const;

export function AccountDialog(props: AccountProps) {
  const { settings, locked, apply, passenger, close } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [account, openAccount] = useState(false);
  const [exitError, setExitError] = useState("");
  const [patch, change] = useState<Partial<Settings>>({});
  const draft = { ...settings, ...patch };
  const mode =
    locked || draft.step_free ? "lift" : draft.stairs ? "stairs" : "auto";
  const accountName = passenger.guest ? "登录 / 注册" : "旅客档案";
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      className="profile-dialog"
      ref={dialog}
      aria-label={lan ? "模拟旅客" : account ? accountName : "个人需求"}
      onCancel={close}
    >
      <header className="profile-heading">
        {lan ? (
          <h2>模拟旅客</h2>
        ) : (
          <div role="group" aria-label="旅客设置">
            <button aria-pressed={!account} onClick={() => openAccount(false)}>
              个人需求
            </button>
            <button aria-pressed={account} onClick={() => openAccount(true)}>
              {accountName}
            </button>
          </div>
        )}
        <button
          className="plain account-close"
          aria-label="关闭旅客设置"
          onClick={close}
        >
          <X />
        </button>
      </header>
      {!lan && account ? (
        passenger.guest ? (
          <Entry done={props.setPassenger} />
        ) : (
          <Profile {...props} />
        )
      ) : (
        <form
          className="journey-needs"
          onSubmit={(e) => {
            e.preventDefault();
            if (
              Object.keys(patch).some(
                (k) =>
                  draft[k as keyof Settings] !== settings[k as keyof Settings],
              )
            )
              apply(draft);
            close();
          }}
        >
          {props.profileEntry}
          <div className="needs-intro">
            <span>{lan ? <Footprints /> : <LockKeyhole />}</span>
            <div>
              <h2>本次出行需求</h2>
              <p>
                {lan
                  ? "请用虚构信息设置本次行程。"
                  : "无需登录，以下设置只用于本次行程。"}
              </p>
            </div>
          </div>
          <fieldset>
            <legend>值机与行李</legend>
            {checklist.map(({ key, title, Icon }) => (
              <label className="needs-toggle" key={key}>
                <Icon />
                {title}
                <input
                  type="checkbox"
                  checked={draft[key]}
                  onChange={(e) =>
                    change({ ...patch, [key]: e.target.checked })
                  }
                />
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>换层方式</legend>
            <div className="needs-modes">
              {modes.map(({ id, title, Icon }) => (
                <label key={id}>
                  <input
                    type="radio"
                    name="transfer-mode"
                    value={id}
                    checked={mode === id}
                    disabled={locked}
                    onChange={() =>
                      change({
                        ...patch,
                        step_free: id === "lift",
                        stairs: id === "stairs",
                      })
                    }
                  />
                  <Icon />
                  {title}
                </label>
              ))}
            </div>
            <p>
              {locked
                ? "当前行程已安排直梯，暂时不能改为扶梯或楼梯。"
                : mode === "lift"
                  ? "优先安排直梯和低位柜台。轮椅服务请提前联系航司。"
                  : "携带行李车或使用轮椅时，系统会自动改走直梯。"}
            </p>
          </fieldset>
          <label className="needs-time">
            <Clock3 />
            提前到登机口
            <input
              type="number"
              aria-label="提前到登机口（分钟）"
              min="0"
              max="120"
              required
              defaultValue={draft.buffer_min}
              onChange={(e) =>
                change({ ...patch, buffer_min: Number(e.target.value) })
              }
            />
            分钟
          </label>
          <button type="submit" className="primary entry-action">
            应用到本次行程
            <ArrowRight />
          </button>
        </form>
      )}
      {campus && passenger.guest && (
        <>
          <button
            className="plain entry-back"
            type="button"
            onClick={async () => {
              try {
                await request("auth/logout", {});
                props.setPassenger(null);
              } catch (e) {
                setExitError(errText(e));
              }
            }}
          >
            <LogOut />
            {lan ? "清空本次演示" : "退出校内试用"}
          </button>
          {exitError && <p role="alert">{exitError}</p>}
        </>
      )}
    </dialog>
  );
}
