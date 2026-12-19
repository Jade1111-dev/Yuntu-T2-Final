import { useEffect, useMemo, useRef, useState } from "react";
import {
  Accessibility,
  Baby,
  BaggageClaim,
  BusFront,
  ChevronRight,
  Coffee,
  Grid2X2,
  Info,
  MapPin,
  PlaneTakeoff,
  PlugZap,
  RefreshCw,
  Search,
  SearchX,
  ShoppingBag,
  ShoppingCart,
  Toilet,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  floors,
  titles,
  lookup,
  type Floor,
  type Kind,
  type Location,
} from "../indoor/plan";
import { airsideArea } from "../indoor/terminal";
import { icons } from "../navigation/MapSymbols";
import type { Equipment } from "./equipment";
import "./facilities.css";

const categories: Record<string, Kind[]> = {
  全部: [],
  餐饮: ["cafe", "food", "water"],
  充电: ["charge"],
  卫生间: ["wc"],
  母婴室: ["family"],
  取还设备: ["trolley", "wheelchair"],
  无障碍: ["wheelchair", "access", "lift", "wc", "parking"],
  交通: [
    "parking",
    "taxi",
    "train",
    "bus",
    "door",
    "lift",
    "stairs",
    "escalator",
    "walkway",
  ],
  值机与安检: [
    "checkin",
    "kiosk",
    "bag",
    "screen",
    "security",
    "customs",
    "border",
  ],
  旅客服务: [
    "info",
    "trolley",
    "carousel",
    "wc",
    "family",
    "water",
    "pharmacy",
    "charge",
  ],
  购物休息: ["shop", "lounge", "duty"],
  登机口: ["gate"],
};

const categoryIcons: Record<string, LucideIcon> = {
  全部: Grid2X2,
  餐饮: Coffee,
  充电: PlugZap,
  卫生间: Toilet,
  母婴室: Baby,
  取还设备: ShoppingCart,
  无障碍: Accessibility,
  交通: BusFront,
  值机与安检: BaggageClaim,
  旅客服务: Info,
  购物休息: ShoppingBag,
  登机口: PlaneTakeoff,
};

const aliases: Partial<Record<Kind, string>> = {
  wc: "洗手间 厕所 卫生间 WC toilet restroom",
  lift: "电梯 升降机 无障碍 lift elevator",
  escalator: "自动扶梯 escalator",
  stairs: "楼梯 stairs",
  wheelchair: "轮椅 无障碍 取还设备 领取轮椅 归还轮椅 wheelchair",
  family: "母婴室 哺乳室 育婴室 亲子 nursery nursing baby",
  parking: "停车场 车库 自驾 parking",
  trolley: "手推车 小推车 行李车 取还设备 领取行李车 归还行李车 trolley",
  taxi: "打车 出租车 taxi",
  bus: "大巴 公交 bus",
  cafe: "餐饮 咖啡 coffee cafe",
  walkway: "平地运输带 自动步道",
  checkin: "值机 柜台 check-in",
  bag: "行李托运 柜台 bag",
  gate: "登机口 gate",
  pharmacy: "医疗 药房 急救 AED",
  food: "餐饮 餐厅 吃饭 美食 food dining restaurant",
  water: "饮水 打水 茶水间",
  charge: "充电 充电站 充电桩 电源 插座 charge charging power",
  train: "地铁 轨道交通 metro subway train",
  shop: "商店 购物 商铺 shop shopping",
  lounge: "休息室 候机 lounge",
  access: "无障碍 帮助 协助 assistance",
  security: "安检 security",
  screen: "入口扫描 初检",
};
function isDesk(p: Location) {
  return p.group?.length === 1 && (p.kind === "checkin" || p.kind === "bag");
}
// Give repeated facilities distinct locations using the same public / airside
// boundaries as the T2 scene, without suggesting measured distances.
function zone(p: Location) {
  if (p.kind === "gate" && p.ref) {
    const area = p.ref.startsWith("A") ? "国际" : "国内";
    return area + (p.f === "1F" ? " · 远机位摆渡车" : "候机区");
  }
  const area = airsideArea(p.f, p.x, p.z);
  if (area)
    return (
      (area === "A" ? "国际" : "国内") +
      (p.f === "1F" ? "摆渡候机区" : "安检后")
    );
  if (p.f !== "3F") return titles[p.f];
  if (p.z <= 5)
    return p.x < 0 ? "国内安检区" : p.x > 0 ? "国际联检区" : "中央大厅";
  if (p.z >= 111) return "出发车道 · 下客区";
  if (p.z >= 94) return "出发入口 · 初检区";
  if (isDesk(p)) return p.group! < "K" ? "国内值机区" : "国际值机区";
  return (p.x < -10 ? "西侧" : p.x > 10 ? "东侧" : "中央") + "出发大厅";
}

