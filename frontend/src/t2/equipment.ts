import { useCallback, useEffect, useRef, useState } from "react";
import type { Floor, Location } from "../indoor/plan";
import { request } from "../model";

export type Device = "trolley" | "wheelchair";
export const equipmentName = { trolley: "行李车", wheelchair: "轮椅" };
export type Position = { floor: Floor; x: number; z: number };
type Loan = Position & {
  id: string;
  loan_id: string;
  kind: Device;
  station_id: string;
};
type Stock = {
  stations: { id: string; available: number }[];
  held: Loan | null;
};
export type Equipment = {
  counts: Record<string, number>;
  held: Loan | null;
  busy: boolean;
  error: string;
  notice: string;
  refresh(): void;
  pickup(p: Location): void;
  giveBack(p: Location): void;
};
const base = "v2/t2/equipment";

export function useEquipment(
  owner: string | undefined,
  onAction: (point: Location) => void,
) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [held, hold] = useState<Loan | null>(null);
  const [busy, working] = useState(false);
  const [error, fail] = useState("");
  const [notice, notify] = useState("");
  const pending = useRef(false);
  const generation = useRef(0);

  function apply(data: Stock) {
    const next = Object.fromEntries(
      data.stations.map((s) => [s.id, s.available]),
    );
    setCounts((old) =>
      Object.keys(old).length === data.stations.length &&
      data.stations.every((s) => s.available === old[s.id])
        ? old
        : next,
    );
    hold((old) =>
      old?.loan_id === data.held?.loan_id &&
      old?.floor === data.held?.floor &&
      old?.x === data.held?.x &&
      old?.z === data.held?.z
        ? old
        : data.held,
    );
  }
  const refresh = useCallback(async () => {
    if (!owner || pending.current) return;
    const token = ++generation.current;
    try {
      const snapshot: Stock = await request(base);
      if (token !== generation.current) return;
      apply(snapshot);
      fail("");
    } catch {
      if (token === generation.current) {
        setCounts({});
        fail("无法同步库存，请刷新重试。");
      }
    }
  }, [owner]);
  useEffect(() => {
    hold(null);
    setCounts({});
    notify("");
    fail("");
    working(false);
    pending.current = false;
    if (!owner) return;
    refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000);
    window.addEventListener("focus", refresh);
    return () => {
      ++generation.current;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, owner]);

  async function change(p: Location, action: "pickup" | "return") {
    if (pending.current || !owner) return;
    pending.current = true;
    const token = ++generation.current;
    working(true);
    notify("");
    fail("");
    try {
      const snapshot: Stock = await request(base + "/" + action, {
        station_id: p.id,
        ...(action === "return" ? { loan_id: held?.loan_id } : {}),
      });
      if (token !== generation.current) return;
      apply(snapshot);
      notify(
        action === "pickup"
          ? "已领取，随行时将优先走直梯。"
          : "已归还，本站库存已更新。",
      );
      onAction(p);
    } catch (e) {
      if (token !== generation.current) return;
      fail(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : "取还失败，请刷新库存确认。",
      );
      notify("请核对最新库存后重试。");
    } finally {
      if (token === generation.current) {
        pending.current = false;
        working(false);
      }
    }
  }
  return {
    counts,
    held,
    busy,
    error,
    notice,
    refresh,
    clearNotice: () => notify(""),
    pickup: (p: Location) => change(p, "pickup"),
    giveBack: (p: Location) => change(p, "return"),
  };
}

// Only publish movement during route traversal, never on map pan or floor browsing.
// One in-flight write per loan. Keep just the latest point, including the final stop.
export function useLoanPosition(
  loan: string | undefined,
  position: Position | undefined,
  moving: boolean,
) {
  const [failed, setFailed] = useState(false);
  const publish = useRef<(p: Position, running: boolean) => void>();
  useEffect(() => {
    setFailed(false);
    if (!loan) return;
    let latest: Position | undefined,
      sending = false,
      disposed = false,
      timer = 0,
      due = 0,
      last = 0;
    async function send() {
      if (!latest || disposed || sending) return;
      if (due > Date.now()) {
        clearTimeout(timer);
        timer = window.setTimeout(send, due - Date.now());
        return;
      }
      sending = true;
      last = Date.now();
      const point = latest;
      latest = undefined;
      try {
        await request(base + "/move", { loan_id: loan, ...point });
        if (!disposed) setFailed(false);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        sending = false;
        if (latest) send();
      }
    }
    publish.current = (p, running) => {
      latest = p;
      due = running ? last + 500 : 0;
      send();
    };
    return () => {
      disposed = true;
      publish.current = undefined;
      clearTimeout(timer);
    };
  }, [loan]);
  const { floor, x, z } = position ?? {};
  useEffect(() => {
    if (floor && x !== undefined && z !== undefined)
      publish.current?.({ floor, x, z }, moving);
  }, [loan, floor, x, z, moving]);
  return failed;
}
