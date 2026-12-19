import {
  Accessibility,
  ArrowUpDown,
  ArrowUpRight,
  Baby,
  BaggageClaim,
  BusFront,
  Cable,
  CarTaxiFront,
  CircleParking,
  Coffee,
  ConciergeBell,
  Cross,
  DoorOpen,
  Droplet,
  Footprints,
  Info,
  Luggage,
  Monitor,
  MoveRight,
  PlaneTakeoff,
  ScanLine,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Toilet,
  TrainFront,
  Utensils,
  type LucideIcon,
} from "lucide-react";
import type { Kind } from "../indoor/plan";

export const icons: Partial<Record<Kind, LucideIcon>> = {
  parking: CircleParking,
  screen: ScanLine,
  stairs: Footprints,
  wheelchair: Accessibility,
  access: Accessibility,
  trolley: ShoppingCart,
  taxi: CarTaxiFront,
  carousel: BaggageClaim,
  walkway: MoveRight,
  train: TrainFront,
  bus: BusFront,
  door: DoorOpen,
  lift: ArrowUpDown,
  escalator: ArrowUpRight,
  checkin: Luggage,
  bag: Luggage,
  security: ShieldCheck,
  customs: ShieldCheck,
  border: ShieldCheck,
  cafe: Coffee,
  food: Utensils,
  shop: ShoppingBag,
  lounge: ConciergeBell,
  gate: PlaneTakeoff,
  family: Baby,
  water: Droplet,
  wc: Toilet,
  info: Info,
  charge: Cable,
  pharmacy: Cross,
  kiosk: Monitor,
};

// Only the visible markers use these symbols. Keep React rendering independent
// of the camera's animation and pointer events.
export function MapSymbols() {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      style={{ position: "absolute" }}
    >
      <defs>
        {Object.entries(icons).map(([kind, Icon]) => (
          <symbol id={"terminal-" + kind} key={kind} viewBox="0 0 24 24">
            <Icon size={24} strokeWidth={2.3} />
          </symbol>
        ))}
      </defs>
    </svg>
  );
}
