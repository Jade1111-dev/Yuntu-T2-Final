"""Passenger sessions and encrypted travel support for Yuntu."""

import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from typing import Literal

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

COOKIE = "yuntu_session"
LAN_COOKIE = "yuntu_lan_session"
# Accept an existing session until it expires. Only issue the new cookie.
LEGACY_COOKIE = "gatemate_session"
LIFETIME = 12 * 3600


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    gender: Literal["unspecified", "female", "male", "other"] = "unspecified"
    prefer: Literal["time", "walk", "wait"] = "time"
    frequency: Literal["unspecified", "first", "occasional", "frequent"] = "unspecified"


class TravelProfilePatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    age: int | None = Field(default=None, ge=1, le=120)
    walk_mps: float | None = Field(default=None, ge=0.5, le=2)
    wheelchair: bool | None = None


class Support(TravelProfilePatch):
    age_group: Literal["under16", "young", "adult", "senior"] | None = None
    pregnant: bool | None = None
    disability: bool | None = None

    def travel_configured(self) -> bool:
        # Include legacy age bands, but reveal nothing about unrelated support data.
        return any(v is not None for v in (self.age_group, self.walk_mps, self.wheelchair))

    def indoor_pace(self) -> float | None:
        """Demo estimate in m/s, kept out of stored data and public responses."""
        if self.walk_mps is not None:  # Explicit values from older clients.
            return self.walk_mps
        if self.wheelchair:
            return 48 / 60
        if self.age_group is None:
            return None  # Let the planner choose its usual route-specific default.
        # Illustrative metres per minute, not a measurement of any traveller.
        metres_per_minute = {"under16": 57, "young": 72, "adult": 68, "senior": 54}
        return metres_per_minute[self.age_group] / 60

    @model_validator(mode="after")
    def derive_group(self):
        # Old profiles only contain the group selected on registration.
        if self.age is not None:
            if self.age < 16:
                self.age_group = "under16"
            elif self.age < 25:
                self.age_group = "young"
            elif self.age < 60:
                self.age_group = "adult"
            else:
                self.age_group = "senior"
        return self


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{3,32}$")
    password: SecretStr = Field(min_length=8, max_length=128)


class Registration(Credentials):
    preferences: Preferences = Field(default_factory=Preferences)
    support: Support = Field(default_factory=Support)