function clean(text: string) {
  return text.normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

function Stock({ count, error }: { count?: number; error: string }) {
  return (
    <strong
      className="poi-stock"
      data-empty={count == null ? undefined : count === 0}
    >
      {count == null
        ? error
          ? "库存未知"
          : "查询中…"
        : count === 0
          ? "暂无库存"
          : "可用 " + count}
    </strong>
  );
}

export function FacilitySearch({
  points,
  floor,
  equipment,
  equipmentOnly = false,
  initialQuery = "",
  select,
  close,
}: {
  points: Location[];
  floor: Floor;
  equipment: Equipment;
  equipmentOnly?: boolean;
  initialQuery?: string;
  select: (p: Location) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, write] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => write(initialQuery), [initialQuery]);
  const [group, filter] = useState(equipmentOnly ? "取还设备" : "全部");
  const [level, choose] = useState("");
  const term = clean(query);
  useEffect(() => {
    dialog.current?.showModal();
    if (window.matchMedia("(pointer: fine)").matches) input.current?.focus();
  }, []);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [term, group, level]);
  const results = useMemo(() => {
    const exactGate =
      term &&
      lookup(term.replace(/^(?:登机口|GATE)|(?:登机口|GATE)$/g, ""))?.ref;
    const result: { p: Location; rank: number; name: string }[] = [];
    for (const p of points) {
      if ((level && p.f !== level) || ["board", "wait"].includes(p.kind))
        continue;
      const desk = isDesk(p);
      const low = desk && p.name.includes("低位");
      if (group === "无障碍") {
        if (!low && !categories[group].includes(p.kind)) continue;
        if (
          ["parking", "wc"].includes(p.kind) &&
          !/无障碍|宽门/.test(p.name + p.note)
        )
          continue;
      } else if (group !== "全部" && !categories[group].includes(p.kind))
        continue;
      const exact = desk && clean(p.id) === term;
      const matchesGate = p.kind === "gate" && p.ref === exactGate;
      // Group hundreds of desks by island until a user searches a number or a service.
      const numbered = desk && /^[A-Z]\d/.test(term);
      const allDesks =
        numbered || group === "无障碍" || /低位|托运|无障碍/.test(term);
      if (desk && !allDesks && !p.label) continue;
      const name =
        desk && !allDesks
          ? p.group + " 岛 · 值机柜台 01–24"
          : p.kind === "gate"
            ? p.ref + " 登机口"
            : p.name;
      const haystack = [
        name,
        p.label || "",
        aliases[p.kind] ?? "",
        p.f,
        ...(p.kind === "gate" ? [zone(p), p.f + " 登机口"] : []),
        low ? "无障碍" : "",
      ];
      if (
        term &&
        !matchesGate &&
        !haystack.some((value) => clean(value).includes(term))
      )
        continue;
      const rank =
        exact || matchesGate
          ? 100
          : (p.f === floor ? 8 : 0) +
            (term && clean(name).startsWith(term) ? 4 : 0) +
            (group === "取还设备" && equipment.counts[p.id] > 0 ? 2 : 0) +
            (group === "全部" &&
            !term &&
            ["wc", "info", "lift", "cafe"].includes(p.kind)
              ? 1
              : 0);
      result.push({ p, rank, name });
    }
    return result.sort((a, b) => b.rank - a.rank);
  }, [term, group, level, points, floor, equipment.counts]);
  return (
    <dialog
      className="t2-discover"
      aria-label="查找机场设施"
      ref={dialog}
      onCancel={close}
    >
      <header className="poi-heading">
        <div>
          <small>CAN &nbsp; / &nbsp; TERMINAL 2</small>
          <h2>机场设施</h2>
        </div>
        <button
          type="button"
          className="t2-quiet"
          onClick={close}
          aria-label="关闭设施搜索"
        >
          <X />
        </button>
      </header>
      <div className="find-poi">
        <Search />
        <input
          ref={input}
          aria-label="搜索设施或编号"
          placeholder="搜索设施、柜台或登机口"
          value={query}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.nativeEvent.isComposing &&
              results.length
            )
              select(results[0].p);
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="清除搜索"
            onClick={() => {
              write("");
              input.current?.focus();
            }}
          >
            <X />
          </button>
        )}
        <select
          aria-label="筛选楼层"
          value={level}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">全楼层</option>
          {floors.map((f) => (
            <option key={f} title={titles[f]}>
              {f}
            </option>
          ))}
        </select>
      </div>
      <div className="poi-directory">
        <nav className="poi-filters" aria-label="设施分类">
          {Object.keys(categories).map((name) => {
            const Icon = categoryIcons[name];
            return (
              <button
                type="button"
                key={name}
                aria-pressed={group === name}
                onClick={() => filter(name)}
              >
                <Icon />
                {name}
              </button>
            );
          })}
        </nav>
        <section className="poi-results" aria-label="设施列表">
          <div className="poi-count" role="status">
            <b>{results.length} 个地点</b>
            <span>
              {level ? titles[level as Floor] : floor + " 当前楼层优先"}
            </span>
            {group === "取还设备" && " · 演示库存"}
          </div>
          <div className="poi-list" ref={list}>
            {results.map(({ p, name }) => {
              const Icon = icons[p.kind] ?? MapPin;
              const station = categories.取还设备.includes(p.kind);
              return (
                <button type="button" key={p.id} onClick={() => select(p)}>
                  <span className="poi-symbol" data-kind={p.kind}>
                    <Icon />
                  </span>
                  <span className="poi-copy">
                    <b>{name}</b>
                    <small>
                      <strong>{p.f}</strong>
                      {zone(p)}
                    </small>
                  </span>
                  {station && (
                    <Stock
                      count={equipment.counts[p.id]}
                      error={equipment.error}
                    />
                  )}
                  <ChevronRight />
                </button>
              );
            })}
            {!results.length && (
              <div className="poi-empty">
                <SearchX />
                <p>没有找到匹配的地点</p>
                <button
                  type="button"
                  onClick={() => {
                    choose("");
                    write("");
                    filter("全部");
                  }}
                >
                  清除全部筛选
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </dialog>
  );
}

