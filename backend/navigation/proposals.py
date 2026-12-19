"""T2 candidate plans. The agent can preview, never move a traveler or commit a trip."""

import base64
import binascii
import hashlib
import hmac
import json
import math
import secrets
import time
import zlib
from dataclasses import dataclass, field
from datetime import UTC

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESSIV
from fastapi import HTTPException
from pydantic import ValidationError

from . import advisor, priority
from .agent_tools import Changes
from .models import Data
from .t2 import (
    Cursor,
    Question,
    Recovery,
    Result,
    Stage,
    Stop,
    Trip,
    gate_ref,
    graph,
    version,
    walking_speed,
)

# Standalone planner calls have no account session. HTTP requests always pass
# a session key derived by the server, shared across restarts and workers.
_KEY = secrets.token_bytes(32)
STALE = "行程已变化或方案已失效，请重新试算。"
STOPS = {
    "cafe": ("咖啡", 10), "food": ("用餐", 20), "wc": ("洗手间", 5),
    "lounge": ("休息室", 15), "water": ("饮水", 2), "charge": ("充电", 10),
    "family": ("母婴室", 10), "shop": ("商店", 10), "info": ("问询", 3),
    "pharmacy": ("药房", 5), "access": ("协助服务", 5),
    "bag": ("行李服务", 5), "kiosk": ("自助服务", 3),
}


def change(trip: Trip, edit: Changes) -> Trip:
    data = trip.model_dump()
    values = edit.model_dump(exclude_none=True, exclude={"add_stops", "remove_stops", "clear_stops"})
    if "gate" in values:
        gate = gate_ref(values["gate"].strip().upper())
        if not gate:
            raise HTTPException(422, "这个登机口不在当前 T2 模型中，请核对编号。")
        if gate[0] != trip.gate[0]:
            raise HTTPException(422, "不能跨国内和国际出发区改口，请核对机票后重新规划。")
        values["gate"] = gate
        data["island"] = None
    if edit.island:
        values["island"] = None if edit.island.lower() == "auto" else edit.island.upper()
    if edit.stairs:
        values["step_free"] = False
    elif edit.step_free:
        values["stairs"] = False
    data.update(values)
    if data["online"] and not data["bag"] and data["gate"].startswith("B"):
        if edit.island and edit.island != "auto":
            raise HTTPException(422, "已线上值机且没有托运，无需经过值机岛。")
        data["island"] = None
    stops = {} if edit.clear_stops else {s.kind: s for s in trip.stops}
    if edit.clear_stops and edit.shops is None:
        data["shops"] = []
    for kind in edit.remove_stops:
        if kind == "last" and stops:
            kind = next(reversed(stops))
        stops.pop(kind, None)
    for item in edit.add_stops:
        kind = next(reversed(stops)) if item.kind == "last" and stops else item.kind
        if kind not in STOPS:
            raise HTTPException(422, "请指定要调整的停留点，例如咖啡店或洗手间。")
        before = stops.get(kind)
        minutes = item.minutes if item.minutes is not None else STOPS[kind][1]
        # Editing a duration must not move an immediate stop behind an existing meal.
        stop = before or Stop(kind=kind, minutes=minutes)
        stops[kind] = stop.model_copy(update={
            "minutes": minutes, "id": item.id or stop.id,
            "after_security": stop.after_security if item.after_security is None else item.after_security,
            "urgent": stop.urgent and not item.after_security,
        })
    data["stops"] = list(stops.values())
    if "cafe" not in stops:
        data["pack_min"] = 0
    return Trip.model_validate(data)


def _digest(*items, secret=None) -> str:
    return hmac.new(_KEY if secret is None else secret,
                    json.dumps(items, separators=(",", ":"), sort_keys=True).encode(),
                    hashlib.sha256).hexdigest()


def _key(trip):
    data = trip.model_dump(mode="json")
    # JS Date serializes UTC instants to millisecond precision. Signing a
    # timezone spelling would reject the same departure after a UI update.
    for field_name in ("start_at", "cutoff_at"):
        data[field_name] = getattr(trip, field_name).astimezone(UTC).isoformat(timespec="milliseconds")
    if trip.step_free:
        data["stairs"] = False
    if trip.gate.startswith("A") or trip.bag or not trip.online:
        data["island"] = trip.island or graph()["gate_islands"].get(trip.gate)
    if not data["island"]:
        data["island"] = None
    return data