class Unlock(BaseModel):
    key: SecretStr = Field(max_length=256)


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS passengers(
        owner TEXT PRIMARY KEY, user_id TEXT UNIQUE COLLATE NOCASE NOT NULL,
        salt BLOB NOT NULL, verifier BLOB NOT NULL, preferences TEXT NOT NULL, support BLOB NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS web_sessions(
        token TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    )""")
    # Keep guest ciphertext tied to the hashed session token. Logout, account
    # changes and the existing session expiry sweep all revoke it atomically.
    db.execute("""CREATE TABLE IF NOT EXISTS guest_support(
        token TEXT PRIMARY KEY, support BLOB NOT NULL
    ) WITHOUT ROWID""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS clear_guest_support AFTER DELETE ON web_sessions
        BEGIN DELETE FROM guest_support WHERE token=OLD.token; END""")
    db.execute("""CREATE TABLE IF NOT EXISTS login_limits(
        scope TEXT PRIMARY KEY, attempts INTEGER NOT NULL, until_s INTEGER NOT NULL
    )""")


def key_file(db, filename, create=False):
    db_path = Path(db.execute("PRAGMA database_list").fetchone()[2])
    path = db_path.with_name(db_path.name + ".keys") / filename
    if create:
        path.parent.mkdir(mode=0o700, exist_ok=True)
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            pass
        else:
            with os.fdopen(fd, "wb") as out:
                out.write(
                    Fernet.generate_key()
                    if filename == "profiles"
                    else secrets.token_urlsafe(24).encode()
                )
    try:
        return path.read_bytes().strip()
    except OSError as exc:
        raise HTTPException(503, "Local account key unavailable.") from exc


def staff_key(db, create=False):
    configured = os.getenv("RBCC_STAFF_KEY", "").strip()
    if configured:
        if len(configured) < 12:
            raise HTTPException(503, "Configure a staff key of at least 12 characters.")
        return configured.encode()
    return key_file(db, "staff", create)


def support_for(db, owner):
    if owner and owner.startswith("guest-"):
        row = db.execute(
            """SELECT support FROM guest_support JOIN web_sessions USING(token)
               WHERE owner=? AND expires>?""",
            (owner, int(time.time())),
        ).fetchone()
    else:
        row = db.execute("SELECT support FROM passengers WHERE owner=?", (owner,)).fetchone()
    if not row:
        return None
    try:
        data = Fernet(key_file(db, "profiles")).decrypt(row[0])
        return Support.model_validate_json(data)
    except (InvalidToken, ValueError):
        raise HTTPException(
            503, "Cannot read private settings. Check the local account key."
        ) from None


def _encrypt_support(db, profile):
    # Do not silently create a replacement key if an existing store lost its key.
    empty = not db.execute(
        "SELECT 1 FROM passengers UNION ALL SELECT 1 FROM guest_support LIMIT 1"
    ).fetchone()
    try:
        cipher = Fernet(key_file(db, "profiles", create=empty))
        return cipher.encrypt(profile.model_dump_json().encode())
    except (OSError, ValueError):
        raise HTTPException(503, "Cannot save private settings.") from None


def _lan(request):
    return getattr(getattr(request, "state", None), "lan", False) is True


def _require_lan(request: Request):
    # Fail closed if the isolated router was installed without LAN admission.
    if not _lan(request) or request.scope["scheme"] != "http":
        raise HTTPException(403, "请从局域网体验入口访问。")


def usage_peer(request):
    # Only the relay middleware can set this after verifying loopback and host.
    relay = getattr(getattr(request, "state", None), "relay_peer", None)
    return relay or (request.client.host if request.client else None)


def _lan_digest(request, purpose, token=""):
    _require_lan(request)
    if not request.client or not request.client.host:
        raise HTTPException(403, "无法确认访问来源。")
    secret = os.environ.get("RBCC_CAMPUS_CODE", "")
    if len(secret) < 20:
        raise HTTPException(503, "局域网体验暂不可用。")
    # The launcher rotates this secret on every start. Never trust identifying
    # headers or persist the secret, raw token or peer address.
    # A mobile visitor can switch from Wi-Fi to cellular mid-trip. The
    # connector is stable, and the guest token remains unique to this browser.
    peer = usage_peer(request) if purpose == "rate" else request.client.host
    value = f"{purpose}\0{peer}\0{token}"
    return hmac.digest(secret.encode(), value.encode(), "sha256").hex()


def digest(request):
    if _lan(request):
        return _lan_digest(request, "session", request.cookies.get(LAN_COOKIE, ""))
    token = request.cookies.get(COOKIE, request.cookies.get(LEGACY_COOKIE, ""))
    return hashlib.sha256(token.encode()).hexdigest()


def current(db, request):
    row = db.execute(
        "SELECT owner FROM web_sessions WHERE token=? AND expires>?",
        (digest(request), int(time.time())),
    ).fetchone()
    return row[0] if row else None


def issue(db, request, response, owner):
    token = secrets.token_urlsafe(32)
    lan = _lan(request)
    hashed = (
        _lan_digest(request, "session", token)
        if lan
        else hashlib.sha256(token.encode()).hexdigest()
    )
    now = int(time.time())
    db.execute("DELETE FROM web_sessions WHERE token=? OR expires<=?", (digest(request), now))
    db.execute(
        "INSERT INTO web_sessions VALUES(?,?,?)",
        (hashed, owner, now + LIFETIME),
    )
    if not lan and LEGACY_COOKIE in request.cookies:
        response.delete_cookie(LEGACY_COOKIE)
    response.set_cookie(
        LAN_COOKIE if lan else COOKIE,
        token,
        max_age=LIFETIME,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https" or bool(getattr(request.state, "relay_peer", None)),
    )
    return owner


def guest_id():
    return "guest-" + secrets.token_hex(16)


def who(db, owner):
    if not owner:
        return None
    account = db.execute(
        "SELECT user_id,preferences FROM passengers WHERE owner=?", (owner,)
    ).fetchone()
    prefs = Preferences.model_validate_json(account[1]) if account else Preferences()
    return dict(
        user_id=account[0] if account else None,
        guest=not account,
        **prefs.model_dump(),
    )


def password_hash(password, salt):
    return hashlib.scrypt(
        password.get_secret_value().encode(),
        salt=salt,
        n=2**15,
        r=8,
        p=1,
        maxmem=64 * 1024 * 1024,
        dklen=32,
    )


def limit(db, request, operation):
    peer = request.client.host if request.client else "local"
    scope = operation + ":" + (_lan_digest(request, "rate") if _lan(request) else peer)
    now = int(time.time())
    with db:
        db.execute("DELETE FROM login_limits WHERE until_s<=?", (now,))
        db.execute(
            """INSERT INTO login_limits VALUES(?,1,?)
                   ON CONFLICT(scope) DO UPDATE SET attempts=attempts+1""",
            (scope, now + 60),
        )
        count = db.execute("SELECT attempts FROM login_limits WHERE scope=?", (scope,)).fetchone()[
            0
        ]
    if count > 10:
        raise HTTPException(429, "Too many attempts. Try again in a minute.")


def routes(connect, *, staff_enabled=True, lan=False):
    api = APIRouter(prefix="/api", dependencies=[Depends(_require_lan)] if lan else None)

    @api.get("/account")
    def account(request: Request):
        with closing(connect()) as db:
            return who(db, current(db, request))

    @api.get("/account/travel-profile")
    def travel_profile(request: Request):
        with closing(connect()) as db:
            owner = current(db, request)
            if not owner:
                raise HTTPException(401, "会话已过期，请刷新后再试。")
            profile = support_for(db, owner)
            return {"configured": profile is not None and profile.travel_configured()}

    @api.post("/account/travel-profile")
    def update_travel_profile(body: TravelProfilePatch, request: Request):
        with closing(connect()) as db, db:
            # Serialize partial edits from different tabs before reading old values.
            db.execute("BEGIN IMMEDIATE")
            owner = current(db, request)
            if not owner:
                raise HTTPException(401, "会话已过期，请刷新后再试。")
            profile = support_for(db, owner) or Support()
            patch = body.model_dump(exclude_unset=True)
            if "age" in patch and patch["age"] is None:
                patch["age_group"] = None
            updated = Support.model_validate(profile.model_dump() | patch)
            if owner.startswith("guest-"):
                if updated.model_dump(exclude_none=True):
                    db.execute(
                        """INSERT INTO guest_support(token, support) VALUES(?,?)
                           ON CONFLICT(token) DO UPDATE SET support=excluded.support""",
                        (digest(request), _encrypt_support(db, updated)),
                    )
                else:
                    db.execute("DELETE FROM guest_support WHERE token=?", (digest(request),))
            else:
                db.execute(
                    "UPDATE passengers SET support=? WHERE owner=?",
                    (_encrypt_support(db, updated), owner),
                )
            return {"configured": updated.travel_configured()}

    @api.post("/auth/guest")
    def guest(request: Request, response: Response):
        with closing(connect()) as db, db:
            if lan:
                limit(db, request, "lan-guest")
            return who(db, issue(db, request, response, guest_id()))

    @api.post("/auth/logout")
    def logout(request: Request, response: Response):
        with closing(connect()) as db, db:
            db.execute("DELETE FROM web_sessions WHERE token=?", (digest(request),))
            if lan:
                response.delete_cookie(LAN_COOKIE, secure=bool(getattr(request.state, "relay_peer", None)),
                                       httponly=True, samesite="strict")
            else:
                response.delete_cookie(COOKIE)
                if LEGACY_COOKIE in request.cookies:
                    response.delete_cookie(LEGACY_COOKIE)
            return {"ok": True}

    if lan:
        return api

    @api.post("/auth/register")
    def register(body: Registration, request: Request, response: Response):
        with closing(connect()) as db, db:
            limit(db, request, "register")
            owner, salt = secrets.token_hex(16), secrets.token_bytes(16)
            verifier = password_hash(body.password, salt)
            db.execute("BEGIN IMMEDIATE")  # Serialize key creation with guest profile writes.
            if staff_enabled and not os.getenv("RBCC_STAFF_KEY", "").strip():
                staff_key(db, create=True)
            encrypted = _encrypt_support(db, body.support)
            try:
                db.execute(
                    "INSERT INTO passengers VALUES(?,?,?,?,?,?)",
                    (
                        owner,
                        body.user_id,
                        salt,
                        verifier,
                        body.preferences.model_dump_json(),
                        encrypted,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise HTTPException(409, "Choose a different passenger ID.") from exc
            return who(db, issue(db, request, response, owner))

    @api.post("/auth/login")
    def login(body: Credentials, request: Request, response: Response):
        with closing(connect()) as db, db:
            limit(db, request, "login")
            row = db.execute(
                "SELECT owner,salt,verifier FROM passengers WHERE user_id=?", (body.user_id,)
            ).fetchone()
            check = password_hash(body.password, row[1] if row else bytes(16))
            if not row or not secrets.compare_digest(check, row[2]):
                raise HTTPException(401, "Passenger ID or password is incorrect.")
            return who(db, issue(db, request, response, row[0]))

    @api.post("/account/preferences")
    def preferences(body: Preferences, request: Request):
        with closing(connect()) as db, db:
            owner = current(db, request)
            if not db.execute(
                "UPDATE passengers SET preferences=? WHERE owner=?", (body.model_dump_json(), owner)
            ).rowcount:
                raise HTTPException(403, "Sign in with a passenger account.")
            return who(db, owner)

    if not staff_enabled:
        return api

    @api.post("/account/staff")
    def staff(body: Unlock, request: Request):
        with closing(connect()) as db:
            owner = current(db, request)
            if not owner or owner.startswith("guest-"):
                raise HTTPException(403, "Sign in with a passenger account.")
            limit(db, request, "staff")
            key = staff_key(db)
            if not key or not secrets.compare_digest(key, body.key.get_secret_value().encode()):
                raise HTTPException(403, "Staff access denied.")
            # Preserve the legacy staff view without exposing exact age or pace.
            return support_for(db, owner).model_dump(
                include={"age_group", "disability", "pregnant", "wheelchair"}
            )

    return api
