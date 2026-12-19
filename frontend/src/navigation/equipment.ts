import * as T from "three";
import { Builder, equipmentRow } from "../indoor/architecture";
import { trolley, wheelchair } from "../indoor/mobility";
import type { Overlay, View } from "./Scene";

type Equipment = NonNullable<Overlay["equipment"]>;
type Device = NonNullable<Equipment["carrying"]>;

export function available(equipment: Equipment | undefined, id: string) {
  const n = equipment?.counts[id];
  return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

// A stand has three front bays and a second row. The label always gives
// the full count, including the reserve when many units are returned here.
const bays = [0, -2.4, 2.4, 0, -2.4, 2.4];

function deviceLayer(scene: T.Scene, { t2, floor }: View, kind: Device) {
  const stands = t2.points
    .filter((p) => p.f === floor && p.kind === kind)
    .map((p) => ({ id: p.id, x: p.x, z: equipmentRow(p), displayed: 0 }));
  const b = new Builder();
  (kind === "wheelchair" ? wheelchair : trolley)(b);
  const moving = b.finish();
  moving.name = "carrying-" + kind;
  moving.visible = false;
  moving.scale.setScalar(1.12);
  scene.add(moving);

  // Reuse the complete model for the passenger and all parked units. Each
  // shape (wheels, tubes, panels) needs one draw call for the whole floor.
  const parts: { template: T.InstancedMesh; parked: T.InstancedMesh }[] = [];
  const capacity = stands.length * bays.length;
  for (const template of moving.children) {
    if (!(template instanceof T.InstancedMesh)) continue;
    // Only fixed structures belong in the baked shadow map.
    template.castShadow = false;
    template.renderOrder = 6;
    if (!capacity) continue;
    const parked = new T.InstancedMesh(
      template.geometry,
      template.material,
      template.count * capacity,
    );
    parked.name = "parked-" + kind;
    parked.count = 0;
    parked.receiveShadow = true;
    parked.instanceMatrix.setUsage(T.DynamicDrawUsage);
    const color = new T.Color();
    for (let i = 0; i < template.count; i++) {
      template.getColorAt(i, color);
      for (let j = 0; j < capacity; j++)
        parked.setColorAt(i + j * template.count, color);
    }
    parts.push({ template, parked });
    scene.add(parked);
  }

  function updateStands(equipment: Equipment | undefined) {
    let dirty = false;
    for (const p of stands) {
      const count = Math.min(bays.length, available(equipment, p.id) ?? 0);
      if (count !== p.displayed) dirty = true;
      p.displayed = count;
    }
    if (!dirty) return false;
    const slot = new T.Matrix4();
    const part = new T.Matrix4();
    for (const { parked } of parts) parked.count = 0;
    for (const p of stands) {
      for (let i = 0; i < p.displayed; i++) {
        slot
          .makeRotationY(Math.PI * 0.83)
          .setPosition(p.x + bays[i], 0.14, p.z - (i < 3 ? 0 : 2.65));
        for (const { template, parked } of parts) {
          for (let j = 0; j < template.count; j++) {
            template.getMatrixAt(j, part);
            parked.setMatrixAt(parked.count++, part.premultiply(slot));
          }
        }
      }
    }
    for (const { parked } of parts) {
      parked.instanceMatrix.needsUpdate = true;
      parked.boundingSphere = null;
    }
    return true;
  }

  const last = new T.Vector3();
  let heading = Math.PI * 0.27;
  return (equipment: Equipment | undefined, traveler?: T.Vector3) => {
    const dirty = updateStands(equipment);
    if (equipment?.carrying !== kind || !traveler) {
      const wasVisible = moving.visible;
      moving.visible = false;
      return dirty || wasVisible;
    }
    if (moving.visible && last.equals(traveler)) return dirty;
    const dx = traveler.x - last.x,
      dz = traveler.z - last.z;
    if (moving.visible && dx * dx + dz * dz > 1e-8)
      heading = Math.atan2(dx, dz);
    last.copy(traveler);
    moving.visible = true;
    moving.rotation.y = heading;
    moving.position.copy(traveler);
    moving.position.y += 0.15;
    // A cart is pushed from its handles. A chair turns around its seat.
    if (kind === "trolley") moving.translateZ(1.5);
    return true;
  };
}

export function equipmentLayer(scene: T.Scene, view: View) {
  const chairs = deviceLayer(scene, view, "wheelchair");
  const carts = deviceLayer(scene, view, "trolley");
  return (equipment: Equipment | undefined, traveler?: T.Vector3) => {
    const chairChanged = chairs(equipment, traveler);
    const cartChanged = carts(equipment, traveler);
    return chairChanged || cartChanged;
  };
}