def signature(owner, trip: Trip, stages: list[Stage], *, profile=(), secret=None):
    # JSON numbers round-trip through JS (integer-looking doubles / negative zero).
    steps = [s.model_dump() for s in stages]
    for step in steps:
        # Paths may be assembled with integral scene coordinates or parsed
        # back as floats. Discard sub-micrometre serialization differences.
        step["path_xz"] = [[round(float(n), 7) or 0.0 for n in p] for p in step["path_xz"]]
        step["distance_m"] = round(float(step["distance_m"]), 7) or 0.0
    return _digest("route", version(), owner, _key(trip), steps, *profile, secret=secret)


def _stale_route():
    return HTTPException(409, "当前路线已失效，请重新规划。", headers={"X-Route-Stale": "1"})


def validate(owner, trip, cursor: Cursor | None, *, profile=(), secret=None):
    if cursor and (not trip or not hmac.compare_digest(
            cursor.route_sig, signature(owner, trip, cursor.stages, profile=profile, secret=secret))):
        raise _stale_route()


class _Snapshot(Data):
    trip: Trip
    result: Result


@dataclass
class Planner:
    owner: str
    assisted: bool
    trolley: bool
    walk_mps: float | None = field(default=None, repr=False)
    profile_wheelchair: bool = field(default=False, repr=False)
    secret: bytes = field(default_factory=lambda: _KEY, repr=False)

    def _profile(self):
        # Bind the MAC, never the client-readable candidate, to the private
        # routing inputs. Borrowing equipment must still allow a Live rejoin.
        if self.walk_mps is None and not self.profile_wheelchair:
            return ()
        return self.walk_mps, self.profile_wheelchair

    def validate(self, trip, cursor):
        validate(self.owner, trip, cursor, profile=self._profile(), secret=self.secret)

    def speed(self, trip: Trip | None) -> float:
        return walking_speed(self.assisted or self.trolley or bool(trip and trip.step_free), self.walk_mps)

    def build(self, trip, cursor=None, *, drop=None, queue_s=None) -> Result:
        from . import replan
        q = trip.model_copy(deep=True)
        # Preparation is part of the visit, never part of the signed
        # drink preference. Replans must not accumulate preparation time.
        if q.pack_min:
            q.stops = [s.model_copy(update={"minutes": s.minutes + q.pack_min})
                       if s.kind == "cafe" and s.minutes else s for s in q.stops]
        if self.assisted or self.trolley:
            q.step_free = True
            q.stairs = False
        progress = None
        if cursor:
            progress = replan.Progress(
                stages=cursor.stages, spent_s=cursor.spent_s, delay_s=cursor.delay_s,
                position=cursor.position, drop=drop, queue_s=queue_s,
            )
        result = replan.build(q, lifts_only=self.trolley and not self.assisted and not trip.step_free,
                              progress=progress, walk_mps=self.speed(trip))
        if q.pack_min:
            for stage in result.stages:
                if stage.kind == "cafe" and stage.service_s >= q.pack_min * 60:
                    stage.desc = f"咖啡 {stage.service_s // 60 - q.pack_min} 分钟，收拾行李 {q.pack_min} 分钟。"
        result.route_sig = signature(self.owner, trip, result.stages, profile=self._profile(),
                                     secret=self.secret)
        return result

    def _receipt(self, route_sig):
        # Authenticated client-held recovery only. No database of trips or positions.
        key = hmac.digest(self.secret, b"t2-recovery-v1", "sha256")
        return AESSIV(key), [self.owner.encode(), version().encode(), route_sig.encode(),
                             bytes((self.assisted, self.trolley))]

    def seal(self, trip: Trip, result: Result):
        cipher, context = self._receipt(result.route_sig)
        data = _Snapshot(trip=trip, result=result).model_dump_json(exclude={"result": {"recovery_token"}})
        sealed = cipher.encrypt(zlib.compress(data.encode()), context)
        result.recovery_token = base64.urlsafe_b64encode(sealed).decode()
        return result

    def recover(self, query: Recovery):
        from . import replan
        progress = query.progress
        cipher, context = self._receipt(progress.route_sig)
        try:
            sealed = base64.b64decode(query.recovery_token, altchars=b"-_", validate=True)
            if base64.urlsafe_b64encode(sealed).decode() != query.recovery_token:
                raise _stale_route()
            snapshot = _Snapshot.model_validate_json(zlib.decompress(cipher.decrypt(sealed, context)))
            trip, result = snapshot.trip, snapshot.result
            if result.route_sig != progress.route_sig or result.map_version != version():
                raise _stale_route()
            trusted = progress.model_copy(update={"stages": result.stages})
            # The received trip may have lost optional settings. Never import
            # edits to a different flight, or treat its stages as authority.
            old, new = _key(trip), _key(query.trip)
            if any(old[k] != new[k] for k in ("origin", "gate", "start_at", "cutoff_at")):
                raise _stale_route()
            self.validate(trip, trusted)
            left = trusted.spent_s
            for s in trusted.stages:
                if left < s.walk_s:
                    if trusted.position:
                        replan._split(s, left, trusted.position)
                    break
                if left < s.walk_s + s.service_s:
                    if trusted.position and math.dist(trusted.position, s.path_xz[-1]) > 1e-6:
                        raise _stale_route()
                    break
                left -= s.walk_s + s.service_s
            else:
                raise _stale_route()
        except (InvalidTag, ValueError, binascii.Error, zlib.error, HTTPException):
            raise _stale_route() from None
        # Restore the exact issued route. Splitting it now could invalidate
        # both the visible marker and a candidate awaiting confirmation.
        result.recovery_token = query.recovery_token
        return {"trip": trip, "result": result,
                "spent_s": trusted.spent_s, "delay_s": trusted.delay_s}

    def _sign(self, trip, value):
        return _digest("preview", self.owner, self.assisted, self.trolley, version(), _key(trip), value,
                       *self._profile(), secret=self.secret)

    def encode(self, trip, candidate):
        data = {**candidate, "until": int(time.time()) + 1800}
        value = base64.urlsafe_b64encode(json.dumps(data, separators=(",", ":")).encode()).decode()
        return value + "." + self._sign(trip, value)

    def decode(self, trip, token):
        value, _, mac = token.partition(".")
        if not mac.isascii() or not hmac.compare_digest(mac, self._sign(trip, value)):
            raise HTTPException(409, STALE)
        data = json.loads(base64.urlsafe_b64decode(value))
        if data.pop("until") < time.time():
            raise HTTPException(409, STALE)
        return data

    def calculate(self, base, cursor, candidate):
        if candidate.get("queue_s") is not None and (
            not cursor or service(cursor) != candidate["service"]
        ):
            raise HTTPException(409, "当前步骤已经变化，请重新报告进度。")
        q = Trip.model_validate({**base.model_dump(), **candidate["fields"]})
        if (self.assisted or self.trolley) and (
            (q.stairs and not base.stairs) or (base.step_free and not q.step_free)
        ):
            raise HTTPException(422, "当前行程需要无台阶路线，已保留直梯。")
        # Run this check on both preview and confirmation. The traveler can
        # reach a control while the proposal is still on screen.
        if cursor:
            reached = set()
            seconds = 0
            for stage in cursor.stages:
                seconds += stage.walk_s
                if seconds > cursor.spent_s:
                    break
                if not stage.stop_id:
                    reached.add(stage.kind)
                seconds += stage.service_s
            at_control = bool(reached.intersection({"customs", "security"}))
            at_desk = bool(reached.intersection({"checkin", "bag"}))
            if (at_control or at_desk) and (
                q.online != base.online
                or (q.bag != base.bag and (at_control or not q.bag))
                or (q.island != base.island and q.gate == base.gate)
            ):
                raise HTTPException(422, "当前进度下已不能更改值机岛或办理状态。")
        result = self.build(q, cursor, queue_s=candidate.get("queue_s"))
        return q, result


