"""First-run write path: creating the one god account from `POST /setup`.

## Why this module exists

`POST /setup` writes the only god account in the tree, and it arrives at the
worst possible moment for SQLite: a brand-new database plus a full library
rescan. The scan holds write locks, so a bare INSERT waits out SQLite's 30 s
busy timeout, raises `OperationalError: database is locked`, and the user gets
a 500 after 30 s and cannot finish setup at all (owner report, 2026-11-28 — the
admin row had to be inserted by hand).

Three guards live here. The third is the setup token (see its own section
below): creating the first account requires a secret that only someone who can
read the server log or the 0600 file next to the database has, so "the `users`
table is empty" is no longer the only thing standing between a LAN client and
the god account. The other two serve the same property: whatever the outcome,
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
import hmac
import os
import secrets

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

# ── Setup token: proof the caller can read the server's own state ────────
#
# `POST /setup` is unauthenticated by construction (there is no user yet), and
# "the `users` table is empty" is not proof that the caller is the person who
# installed the server: any client that can reach a not-yet-configured instance
# could create the one god account. The fix is a secret the CLIENT cannot get
# from the network: generated server-side on first use of the setup page,
# written to the log and to a 0600 file next to the database. Whoever installs
# reads one of those; a random LAN client cannot.
#
# Arithmetic: `secrets.token_urlsafe(SETUP_TOKEN_BYTES)` = 24 random bytes =
# 192 bits ≈ 6.3 × 10^57. Even at 10^6 guesses/s that is 2 × 10^44 years, so
# the token is not brute-forceable over the lifetime of the window, and the
# window itself closes when the account is created (the file is removed).

#: 24 bytes → 32 urlsafe characters → 192 bits of entropy.
SETUP_TOKEN_BYTES = 24

#: File next to `MediaVaultDataBase.db`; the name is not a secret, the 0600
#: permission and the random contents are.
SETUP_TOKEN_FILENAME = 'setup_token'

#: Anything shorter than this is a truncated/partial file, not a token.
SETUP_TOKEN_MIN_LEN = 24


def _setup_token_path() -> str:
    """`<db dir>/setup_token`. Read `config._DB_DIR` at CALL time.

    Importing it at module load would freeze the value before `tests/conftest.py`
    redirects the paths (and before `run.py` has created the directory), so the
    lookup stays dynamic on purpose.
    """
    from .. import config

    return os.path.join(config._DB_DIR, SETUP_TOKEN_FILENAME)


def _read_setup_token(path: str) -> str | None:
    try:
        with open(path, encoding='ascii') as f:
            token = f.read().strip()
    except (OSError, UnicodeDecodeError):
        return None
    return token if len(token) >= SETUP_TOKEN_MIN_LEN else None


def ensure_setup_token() -> str:
    """Return the setup token, generating + logging + persisting it on first use.

    Idempotent and race-safe enough for its one real caller: `O_EXCL` decides
    which concurrent first request writes, the loser reads the winner's file.
    The log line is the delivery channel the person installing reads; it uses a
    key (`setup_token`) that `logging_setup.redact_secrets` does NOT blank
    (`token`/`secret` keys are redacted, `setup_token` is not).
    """
    path = _setup_token_path()
    token = _read_setup_token(path)
    if token is not None:
        return token

    token = secrets.token_urlsafe(SETUP_TOKEN_BYTES)
    with contextlib.suppress(OSError):
        os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        # Another request created it first. Read theirs; an empty/partial file
        # (crash between create and write) is taken over instead of deadlocking.
        token = _read_setup_token(path)
        if token is not None:
            return token
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='ascii') as f:
        f.write(token + '\n')
    # `O_CREAT` mode is masked by umask; chmod makes 0600 unconditional.
    with contextlib.suppress(OSError):
        os.chmod(path, 0o600)
    log.info(
        'setup token generated — required to create the first account',
        setup_token=token,
        path=path,
    )
    return token


def setup_token_matches(supplied: str | None) -> bool:
    """Constant-time check of a caller-supplied token against the stored one.

    A missing file is generated (and logged) before the comparison, so a client
    that POSTs without ever loading `/setup` is rejected while the person who
    reads the log can retry with the printed value.
    """
    if not supplied:
        return False
    expected = ensure_setup_token()
    return hmac.compare_digest(
        str(supplied).encode('utf-8', 'replace'),
        expected.encode('utf-8', 'replace'),
    )


# ── Installer identity: кто именно стоит перед сервером ────────────────────
#
# Токен — это «я устанавливал сервер». Но токен не единственный способ это
# доказать, и наивная проверка «пир — это loopback» обманывается прокси на
# той же машине: его клиенты приходят с адреса 127.0.0.1. Поэтому «локальный»
# здесь означает ВСЕ ТРИ условия сразу:
#
#   1. сокет на loopback;
#   2. НИ ОДНОГО заголовка, который ставит прокси (иначе перед нами прокси,
#      а не конечный клиент);
#   3. Host — loopback-литерал (адрес, по которому обратились именно к этой
#      машине, а не имя публичного домена, которое прокси подставил).
#
# Всё, что не прошло эту проверку, обязано предъявить токен.

#: Заголовки, которые оставляет прокси. Их наличие означает «пир — это прокси,
#: а за ним может быть кто угодно», поэтому loopback-пир перестаёт быть
#: доказательством локальности.
PROXY_EVIDENCE_HEADERS: tuple[str, ...] = (
    'x-forwarded-for',
    'x-real-ip',
    'forwarded',
    'x-forwarded-host',
)

#: Host-заголовок, который доказывает обращение к самой машине. Ровно эти
#: три литерала: `127.0.0.1`, `localhost`, `[::1]`.
LOOPBACK_HOST_LITERALS: frozenset[str] = frozenset({'127.0.0.1', 'localhost', '::1'})

#: Хост, который подставляет Starlette's TestClient (in-process транспорт).
#: Сокета за ним нет вообще, поэтому прокси там невозможен, а в production
#: этот хост не встречается: Granian/Uvicorn всегда пишут реальный адрес
#: пира, и подделать его извне нельзя.
IN_PROCESS_TRANSPORT_HOSTS: frozenset[str] = frozenset({'testclient'})

#: Каналы доставки токена (те же, что у `POST /setup`).
SETUP_TOKEN_FIELD = 'setup_token'
SETUP_TOKEN_HEADER = 'x-setup-token'
SETUP_TOKEN_COOKIE = 'setup_token'
SETUP_TOKEN_QUERY = 'token'
SETUP_TOKEN_MAX_LEN = 256


def has_proxy_evidence(request) -> bool:
    """Есть ли в запросе следы прокси перед сервером?"""
    headers = getattr(request, 'headers', None)
    if headers is None:
        return False
    return any(headers.get(name) for name in PROXY_EVIDENCE_HEADERS)


def host_is_loopback_literal(value: str | None) -> bool:
    """`Host` — именно loopback-литерал (порт отбрасывается).

    `127.0.0.1:5050` → да; `localhost:5050` → да; `[::1]:5050` → да;
    `mediavault.lan:5050` → нет (это публичное имя, за ним может стоять
    прокси, и клиент чужой).
    """
    if not value:
        return False
    host = str(value).strip().lower()
    if not host:
        return False
    if host.startswith('['):
        end = host.find(']')
        if end == -1:
            return False
        literal = host[1:end]
        rest = host[end + 1:]
        if rest and not rest.startswith(':'):
            return False
    elif ':' in host:
        literal = host.rsplit(':', 1)[0]
    else:
        literal = host
    return literal in LOOPBACK_HOST_LITERALS


def client_is_direct_local(request) -> bool:
    """Прямое локальное соединение? (сокет + отсутствие прокси + loopback Host)

    `True` означает «этот запрос пришёл с этой машины напрямую», то есть его
    автор — человек, сидящий за терминалом. Всё остальное (LAN-клиент,
    прокси, публичный адрес) обязано предъявить токен установки.
    """
    client = getattr(request, 'client', None)
    peer = str(client.host) if client is not None and client.host else ''
    if has_proxy_evidence(request):
        # Пир может быть прокси: локальность пира ничего не значит.
        return False
    if peer in IN_PROCESS_TRANSPORT_HOSTS:
        # Транспорт без сокета (тесты): прокси там невозможен.
        return True
    try:
        import ipaddress

        if not ipaddress.ip_address(peer).is_loopback:
            return False
    except ValueError:
        return False
    return host_is_loopback_literal(getattr(request, 'headers', {}).get('host'))


def supplied_setup_token(request, data: dict | None = None) -> str | None:
    """Токен, который предъявил звонящий (тело / заголовок / cookie / query)."""
    candidates = [
        (data or {}).get(SETUP_TOKEN_FIELD) if isinstance(data, dict) else None,
        request.headers.get(SETUP_TOKEN_HEADER),
        request.cookies.get(SETUP_TOKEN_COOKIE),
        request.query_params.get(SETUP_TOKEN_QUERY),
    ]
    for value in candidates:
        if value:
            text_value = str(value).strip()
            if text_value:
                return text_value[:SETUP_TOKEN_MAX_LEN]
    return None


def setup_token_proven(request, data: dict | None = None) -> bool:
    """Предъявлен ли верный токен установки?"""
    return setup_token_matches(supplied_setup_token(request, data))


def clear_setup_token() -> None:
    """Remove the token once it has no more work to do (account exists)."""
    path = _setup_token_path()
    try:
        os.unlink(path)
    except FileNotFoundError:
        return
    except OSError as exc:  # pragma: no cover - permission problems are not fatal
        log.warning('setup token file could not be removed', path=path, error=exc)
        return
    log.info('setup token cleared', path=path)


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
