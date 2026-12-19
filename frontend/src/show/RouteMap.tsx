import { useMemo, useState } from "react";
import { layout } from "../indoor/plan";
import { FloorMap } from "../t2/FloorMap";
import { stagesOnFloor } from "../t2/routeOverlay";
import { type Timed } from "../t2/trip";
import { along } from "../t2/motion";
import { MapSymbols } from "../navigation/MapSymbols";
import { LocateFixed } from "lucide-react";

// Identical floor plates, gate models, signed polylines and traveller cursor
// as regular Live. Examining a label can only move the camera.
export function RouteMap({
  stages,
  index,
  progress,
  walking,
}: {
  stages: Timed[];
  index: number;
  progress: number;
  walking: boolean;
}) {
  const model = useMemo(layout, []);
  const stage = stages[index],
    floor = stage.floor;
  const [inspect, set] = useState<{ name: string; location: number[] }>();
  const basic = useMemo(
    () => stagesOnFloor(floor, stages, index),
    [floor, stages, index],
  );
  const position = along(stage, progress);
  const traveler = [position.x, 0, position.z];
  function pick(id: string) {
    const pin = basic.pins.find((p) => p.id === id);
    const poi = model.points.find((p) => "poi:" + p.id === id);
    if (pin) set({ name: pin.name, location: pin.point });
    else if (poi) set({ name: poi.name, location: [poi.x, 0, poi.z] });
  }
  return (
    <div className="route-map">
      <MapSymbols />
      <FloorMap
        key={inspect ? "focused" : "overview"}
        floor={floor}
        model={model}
        overlay={{ ...basic, traveler }}
        walking={walking}
        frameLeg
        onPick={pick}
        focusPoint={inspect?.location}
      />
      {inspect && (
        <button className="map-focus" onClick={() => set(undefined)}>
          <LocateFixed />
          {inspect.name} · 返回全图
        </button>
      )}
    </div>
  );
}
