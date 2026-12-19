import { Check, Coffee, ShoppingBag, Utensils } from "lucide-react";
import type { Catalog, Selection, Stop } from "./trip";
import "./interests.css";

const activities = [
  { kind: "cafe", label: "喝咖啡", minutes: 10, Icon: Coffee },
  { kind: "food", label: "用餐", minutes: 20, Icon: Utensils },
] as const;

function Duration({
  label,
  minutes,
  shop = false,
  change,
}: {
  label: string;
  minutes: number;
  shop?: boolean;
  change: (minutes: number) => void;
}) {
  // A stop previously planned in the assistant can have a custom duration.
  const values = [5, 10, 15, 20, 25, 30, 45, 60];
  if (!shop) values.push(90, 120);
  if (!values.includes(minutes)) values.push(minutes);
  return (
    <select
      aria-label={label}
      value={minutes}
      onChange={(e) => change(Number(e.target.value))}
    >
      {values
        .sort((a, b) => a - b)
        .map((n) => (
          <option key={n} value={n}>
            {n ? n + " 分钟" : "仅途经"}
          </option>
        ))}
    </select>
  );
}

export function TripInterests({
  stops,
  shops,
  gate,
  catalog,
  onChange,
}: {
  stops: Stop[];
  shops: Selection[];
  gate: string;
  catalog?: Catalog;
  onChange: (stops: Stop[], shops: Selection[]) => void;
}) {
  const domestic = gate.startsWith("B");
  const stores = catalog?.shops ?? [];
  const shopping = !domestic && shops.length > 0;
  const choices = activities.map((activity) => ({
    ...activity,
    stop: stops.find((s) => !s.urgent && s.kind === activity.kind),
  }));
  const kept = stops.filter((s) => !choices.some(({ stop }) => s === stop));
  const selected = kept.length < stops.length || shopping;
  const full = stops.filter((s) => !s.urgent).length >= 6;

  function updateShop(index: number, fields: Partial<Selection>) {
    onChange(
      stops,
      shops.map((shop, i) => (i === index ? { ...shop, ...fields } : shop)),
    );
  }

  return (
    <section className="trip-interests" aria-label="想在机场做什么？">
      <div className="interest-heading">
        <strong>想在机场做什么？</strong>
        <small>选填 · 可多选</small>
        {selected && (
          <button
            type="button"
            onClick={() => onChange(kept, domestic ? shops : [])}
          >
            {kept.length ? "清空所选" : "改为直达"}
          </button>
        )}
      </div>
      <div className="interest-choices">
        {choices.map(({ kind, label, minutes, Icon, stop }) => (
          <button
            key={kind}
            type="button"
            aria-label={label}
            aria-pressed={!!stop}
            disabled={
              !stop && (full || stops.some((s) => s.urgent && s.kind === kind))
            }
            onClick={() =>
              onChange(
                stop
                  ? stops.filter((s) => s !== stop)
                  : [...stops, { kind, minutes }],
                shops,
              )
            }
          >
            <Icon aria-hidden />
            {label}
            {stop && <Check className="interest-tick" aria-hidden />}
          </button>
        ))}
        <button
          type="button"
          aria-label="逛免税店"
          aria-pressed={shopping}
          disabled={domestic || (!shopping && !stores.length)}
          onClick={() =>
            onChange(stops, shopping ? [] : [{ id: stores[0].id, minutes: 15 }])
          }
        >
          <ShoppingBag aria-hidden />
          逛免税店
          {shopping && <Check className="interest-tick" aria-hidden />}
        </button>
      </div>
      {(!gate || domestic) && (
        <small role="status">
          {domestic
            ? "国内出发无法进入国际免税区。" +
              (shops.length ? "提交时将移除已选免税店。" : "")
            : shopping
              ? "国际试跑示例将于 10:45 出发，前往 A145。"
              : "免税店仅限国际出发。"}
        </small>
      )}
      {full && <small>已选满 6 个可选停留点。</small>}
      {selected && (
        <div className="interest-details">
          {choices.map(({ kind, label, stop }) =>
            stop ? (
              <div key={kind}>
                <span>
                  {label}
                  {stop.after_security && " · 安检后"}
                </span>
                <Duration
                  label={label + "停留时间"}
                  minutes={stop.minutes}
                  change={(minutes) =>
                    onChange(
                      stops.map((s) => (s === stop ? { ...s, minutes } : s)),
                      shops,
                    )
                  }
                />
              </div>
            ) : null,
          )}
          {shopping &&
            shops.map((shop, index) => {
              const suffix = shops.length > 1 ? " " + (index + 1) : "";
              return (
                <div key={shop.id}>
                  <select
                    aria-label={"选择免税店" + suffix}
                    value={shop.id}
                    onChange={(e) => updateShop(index, { id: e.target.value })}
                  >
                    {!stores.some((store) => store.id === shop.id) && (
                      <option value={shop.id}>已选免税店</option>
                    )}
                    {stores.map(({ id, name }) => (
                      <option
                        key={id}
                        value={id}
                        disabled={shops.some((s) => s !== shop && s.id === id)}
                      >
                        {name}
                      </option>
                    ))}
                  </select>
                  <Duration
                    shop
                    label={"免税店停留时间" + suffix}
                    minutes={shop.minutes}
                    change={(minutes) => updateShop(index, { minutes })}
                  />
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}
