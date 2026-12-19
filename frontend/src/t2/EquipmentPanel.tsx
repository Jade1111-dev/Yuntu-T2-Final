import { useEffect, useState } from "react";
import {
  Accessibility,
  ArrowRight,
  MapPin,
  Search,
  ShoppingCart,
  X,
} from "lucide-react";
import { request } from "../model";
import {
  equipmentName,
  type Device,
  type Equipment,
  type Position,
} from "./equipment";

type Recommendation = { answer: string; station_id?: string };
type Props = {
  equipment: Equipment;
  position: Position;
  reference: string;
  close(): void;
  locate(id: string): void;
  browse(): void;
  blocked: boolean;
  syncFailed: boolean;
};

export function EquipmentPanel({
  equipment,
  position,
  reference,
  close,
  locate,
  browse,
  blocked,
  syncFailed,
}: Props) {
  const { counts, held, error } = equipment;
  const [matches, setMatches] = useState<
    Partial<Record<Device, Recommendation>>
  >({});
  const { floor, x, z } = position;
  const kind = held?.kind;
  const devices: Device[] = kind ? [kind] : ["trolley", "wheelchair"];
  useEffect(() => {
    let stale = false;
    setMatches({});
    const types: Device[] = kind ? [kind] : ["trolley", "wheelchair"];
    for (const type of types) {
      request("v2/t2/equipment/nearest", {
        kind: type,
        position: { floor, x, z },
      })
        .catch(() => ({ answer: "暂时无法推荐，可查看全部站点。" }))
        .then((data) => {
          if (!stale) setMatches((old) => ({ ...old, [type]: data }));
        });
    }
    return () => {
      stale = true;
    };
  }, [counts, kind, floor, x, z]);

  return (
    <section className="t2-info equipment-panel" aria-label="设备服务">
      <div className="t2-row">
        <h2>{held ? "归还随行设备" : "附近可借设备"}</h2>
        <button className="t2-quiet" aria-label="关闭设备服务" onClick={close}>
          <X />
        </button>
      </div>
      <p className="equipment-reference">
        <MapPin />
        {floor} · {reference}
      </p>
      {blocked && (
        <p role="alert">已停在安检前。请先归还行李车，再继续前往登机口。</p>
      )}
      {syncFailed && <p role="alert">设备位置未同步，请检查网络。</p>}
      {error && (
        <p role="alert">
          {error} <button onClick={equipment.refresh}>刷新库存</button>
        </p>
      )}
      {devices.map((type) => {
        const Icon = type === "trolley" ? ShoppingCart : Accessibility;
        const match = matches[type],
          id = match?.station_id;
        return (
          <div className="equipment-option" data-kind={type} key={type}>
            <strong>
              <Icon />
              {equipmentName[type]}
              {held && " · " + held.id}
            </strong>
            <p>{match?.answer ?? "正在查找附近站点…"}</p>
            {id && (
              <button onClick={() => locate(id)}>
                {held ? "查看归还点" : "查看领取点"} <ArrowRight />
              </button>
            )}
          </div>
        );
      })}
      <button className="equipment-all" onClick={browse}>
        <Search />
        全部取还点
      </button>
      <small>
        演示库存 ·
        未接入室内定位。确认取还即表示已到站，设备随行程红点移动。行李车需在安检前归还。
      </small>
    </section>
  );
}
