import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  X,
  PlaneTakeoff,
  ArrowRight,
  ShoppingBag,
  MapPinned,
  Check,
  Plus,
} from "lucide-react";
import { useTripIntent } from "./TripIntent";
import { TripInterests } from "./TripInterests";
import { TicketScan } from "./TicketScan";
import { lan } from "../model";
import { gates } from "../indoor/plan";
import {
  type Settings,
  type Catalog,
  type Selection,
  type Result,
  availableIslands,
  assignedIsland,
  china,
  entrances,
  time,
} from "./trip";
import type { AccessLeg } from "./Access";

export function Ticket({
  settings,
  leg,
  submit,
  close,
  locked,
  profileEntry,
  catalog,
  shops,
  setup = false,
  recordDraft,
  example,
  visionReady,
}: {
  settings: Settings;
  leg: AccessLeg | null;
  submit: (s: Settings, visits: Selection[]) => void;
  profileEntry?: ReactNode;
  catalog?: Catalog;
  shops: Selection[];
  close: () => void;
  locked: boolean;
  setup?: boolean;
  recordDraft?: (settings: Settings) => void;
  example?: (settings: Settings, visits: Selection[]) => void;
  visionReady: boolean | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scanning, setScanning] = useState(false);
  const [draft, set] = useState(settings);
  const [visits, changeVisits] = useState(shops);
  useEffect(() => {
    if (setup) changeVisits(shops);
  }, [shops, setup]);
  useEffect(() => {
    if (setup) set(settings);
  }, [settings, setup]);
  useEffect(() => {
    recordDraft?.(draft);
  }, [draft, recordDraft]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const update = (fields: Partial<Settings>) =>
    set((s) => ({ ...s, ...fields }));
  const banks = availableIslands(draft);
  const island =
    draft.island && banks.includes(draft.island) ? draft.island : "";
  const assigned = assignedIsland(draft);
  const useStairs = !locked && !draft.step_free && !!draft.stairs;
  const willReset = leg && draft.gate[0] !== settings.gate[0];
  const start =
    leg && !willReset
      ? Date.parse(leg.arrival_at) + draft.transfer * 60000
      : china(draft.start_at);
  const horizon = china(draft.cutoff_at) - start;
  const valid =
    !scanning &&
    !!draft.gate &&
    Number.isFinite(horizon) &&
    (setup || Math.abs(horizon) <= 86400_000);
  const intent = useTripIntent(
    catalog,
    draft.gate,
    { stops: draft.stops ?? [], shops: visits },
    scanning,
    ({ stops, shops }) => {
      update({ stops });
      changeVisits(shops);
    },
  );
  async function proceed(trial = false) {
    if (!setup) {
      submit(
        { ...draft, island, stairs: useStairs },
        draft.gate.startsWith("B") ? [] : visits,
      );
      return;
    }
    const resolved = await intent.resolve();
    if (!resolved) return;
    const next = { ...draft, stops: resolved.stops, island, stairs: useStairs };
    if (trial) example?.(next, resolved.shops);
    else submit(next, draft.gate.startsWith("B") ? [] : resolved.shops);
  }
  const contents = (
    <>
      {setup ? (
        <div className="new-trip">
          <small>CAN &nbsp; / &nbsp; TERMINAL 2</small>
          <div className="t2-row">
            <h1>从广州到登机口</h1>
            {example &&
              !draft.gate &&
              !draft.flight_number &&
              !draft.cutoff_at &&
              !scanning && (
                <button
                  className="trip-example"
                  type="button"
                  title={`用本地示例体验中山大学到 ${visits.length ? "A145" : "B268"} 的行程`}
                  onClick={() => void proceed(true)}
                >
                  试跑全程 <ArrowRight />
                </button>
              )}
          </div>
          <p>
            {lan
              ? "仅供演示，请勿输入个人信息"
              : "可先设置偏好，也可直接填航班。时间均为北京时间。"}
          </p>
        </div>
      ) : (
        <>
          <div className="t2-row">
            <h2>
              <PlaneTakeoff /> 行程设置
            </h2>
            <button
              type="button"
              className="t2-quiet"
              onClick={close}
              aria-label="关闭设置"
            >
              <X />
            </button>
          </div>
          <p>
            {lan
              ? "请用虚构的航班和时间演示行程。"
              : "北京时间 · 使用登机牌上的截止时间，请以现场航班屏为准。"}
          </p>
        </>
      )}
      {profileEntry}
      {setup ? (
        intent.section
      ) : (
        <TripInterests
          catalog={catalog}
          gate={draft.gate}
          stops={draft.stops ?? []}
          shops={visits}
          onChange={(stops, selections) => {
            update({ stops });
            changeVisits(selections);
          }}
        />
      )}
      {!lan && (
        <TicketScan
          ready={visionReady}
          busy={scanning}
          setBusy={setScanning}
          draft={draft}
          update={update}
        />
      )}
      <div className="t2-pair">
        <label>
          航班号（选填）
          <input
            type="text"
            autoComplete="off"
            maxLength={8}
            placeholder="如 CZ3101"
            disabled={scanning}
            value={draft.flight_number || ""}
            onChange={(e) =>
              update({
                flight_number: e.target.value
                  .toUpperCase()
                  .replace(/[^A-Z0-9]/g, ""),
              })
            }
          />
        </label>
        <label>
          登机口
          <select
            required
            disabled={scanning}
            value={draft.gate}
            onChange={(e) => update({ gate: e.target.value, island: "" })}
          >
            <option value="" disabled>
              选择 T2 登机口
            </option>
            {["A", "B"].map((prefix) => (
              <optgroup
                key={prefix}
                label={prefix === "A" ? "国际出发 · A" : "国内出发 · B"}
              >
                {gates
                  .filter((g) => g.ref.startsWith(prefix))
                  .map((g) => (
                    <option key={g.ref} value={g.ref}>
                      {g.ref} · {g.floor}
                      {g.floor === "1F" && " 摆渡"}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>
      {!setup && (
        <label>
          室内起点
          <select
            disabled={!!leg && !willReset}
            value={draft.origin}
            onChange={(e) =>
              update({ origin: e.target.value as Settings["origin"] })
            }
          >
            {Object.entries(entrances).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {!setup && (
        <>
          {willReset && (
            <p className="t2-warn">
              出发区已更换，请重新确认抵达点。保存后会清除原室外路线。
            </p>
          )}
          {leg && !willReset ? (
            <label>
              下车至室内起点预留（分钟）
              <input
                type="number"
                required
                min={0}
                max={120}
                value={draft.transfer}
                onChange={(e) => update({ transfer: +e.target.value })}
              />
            </label>
          ) : (
            <label>
              到达室内起点
              <input
                required
                type="datetime-local"
                value={draft.start_at}
                onChange={(e) => update({ start_at: e.target.value })}
              />
            </label>
          )}
        </>
      )}
      <label>
        登机截止{lan && "（北京时间）"}
        <input
          required
          type="datetime-local"
          disabled={scanning}
          aria-label="登机截止"
          value={draft.cutoff_at}
          onChange={(e) =>
            update({
              cutoff_at: e.target.value,
              cutoff_estimate_min: undefined,
            })
          }
        />
        {draft.cutoff_estimate_min && (
          <small className="ticket-estimate" role="status">
            按起飞前 {draft.cutoff_estimate_min}{" "}
            分钟估算，可修改。请以航司通知为准。
          </small>
        )}
      </label>
      <label>
        提前到登机口（分钟）
        <input
          type="number"
          required
          min={0}
          max={120}
          value={draft.buffer_min}
          onChange={(e) => update({ buffer_min: +e.target.value })}
        />
      </label>
      <div className="t2-checks">
        <label>
          <input
            type="checkbox"
            checked={draft.bag}
            onChange={(e) => update({ bag: e.target.checked })}
          />
          有托运
        </label>
        <label>
          <input
            type="checkbox"
            checked={draft.online}
            onChange={(e) => update({ online: e.target.checked })}
          />
          已线上值机
        </label>
        <label>
          <input
            type="checkbox"
            disabled={locked}
            checked={draft.step_free || locked}
            onChange={(e) => update({ step_free: e.target.checked })}
          />
          无台阶
        </label>
      </div>
      <details className="trip-preferences" open={!setup}>
        <summary>
          值机岛与换层方式{" "}
          <span>
            {island
              ? island + " 岛"
              : assigned
                ? "演示分配 · " + assigned + " 岛"
                : ""}
            {useStairs && " · 楼梯"}
          </span>
        </summary>
        {banks.length > 0 ? (
          <label>
            值机岛
            <select
              disabled={scanning}
              value={island}
              onChange={(e) => update({ island: e.target.value })}
            >
              <option value="">
                按登机口自动分配{!island && " · " + assigned + " 岛"}
              </option>
              {banks.map((bank) => (
                <option key={bank} value={bank}>
                  {bank} 岛 · 01–24
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>
            {draft.gate
              ? "已线上值机且无托运，可直接前往安检。"
              : "选择登机口后可指定值机岛。"}
          </p>
        )}
        <label>
          换层偏好
          <select
            value={
              locked || draft.step_free ? "lift" : useStairs ? "stairs" : "auto"
            }
            disabled={locked}
            onChange={(e) =>
              update({
                stairs: e.target.value === "stairs",
                step_free: e.target.value === "lift",
              })
            }
          >
            <option value="auto">扶梯优先</option>
            <option value="lift">直梯 · 全程无台阶</option>
            <option value="stairs">步行楼梯</option>
          </select>
        </label>
        <p>值机岛与柜台分配为示意，请以航司信息为准。</p>
      </details>
      {!setup &&
        !scanning &&
        (!valid ? (
          <p className="t2-warn" role="alert">
            请填写完整时间，起点与截止时间需在 24 小时内。
          </p>
        ) : (
          horizon <= 0 && <p className="t2-warn">到达时已超过登机截止时间。</p>
        ))}
      <button type="submit" className="t2-submit" disabled={!valid}>
        {setup ? "下一步 · 前往机场" : "更新行程"} <ArrowRight />
      </button>
    </>
  );
  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void proceed();
      }}
    >
      {setup ? (
        <fieldset className="trip-fields" disabled={intent.busy}>
          {contents}
        </fieldset>
      ) : (
        contents
      )}
    </form>
  );
  if (setup) return <section className="t2-dialog t2-new">{form}</section>;
  return (
    <dialog
      ref={dialog}
      className="t2-dialog"
      aria-label="行程设置"
      onCancel={close}
    >
      {form}
    </dialog>
  );
}

export function Shops({
  catalog,
  international,
  selected,
  change,
  result,
  locate,
  edit,
}: {
  catalog: Catalog;
  international: boolean;
  selected: Selection[];
  change: (s: Selection[]) => void;
  result?: Result;
  locate: () => void;
  edit: () => void;
}) {
  return (
    <div className="t2-stores">
      <div className="t2-row">
        <h2>出发免税店</h2>
        <button onClick={locate} className="t2-quiet">
          <MapPinned />
          定位区域
        </button>
      </div>
      <p>
        3F 国际查验后 · 各店共用集中区示意点。营业时间来自
        <a href={catalog.directory} target="_blank" rel="noreferrer">
          机场目录
        </a>
        ，以现场为准。
      </p>
      {!international ? (
        <p className="t2-warn">
          国内出发无法进入国际免税区。
          <button onClick={edit} className="t2-quiet">
            查看行程
          </button>
        </p>
      ) : (
        <p>最多选 5 家。时间紧张或闭店时，系统会跳过可选停留。</p>
      )}
      {catalog.shops.map((shop) => {
        const pick = selected.find((s) => s.id === shop.id);
        const visit = result?.schedule.visits.find((v) => v.id === shop.id);
        const excluded = result?.schedule.excluded.find(
          (v) => v.id === shop.id,
        );
        return (
          <div className="t2-store" data-selected={!!pick} key={shop.id}>
            <div className="t2-row">
              <ShoppingBag />
              <div>
                <strong>{shop.name}</strong>
                <small>
                  {shop.category} ·{" "}
                  {shop.closes === "24:00"
                    ? "全天"
                    : shop.opens + "–" + shop.closes}
                </small>
              </div>
              <button
                className="t2-add"
                aria-pressed={!!pick}
                aria-label={(pick ? "移除" : "加入") + shop.name}
                disabled={!international || (!pick && selected.length >= 5)}
                onClick={() =>
                  change(
                    pick
                      ? selected.filter((v) => v !== pick)
                      : [...selected, { id: shop.id, minutes: 10 }],
                  )
                }
              >
                {pick ? <Check /> : <Plus />}
              </button>
            </div>
            {pick && (
              <div className="t2-row t2-dwell">
                <span>
                  {visit
                    ? time(Date.parse(visit.start_at)) + " 到店"
                    : excluded
                      ? "已跳过 · 营业或时间限制"
                      : "计算中…"}
                </span>
                <select
                  aria-label={shop.name + "停留时间"}
                  value={pick.minutes}
                  onChange={(e) =>
                    change(
                      selected.map((v) =>
                        v === pick ? { ...v, minutes: +e.target.value } : v,
                      ),
                    )
                  }
                >
                  {[5, 10, 15, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>
                      {m} 分钟
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
