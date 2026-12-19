"""Native tools for the Baiyun T2 assistant, adapted from the main journey registry."""

import re
from collections import Counter
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field, ValidationError

from . import advisor
from .equipment_search import zone
from .models import Data, Id, Label

FacilityKind = Literal[
    "cafe",
    "wc",
    "food",
    "shop",
    "lounge",
    "water",
    "family",
    "charge",
    "pharmacy",
    "info",
    "access",
    "bag",
    "kiosk",
]
StopKind = Literal[FacilityKind, "last"]
Gate = Annotated[str, Field(pattern=r"^[AB][0-9]{2,3}(?:,[AB]?[0-9]{2,3})?$")]


class Facility(Data):
    station: Label | None = None
    type: Label | None = Field(
        default=None,
        description="Examples: gate, lift, escalator, screen, checkin, bag, security, cafe, "
        "food, wc, water, shop, duty, lounge, info, family, access, parking",
    )
    floor: Literal["B2", "B1", "1F", "2F", "3F", "4F"] | None = None


class Flight(Data):
    flight: Label | None = None


class Policy(Flight):
    query: str = Field(min_length=1, max_length=240)
    flight_type: Literal["domestic", "international"] | None = None


class Stop(Data):
    kind: StopKind
    after_security: bool | None = None
    minutes: int | None = Field(default=None, ge=0, le=120)
    id: Label | None = Field(
        default=None, description="Use the directory ID to select a particular service, especially bag or kiosk"
    )


class Shop(Data):
    id: Id
    minutes: int = Field(ge=1, le=60)


class Changes(Data):
    add_stops: list[Stop] = Field(default_factory=list, max_length=6)
    remove_stops: list[StopKind] = Field(default_factory=list, max_length=6)
    clear_stops: bool = False
    gate: Gate | None = None
    island: str | None = Field(default=None, pattern=r"^(auto|[C-HJ-NPQ])$")
    step_free: bool | None = None
    stairs: bool | None = None
    bag: bool | None = Field(default=None, description="Has checked baggage")
    online: bool | None = Field(default=None, description="Already checked in online")
    buffer_min: int | None = Field(default=None, ge=0, le=120)
    shops: list[Shop] | None = Field(
        default=None, max_length=5, description="Replace duty-free visits"
    )


class Preview(Data):
    changes: Changes
    base: Label | None = None


class Candidate(Data):
    candidate_id: Label


class Progress(Data):
    task: Label


class Wait(Data):
    minutes: int = Field(ge=0, le=120)


class GateChange(Data):
    gate: Gate


class Motion(Data):
    action: Literal["hold", "resume"]


# No arbitrary attribute dispatch. Session methods only stage changes for the UI.
READS = {
    "get_journey_context": (
        Data,
        "Read current T2 route, timing, task IDs and pending alternatives.",
    ),
    "list_flights": (Data, "List user-provided flights only. No live schedule."),
    "get_flight_info": (Flight, "Look up the current ticket and gate, not flight status."),
    "get_facility_info": (
        Facility,
        "Find T2 facilities by type, floor, name or station ID. Use type duty for duty-free IDs.",
    ),
    "search_airport_policy": (
        Policy,
        "Retrieve relevant T2 guidance and sources. State gaps in coverage.",
    ),
}
PLANS = {
    "simulate_plan": (
        Preview,
        "Preview changed conditions or visits. Use formal for original or a candidate ID as base.",
    ),
    "compare_plans": (Data, "Compare the original and proposed itineraries."),
    "preview_plan": (Candidate, "Select a proposed alternative for review."),
    "update_profile": (Preview, "Propose changes to this trip only, never the saved account."),
    "apply_plan": (
        Candidate,
        "Ask for UI confirmation of the specified candidate. Does not apply it.",
    ),
    "dismiss_plan": (Data, "Discard previews only on explicit request. Keeps the original trip."),
    "report_progress": (Progress, "Propose completion of the active service. Use task='current'."),
    "report_wait": (Wait, "Propose remaining wait in minutes for the current queue."),
    "simulate_gate_change": (GateChange, "Preview a new departure gate on the T2 map."),
    "set_motion": (Motion, "Propose holding or resuming walking while the demo clock continues."),
}
REGISTRY = READS | PLANS


def _parameters(model):
    schema = model.model_json_schema()

    def inline(value):
        if isinstance(value, list):
            return [inline(item) for item in value]
        if not isinstance(value, dict):
            return value
        if "$ref" in value:
            return inline(schema["$defs"][value["$ref"].split("/")[-1]])
        if "anyOf" in value:
            # Optional fields are omitted, never sent as explicit nulls.
            return inline(next(item for item in value["anyOf"] if item.get("type") != "null")) | (
                {"description": value["description"]} if "description" in value else {}
            )
        return {k: inline(v) for k, v in value.items() if k not in ("$defs", "title", "default")}

    return inline(schema)


TOOLS = [
    {
        "type": "function",
        "function": {"name": name, "description": description, "parameters": _parameters(model)},
    }
    for name, (model, description) in REGISTRY.items()
]


