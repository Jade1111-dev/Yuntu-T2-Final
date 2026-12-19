import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Accessibility,
  Coffee,
  Users,
  Utensils,
  Bath,
  Sparkles,
  Radio,
  Map,
  ShoppingCart,
  Play,
  Pause,
  CircleUserRound,
  ArrowRight,
  ArrowUpDown,
  BusFront,
  ChevronRight,
  Footprints,
  Info,
  Luggage,
  MapPinned,
  Navigation,
  PanelLeftClose,
  PanelLeftOpen,
  PlaneTakeoff,
  Presentation,
  View,
  RotateCcw,
  Route,
  Settings2,
  Search,
  ScanLine,
  CarTaxiFront,
  CircleParking,
  ShieldCheck,
  ShoppingBag,
  TrainFront,
  X,
} from "lucide-react";
import {
  layout,
  departureDoor,
  gateFloor,
  floors,
  titles,
  osm,
  type Floor,
  type Location,
} from "../indoor/plan";
import { Scene, type Overlay } from "../navigation/Scene";
import { lan, request } from "../model";
import { AccountDialog, type Passenger } from "../Passenger";
import { Access, type AccessLeg, type Place } from "./Access";
import { FacilitySearch, FacilityPreview } from "./Facilities";
import { stagesOnFloor } from "./routeOverlay";
import { FloorMap } from "./FloorMap";
import { InstallApp } from "./InstallApp";
import { ProfileEntry, TravelProfile } from "./TravelProfile";
import { Ticket, Shops } from "./Ticket";
import {
  availableIslands,
  assignedIsland,
  type Result,
  type Catalog,
  type Selection,
  type Settings,
  type Timed,
  fetchTrip,
  initial,
  china,
  entrances,
  local,
  mins,
  point,
  time,
  timed,
} from "./trip";
import { Advisor } from "./Advisor";
import { EquipmentPanel } from "./EquipmentPanel";
import { useEquipment, useLoanPosition, type Position } from "./equipment";
import { useJourneyMotion, along } from "./motion";
import { CityMap } from "./CityMap";
import { demoRoutes, landmarks } from "./accessDemo";
import { LiveBar, Overview, liveStage } from "./Journey";
import { liveRoute, useLive } from "./live";
import { gateRisk } from "./proposalClock";
import { useRecalculate } from "./recalculate";
import { Explanation } from "../decision/Explanation";
import { LiveOptions } from "./LiveOptions";
import "./t2.css";
import "./equipment.css";
import "./journey.css";
import { Locator } from "./Locator";
import {
  DetailLayer,
  CurrentGuide,
  previewStep,
  useProjection,
} from "./DetailLayer";
import {
  Simulation,
  type Crowd,
  type ServiceKind,
} from "../simulation/Simulation";
import {
  EntryDialog,
  entryNames,
  type EntryAction,
} from "../simulation/EntryDialog";
import { entryProgress } from "../simulation/entry";
import { serviceState, serviceTarget } from "../simulation/progress";

const tabs = [
  ["ticket", "行程", PlaneTakeoff],
  ["out", "到机场", BusFront],
  ["overview", "全程", Map],
  ["in", "航站楼", Route],
  ["shops", "免税店", ShoppingBag],
] as const;
type Tab = (typeof tabs)[number][0];
const icons: Record<string, typeof Navigation> = {
  cafe: Coffee,
  wc: Bath,
  food: Utensils,
  screen: ScanLine,
  stairs: Footprints,
  door: MapPinned,
  checkin: Luggage,
  bag: Luggage,
  security: ShieldCheck,
  border: ShieldCheck,
  customs: ShieldCheck,
  lift: ArrowUpDown,
  escalator: ArrowUpDown,
  duty: ShoppingBag,
  shop: ShoppingBag,
  gate: PlaneTakeoff,
};
const dataUrl =
  "data:application/json;charset=utf-8," +
  encodeURIComponent(JSON.stringify(osm));

