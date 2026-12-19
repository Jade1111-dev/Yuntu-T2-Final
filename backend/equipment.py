"""Shared T2 equipment stock. Only the current borrower can see a unit's position."""

import math
import secrets
import time
from collections import Counter
from contextlib import closing, contextmanager

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field

from . import accounts
from .navigation.equipment_search import zone
from .navigation.models import Data, Id

_CLEAR = "owner=NULL, loan_id=NULL, floor=NULL, x=NULL, z=NULL"


class Pickup(Data):
    # The station at door 42 has a decimal coordinate in its model ID.
    station_id: str = Field(min_length=1, max_length=80)


class Return(Pickup):
    loan_id: Id


class Move(Data):
    loan_id: Id
    floor: Id
    x: float
    z: float


def _graph():
    from .navigation.t2 import graph

    return graph()


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS equipment_units(
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, station_id TEXT NOT NULL,
        owner TEXT UNIQUE, loan_id TEXT UNIQUE, floor TEXT, x REAL, z REAL
    )""")
    # station_id stays at the pickup station until an explicit return. Deleting
    # the last session (including account switches) returns the unit there.
    db.execute("""CREATE INDEX IF NOT EXISTS sessions_by_owner ON web_sessions(owner, expires)""")
    db.execute("""CREATE INDEX IF NOT EXISTS sessions_by_expiry ON web_sessions(expires)""")
    db.execute(f"""CREATE TRIGGER IF NOT EXISTS return_equipment AFTER DELETE ON web_sessions
        WHEN NOT EXISTS (SELECT 1 FROM web_sessions WHERE owner=OLD.owner)
        BEGIN UPDATE equipment_units SET {_CLEAR} WHERE owner=OLD.owner; END""")
    # New banks are appended to the exported list. Add only previously unseen
    # unit IDs so an upgrade preserves loans and units returned to other banks.
    stations = _graph()["equipment"]
    if db.execute("SELECT COUNT(*) FROM equipment_units").fetchone()[0] < sum(
        s["initial"] for s in stations
    ):
        with db:
            db.executemany(
                "INSERT OR IGNORE INTO equipment_units(id,kind,station_id) VALUES(?,?,?)",
                (
                    (f"{s['kind'][0].upper()}-{3 * index + slot:03}", s["kind"], s["id"])
                    for index, s in enumerate(stations)
                    for slot in range(1, s["initial"] + 1)
                ),
            )
    _expire(db)


def _expire(db):
    # Match accounts.issue's expiry rule, including when no new user signs in.
    # Keep the normal read path free of write locks.
    now = int(time.time())
    if db.execute("SELECT 1 FROM web_sessions WHERE expires<=? LIMIT 1", (now,)).fetchone():
        owned = not db.in_transaction
        db.execute("DELETE FROM web_sessions WHERE expires<=?", (now,))
        if owned:
            db.commit()


def held_kind(db, owner) -> str | None:
    _expire(db)
    row = db.execute("SELECT kind FROM equipment_units WHERE owner=?", (owner,)).fetchone()
    return row[0] if row else None


def snapshot(db, owner) -> dict:
    _expire(db)
    # One consistent read, even when called from the assistant outside a transaction.
    counts = Counter()
    held = None
    rows = db.execute(
        """SELECT id,loan_id,kind,station_id,floor,x,z FROM equipment_units
           WHERE owner IS NULL OR owner=?""", (owner,)
    )
    for unit, loan, kind, station, floor, x, z in rows:
        if loan is None:
            counts[station] += 1
        else:
            held = {
                "id": unit, "loan_id": loan, "kind": kind, "station_id": station,
                "floor": floor, "x": x, "z": z,
            }
    return {
        "stations": [s | {"available": counts[s["id"]]} for s in _graph()["equipment"]],
        "held": held,
    }


def _contains(outline, x, z):
    """Include rounded edges on both the outer perimeter and atrium voids."""
    inside = False
    a, b = outline[-1]
    for c, d in outline:
        dx, dz = c - a, d - b
        length_sq = dx * dx + dz * dz
        if length_sq:
            t = min(1, max(0, ((x - a) * dx + (z - b) * dz) / length_sq))
            if math.hypot(x - a - t * dx, z - b - t * dz) <= 0.01:
                return True
        if (b > z) != (d > z) and x < a + (z - b) * dx / dz:
            inside = not inside
        a, b = c, d
    return inside


def validate_position(floor, x, z):
    data = _graph()
    outline = data["floor_outlines"].get(floor)
    if not outline or not (math.isfinite(x) and math.isfinite(z)):
        raise HTTPException(422, "请检查所在楼层和位置。")
    holes = data["floor_holes"][floor]
    if not _contains(outline, x, z) or any(_contains(ring, x, z) for ring in holes):
        raise HTTPException(422, "当前位置超出该楼层的地图范围。")


def _station(station_id):
    for station in _graph()["equipment"]:
        if station["id"] == station_id:
            return station
    raise HTTPException(422, "未找到该取还点，请刷新地图。")


def _loan(db, owner, loan_id):
    row = db.execute(
        "SELECT kind FROM equipment_units WHERE owner=? AND loan_id=?", (owner, loan_id)
    ).fetchone()
    if not row:
        raise HTTPException(409, "当前借用已失效，请刷新设备状态。")
    return row[0]


def routes(connect):
    api = APIRouter(prefix="/api/v2/t2/equipment", tags=["Baiyun T2"])

    @contextmanager
    def session(request, *, write=False):
        with closing(connect()) as db, db:
            # Each stock check, change and resulting snapshot is a single transaction.
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            owner = accounts.current(db, request)
            if not owner:
                raise HTTPException(401, "请刷新页面，重新进入行程。")
            yield db, owner

    @api.get("")
    def stock(request: Request):
        with session(request) as (db, owner):
            return snapshot(db, owner)

    @api.post("/pickup")
    def pickup(request: Request, body: Pickup):
        with session(request, write=True) as (db, owner):
            station = _station(body.station_id)
            if held_kind(db, owner):
                raise HTTPException(409, "请先归还正在使用的设备。")
            changed = db.execute(
                """UPDATE equipment_units SET owner=?,loan_id=?,floor=?,x=?,z=? WHERE id=(
                    SELECT id FROM equipment_units WHERE station_id=? AND owner IS NULL
                    ORDER BY id LIMIT 1)""",
                (owner, secrets.token_hex(16), station["floor"], station["x"], station["z"],
                 body.station_id),
            ).rowcount
            if not changed:
                raise HTTPException(409, "此处暂时没有可借设备，请选择其他取还点。")
            return snapshot(db, owner)

    @api.post("/return")
    def give_back(request: Request, body: Return):
        with session(request, write=True) as (db, owner):
            kind = _loan(db, owner, body.loan_id)
            if _station(body.station_id)["kind"] != kind:
                raise HTTPException(422, "请在同类设备的取还点归还。")
            db.execute(
                f"UPDATE equipment_units SET station_id=?, {_CLEAR} WHERE owner=?",
                (body.station_id, owner),
            )
            return snapshot(db, owner)

    @api.post("/move")
    def move(request: Request, body: Move):
        with session(request, write=True) as (db, owner):
            kind = _loan(db, owner, body.loan_id)
            validate_position(body.floor, body.x, body.z)
            if kind == "trolley" and zone(body.floor, body.x, body.z) != "public":
                raise HTTPException(422, "行李车不能进入安检后区域，请在安检前归还。")
            db.execute(
                "UPDATE equipment_units SET floor=?,x=?,z=? WHERE owner=?",
                (body.floor, body.x, body.z, owner),
            )
            return {"ok": True}

    return api
