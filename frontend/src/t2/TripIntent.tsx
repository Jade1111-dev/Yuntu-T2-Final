import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Send, Sparkles, X } from "lucide-react";
import { ApiError, request } from "../model";
import type { Catalog, Selection, Stop } from "./trip";
import "./trip-intent.css";

type Visits = { stops: Stop[]; shops: Selection[] };
type Reply = Visits & {
  message: string;
  source: "ai" | "local";
  needs_clarification: boolean;
};

const names: Record<string, string> = {
  cafe: "咖啡",
  food: "用餐",
  shop: "购物",
  lounge: "休息",
  wc: "洗手间",
  water: "饮水",
  family: "母婴室",
  charge: "充电",
  pharmacy: "药房",
  info: "问询",
  access: "旅客协助",
  bag: "行李服务",
  kiosk: "自助值机",
};

// The sentence stays on the ticket screen. Only structured visits are carried
// into the route, including when the traveler goes straight to the sample trip.
export function useTripIntent(
  catalog: Catalog | undefined,
  gate: string,
  visits: Visits,
  scanning: boolean,
  change: (next: Visits) => void,
) {
  const [text, write] = useState("");
  const [local, localOnly] = useState(false);
  const [busy, wait] = useState(false);
  const [notice, say] = useState("");
  const [error, warn] = useState("");
  const field = useRef<HTMLElement>(null);
  const active = useRef(false);
  const ai = !!catalog?.assistant_ready && !local;
  const { stops, shops } = visits;
  const selected = !!(stops.length || shops.length);
  const message = text.trim();
  const domestic = gate.startsWith("B");

  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  useEffect(() => {
    // A recognized boarding pass can change the gate after the first request.
    say("");
    if (domestic && shops.length) {
      change({ stops, shops: [] });
      say("国内出发无法进入免税区，已移除免税店。");
    }
  }, [gate]);
  useEffect(() => {
    if (error) field.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  async function resolve(): Promise<Visits | undefined> {
    if (active.current || scanning) return;
    if (!message) return visits;
    if (!catalog) {
      warn("请等待行程服务连接，或清空需求后继续。");
      return;
    }
    active.current = true;
    wait(true);
    warn("");
    say("");
    try {
      const reply: Reply = await request("v2/t2/intent", {
        message,
        gate,
        ai,
        stops,
        shops,
      });
      if (!active.current) return;
      if (reply.needs_clarification) {
        warn(reply.message);
        return;
      }
      const next = { stops: reply.stops, shops: reply.shops };
      change(next);
      write("");
      say(reply.message);
      return next;
    } catch (e) {
      if (active.current)
        warn(
          e instanceof ApiError && e.status === 429
            ? "请求较多，稍后再试或关闭 AI 使用本地助手。"
            : "暂时连不上行程助手。可重试或清空需求后继续。",
        );
    } finally {
      if (active.current) wait(false);
      active.current = false;
    }
  }

  function edit(next: Visits) {
    change(next);
    say("");
    warn("");
  }

  const items = [
    ...stops.map((stop) => ({
      label:
        (stop.after_security ? "安检后 · " : "") + (names[stop.kind] ?? "停留"),
      minutes: stop.minutes,
      remove: () => edit({ stops: stops.filter((s) => s !== stop), shops }),
    })),
    ...shops.map((shop) => ({
      label: catalog?.shops.find((s) => s.id === shop.id)?.name ?? "免税店",
      minutes: shop.minutes,
      remove: () => edit({ shops: shops.filter((s) => s !== shop), stops }),
    })),
  ];

  const section = (
    <section
      className="trip-intent"
      ref={field}
      aria-label="行程需求"
      aria-busy={busy}
    >
      <div className="intent-heading">
        <Sparkles size={17} aria-hidden />
        <strong>告诉行程助手</strong>
        <small>选填</small>
        {(text || selected || notice || error) && (
          <button
            type="button"
            onClick={() => {
              write("");
              edit({ stops: [], shops: [] });
            }}
          >
            清空需求
          </button>
        )}
      </div>
      <div className="intent-compose">
        <textarea
          rows={2}
          maxLength={600}
          aria-label="告诉行程助手你的需求"
          aria-describedby="intent-sharing"
          placeholder={
            selected
              ? "继续补充，或告诉我想怎么改…"
              : "比如，安检后想吃顿饭，再买杯咖啡。"
          }
          value={text}
          disabled={scanning}
          enterKeyHint="send"
          onChange={(e) => {
            write(e.target.value);
            warn("");
            say("");
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault();
              void resolve();
            }
          }}
        />
        <button
          type="button"
          aria-label="发送需求"
          disabled={!message || scanning || !catalog}
          onClick={() => void resolve()}
        >
          {busy ? (
            <LoaderCircle className="ticket-spinner" size={19} />
          ) : (
            <Send size={18} />
          )}
        </button>
      </div>
      <div className="intent-mode">
        {catalog?.assistant_ready && (
          <label>
            <input
              type="checkbox"
              checked={ai}
              onChange={(e) => localOnly(!e.target.checked)}
            />
            AI
          </label>
        )}
        <small id="intent-sharing">
          {ai
            ? "发送或继续时会将本句交给模型，请勿填写隐私。"
            : "由本地助手处理，可随时补充或修改。"}
        </small>
      </div>
      <div role="status">{busy ? "正在整理你的安排…" : notice}</div>
      {error && <div role="alert">{error}</div>}
      {selected && (
        <div className="intent-list">
          {items.map(({ label, minutes, remove }, i) => (
            <button
              key={i}
              type="button"
              aria-label={"移除" + label}
              onClick={remove}
            >
              {label} · {minutes ? minutes + " 分钟" : "途经"}
              <X size={14} aria-hidden />
            </button>
          ))}
        </div>
      )}
    </section>
  );
  return { section, busy, resolve };
}
