"""Reserve campus model calls before dispatch, across workers sharing one SQLite DB."""

import hmac
import os
import sqlite3
from contextlib import closing
from time import time
from typing import Literal

from fastapi import HTTPException

from . import accounts

# Each tuple is (all passengers per China day, per passenger per China day,
# per passenger over the last 60 seconds). A failed upstream attempt still counts.
DEFAULTS = {"chat": (300, 30, 12), "ticket": (40, 3, 1)}
LIMITS = ("DAILY_LIMIT", "USER_DAILY_LIMIT", "USER_MINUTE_LIMIT")
DAY, UTC8 = 86_400, 8 * 3600


class Blocked(Exception):
    """Only display fixed messages. Never expose database or configuration errors."""

    def __init__(self, message="暂时无法核验校园试用额度", retry_after=None):
        super().__init__(message)
        self.retry_after = retry_after


class Budget:
    """One trusted request identity. Never depend on a client-supplied passenger ID."""

    def __init__(self, connect, owner, request):
        self.connect = connect
        # Repeated guest sign-ins from the same peer share one budget.
        if owner and owner.startswith("guest-"):
            peer = accounts.usage_peer(request)
            self._subject = "guest/" + peer if peer else None
        else:
            self._subject = "account/" + owner if owner else None

    def digest(self, db):
        if not self._subject:
            raise Blocked()
        # A plain SHA-256 of an IP address can be enumerated. Keep the HMAC
        # secret outside the database and stable across workers and restarts.
        empty = db.execute("SELECT 1 FROM model_usage LIMIT 1").fetchone() is None
        key = accounts.key_file(db, "usage", create=empty)
        if len(key) < 32:
            raise Blocked()
        return hmac.digest(key, self._subject.encode(), "sha256")


def _limits(kind):
    values = []
    for suffix, default in zip(LIMITS, DEFAULTS[kind]):
        raw = os.getenv(f"RBCC_{kind.upper()}_{suffix}", str(default)).strip()
        if not raw.isascii() or not raw.isdecimal():
            raise Blocked()
        values.append(int(raw))
    return values


def enabled(kind: Literal["chat", "ticket"]) -> bool:
    """Advertise only enabled features. Dispatch still has to reserve each call."""
    if os.getenv("RBCC_CAMPUS") != "1":
        return True
    try:
        return all(_limits(kind))
    except (Blocked, ValueError):
        return False


def reserve(kind: Literal["chat", "ticket"], budget: Budget | None):
    """A short writer transaction. No connection survives the return to the caller."""
    if os.getenv("RBCC_CAMPUS") != "1":
        return
    if budget is None:
        raise Blocked()
    try:
        global_limit, daily_limit, minute_limit = _limits(kind)
        with closing(budget.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time())
            midnight = (now + UTC8) // DAY * DAY - UTC8
            db.execute("""CREATE TABLE IF NOT EXISTS model_usage(
                kind TEXT NOT NULL, period TEXT NOT NULL, subject BLOB NOT NULL,
                start_s INTEGER NOT NULL, calls INTEGER NOT NULL CHECK(calls > 0),
                PRIMARY KEY(kind, period, subject, start_s)) WITHOUT ROWID""")
            # Only aggregate counters: no request content, IPs, owner IDs or tokens.
            db.execute(
                """DELETE FROM model_usage WHERE (period='day' AND start_s < ?)
                   OR (period='second' AND start_s <= ?)""",
                (midnight, now - 60),
            )
            subject = budget.digest(db)
            total, personal = db.execute(
                """SELECT TOTAL(calls), TOTAL(CASE WHEN subject=? THEN calls END)
                   FROM model_usage WHERE kind=? AND period='day'""",
                (subject, kind),
            ).fetchone()
            if total >= global_limit or personal >= daily_limit:
                raise Blocked("今日校园试用额度已用完", midnight + DAY - now)
            recent, first = db.execute(
                """SELECT TOTAL(calls), MIN(start_s) FROM model_usage
                   WHERE kind=? AND period='second' AND subject=?""",
                (kind, subject),
            ).fetchone()
            if recent >= minute_limit:
                raise Blocked("校园试用请求过于频繁", (first or now) + 60 - now)
            db.executemany(
                """INSERT INTO model_usage VALUES(?,?,?,?,1)
                   ON CONFLICT(kind, period, subject, start_s) DO UPDATE SET calls=calls+1""",
                [(kind, "day", subject, midnight), (kind, "second", subject, now)],
            )
    except (sqlite3.Error, OSError, HTTPException, ValueError):
        # A missing key, busy DB or invalid limit must not enable unmetered calls.
        raise Blocked() from None