def service(cursor):
    """Identify the current queue, never skip an upcoming control or teleport across levels."""
    left = cursor.spent_s
    for idx, stage in enumerate(cursor.stages):
        if left < stage.walk_s:
            break
        left -= stage.walk_s
        if left < stage.service_s:
            if stage.next_floor:
                break
            return [cursor.route_sig, idx, stage.kind]
        left -= stage.service_s
    raise HTTPException(422, "请在办理、排队或停留时报告进度，不能跳过尚未到达的检查点。")


def describe(base, trip):
    old = {item.kind: item for item in base.stops}
    new = {item.kind: item for item in trip.stops}
    labels = []
    for key, item in new.items():
        if old.get(key) != item:
            label = STOPS[key][0]
            labels.append(f"{label} {item.minutes} 分钟" if item.minutes else f"途经{label}")
    labels.extend("取消" + STOPS[k][0] for k in old if k not in new)
    if trip.gate != base.gate:
        labels.append(f"改到 {trip.gate} · {graph()['gate_floors'][trip.gate]}")
    if trip.island != base.island:
        labels.append(f"改走 {trip.island} 岛" if trip.island else "自动选岛")
    if trip.online != base.online:
        labels.append("已线上值机" if trip.online else "现场值机")
    if trip.bag != base.bag:
        labels.append("增加托运" if trip.bag else "取消托运")
    if trip.stairs != base.stairs or trip.step_free != base.step_free:
        labels.append("走直梯" if trip.step_free else "走楼梯" if trip.stairs else "自动换层")
    if trip.buffer_min != base.buffer_min:
        labels.append(f"提前 {trip.buffer_min} 分钟")
    if trip.shops != base.shops:
        labels.append("调整免税购物" if trip.shops else "取消免税购物")
    return " · ".join(labels) or "按原行程前往登机口"