function Station({
  point,
  equipment,
}: {
  point: Location;
  equipment: Equipment;
}) {
  const { counts, held, busy, notice, error } = equipment;
  const count = counts[point.id];
  const returning = held?.kind === point.kind;
  const canPickup = !held && count > 0;
  const heldName = held?.kind === "trolley" ? "行李车" : "轮椅";
  return (
    <>
      <div className="poi-inventory">
        <Stock count={count} error={error} />
        演示库存
        <button
          type="button"
          className="t2-quiet"
          aria-label="刷新库存"
          title="刷新库存"
          disabled={busy}
          onClick={() => equipment.refresh()}
        >
          <RefreshCw />
        </button>
        {held && (
          <span>
            持有{heldName} <b>{held.id}</b>
          </span>
        )}
      </div>
      <p>
        请到站后再确认。
        {point.kind === "trolley"
          ? "行李车请在安检前归还。"
          : "轮椅服务请在现场联系航司。"}
      </p>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        notice && <p role="status">{notice}</p>
      )}
      <button
        type="button"
        className="primary poi-confirm"
        disabled={busy || !(returning || canPickup)}
        onClick={() =>
          returning ? equipment.giveBack(point) : equipment.pickup(point)
        }
      >
        {returning
          ? "确认在此归还"
          : held
            ? "请先归还" + heldName
            : "确认在此领取"}
      </button>
    </>
  );
}

export function FacilityPreview({
  location: p,
  equipment,
  close,
  chooseIsland,
  returnToAdvisor,
}: {
  location: Location;
  equipment: Equipment;
  close: () => void;
  chooseIsland?: (island: string) => void;
  returnToAdvisor?: () => void;
}) {
  const Icon = icons[p.kind] ?? MapPin;
  const bank = isDesk(p) && p.group;
  const station = categories.取还设备.includes(p.kind);
  return (
    <section
      className={station ? "t2-preview-poi poi-equipment" : "t2-preview-poi"}
      aria-label="设施详情"
      data-poi-id={p.id}
    >
      <div className="t2-row">
        <Icon />
        <b>{p.kind === "gate" ? p.ref + " 登机口" : p.name}</b>
        <small>{p.f}</small>
        <button
          type="button"
          className="t2-quiet"
          aria-label="关闭设施详情"
          onClick={close}
        >
          <X />
        </button>
      </div>
      {station ? (
        <Station point={p} equipment={equipment} />
      ) : (
        <p>
          {p.kind === "gate" && zone(p) + " · "}
          {p.note}
        </p>
      )}
      {bank && chooseIsland && (
        <button className="apply-bank" onClick={() => chooseIsland(bank)}>
          改走 {bank} 岛，重新规划 <ChevronRight />
        </button>
      )}
      {returnToAdvisor && (
        <button className="apply-bank" onClick={returnToAdvisor}>
          返回行程助手 <ChevronRight />
        </button>
      )}
    </section>
  );
}