export function T2App() {
  // A LAN demo is served at a per-launch path. Keep it on reset and new trips.
  const entryPath = lan ? window.location.pathname : "/";
  const passengerLabel = lan ? "模拟旅客" : "个人需求";
  const [advisor, ask] = useState(false),
    [delay, postpone] = useState(0);
  const [catalog, loaded] = useState<Catalog>(),
    [retry, again] = useState(0),
    [error, warn] = useState("");
  const visionReady = !catalog && !error ? undefined : !!catalog?.vision_ready;
  const [settings, set] = useState(initial),
    [leg, changeLeg] = useState<AccessLeg | null>(null),
    [shops, choose] = useState<Selection[]>([]);
  const ticketDraft = useRef(settings);
  const [options, setOptions] = useState<AccessLeg[]>([]);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [originPreview, preview] = useState<Place | null>(null);
  const [roadStep, focusStep] = useState(-1);
  const [facilityQuery, setQuery] = useState("");
  const [peek, peekIndoor] = useState(false);
  const [passenger, setPassenger] = useState<Passenger>();
  const [account, openAccount] = useState(false);
  const [profileOpen, openProfile] = useState(false);
  const [profileConfigured, setProfileConfigured] = useState(false);
  const [planned, setPlanned] = useState(false);
  const [journeyId, setJourneyId] = useState(0);
  function newJourney() {
    setJourneyId((id) => id + 1);
  }
  const [tab, select] = useState<Tab>("ticket"),
    [closed, collapse] = useState(false),
    [fold, toggle] = useState(false),
    [edit, showEdit] = useState(false),
    [info, explain] = useState(false);
  const [finding, find] = useState(false);
  const [equipmentOnly, filterEquipment] = useState(false);
  const [gearOpen, openGear] = useState(false);
  const [atStation, confirmAt] = useState<Location>();
  const [onRoute, track] = useState(false);
  const equipment = useEquipment(
    passenger?.guest ? "guest" : (passenger?.user_id ?? undefined),
    (p) => {
      confirmAt(p);
      track(false);
      show(p.f);
    },
  );
  const { held } = equipment;
  const [facility, highlight] = useState<Location>();
  const [fromAdvisor, markAdvisor] = useState(false);
  const [view, show] = useState<Floor>(),
    [focus, aim] = useState<number[]>(),
    [flat, project] = useState(false);
  const [nativeReady, setNativeReady] = useState("");
  const [readyModel, markReady] = useState(false);
  const [modelError, reportModel] = useState(false);
  const [interaction, setInteraction] = useState<EntryAction>();
  const [simOpen, setSimOpen] = useState(false);
  const [crowd, setCrowd] = useState<Crowd>("normal");
  const [result, receive] = useState<Result>();
  const [gearPosition, setGearPosition] = useState<Position>();
  const {
    gate,
    origin,
    step_free,
    online,
    bag,
    cutoff_at,
    start_at,
    transfer,
    buffer_min,
  } = settings;
  const island = assignedIsland(settings);
  const gateLevel = gate && gateFloor(gate);
  const intl = gate.startsWith("A"),
    city = (tab === "out" && !peek) || (tab === "overview" && !!leg);
  const start =
    (leg ? Date.parse(leg.arrival_at) + transfer * 60000 : china(start_at)) +
    delay * 60000;
  const schedule = result?.schedule,
    total = schedule?.elapsed_s || 0;
  const stages = useMemo(() => timed(result?.stages ?? []), [result]);
  const pausedForView = useRef(false);
  const motion = useJourneyMotion(
    stages,
    held?.kind === "trolley",
    pausedForView,
  );
  const cutoff = china(cutoff_at);
  const live = useLive(leg, start, stages, held?.kind === "trolley", cutoff);
  const cutoffPassed = live.active && live.clock >= cutoff;
  useEffect(() => {
    if (cutoffPassed) ask(false);
  }, [cutoffPassed]);
  const liveLag = live.active ? live.eta - start - total * 1000 : 0;
  const margin = live.active
    ? Math.floor((cutoff - live.eta) / 1000)
    : schedule?.margin_s;
  const risk = margin === undefined ? undefined : gateRisk(margin, buffer_min);
  const inTerminal = live.phase === "indoor" || live.phase === "arrived";
  const index = live.active ? live.stageIndex : motion.index;
  const active = stages[index];
  const walking = live.active
    ? live.running && !live.holding && !live.blocked && inTerminal
    : motion.walking;
  const traveler = live.active
    ? inTerminal && active
      ? along(active, live.progress)
      : undefined
    : motion.position;
  const where: Position | undefined = live.active
    ? traveler
    : atStation
      ? { floor: atStation.f, x: atStation.x, z: atStation.z }
      : onRoute
        ? motion.position
        : (held ?? motion.position);
  const floor = view ?? where?.floor ?? active?.floor ?? origin;
  // All gates share one layout. Only the boarding floor needs a different
  // 3D stand when a ticket changes. Keep the other scenes and camera intact.
  const model = useMemo(layout, []);
  const visibleGate = gateLevel === floor ? gate : "";
  // Rerouting to another gate does not move the car to the other car park.
  const parkingX = stages
    .find((s) => s.floor === "B2" && s.kind === "screen")
    ?.path_xz.at(-1)?.[0];
  const referenceId = {
    B2: (parkingX === undefined ? intl : parkingX > 0)
      ? "parking东"
      : "parking西",
    B1: "metro",
    "1F": "bus",
    "2F": "L32F",
    "3F": "taxi" + departureDoor(intl),
    "4F": "L54F",
  }[floor];
  const reference = model.points.find((p) => p.id === referenceId)!;
  const projected = useProjection(stages, journeyId);
  const hasTrip = planned && !!active && !!result;
  const canView = hasTrip && (!live.active || inTerminal);
  const onPath =
    canView &&
    (!view || view === traveler?.floor) &&
    !facility &&
    !atStation &&
    !!traveler &&
    traveler.floor === floor;
  const currentProgress = live.active ? live.progress : motion.progress;
  const anchor = onPath ? traveler : where?.floor === floor ? where : reference;
  const previewPose = useMemo(
    () => previewStep(floor, reference.name, intl),
    [floor, reference, intl],
  );
  const detailedStep = onPath
    ? projected[index]
    : anchor === reference
      ? previewPose
      : undefined;
  const inDetail = !flat && !city && !!detailedStep && !modelError;
  const useNative = !flat && !city && !inDetail;
  const underground =
    !city && (floor === "B1" || floor === "B2") ? floor : undefined;
  const nativeKey = floor + "-" + visibleGate;
  const spent = live.active
    ? live.spent - live.indoor
    : active
      ? active.start + active.walk_s * motion.progress
      : 0;
  function viewFailed() {
    reportModel(true);
    project(true);
  }
  function showDetail() {
    if (canView) backToRoute();
    project(false);
    reportModel(false);
  }
  function toMap(flatView: boolean) {
    if (!flatView && facility) {
      if (canView) backToRoute();
      else {
        highlight(undefined);
        aim(undefined);
      }
    }
    project(flatView);
    reportModel(false);
  }
  // Keep the mounted hall and the passenger's look direction while consulting the map.
  const modelMounted =
    (inDetail || readyModel) && !!detailedStep && !modelError;
  useLayoutEffect(() => {
    if (!modelMounted) markReady(false);
  }, [modelMounted]);
  const nativeMounted =
    useNative ||
    (!city && !detailedStep && !modelError && nativeReady === nativeKey);
  useLayoutEffect(() => {
    if (!nativeMounted) setNativeReady("");
  }, [nativeMounted]);
  const [evidenceOpen, showEvidence] = useState(false);
  useLayoutEffect(() => {
    if (!underground) setInteraction(undefined);
  }, [underground]);
  const freeze =
    !!interaction ||
    simOpen ||
    evidenceOpen ||
    (canView &&
      ((inDetail && !readyModel) || (useNative && nativeReady !== nativeKey)));
  useLayoutEffect(() => {
    pausedForView.current = freeze;
  }, [freeze]);
  useLayoutEffect(() => {
    if (live.active) live.suspend(freeze);
  }, [freeze, live.active, journeyId, live.suspend]);
  useEffect(() => {
    if (!hasTrip) {
      setSimOpen(false);
    }
  }, [hasTrip]);
  const syncFailed = useLoanPosition(
    held?.loan_id,
    onRoute || live.active ? traveler : undefined,
    walking,
  );
  const accessible = result?.step_free ?? step_free;
  const overlay = useMemo(() => {
    const data = stagesOnFloor(floor, stages, index);
    if (underground && flat) {
      const metro = underground === "B1";
      data.pins.push({
        name: metro ? "地铁站务员" : "停车场管理员",
        id: "underground:staff",
        point: point([reference.x + 3, reference.z + 4]),
        priority: 9,
      });
      if (crowd !== "off")
        data.pins.push({
          name: "问问旅客",
          id: "underground:traveler",
          point: point([reference.x - 4, reference.z + 8]),
          priority: 6,
        });
    }
    if (stages.length && catalog && floor === "3F" && (intl || tab === "shops"))
      data.pins.push({
        name: "免税集中区",
        id: "shops",
        point: point(catalog.zone_xz),
        priority: tab === "shops" ? 15 : 2,
      });

    if (facility?.f === floor)
      data.pins.unshift({
        point: point([facility.x, facility.z]),
        id: "poi:" + facility.id,
        name: facility.name,
        priority: 20,
      });
    return data;
  }, [
    floor,
    stages,
    index,
    catalog,
    intl,
    tab,
    facility,
    underground,
    flat,
    reference,
    crowd,
  ]);
  const position = where
    ? { floor: where.floor, x: where.x, z: where.z }
    : { floor, x: reference.x, z: reference.z };
  // A confirmed result is already anchored to the current Live frame.
  // Adopt it once without issuing a second entrance-based /plan request.
  const adopted = useRef<Settings>();
  const changedInLive = useRef(false);
  const initialRun = useRef<{
    settings: Settings;
    shops: Selection[];
    result: Result;
    leg: AccessLeg | null;
    delay: number;
    start: number;
  }>();
  const replan = useRecalculate(
    settings,
    start,
    shops,
    result,
    live,
    traveler,
    held?.kind,
    journeyId,
    (next, visits, route) => {
      adopted.current = next;
      previousTrip.current = { settings: next, shops: visits, start };
      set(next);
      choose(visits);
      receive(route);
      ask(false);
      warn("");
      if (live.active) {
        changedInLive.current = true;
        followLive();
      } else {
        motion.goTo(0, 0, route.stages);
        pickTab("in");
      }
    },
  );
  const now: Overlay = {
    stepName: active?.name,
    ...overlay,
    ...(where?.floor === floor && !city && !cutoffPassed ? replan.drag : {}),
    traveler:
      onPath || where?.floor === floor || (!hasTrip && !facility)
        ? point([anchor.x, anchor.z])
        : undefined,
    equipment: {
      counts: equipment.counts,
      carrying: where?.floor === floor ? held?.kind : undefined,
    },
  };
  const panel = useRef<HTMLDivElement>(null),
    strip = useRef<HTMLDivElement>(null);
  const badges = schedule
    ? schedule.margin_s === 0
      ? "到达时已截止"
      : schedule.margin_s < 0
        ? "晚 " + mins(-schedule.margin_s)
        : "余 " + Math.floor(schedule.margin_s / 60) + " 分钟"
    : "";
  useEffect(() => {
    document.documentElement.lang = "zh-CN";
    let cancelled = false;
    async function init() {
      warn("");
      const person: Passenger =
        (await request("account")) || (await request("auth/guest", {}));
      const profile = await request("account/travel-profile").catch(() => null);
      if (!cancelled) {
        setProfileConfigured(!!profile?.configured);
        setPassenger(person);
      }
      const data: Catalog = await request("v2/t2/catalog");
      if (!cancelled) loaded(data);
    }
    init().catch(() => {
      if (!cancelled) warn("暂时无法连接行程服务，请检查后端。");
    });
    return () => {
      cancelled = true;
    };
  }, [retry]);
  const previousTrip = useRef<{
    settings: Settings;
    shops: Selection[];
    start: number;
  }>();
  useEffect(() => {
    if (!catalog || !planned || !gate) return;
    if (adopted.current === settings) {
      adopted.current = undefined;
      return;
    }
    const controller = new AbortController();
    const prev = previousTrip.current;
    const replan =
      active &&
      prev?.settings === settings &&
      prev.shops === shops &&
      prev.start === start;
    motion.pause();
    if (!replan) {
      receive(undefined);
      motion.goTo(0, 0);
      confirmAt(undefined);
      track(false);
    }
    warn("");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(async () => {
      // A busy WebGL frame can delay this callback. Only count time spent
      // waiting for the actual request, starting when it is dispatched.
      timeout = setTimeout(() => {
        controller.abort();
        warn("规划等待时间过长，请重试。");
      }, 20000);
      try {
        const data = await fetchTrip(settings, start, shops, controller.signal);
        if (data.map_version !== catalog.map_version)
          throw Error("地图已更新，请刷新页面。");
        if (controller.signal.aborted) return;
        previousTrip.current = { settings, shops, start };
        if (replan) {
          // A direct lift can replace two flights. Keep the same journey milestone.
          const same = data.stages.findIndex(
            (s) => s.floor === active.floor && s.name === active.name,
          );
          const target =
            same >= 0
              ? same
              : data.stages.findIndex(
                  (s) =>
                    s.floor === active.floor &&
                    (s.kind === active.kind ||
                      (!!s.next_floor && !!active.next_floor)),
                );
          const transfer = data.stages.findIndex(
            (s) => s.next_floor === active.next_floor && !!s.next_floor,
          );
          motion.goTo(
            Math.max(0, target >= 0 ? target : transfer),
            motion.progress,
            data.stages,
          );
        }
        receive(data);
      } catch (e) {
        if (!controller.signal.aborted)
          warn(
            e instanceof Error && !(e instanceof TypeError)
              ? e.message
              : "连接中断，请重试。",
          );
      } finally {
        clearTimeout(timeout);
      }
    }, 80);
    return () => {
      clearTimeout(timer);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [catalog, settings, shops, start, planned, held?.kind]);
  function followLive() {
    focusStep(-1);
    show(undefined);
    aim(undefined);
    highlight(undefined);
    confirmAt(undefined);
    peekIndoor(false);
    select(leg && !inTerminal ? "overview" : "in");
  }
  useEffect(() => {
    if (live.active) {
      followLive();
      if (panel.current) panel.current.scrollTop = 0;
    }
  }, [live.active, live.phase]);
  useEffect(() => {
    if (
      (live.active ? live.blocked : motion.blocked) &&
      held?.kind === "trolley"
    ) {
      if (traveler) aim(point([traveler.x, traveler.z]));
      showEquipment();
    }
  }, [motion.blocked, live.blocked, live.active, held?.kind]);
  useEffect(() => {
    if (edit || account) motion.pause();
  }, [edit, account]);
  useEffect(() => {
    confirmAt(undefined);
    track(false);
    openGear(false);
    highlight(undefined);
  }, [passenger?.guest, passenger?.user_id]);
  useEffect(() => {
    const target = strip.current?.querySelector<HTMLElement>(
      '[aria-pressed="true"]',
    );
    if (target && strip.current)
      strip.current.scrollLeft =
        target.offsetLeft -
        strip.current.clientWidth / 2 +
        target.offsetWidth / 2;
  }, [index, stages, tab]);
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("yuntu-login");
    channel.onmessage = () => window.location.reload();
    const update = () => channel.postMessage("changed");
    window.addEventListener("passenger-changed", update);
    return () => {
      window.removeEventListener("passenger-changed", update);
      channel.close();
    };
  }, []);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        ask(false);
        explain(false);
        openGear(false);
        motion.dismiss();
        if (!document.querySelector("dialog[open]")) highlight(undefined);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  function pickTab(next: Tab) {
    focusStep(-1);
    peekIndoor(false);
    motion.pause();
    closeGear();
    highlight(undefined);
    ask(false);
    explain(false);
    collapse(false);
    select(next);
    aim(undefined);
    show(next === "shops" ? "3F" : undefined);
    if (next === "shops") project(true);
    if (panel.current) panel.current.scrollTop = 0;
  }
  function closeGear() {
    openGear(false);
    motion.dismiss();
  }
  function showEquipment() {
    motion.pause();
    highlight(undefined);
    explain(false);
    ask(false);
    setGearPosition(position);
    openGear(true);
    if (window.matchMedia("(max-width:780px)").matches) collapse(true);
    equipment.refresh();
  }
  function openDirectory(only: boolean, query = "") {
    setQuery(query);
    closeGear();
    motion.pause();
    filterEquipment(only);
    find(true);
    explain(false);
    ask(false);
  }
  function backToRoute() {
    closeGear();
    highlight(undefined);
    explain(false);
    ask(false);
    select("in");
    show(undefined);
    aim(undefined);
    confirmAt(undefined);
    track(true);
  }
  function jump(stage: Timed, atStart = false) {
    if (replan.busy || cutoffPassed) return;
    backToRoute();
    if (live.active) {
      live.seek(
        (leg ? (start - Date.parse(leg.departure_at)) / 1000 : 0) +
          stage.start +
          (atStart ? 0 : stage.walk_s),
      );
      return;
    }
    if (motion.goTo(stages.indexOf(stage), atStart ? 0 : 1))
      aim(point(atStart ? stage.path_xz[0] : stage.path_xz.at(-1)!));
  }
  function inspect(p: Location, fromAssistant = false) {
    if (city) {
      if (planned) select("in");
      else peekIndoor(true);
    }
    motion.pause();
    closeGear();
    equipment.clearNotice();
    find(false);
    explain(false);
    ask(false);
    project(true);
    highlight(p);
    markAdvisor(fromAssistant);
    if (window.matchMedia("(max-width:780px)").matches) collapse(true);
    show(p.f);
    aim(point([p.x, p.z]));
  }
  function locateStation(id: string, fromAssistant = false) {
    const p = model.points.find((p) => p.id === id);
    if (p) inspect(p, fromAssistant);
  }
  function openEntry(action: EntryAction) {
    if (!underground) return;
    motion.pause();
    ask(false);
    explain(false);
    setInteraction(action);
  }
  function pick(id: string) {
    if (underground && id.startsWith("underground:")) {
      const action = id.slice("underground:".length);
      if (
        action === "staff" ||
        action === "traveler" ||
        action === "screen" ||
        action === "transfer"
      )
        openEntry(action);
      return;
    }
    if (id.startsWith("poi:")) {
      const p = model.points.find((item) => item.id === id.slice(4));
      if (underground && p?.f === underground) {
        if (p.id === reference.id) return openEntry("staff");
        if (p.kind === "screen" && p.x === reference.x)
          return openEntry("screen");
        const dest = entry?.transfer?.path_xz.at(-1);
        if (dest && p.x === dest[0] && p.z === dest[1])
          return openEntry("transfer");
      }
      if (p) inspect(p);
      return;
    }
    if (id === "shops") {
      pickTab("shops");
      return;
    }
    const startPin = id.startsWith("start-");
    const stage = stages[Number(id.replace("start-", ""))];
    if (stage) {
      if (!startPin && entry?.screen === stage) return openEntry("screen");
      if (!startPin && entry?.transfer === stage) return openEntry("transfer");
      jump(stage, startPin);
    }
  }
  function freshItinerary(previous: Settings) {
    // An urgent detour and its repeat count belong to the completed run.
    return {
      ...previous,
      stops: previous.stops
        ?.filter((s) => !s.urgent)
        .map((s) => ({ ...s, occurrence: 1 })),
    };
  }
  function update(next: Settings, visits?: Selection[]) {
    if (
      !planned ||
      live.active ||
      next.flight_number !== settings.flight_number ||
      next.cutoff_at.slice(0, 10) !== cutoff_at.slice(0, 10) ||
      next.gate !== gate ||
      next.origin !== origin
    ) {
      newJourney();
      if (planned) next = freshItinerary(next);
    }
    live.end();
    const resetAccess = next.gate[0] !== gate[0] && leg;
    if (resetAccess) {
      setOptions([]);
      changeLeg(null);
      setPlanned(false);
      receive(undefined);
    }
    if (next.gate.startsWith("B")) choose([]);
    else if (visits) choose(visits);
    if (leg && !resetAccess)
      next = {
        ...next,
        start_at: local(Date.parse(leg.arrival_at) + next.transfer * 60000),
      };
    set(next);
    postpone(0);
    showEdit(false);
    pickTab(
      resetAccess || !planned
        ? "out"
        : leg && tab === "overview"
          ? "overview"
          : "in",
    );
  }

  function example(draft: Settings, visits: Selection[]) {
    const international = visits.length > 0;
    choose(visits);
    const tomorrow = local(Date.now() + 86400_000).slice(0, 10);
    const campus = landmarks.find((item) => item.place.name === "中山大学")!;
    // The international sample includes border checks and a separate dining floor.
    const departure = tomorrow + (international ? "T10:45" : "T11:45");
    const options = demoRoutes(campus, departure, international).sort(
      (a, b) => a.duration_s - b.duration_s,
    );
    route(options[0], options, [], {
      ...draft,
      gate: international ? "A145" : "B268",
      flight_number: international ? "GM8307" : "GM8306",
      cutoff_at: tomorrow + "T14:45",
      cutoff_estimate_min: 15,
    });
  }
  function route(
    next: AccessLeg,
    routes: AccessLeg[],
    failed: string[] = [],
    flight: Settings = settings,
  ) {
    if (
      !planned ||
      live.active ||
      leg?.origin.id !== next.origin.id ||
      leg?.departure_at !== next.departure_at
    )
      newJourney();
    live.end();
    motion.pause();
    setOptions(routes);
    setUnavailable(failed);
    changeLeg(next);
    postpone(0);
    receive(undefined);
    setPlanned(true);
    pickTab("overview");
    set({
      ...flight,
      origin: next.entry,
      start_at: local(Date.parse(next.arrival_at) + flight.transfer * 60000),
    });
  }
  function beginLive() {
    if (!result) return;
    initialRun.current = { settings, shops, result, leg, delay, start };
    changedInLive.current = false;
    motion.pause();
    closeGear();
    ask(false);
    explain(false);
    collapse(false);
    live.begin();
    followLive();
  }
  // The one-click walkthrough uses the regular solver, Live clock and rerouting.
  const quickStart = useRef<Settings>();
  function walkthrough() {
    if (planned || !(floor in entrances) || !catalog) return;
    const date = local(Date.now() + 86400_000).slice(0, 10);
    const flight: Settings = {
      ...initial(),
      origin: floor as Settings["origin"],
      gate: "B268",
      flight_number: "GM8306",
      island: "G",
      start_at: date + "T13:35",
      cutoff_at: date + "T14:45",
    };
    quickStart.current = flight;
    newJourney();
    choose([]);
    receive(undefined);
    changeLeg(null);
    postpone(0);
    set(flight);
    setPlanned(true);
    pickTab("in");
  }
  useEffect(() => {
    if (
      quickStart.current === settings &&
      result &&
      previousTrip.current?.settings === settings
    ) {
      quickStart.current = undefined;
      beginLive();
    }
  }, [settings, result]);
  function replayLive() {
    const run = initialRun.current;
    if (!run) return;
    newJourney();
    changedInLive.current = false;
    // A reroute retains the walked prefix. Replaying that result would
    // start with the new gate and repeat the detour from the last run.
    if (settings !== run.settings || shops !== run.shops || start !== run.start)
      adopted.current = run.settings;
    previousTrip.current = run;
    set(run.settings);
    choose(run.shops);
    changeLeg(run.leg);
    postpone(run.delay);
    receive(run.result);
    warn("");
    closeGear();
    ask(false);
    explain(false);
    collapse(false);
    live.begin(
      liveRoute(
        run.leg,
        run.start,
        timed(run.result.stages),
        held?.kind === "trolley",
        china(run.settings.cutoff_at),
      ),
    );
    followLive();
  }
  function endLive() {
    newJourney();
    live.end();
    // Preserve confirmed preferences for a new trip, not the previous
    // passenger trace, queue progress or time already spent in a cafe.
    if (changedInLive.current || settings.stops?.some((s) => s.urgent))
      set(freshItinerary(settings));
    pickTab(leg ? "overview" : "in");
    motion.goTo(0, 0);
    track(true);
  }
  function toggleAdvisor() {
    if (cutoffPassed) return;
    highlight(undefined);
    closeGear();
    motion.pause();
    ask(!advisor);
    explain(false);
  }
  function enterTerminal() {
    if (planned) pickTab("in");
    else peekIndoor(true);
    show(planned ? undefined : origin);
  }
  const entry =
    underground && onPath
      ? entryProgress(stages, spent, underground)
      : undefined;
  const entryDisabled =
    cutoffPassed || replan.expired
      ? "已过登机截止，请重新演示。"
      : replan.busy
        ? "正在重算路线，请稍候。"
        : live.blocked
          ? "请先处理当前行程中的提示。"
          : undefined;
  function advanceEntry() {
    const next = entry?.next;
    if (!next || entryDisabled) return;
    if (!live.active) {
      beginLive();
      live.suspend(true);
    }
    live.seek(live.indoor + next.target);
    backToRoute();
    if (next.target === entry.transfer?.end) setInteraction(undefined);
    else
      setInteraction(
        entry.screen && next.target < entry.screen.end ? "screen" : "transfer",
      );
  }
  function simulate(kind: ServiceKind, part: number) {
    if (
      replan.busy ||
      live.blocked ||
      cutoffPassed ||
      replan.expired ||
      (kind === "sec" && held?.kind === "trolley")
    )
      return;
    const target = serviceTarget(stages, kind, part, spent);
    if (target === undefined) return;
    if (!live.active) {
      beginLive();
      live.suspend(true);
    }
    live.seek(live.indoor + target);
    backToRoute();
  }
  useEffect(() => {
    function switchView(e: KeyboardEvent) {
      if (
        e.key.toLowerCase() !== "m" ||
        e.repeat ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.isComposing ||
        city ||
        simOpen ||
        evidenceOpen ||
        gearOpen ||
        advisor ||
        finding ||
        account ||
        edit ||
        info ||
        profileOpen ||
        (e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,select,[contenteditable]")) ||
        document.querySelector('dialog[open],[aria-modal="true"]:not([hidden])')
      )
        return;
      e.preventDefault();
      toMap(!flat);
    }
    window.addEventListener("keydown", switchView);
    return () => window.removeEventListener("keydown", switchView);
  });
  const map3d = (
    <Scene
      immersive
      view={{ floor, t2: model, gate: visibleGate }}
      overlay={{
        ...overlay,
        highlighted: onPath ? overlay.highlighted : [],
        progress: onPath ? currentProgress : undefined,
        traveler: point([anchor.x, anchor.z]),
        stepName: onPath ? active.name : undefined,
        underground: underground
          ? {
              crowd,
              clock: live.active ? live.clock / 1000 : 0,
              paused:
                freeze ||
                flat ||
                advisor ||
                finding ||
                gearOpen ||
                (live.active && !live.running),
            }
          : undefined,
      }}
      onPick={pick}
      onReady={(ready) => setNativeReady(ready ? nativeKey : "")}
      onUnavailable={viewFailed}
    />
  );
  return (
    <div
      className="t2-shell"
      data-closed={closed}
      data-planned={planned}
      data-city={city}
      data-live={live.active}
    >
      <header className="t2-top">
        <a
          href={entryPath}
          className="t2-brand"
          aria-label="Yuntu 云途，开始新行程"
        >
          <span>
            <PlaneTakeoff />
          </span>{" "}
          Yuntu 云途
        </a>
        <div className="t2-airport">
          <strong>广州白云</strong>
          <b>T2</b>
          <span>出发</span>
        </div>
        {live.active ? (
          <button
            className="final-launch"
            type="button"
            aria-label={flat || !onPath ? "进入第一人称" : "返回 2D 地图"}
            title={
              !inTerminal
                ? "进入 T2 后可切换第一人称"
                : "切换旅客视角与路线图 (M)"
            }
            disabled={!inTerminal}
            onClick={() => (flat || !onPath ? showDetail() : toMap(true))}
          >
            {flat || !onPath ? <View /> : <Map />}
            <span>{flat || !onPath ? "第一人称" : "2D 地图"}</span>
          </button>
        ) : (
          <a
            className="final-launch"
            href="/assets/show.html"
            aria-label="终评演示"
            title="打开第一人称与 2D 地图联动的终评演示"
          >
            <Presentation />
            <span>终评演示</span>
          </a>
        )}
        <button
          className="t2-source"
          aria-label="地图说明"
          onClick={() => {
            highlight(undefined);
            closeGear();
            motion.pause();
            explain(!info);
            ask(false);
          }}
          aria-expanded={info}
        >
          <Info /> <span>地图说明</span>
        </button>
        <button
          className="t2-ask top-directory"
          aria-label="查找机场设施"
          title="查找机场设施"
          onClick={() => openDirectory(false)}
        >
          <Search />
          <span>机场设施</span>
        </button>
        <button
          className="t2-ask equipment-toggle"
          aria-label="取还设备"
          title="取还设备"
          data-held={!!held}
          aria-expanded={gearOpen}
          disabled={!passenger}
          onClick={() => (gearOpen ? closeGear() : showEquipment())}
        >
          <ShoppingCart />
          <span>{held ? held.id + " · 使用中" : "取还设备"}</span>
        </button>
        <button
          className="t2-ask agent-toggle"
          disabled={cutoffPassed}
          aria-label="行程助手"
          title="随时问 AI 行程助手"
          aria-expanded={advisor}
          onClick={toggleAdvisor}
        >
          <Sparkles />
          <b>AI</b>
          <span>行程助手</span>
        </button>
        <button
          className="t2-account"
          disabled={!passenger}
          onClick={() => openAccount(true)}
          aria-label={passengerLabel}
          title={lan ? passengerLabel : "个人需求与账号"}
        >
          <CircleUserRound />
          <span>{passengerLabel}</span>
        </button>
      </header>
      <div className="t2-body">
        <aside className="t2-panel" hidden={closed}>
          <nav className="t2-tabs" aria-label="行程分段">
            {tabs.map(([key, label, Icon]) => (
              <button
                disabled={
                  key === "out"
                    ? !gate || tab === "ticket"
                    : key === "overview"
                      ? !leg
                      : key !== "ticket" && !planned
                }
                key={key}
                onClick={() =>
                  key === "ticket" && planned ? showEdit(true) : pickTab(key)
                }
                aria-pressed={key === tab}
              >
                <Icon />
                {label}
                {key === "shops" && !!shops.length && <b>{shops.length}</b>}
              </button>
            ))}
          </nav>
          <div className="t2-scroll" ref={panel}>
            {error && (
              <div className="t2-warn" role="alert">
                {error}{" "}
                <button
                  onClick={() => {
                    loaded(undefined);
                    again((n) => n + 1);
                  }}
                >
                  重试
                </button>
              </div>
            )}
            {tab === "ticket" && (
              <Ticket
                setup
                example={example}
                shops={shops}
                catalog={catalog}
                profileEntry={
                  <ProfileEntry
                    configured={profileConfigured}
                    disabled={!passenger}
                    open={() => openProfile(true)}
                  />
                }
                recordDraft={(s) => {
                  ticketDraft.current = s;
                }}
                visionReady={visionReady}
                settings={settings}
                submit={update}
                leg={null}
                close={() => {}}
                locked={false}
              />
            )}
            {!lan && <InstallApp visible={tab === "ticket"} />}
            <div hidden={tab !== "out"}>
              {tab === "out" && !catalog && !error && (
                <p role="status">正在连接行程服务…</p>
              )}
              {gate && (
                <div className="t2-pass t2-access-pass">
                  <div className="t2-row">
                    <div>
                      <strong>
                        {settings.flight_number &&
                          settings.flight_number + " · "}
                        {gate} · {gateLevel} · {intl ? "国际" : "国内"}出发
                      </strong>
                      <small>
                        {cutoff_at.replace("T", " ")} 截止登机
                        {settings.cutoff_estimate_min && "（估算）"}
                      </small>
                      {island && (
                        <small>
                          3F {online && !intl ? "托运" : "值机"} · {island} 岛
                          {!settings.island && "（演示分配）"}
                        </small>
                      )}
                    </div>
                    <button
                      onClick={() =>
                        planned ? showEdit(true) : pickTab("ticket")
                      }
                    >
                      <Settings2 /> 修改
                    </button>
                  </div>
                </div>
              )}
              {catalog && gate && (
                <Access
                  ready={catalog.amap_ready}
                  settings={settings}
                  onArrival={(next) => {
                    newJourney();
                    live.end();
                    changeLeg(null);
                    setOptions([]);
                    set(next);
                    postpone(0);
                    setPlanned(true);
                    pickTab("in");
                  }}
                  international={intl}
                  leg={leg}
                  onOrigin={preview}
                  onChange={route}
                />
              )}
            </div>
            {tab === "overview" && leg && (
              <Overview
                leg={leg}
                settings={settings}
                start={start}
                result={result}
                options={options}
                unavailable={unavailable}
                edit={() => showEdit(true)}
                skipExtras={() =>
                  update(
                    {
                      ...settings,
                      stops: settings.stops?.filter(
                        (stop) =>
                          stop.urgent || !["cafe", "food"].includes(stop.kind),
                      ),
                    },
                    [],
                  )
                }
                select={(option) => route(option, options, unavailable)}
                indoor={enterTerminal}
                step={roadStep}
                focus={focusStep}
                changeOrigin={() => pickTab("out")}
                begin={beginLive}
                live={live.active ? live : undefined}
                follow={followLive}
              />
            )}
            {tab === "shops" && catalog && (
              <Shops
                catalog={catalog}
                international={intl}
                selected={shops}
                change={choose}
                result={result}
                edit={() => showEdit(true)}
                locate={() => {
                  show("3F");
                  aim(point(catalog.zone_xz));
                }}
              />
            )}
            {tab === "in" && (
              <>
                <section className="t2-pass">
                  <div className="t2-row">
                    <button
                      className="t2-gate"
                      onClick={() => toggle(!fold)}
                      aria-expanded={!fold}
                    >
                      <b>{gate}</b>
                      <span className="gate-level">{gateLevel}</span>
                      {intl ? "国际" : "国内"}出发
                      <ChevronRight />
                    </button>
                    <button
                      onClick={() => showEdit(true)}
                      className="t2-edit"
                      aria-label="行程设置"
                    >
                      <Settings2 /> 调整
                    </button>
                  </div>
                  {!fold && (
                    <>
                      <div className="t2-ticketline">
                        <div>
                          <span>{leg ? "接驳后" : "进入 T2"}</span>
                          <strong>{time(start)}</strong>
                        </div>
                        <div>
                          <span>预计到登机口</span>
                          <strong>
                            {schedule
                              ? time(
                                  live.active
                                    ? live.eta
                                    : Date.parse(schedule.arrival_at),
                                  start,
                                )
                              : "–"}
                          </strong>
                        </div>
                        <div>
                          <span>
                            {cutoff_at.slice(0, 10) ===
                            local(start).slice(0, 10)
                              ? ""
                              : cutoff_at.slice(5, 10) + " "}
                            {settings.cutoff_estimate_min
                              ? "截止（估算）"
                              : "登机截止"}
                          </span>
                          <strong>{cutoff_at.slice(11)}</strong>
                        </div>
                      </div>
                      <div className="t2-ticketnote">
                        {settings.flight_number &&
                          settings.flight_number + " · "}
                        {island && "3F " + island + " 岛 · "}
                        {online ? "已线上值机" : "需值机"} ·{" "}
                        {bag ? "有托运" : "无托运"} · 提前 {buffer_min} 分钟
                      </div>
                    </>
                  )}
                </section>
                {delay > 0 && (
                  <button className="t2-linkout" onClick={() => postpone(0)}>
                    到达延后 {delay} 分钟 · 恢复原时间 <RotateCcw />
                  </button>
                )}
                {leg && (
                  <button
                    className="t2-linkout"
                    onClick={() => pickTab("overview")}
                  >
                    <MapPinned /> 全程总览 · {time(Date.parse(leg.arrival_at))}{" "}
                    到达 · 换乘 {transfer} 分钟 <ChevronRight />
                  </button>
                )}
                {result && schedule ? (
                  <>
                    <div className="t2-summary t2-row">
                      <h2>室内行程</h2>
                      <span>
                        <Footprints />
                        {Math.round(result.distance_m)} 米 · {mins(total)}
                      </span>
                    </div>
                    {risk && risk !== "ok" && (
                      <p className="t2-warn" role="status">
                        {risk === "late"
                          ? "预计无法在截止前到达，请立即联系航司。"
                          : settings.stops?.some((stop) => stop.urgent)
                            ? "剩余时间不足预留目标，请联系航司说明情况。"
                            : "剩余时间不足预留目标，请优先前往登机口。"}
                      </p>
                    )}
                    {(schedule.excluded.length > 0 ||
                      schedule.search_limited) && (
                      <button
                        className="t2-linkout"
                        onClick={() => pickTab("shops")}
                      >
                        {schedule.excluded.length} 家未排入
                        {schedule.search_limited ? " · 规划达到搜索上限" : ""} ·
                        查看详情 <ArrowRight />
                      </button>
                    )}
                    <ol className="t2-stages">
                      <li>
                        <button
                          disabled={cutoffPassed || replan.busy}
                          onClick={() => pick("start-0")}
                        >
                          <i>
                            {leg?.travel === "walking" ? (
                              <Footprints />
                            ) : origin === "B1" ? (
                              <TrainFront />
                            ) : origin === "B2" ? (
                              <CircleParking />
                            ) : origin === "3F" ? (
                              <CarTaxiFront />
                            ) : (
                              <BusFront />
                            )}
                          </i>
                          <span>
                            {leg?.travel === "walking"
                              ? "3F 步行 · 出发层入口"
                              : entrances[origin]}
                          </span>
                          <small>{time(start)}</small>
                        </button>
                      </li>
                      {stages.map((s, i) => {
                        if (s.kind === "walk" || s.kind === "relocate")
                          return null;
                        const Icon = icons[s.kind] || Footprints;
                        return (
                          <li key={i}>
                            <button
                              aria-current={i === index ? "step" : undefined}
                              disabled={cutoffPassed || replan.busy}
                              onClick={() => jump(s)}
                            >
                              <i>
                                <Icon />
                              </i>
                              <span>
                                {s.name}
                                <small>
                                  {s.floor}
                                  {s.walk_s > 0
                                    ? " · 步行 " +
                                      Math.round(s.distance_m) +
                                      " 米"
                                    : ""}
                                  {s.service_s > 0
                                    ? " · " +
                                      (s.stop_id
                                        ? "停留 "
                                        : s.kind === "shop"
                                          ? s.service_s >
                                            (schedule.visits.find(
                                              (v) => v.name === s.name,
                                            )?.duration_s ?? 0)
                                            ? "含等候 "
                                            : "停留 "
                                          : "用时 ") +
                                      mins(s.service_s)
                                    : ""}
                                </small>
                              </span>
                              <small>
                                {time(
                                  start +
                                    (s.start + s.walk_s) * 1000 +
                                    (i >= index ? liveLag : 0),
                                  start,
                                )}
                              </small>
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </>
                ) : (
                  !error && <p role="status">正在计算室内行程…</p>
                )}
              </>
            )}
          </div>
        </aside>
        <section
          className="t2-map"
          aria-label="行程地图"
          data-detail={inDetail}
          data-view={city ? "city" : flat ? "2d" : "3d"}
          data-camera={
            city ? "city" : flat ? "map" : inDetail ? "walk" : "native"
          }
          data-following={onPath}
          data-floor={floor}
          data-precise={hasTrip}
          data-stage={index}
          data-progress={live.active ? live.progress : motion.progress}
          data-clock={live.active ? live.clock : undefined}
          data-spent={live.active ? live.spent : undefined}
          data-position={
            traveler
              ? [traveler.floor, traveler.x, traveler.z].join(",")
              : undefined
          }
        >
          {modelMounted && detailedStep && (
            <DetailLayer
              visible={inDetail}
              step={detailedStep}
              stage={onPath ? active : undefined}
              progress={onPath ? currentProgress : 0}
              spent={spent}
              clock={live.active ? live.clock : start + spent * 1000}
              crowd={crowd}
              ready={() => markReady(true)}
              fail={viewFailed}
            />
          )}
          {city ? (
            <CityMap
              leg={tab === "out" ? null : leg}
              origin={originPreview}
              gate={gate}
              step={roadStep}
              onEnter={enterTerminal}
              progress={
                live.active && tab === "overview"
                  ? live.outdoorProgress
                  : undefined
              }
            />
          ) : (
            <>
              {nativeMounted && (
                <div className="detailed-layer" aria-hidden={!useNative}>
                  {map3d}
                </div>
              )}
              {flat && (
                <FloorMap
                  model={model}
                  floor={floor}
                  overlay={now}
                  onPick={pick}
                  focusPoint={focus}
                  walking={walking && !facility}
                />
              )}
              <div className="t2-floors" role="group" aria-label="选择楼层">
                {floors.map((f) => (
                  <button
                    key={f}
                    title={titles[f]}
                    aria-pressed={f === floor}
                    data-route={stages.some((s) => s.floor === f)}
                    onClick={() => {
                      highlight(undefined);
                      closeGear();
                      motion.pause();
                      show(canView && f === traveler?.floor ? undefined : f);
                      aim(undefined);
                    }}
                  >
                    {f}
                  </button>
                ))}
              </div>
              {tab === "out" && (
                <button
                  className="open-directory"
                  onClick={() => peekIndoor(false)}
                >
                  <Map />
                  返回广州
                </button>
              )}
              {facility && facility.f === floor ? (
                <FacilityPreview
                  equipment={equipment}
                  location={facility}
                  returnToAdvisor={fromAdvisor ? toggleAdvisor : undefined}
                  close={() => {
                    highlight(undefined);
                    aim(undefined);
                  }}
                  chooseIsland={
                    planned &&
                    facility.group &&
                    availableIslands(settings).includes(facility.group)
                      ? (island) => update({ ...settings, island })
                      : undefined
                  }
                />
              ) : (
                <div className="map-floor-name">
                  <strong>{floor}</strong>
                  {titles[floor]}
                </div>
              )}
              <div className="t2-views" role="group" aria-label="地图视角">
                <button
                  type="button"
                  aria-label="3D"
                  title="3D 第一人称 · 拖动环视 (M)"
                  onClick={() => toMap(false)}
                  aria-pressed={!flat}
                >
                  <View size={16} />
                  3D<span>第一人称</span>
                </button>
                <button
                  type="button"
                  aria-label="2D"
                  title="2D 路线图 (M)"
                  onClick={() => toMap(true)}
                  aria-pressed={flat}
                >
                  <Map size={16} />
                  2D<span>地图</span>
                </button>
              </div>
              {!flat && (
                <>
                  {onPath ? (
                    <CurrentGuide
                      stage={active}
                      progress={currentProgress}
                      spent={spent}
                    />
                  ) : (
                    <div className="pov-preview">
                      <div>
                        <small>
                          {floor} · 第一人称预览{" "}
                          <span className="look-hint">· 拖动环视</span>
                        </small>
                        <strong>
                          {atStation?.f === floor
                            ? atStation.name
                            : anchor === reference
                              ? floor === "3F"
                                ? departureDoor(intl) + " 号门 · 出发大厅"
                                : reference.name
                              : "旅客当前位置"}
                        </strong>
                      </div>
                      {canView ? (
                        <button onClick={backToRoute}>
                          回到旅客
                          <Navigation size={15} />
                        </button>
                      ) : !planned &&
                        tab === "ticket" &&
                        !gate &&
                        floor in entrances &&
                        !held ? (
                        <button
                          disabled={!catalog}
                          onClick={walkthrough}
                          title="模拟行程 · 从当前楼层进入 Live 导航"
                        >
                          试走至 B268 <ArrowRight size={16} />
                        </button>
                      ) : (
                        <span>按 M 查看地图</span>
                      )}
                    </div>
                  )}
                  {held && where?.floor === floor && (
                    <span
                      className="scene-carrying pov-gear"
                      data-kind={held.kind}
                    >
                      {held.kind === "trolley" ? (
                        <ShoppingCart size={16} />
                      ) : (
                        <Accessibility size={16} />
                      )}
                      {held.kind === "trolley" ? "行李车" : "轮椅"} · 使用中
                    </span>
                  )}
                  <Locator
                    floor={floor}
                    at={anchor}
                    progress={currentProgress}
                    stages={onPath ? stages : []}
                    index={index}
                    onMap={() => toMap(true)}
                  />
                </>
              )}
              {modelError && (
                <div role="status" className="detail-notice">
                  3D 暂不可用，已切至 2D 并保留进度。点 3D 可重试。
                </div>
              )}
              <div className="t2-credit">
                <a
                  target="_blank"
                  rel="noreferrer"
                  href="https://www.openstreetmap.org/copyright"
                >
                  © OpenStreetMap contributors
                </a>
              </div>
            </>
          )}
          <button
            className="t2-collapse"
            onClick={() => collapse(!closed)}
            aria-label={closed ? "展开行程" : "收起行程"}
          >
            {closed ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
          {underground && !hasTrip && (
            <div
              className="live-simulation"
              hidden={finding || gearOpen || info || advisor || !!facility}
            >
              <button
                className="sim-open"
                type="button"
                aria-haspopup="dialog"
                onClick={() => openEntry("staff")}
              >
                <Users />
                场景模拟
              </button>
            </div>
          )}
          {underground && interaction && (
            <EntryDialog
              floor={underground}
              station={reference.name}
              action={interaction}
              choose={setInteraction}
              progress={entry}
              spent={spent}
              crowd={crowd}
              setCrowd={setCrowd}
              flat={flat}
              switchView={() => {
                setInteraction(undefined);
                toMap(!flat);
              }}
              ask={
                cutoffPassed
                  ? undefined
                  : () => {
                      setInteraction(undefined);
                      toggleAdvisor();
                    }
              }
              start={
                !planned && tab === "ticket" && !gate && !held && catalog
                  ? () => {
                      setInteraction(undefined);
                      walkthrough();
                    }
                  : undefined
              }
              returnToTrip={
                hasTrip && !onPath
                  ? () => {
                      setInteraction(undefined);
                      if (live.active) followLive();
                      else backToRoute();
                    }
                  : undefined
              }
              advance={advanceEntry}
              disabled={entryDisabled}
              close={() => setInteraction(undefined)}
            />
          )}
          {hasTrip && (
            <div
              className="live-simulation"
              hidden={finding || gearOpen || info || advisor || !!facility}
            >
              <Explanation
                now={(live.active ? live.clock : start) / 1000}
                eta={(live.active ? live.eta : start + total * 1000) / 1000}
                buffer={settings.buffer_min * 60}
                cutoff={cutoff / 1000}
                gate={gate}
                stages={stages}
                spent={live.active ? spent : 0}
                traffic={settings.traffic ?? "default"}
                change={replan.changeTraffic}
                disabled={
                  replan.busy ||
                  cutoffPassed ||
                  replan.expired ||
                  live.blocked ||
                  (live.active && live.phase === "indoor" && !replan.progress)
                }
                evidence={schedule?.evidence}
                visits={schedule?.visits}
                shops={catalog?.shops}
                entered={live.active && live.spent >= live.indoor}
                preparation={(settings.pack_min ?? 0) * 60}
                onOpen={(open) => {
                  if (open) motion.pause();
                  showEvidence(open);
                }}
              />
              <Simulation
                crowd={crowd}
                entry={
                  underground
                    ? {
                        title: entryNames[underground],
                        metro: underground === "B1",
                        note: entry?.next?.label ?? "入楼初检与换层",
                        open: () => openEntry("staff"),
                      }
                    : undefined
                }
                crowdAvailable={
                  !!underground ||
                  (!modelError && !!projected[index] && canView)
                }
                onCrowd={(v) => {
                  setCrowd(v);
                  if (canView && !underground) showDetail();
                }}
                flight={settings.flight_number ?? ""}
                bag={settings.bag}
                gate={gate}
                checkin={serviceState(stages, "check", spent)}
                security={serviceState(stages, "sec", spent)}
                onSeek={simulate}
                disabled={
                  cutoffPassed || replan.busy || replan.expired || live.blocked
                }
                trolley={held?.kind === "trolley"}
                disabledReason={
                  cutoffPassed
                    ? "已过登机截止。请重新演示。"
                    : held?.kind === "trolley"
                      ? "请先归还行李车，再前往安检。"
                      : undefined
                }
                onOpenChange={(v) => {
                  if (v) motion.pause();
                  setSimOpen(v);
                }}
              />
            </div>
          )}
          {finding && (
            <FacilitySearch
              initialQuery={facilityQuery}
              equipment={equipment}
              equipmentOnly={equipmentOnly}
              points={model.points}
              floor={floor}
              select={inspect}
              close={() => find(false)}
            />
          )}
          {gearOpen && (
            <EquipmentPanel
              equipment={equipment}
              position={gearPosition ?? position}
              reference={
                atStation?.name ??
                (where ? "旅客当前位置" : "以" + reference.name + "为起点")
              }
              blocked={live.active ? live.blocked : motion.blocked}
              syncFailed={syncFailed}
              close={closeGear}
              browse={() => openDirectory(true)}
              locate={locateStation}
            />
          )}
          {!replan.dragging && (replan.busy || replan.notice) && !advisor && (
            <div className="live-message" role="status">
              {replan.busy ? "正在重算剩余路线…" : replan.notice}
            </div>
          )}
          <div hidden={!advisor}>
            <Advisor
              key={
                passenger?.guest ? "guest" : (passenger?.user_id ?? "anonymous")
              }
              open={advisor}
              entryFloor={underground}
              busy={replan.busy}
              journeyKey={journeyId}
              askRequest={replan.askRequest}
              progress={replan.progress}
              routeKey={replan.key}
              holdForRefresh={
                live.active ? () => live.setHolding(true) : undefined
              }
              onConfirm={replan.confirm}
              findFacility={(query) => openDirectory(false, query)}
              live={
                live.active
                  ? {
                      clock: live.clock,
                      eta: live.eta,
                      stage: liveStage(live, leg, active),
                    }
                  : undefined
              }
              position={position}
              carrying={!!held}
              locate={locateStation}
              enabled={!!catalog?.assistant_ready}
              settings={settings}
              leg={leg}
              shops={shops}
              result={result}
              start={start}
              delay={delay}
              close={() => ask(false)}
              openShops={() => pickTab("shops")}
              apply={(n) => {
                if (live.active) newJourney();
                live.end();
                postpone(n);
                pickTab("in");
              }}
            />
          </div>
          {info && (
            <section className="t2-info">
              <div className="t2-row">
                <h2>数据与适用范围</h2>
                <button
                  className="t2-quiet"
                  onClick={() => explain(false)}
                  aria-label="关闭说明"
                >
                  <X />
                </button>
              </div>
              <p>
                本图为出发流程示意，B2
                停车区、入口初检和无障碍设施位置均未实测。3F 的 13
                个值机岛采用演示编号，实际分配请看现场航班屏。
              </p>
              <p>
                登机口楼层参考 T2 Walk，另有部分演示点位。1F
                登机口需乘摆渡车，3F 登机口在安检后同层可达。
                请按完整编号查找，实际安排以航显和现场导视为准。
              </p>
              <p>
                高德仅用于室外，换乘时间由你预留。室内采用 PAJP
                规划，位置、排队和通行时间均为估算。免税店共用 3F
                查验后区域，无逐店定位与实时库存。
              </p>
              <p>© OpenStreetMap contributors · ODbL 1.0</p>
              <a href={dataUrl} download="osm.json">
                下载原始点位
              </a>{" "}
              ·{" "}
              <a href="/api/v2/t2/graph" download>
                下载路径数据
              </a>
            </section>
          )}
        </section>
      </div>
      {live.active && live.phase === "indoor" && !cutoffPassed && (
        <LiveOptions
          key={journeyId}
          live={live}
          settings={settings}
          stages={stages}
          replan={replan}
          overlayOpen={
            !!interaction ||
            simOpen ||
            evidenceOpen ||
            advisor ||
            gearOpen ||
            info ||
            finding ||
            edit ||
            account
          }
        />
      )}
      {live.active && (
        <LiveBar
          key={"bar-" + journeyId}
          live={live}
          leg={leg}
          start={start}
          settings={settings}
          stages={stages}
          follow={followLive}
          close={endLive}
          replay={replayLive}
          busy={replan.busy}
          finish={replan.finish}
          restart={
            replan.expired
              ? () => {
                  newJourney();
                  live.end();
                  ask(false);
                  receive(undefined);
                  set({ ...settings });
                  pickTab(leg ? "overview" : "in");
                }
              : undefined
          }
          ask={() => {
            if (!advisor) toggleAdvisor();
          }}
        />
      )}
      {!live.active &&
        planned &&
        schedule &&
        active &&
        (tab === "in" || tab === "shops") && (
          <footer className="t2-timeline">
            <div className="t2-commands">
              <div className="t2-guide">
                <b>
                  {time(start + (active.start + active.walk_s) * 1000, start)}{" "}
                  <ChevronRight /> {active.floor} · {active.name}
                </b>
                <span>{active.desc}</span>
              </div>
              <button
                className="t2-play"
                aria-label={
                  walking
                    ? "暂停前进"
                    : motion.finished
                      ? "从头前进"
                      : "沿路线前进"
                }
                title="加速预览室内路线，不改变行程时间"
                onClick={() => {
                  if (walking) motion.pause();
                  else {
                    backToRoute();
                    motion.resume();
                  }
                }}
              >
                {walking ? <Pause /> : <Play />}
                <span>
                  {walking
                    ? "暂停前进"
                    : motion.finished
                      ? "从头前进"
                      : "沿路线前进"}
                </span>
              </button>
              <button
                className="start-live"
                onClick={beginLive}
                aria-label="开始 Live"
              >
                <Radio /> Live
              </button>
              <strong className="t2-margin" data-status={schedule.status}>
                {badges}
              </strong>
            </div>
            <div className="t2-strip" ref={strip} aria-label="行程时间线">
              {leg && (
                <>
                  <button onClick={() => pickTab("overview")}>
                    <small>{time(Date.parse(leg.departure_at))}</small>出发
                  </button>
                  <button onClick={() => pickTab("overview")}>
                    <small>
                      {time(
                        Date.parse(leg.arrival_at),
                        Date.parse(leg.departure_at),
                      )}
                    </small>
                    抵达机场
                  </button>
                </>
              )}
              <button onClick={() => pick("start-0")}>
                <small>{time(start)}</small>
                {origin === "B2"
                  ? "停车后出发"
                  : origin === "B1"
                    ? "地铁出站"
                    : origin === "3F"
                      ? leg?.travel === "walking"
                        ? "出发层入口"
                        : "出发层下车"
                      : "接驳下车"}
              </button>
              {stages.map((s, i) => (
                <button
                  key={i}
                  aria-pressed={index === i}
                  onClick={() => jump(s)}
                >
                  <small>
                    {time(start + (s.start + s.walk_s) * 1000, start)} ·{" "}
                    {s.floor}
                  </small>
                  {s.kind === "screen"
                    ? "入楼初检"
                    : s.name.replace(/ · .*/, "")}
                </button>
              ))}
            </div>
          </footer>
        )}
      {account && passenger && (
        <AccountDialog
          passenger={passenger}
          profileEntry={
            live.active ? (
              <p>结束 Live 后可修改出行偏好。</p>
            ) : (
              <ProfileEntry
                configured={profileConfigured}
                open={() => openProfile(true)}
              />
            )
          }
          settings={tab === "ticket" ? ticketDraft.current : settings}
          locked={accessible && !step_free}
          apply={(next) => {
            if (planned) update(next);
            else set(next);
          }}
          close={() => openAccount(false)}
          startNew={() => window.location.assign(entryPath)}
          setPassenger={(next) => {
            if (!next) {
              window.location.replace(entryPath);
              return;
            }
            setPassenger(next);
            if (passenger.guest) {
              openAccount(false);
              loaded(undefined);
              receive(undefined);
              again((n) => n + 1);
            }
          }}
        />
      )}
      {profileOpen && passenger && (
        <TravelProfile
          guest={passenger.guest}
          configured={profileConfigured}
          close={() => openProfile(false)}
          applied={(configured) => {
            setProfileConfigured(configured);
            openProfile(false);
            if (planned) set((previous) => ({ ...previous }));
          }}
        />
      )}
      {edit && (
        <Ticket
          shops={shops}
          catalog={catalog}
          visionReady={visionReady}
          settings={settings}
          submit={update}
          close={() => showEdit(false)}
          leg={leg}
          locked={accessible && !step_free}
        />
      )}
    </div>
  );
}
