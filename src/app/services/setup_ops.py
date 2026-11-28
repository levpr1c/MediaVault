"""First-run write path: creating the one god account from `POST /setup`.

## Why this module exists

`POST /setup` writes the only god account in the tree, and it arrives at the
worst possible moment for SQLite: a brand-new database plus a full library
rescan. The scan holds write locks, so a bare INSERT waits out SQLite's 30 s
busy timeout, raises `OperationalError: database is locked`, and the user gets
a 500 after 30 s and cannot finish setup at all (owner report, 2026-11-28 — the
admin row had to be inserted by hand).

Two guards live here, and both serve the same property: whatever the outcome,
the response must be TRUE — either the user exists, or the answer says it does
not.

1. **Bounded retry.** `SETUP_ATTEMPTS` attempts, each with
   `SETUP_BUSY_TIMEOUT_MS` of SQLite busy-wait, separated by
   `SETUP_BACKOFF_SECONDS`. Worst case ≈ 3 × 20 s + 7 s = **67 s**: longer than
   the 30 s that used to fail, short enough that a browser request still
   finishes, and enough to ride out the short write bursts a scan produces.
   A scan that holds the lock longer than that is answered honestly with
   `SETUP_STATUS_BUSY` (the route turns it into a 503), never a traceback.
   The per-attempt busy-wait is lowered through `PRAGMA busy_timeout` because
   the engine's global value is 30 s (`database.py:144`); 20 s per attempt is
   two thirds of it and is restored to 30 s in `finally` so the pooled
   connection is handed back unchanged.

2. **Atomic check-then-insert.** The insert is a single statement —
   `INSERT … SELECT … WHERE NOT EXISTS (SELECT 1 FROM users)` — so the
   "is `users` empty?" test and the write happen under ONE write lock. Two
   concurrent submits (double click, two tabs) can no longer both see an empty
   table: exactly one inserts a row, the other inserts zero rows and is told
   "already set up".

Nothing here decides HTTP shapes; `routes/misc.py` owns those.
"""

from __future__ import annotations

import asyncio
import contextlib

from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

#: Row was written by this call.
SETUP_STATUS_CREATED = 'created'
#: `users` was not empty — someone else (another tab / an earlier attempt)
#: already created the account. Not an error.
SETUP_STATUS_EXISTS = 'exists'
#: Every attempt hit a locked database. Nothing was written.
SETUP_STATUS_BUSY = 'busy'

#: Attempts, not retries: 3 attempts = at most 2 sleeps.
SETUP_ATTEMPTS = 3

#: Busy-wait per attempt. The engine default is 30 s (database.py's connect
#: listener); 20 s × 3 attempts + backoff ≈ 67 s total.
SETUP_BUSY_TIMEOUT_MS = 20_000

#: Sleep between attempts; the last entry repeats if attempts ever grow.
SETUP_BACKOFF_SECONDS = (2.0, 5.0)

#: SQLite's text for "the write lock is held elsewhere". Both spellings occur:
#: "database is locked" for the DB file, "database table is locked" for a
#: locked table in shared-cache mode.
_BUSY_MARKERS = (
    'database is locked',
    'database table is locked',
    'database schema is locked',
    'database is busy',
)


def _is_busy(exc: OperationalError) -> bool:
    """Does this OperationalError mean "another writer holds the lock"?"""
    message = str(getattr(exc, 'orig', None) or exc).lower()
    return any(marker in message for marker in _BUSY_MARKERS)


def _backoff(attempt: int) -> float:
    """Delay after failed `attempt` (1-based); tolerates a shortened tuple."""
    if not SETUP_BACKOFF_SECONDS:
        return 0.0
    return SETUP_BACKOFF_SECONDS[min(attempt - 1, len(SETUP_BACKOFF_SECONDS) - 1)]


async def _insert_first_user(username: str, password_hash: str, permissions: str) -> bool:
    """One transactional attempt. True = row inserted, False = users was not empty.

    Raises `OperationalError` unchanged so the caller can tell "busy" from a
    real failure; the session/connection is restored either way.
    """
    async with get_async_session() as session:
        try:
            # Per-attempt busy-wait: the engine's is 30 s, which alone is the
            # window that used to blow up the request.
            await session.execute(text(f'PRAGMA busy_timeout = {int(SETUP_BUSY_TIMEOUT_MS)}'))
            result = await session.execute(
                text(
                    'INSERT INTO users (username, password_hash, role, permissions) '
                    'SELECT :u, :p, :role, :perms '
                    'WHERE NOT EXISTS (SELECT 1 FROM users)'
                ),
                {'u': username, 'p': password_hash, 'role': 'god', 'perms': permissions},
            )
            inserted = (result.rowcount or 0) > 0
            await session.commit()
            return inserted
        finally:
            # A failed statement leaves the session needing rollback before it
            # will accept another statement — so roll back first, THEN restore
            # the pragma, or the pooled connection would keep 20 s for every
            # later caller. Both are best-effort: the caller's outcome (busy /
            # created) is already decided.
            with contextlib.suppress(Exception):
                await session.rollback()
            with contextlib.suppress(Exception):
                await session.execute(text('PRAGMA busy_timeout = 30000'))


async def create_first_god(username: str, password_hash: str, permissions: str) -> str:
    """Create the first god account, retrying a locked database a bounded number of times.

    Returns one of `SETUP_STATUS_CREATED` / `SETUP_STATUS_EXISTS` /
    `SETUP_STATUS_BUSY`. An `OperationalError` that is NOT a lock (corrupt
    file, missing table) propagates: that is a different failure and must not
    be reported as "busy, retry".
    """
    for attempt in range(1, SETUP_ATTEMPTS + 1):
        try:
            inserted = await _insert_first_user(username, password_hash, permissions)
        except OperationalError as exc:
            if not _is_busy(exc):
                raise
            if attempt >= SETUP_ATTEMPTS:
                log.error(
                    'setup: database stayed locked — god account NOT created',
                    username=username,
                    attempts=attempt,
                )
                return SETUP_STATUS_BUSY
            delay = _backoff(attempt)
            log.warning(
                'setup: database locked, retrying',
                username=username,
                attempt=attempt,
                delay_s=delay,
            )
            await asyncio.sleep(delay)
            continue
        if inserted:
            return SETUP_STATUS_CREATED
        log.info('setup: account already exists — no second row written', username=username)
        return SETUP_STATUS_EXISTS
    return SETUP_STATUS_BUSY
