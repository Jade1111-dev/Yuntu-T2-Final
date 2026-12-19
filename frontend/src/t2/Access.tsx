import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ChevronRight,
  CircleDot,
  Clock3,
  MapPin,
  PlaneTakeoff,
  Search,
  X,
} from "lucide-react";
import { china, entrances, local, type Settings } from "./trip";
import { demoRoutes, landmarks } from "./accessDemo";
import { campus } from "../model";
import "./access.css";

export type Point = { lng: number; lat: number };
export type Place = {
  id: string;
  name: string;
  address: string;
  location: Point;
};
type Mode = "driving" | "transit" | "walking";
export type RoadStep = {
  mode: Mode;
  instruction: string;
  distance_m: number | null;
  duration_s: number | null;
  polyline: Point[];
};
export type AccessLeg = {
  provider: "amap" | "demo";
  travel: Mode | "taxi";
  entry: Settings["origin"];
  crs: "GCJ-02";
  mode: Mode;
  origin: Place;
  destination: Place;
  departure_at: string;
  arrival_at: string;
  distance_m: number;
  duration_s: number;
  steps: RoadStep[];
  polyline: Point[];
};

type Source = AccessLeg["provider"] | "manual";
type Comparison = {
  options: Omit<AccessLeg, "origin">[];
  unavailable: string[];
};
const errors: Record<number, string> = {
  401: "登录已失效，请刷新页面后重试。",
  422: "未找到路线，请更换地点或出发时间后重试。",
  429: "查询过于频繁，请稍后再试。",
  502: "高德未返回可用结果，请检查服务权限、配额或更换路线。",
  503: "高德地图尚未启用，请检查后端配置。",
  504: "高德响应超时，请重试。",
};
async function post<T>(
  path: string,
  data: object,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/v2/access/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, share_with_amap: true }),
    signal,
  });
  if (response.status === 401)
    window.dispatchEvent(new Event("session-expired"));
  if (!response.ok) throw new Error(errors[response.status] || errors[502]);
  return response.json();
}