def _flight(query, requested):
    number = (query.flight_number or "").upper().replace(" ", "") or None
    if number and not re.fullmatch(r"(?:[A-Z][A-Z0-9]|[0-9][A-Z])[0-9]{1,4}", number):
        number = None
    if requested and requested.replace(" ", "").upper() != number:
        return {"error": "No matching ticket. Live flight lookup is unavailable."}
    trip = query.trip
    if not trip and not number:
        return {}
    entry = {"flight": number, "source": "passenger_input", "live": False}
    if trip:
        from .t2 import graph

        entry.update(
            gate=trip.gate,
            gate_floor=graph()["gate_floors"].get(trip.gate),
            cutoff=trip.cutoff_at.astimezone(advisor.CHINA).isoformat(),
            flight_type="international" if trip.gate.startswith("A") else "domestic",
        )
    return entry


def _facilities(args):
    # Project public fields only. Station IDs for equipment encode coordinates and
    # are deliberately left out. Their live inventory has its own local endpoint.
    from .t2 import SHOPS, graph

    data = graph()
    directory = {}
    for number, p in enumerate(data["walk_points"] + data["amenities"]):
        if p["kind"] in ("wheelchair", "trolley", "wait"):
            continue
        code = f"walkway{number}" if p["kind"] == "walkway" else p["id"]
        row = {k: p[k] for k in ("name", "floor", "kind")}
        row["zone"] = zone(p["floor"], p["x"], p["z"])
        if p.get("note"):
            row["note"] = p["note"]
        directory[code] = row
    for shop in SHOPS:
        directory[shop.id] = {
            "name": shop.name,
            "kind": "duty",
            "floor": "3F",
            "opens": shop.opens,
            "closes": shop.closes,
        }
    kind, floor = args.get("type"), args.get("floor")
    term = args.get("station", "").strip().casefold()
    matches = {}
    for code, row in directory.items():
        if kind and kind != row["kind"] or floor and floor != row["floor"]:
            continue
        label = (code + " " + row["name"]).casefold()
        if row["kind"] == "gate":
            gate = code.removeprefix("gate")
            label += (
                " "
                + " ".join(
                    part if part[0].isalpha() else gate[0] + part for part in gate.split(",")
                ).casefold()
            )
        if term and term not in label:
            continue
        matches[code] = row
    return {
        "source": "illustrative_t2",
        "counts": dict(Counter(row["kind"] for row in matches.values())),
        "stations": dict(list(matches.items())[:12]),
        "truncated": len(matches) > 12,
    }


# Bound all session values by a positive field list, including nested comparisons.
PUBLIC = {
    "candidate_id",
    "summary",
    "arrival",
    "margin_s",
    "delta_s",
    "stages",
    "needs_confirmation",
    "candidates",
    "original",
    "formal",
    "current",
    "selected",
    "action",
    "dismissed",
    "pending",
    "status",
    "error",
}


def _public(value):
    if isinstance(value, dict):
        return {k: _public(v) for k, v in value.items() if k in PUBLIC}
    if isinstance(value, list):
        return [_public(v) for v in value[:32]]
    if isinstance(value, str):
        return value[:500].replace("低位值机", "值机").replace(" · 无障碍通道", "")
    return value if isinstance(value, (int, float, bool)) else None


def retrieve(text, gate):
    from . import knowledge

    # Only public excerpts and source labels may leave the search service.
    return [
        {k: hit[k] for k in ("title", "excerpt", "url") if k in hit}
        for hit in knowledge.search(text, gate)
    ]


def invoke(function, query, result, session):
    name = function["name"]
    if name not in REGISTRY:
        return {"error": "Unknown tool"}
    try:
        payload = REGISTRY[name][0].model_validate_json(function["arguments"])
        args = payload.model_dump(exclude_none=True, exclude_unset=True)
        if name == "get_journey_context":
            return {
                "journey": advisor.summary(query, result),
                "tasks": [s.kind for s in result.stages] if result else [],
                "alternatives": _public(session.context()),
            }
        if name == "get_facility_info":
            return _facilities(args)
        if name == "list_flights":
            flight = _flight(query, None)
            return {"flights": [flight] if flight else [], "live": False}
        if name == "get_flight_info":
            return _flight(query, args.get("flight")) or {"error": "No ticket provided"}
        if name == "search_airport_policy":
            if "error" in _flight(query, args.get("flight")):
                return {"error": "No matching ticket"}
            scope = {"domestic": "国内", "international": "国际"}.get(args.get("flight_type"), "")
            gate = query.trip.gate if query.trip and not scope else ""
            hits = retrieve((scope + " " + args["query"]).strip(), gate)
            session.cite(hits)
            return {"sources": hits}
        response = _public(session.call(name, args))
        if name not in ("compare_plans", "dismiss_plan") and "error" not in response:
            response["needs_confirmation"] = True
        return response
    except ValidationError as exc:
        return {
            "error": "Check tool arguments",
            "fields": [str(e["loc"][0]) for e in exc.errors() if e["loc"]][:5],
        }
    except (ValueError, HTTPException):
        return {"error": "The proposed operation is unavailable. Clarify the required changes."}