class Session:
    """Per-turn simulation, preserving up to four alternatives via signed client-held tokens."""

    def __init__(self, query: Question, planner: Planner, baseline: Result | None):
        self.query, self.planner, self.baseline = query, planner, baseline
        self.saved = query.trip
        self.selected = query.selected
        self.choices = {}
        self.cards = {}
        self.sources = []
        self.dismissed = self.compared = self.changed = False
        self.error = None
        if query.trip:
            for token in query.candidates:
                try:
                    candidate = planner.decode(query.trip, token)
                    self._preview(candidate)
                except (HTTPException, ValidationError):
                    continue
        if self.selected not in self.choices:
            self.selected = next(reversed(self.choices), None)

    def cite(self, hits):
        for source in hits:
            if source not in self.sources and len(self.sources) < 4:
                self.sources.append(source)

    def context(self):
        return {"selected": self.selected, "candidates": list(self.cards.values())}

    def response(self):
        result = {}
        if self.sources:
            result["sources"] = self.sources
        if self.dismissed or (self.query.candidates and not self.cards):
            result["dismissed"] = True
        if self.cards:
            result.update(selected=self.selected, compared=self.compared, proposals=[
                {**card, "token": self.planner.encode(self.saved, self.choices[key])}
                for key, card in self.cards.items()
            ])
        return result

    def _preview(self, candidate):
        q, result = self.planner.calculate(self.saved, self.query.progress, candidate)
        when = result.schedule.arrival_at
        before = self.baseline.schedule.arrival_at
        if self.query.live and not self.query.progress:
            # Outdoor clock can run during a stop, before the first indoor stage.
            lag = advisor.arrival(self.query, self.baseline) - before
            when += lag
            before += lag
        start = self.query.progress.spent_s if self.query.progress else 0
        elapsed = 0
        stages = []
        for stage in result.stages:
            elapsed += stage.walk_s + stage.service_s
            if elapsed > start and stage.kind not in ("relocate", "walk"):
                name = stage.name.removesuffix(" · 无障碍通道").replace("低位值机", "值机")
                stages.append(stage.floor + " " + name)
        key = candidate["candidate_id"]
        delta = round((when - before).total_seconds())
        margin = math.floor((q.cutoff_at - when).total_seconds())
        card = {
            "candidate_id": key, "summary": candidate["summary"],
            "arrival": when.astimezone(advisor.CHINA).isoformat(), "margin_s": margin,
            "delta_s": delta, "stages": stages, "needs_confirmation": True,
            "action": candidate["action"],
        }
        if candidate.get("priority_kind"):
            card["priority"] = priority.destination(result, start, candidate["priority_kind"])
        if len(self.choices) >= 4 and key not in self.choices:
            first = next(iter(self.choices))
            del self.choices[first], self.cards[first]
        self.choices[key] = candidate
        self.cards[key] = card
        return card

    def call(self, name, args):
        try:
            self.error = None
            reply = self._call(name, args)
            self.changed = True
            return reply
        except HTTPException as exc:
            self.error = exc.detail
        except (ValidationError, KeyError, TypeError, ValueError):
            self.error = "无法按这些条件规划，请核对登机口、值机岛或停留时间。"
        return {"error": self.error}

    def _call(self, name, args):
        if not self.saved:
            raise HTTPException(422, "请先填写机票并生成行程，或在首页选择「试跑全程」。")
        if name == "dismiss_plan":
            self.cards.clear()
            self.choices.clear()
            self.selected = None
            self.dismissed = True
            return {"dismissed": True}
        if name == "compare_plans":
            self.compared = True
            return self.context()
        if name in ("apply_plan", "preview_plan"):
            key = args.get("candidate_id") or self.selected
            if key not in self.choices:
                raise HTTPException(422, "还没有对应的方案，请先说说想怎么调整。")
            self.selected = key
            return self.cards[key]
        key = args.get("base") or self.selected or "formal"
        if key != "formal" and key not in self.choices:
            raise HTTPException(422, STALE)
        saved, cursor = self.saved, self.query.progress
        fields, action, queue = {}, "route", {}
        if name == "set_motion":
            if not self.query.live or args["action"] not in ("hold", "resume"):
                raise HTTPException(422, "请先启动 Live。")
            action = args["action"]
            label = "原地停留，时钟继续" if action == "hold" else "从当前位置继续赶路"
        elif name in ("report_progress", "report_wait"):
            if not cursor:
                raise HTTPException(422, "请在 Live 进楼后报告进度。")
            task = service(cursor)
            stage = cursor.stages[task[1]]
            allowed = {"current"} if stage.stop_id else {"current", task[-1]}
            if stage.stop_id or stage.kind == "shop":
                allowed.add("break")
            if saved.bag and stage.kind == "checkin":
                allowed.add("bag")
            if name == "report_progress" and args.get("task") not in allowed:
                raise HTTPException(422, "只能确认当前正在办理的步骤。")
            minutes = args["minutes"] if name == "report_wait" else 0
            queue = {"queue_s": minutes * 60, "service": task}
            label = f"还需等候 {minutes} 分钟" if minutes else "完成当前步骤，继续前进"
        elif name in ("simulate_plan", "update_profile", "simulate_gate_change"):
            updates = {"gate": args["gate"]} if name == "simulate_gate_change" else args["changes"]
            original = saved.model_dump()
            seed = Trip.model_validate({**original, **self.choices.get(key, {}).get("fields", {})})
            edit = Changes.model_validate(updates)
            q = change(seed, edit)
            fields = {k: v for k, v in q.model_dump(mode="json").items()
                      if k not in ("start_at", "cutoff_at") and v != original[k]}
            if q == seed and key == "formal":
                raise HTTPException(422, "当前行程已符合这些条件，无需更新。")
            label = describe(saved, q)
        else:
            raise HTTPException(422, "暂不支持此操作。")
        return self.propose(fields, label, action, **queue)

    def propose(self, fields, label, action="route", **extra):
        current = max((int(k[1:]) for k in self.choices), default=0)
        new_key = "p" + str(current + 1)
        card = self._preview({"candidate_id": new_key, "fields": fields, "action": action,
                              "summary": label, **extra})
        self.selected = new_key
        self.dismissed = False
        return card

    def reply(self):
        if self.error:
            return self.error
        if self.dismissed:
            return "已放弃试算，原路线保持不变。"
        if not self.cards:
            return "还没有可比较的方案。可以说「先去咖啡店停留 10 分钟」。"
        if self.compared:
            return "下方可对比各方案与原路线的时间差。选好后点「确认更新」。"
        card = self.cards[self.selected]
        if card["action"] != "route":
            return card["summary"] + "。请点「确认更新」。"
        intro = "方案无法在登机截止前到达，建议取消绕行。" if card["margin_s"] <= 0 else ""
        return intro + "已试算，请核对下方方案。确认前仍按原行程走。"