export function Access({
  ready,
  settings,
  onArrival,
  international,
  leg,
  onChange,
  onOrigin,
}: {
  ready: boolean;
  settings: Settings;
  onArrival: (values: Settings) => void;
  international: boolean;
  leg: AccessLeg | null;
  onChange: (
    leg: AccessLeg,
    options: AccessLeg[],
    unavailable?: string[],
  ) => void;
  onOrigin?: (origin: Place | null) => void;
}) {
  const cutoff = china(settings.cutoff_at);
  const suggested = Number.isFinite(cutoff) ? local(cutoff - 180 * 60000) : "";
  const [departure, setDeparture] = useState(
    leg ? local(Date.parse(leg.departure_at)) : suggested,
  );
  const [source, setSource] = useState<Source>(
    ready && leg?.provider !== "demo" ? "amap" : "demo",
  );
  const [entry, setEntry] = useState(settings.origin);
  const [arrival, setArrival] = useState(settings.start_at);
  const [consent, setConsent] = useState(false);
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState<Place | null>(
    leg?.provider === "amap" ? leg.origin : null,
  );
  const [landmark, setLandmark] = useState(
    landmarks.find((d) => d.place.id === leg?.origin.id) ?? landmarks[0],
  );
  const [results, setResults] = useState<Place[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const current = useRef<AbortController>();
  const origin =
    source === "manual" ? null : source === "demo" ? landmark.place : place;
  const withinDay = (ms: number) =>
    Number.isFinite(ms) && Math.abs(ms - cutoff) <= 86400_000;
  const canApply = withinDay(china(arrival));
  const validDeparture = withinDay(china(departure));

  function cancel() {
    current.current?.abort();
    setBusy("");
    setError("");
    setResults([]);
  }
  useEffect(() => {
    onOrigin?.(origin);
  }, [origin, onOrigin]);
  useEffect(() => {
    setEntry(settings.origin);
    setArrival(settings.start_at);
  }, [settings.start_at, settings.origin]);
  const lastCutoff = useRef(cutoff);
  useEffect(() => {
    if (lastCutoff.current !== cutoff) setDeparture(suggested);
    lastCutoff.current = cutoff;
    if (!ready && source === "amap") setSource("demo");
    cancel();
    return () => current.current?.abort();
  }, [international, ready, cutoff]);

  function choose(next: Source) {
    if (source === next) return;
    cancel();
    setConsent(false);
    setQuery("");
    setPlace(null);
    setSource(next);
  }
  async function run(
    label: string,
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (!ready || source !== "amap" || !consent) return;
    cancel();
    const controller = new AbortController();
    current.current = controller;
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      setError(errors[504]);
      setBusy("");
    }, 40000);
    setBusy(label);
    try {
      await task(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error && Object.values(errors).includes(e.message)
            ? e.message
            : "查询失败，请检查网络后重试。",
        );
    } finally {
      window.clearTimeout(timer);
      if (!controller.signal.aborted) setBusy("");
    }
  }
  function search() {
    if (!query.trim() || busy) return;
    run("正在搜索广州地点…", async (signal) => {
      const { places } = await post<{ places: Place[] }>(
        "places",
        { query: query.trim(), scope: "origin" },
        signal,
      );
      if (signal.aborted) return;
      if (!places.length) setError("未找到该地点，请尝试附近的广州地标。");
      setResults(places);
    });
  }

  function applyRoutes(routes: AccessLeg[], unavailable: string[]) {
    const options = routes
      .filter(
        (route) =>
          route.provider === source &&
          route.crs === "GCJ-02" &&
          route.destination &&
          route.steps?.length &&
          route.polyline?.length >= 2 &&
          Number.isFinite(route.duration_s) &&
          route.duration_s > 0 &&
          Number.isFinite(route.distance_m) &&
          route.distance_m > 0 &&
          (route.travel !== "walking" || route.distance_m <= 2000) &&
          Number.isFinite(Date.parse(route.departure_at)) &&
          Number.isFinite(Date.parse(route.arrival_at)),
      )
      .sort((a, b) => a.duration_s - b.duration_s);
    if (!options.length) {
      setError(errors[502]);
      return;
    }
    const usable = options.filter((option) =>
      withinDay(Date.parse(option.arrival_at) + settings.transfer * 60000),
    );
    if (!usable.length) {
      setError("预计进楼时间与登机截止相差超过 24 小时，请核对日期。");
      return;
    }
    onChange(usable[0], usable, unavailable);
  }
  function plan() {
    if (!origin || !validDeparture || busy) return;
    if (source === "demo") {
      applyRoutes(demoRoutes(landmark, departure, international), []);
      return;
    }
    run("正在比较出行方式…", async (signal) => {
      const { options, unavailable } = await post<Comparison>(
        "compare",
        {
          origin: origin.location,
          crs: "GCJ-02",
          departure_at: departure + "+08:00",
          international,
        },
        signal,
      );
      if (!signal.aborted)
        applyRoutes(
          options.map((item) => ({ ...item, origin })),
          unavailable,
        );
    });
  }
  return (
    <section className="t2-access" aria-label="到机场路线">
      <div className="access-choice" role="group" aria-label="路线来源">
        {ready && (
          <button
            type="button"
            aria-pressed={source === "amap"}
            onClick={() => choose("amap")}
          >
            高德规划
          </button>
        )}
        <button
          type="button"
          aria-pressed={source === "demo"}
          onClick={() => choose("demo")}
        >
          本地演示
        </button>
        <button
          type="button"
          aria-pressed={source === "manual"}
          onClick={() => choose("manual")}
        >
          自行填写到达时间
        </button>
      </div>
      {source === "manual" ? (
        <>
          <label>
            室内起点
            <select
              value={entry}
              onChange={(event) =>
                setEntry(event.target.value as Settings["origin"])
              }
            >
              {Object.entries(entrances).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            到达室内起点
            <input
              type="datetime-local"
              required
              value={arrival}
              onChange={(event) => setArrival(event.target.value)}
            />
          </label>
          <p>
            {entry === "3F"
              ? "从" +
                (international ? "48" : "42") +
                " 号门外开始，包含下车、进门和初检。"
              : entry === "B2"
                ? "从" +
                  (international ? "东" : "西") +
                  "侧停车区步行至交通中心。停车层和车位为示意。"
                : entry === "B1"
                  ? "从机场北地铁出站口开始，经过连廊初检后上楼。"
                  : "从巴士下客点开始，经过入口初检后上楼。"}
          </p>
          {!canApply && (
            <p role="alert">请核对到达日期，与登机截止的间隔需在 24 小时内。</p>
          )}
          <button
            className="access-go"
            type="button"
            disabled={!canApply}
            onClick={() =>
              onArrival({ ...settings, origin: entry, start_at: arrival })
            }
          >
            规划至登机口 <ArrowRight />
          </button>
        </>
      ) : (
        <>
          <div className="access-pair">
            <div className="access-stop">
              <CircleDot />
              {source === "demo" ? (
                <label>
                  出发地点
                  <select
                    aria-label="出发地点"
                    value={landmark.place.id}
                    onChange={(event) => {
                      cancel();
                      setLandmark(
                        landmarks.find(
                          (d) => d.place.id === event.target.value,
                        )!,
                      );
                    }}
                  >
                    {landmarks.map(({ place }) => (
                      <option key={place.id} value={place.id}>
                        {place.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : origin ? (
                <div>
                  <small>出发地点</small>
                  <strong>{origin.name}</strong>
                </div>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    search();
                  }}
                >
                  <label>
                    出发地点
                    <input
                      aria-label="出发地点"
                      autoComplete="off"
                      value={query}
                      maxLength={80}
                      placeholder="学校、地址或广州地标"
                      onChange={(event) => {
                        cancel();
                        setQuery(event.target.value);
                      }}
                    />
                  </label>
                  <button
                    type="submit"
                    aria-label="搜索起点"
                    title="搜索起点"
                    disabled={!consent || !query.trim() || !!busy}
                  >
                    <Search />
                  </button>
                </form>
              )}
              {source === "amap" && origin && (
                <button
                  type="button"
                  aria-label="更换起点"
                  onClick={() => {
                    cancel();
                    setPlace(null);
                  }}
                >
                  <X />
                </button>
              )}
            </div>
            <div className="access-stop">
              <PlaneTakeoff />
              <div>
                <small>目的地</small>
                <strong>
                  广州白云机场 T2 · {international ? "国际" : "国内"}出发
                </strong>
              </div>
            </div>
          </div>
          {source === "amap" && (
            <label className="access-consent">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => {
                  setConsent(event.target.checked);
                  if (!event.target.checked) {
                    cancel();
                    setPlace(null);
                  }
                }}
              />
              同意将搜索词和起终点坐标发送至高德地图，并提供出发时间查询公交
            </label>
          )}
          {!!results.length && (
            <div className="access-places">
              {results.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => {
                    cancel();
                    setPlace(item);
                  }}
                >
                  <MapPin />
                  <span>
                    {item.name}
                    {item.address && <small>{item.address}</small>}
                  </span>
                  <ChevronRight />
                </button>
              ))}
            </div>
          )}
          <label className="access-time">
            <span>
              <Clock3 />
              计划出发时间
              <small>
                北京时间{departure === suggested && " · 截止前 3 小时"}
              </small>
            </span>
            <input
              type="datetime-local"
              aria-label="计划出发时间"
              required
              value={departure}
              onChange={(event) => {
                cancel();
                setDeparture(event.target.value);
              }}
            />
          </label>
          {!validDeparture ? (
            <p role="alert">请填写出发时间，与登机截止的间隔需在 24 小时内。</p>
          ) : (
            <p>自动选择用时最短的路线，步行限 2 公里内。</p>
          )}
          <button
            type="button"
            className="access-go"
            disabled={
              !origin ||
              !validDeparture ||
              !!busy ||
              (source === "amap" && !consent)
            }
            onClick={plan}
          >
            规划到机场路线 <ArrowRight />
          </button>
          {busy && <p role="status">{busy}</p>}
          {error && <p role="alert">{error}</p>}
          {source === "demo" ? (
            <p className="access-note">
              本地演示使用预设路线，不查询实时路况或班次。
            </p>
          ) : (
            <p className="access-note">
              高德按所选时间查询公交。驾车耗时以查询时的路况估算。
            </p>
          )}
          {!ready && !campus && (
            <details className="access-offline">
              <summary>高德路线查询未启用 · 如何开启</summary>
              <p>
                在服务端 .env 配置
                AMAP_WEB_SERVICE_KEY，关闭离线模式后重启服务并刷新页面。
              </p>
            </details>
          )}
        </>
      )}
    </section>
  );
}
