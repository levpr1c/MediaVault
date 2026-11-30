"""Artist feed — the NETWORK half: newest posts for one artist tag.

``services/artist_feeds.py`` answers "where is the boundary"; this module reads
the outside world from that boundary and emits ONE page of posts merged across
sources, newest first. Nothing here creates a feed or writes a row: the page
refetches on return and on a per-card refresh, so the whole module is a read.

## What is reused, and what is therefore not written here

Six sites, three existing clients, zero new HTTP:

* ``danbooru`` / ``rule34`` — ``backends.search_tags`` → ``ApiRawBackend.search``
  (``_search_danbooru`` / ``_search_rule34``), which already carries the
  rule34 ``user_id``/``api_key`` query params and the per-site limits.
* ``e621`` / ``gelbooru`` / ``realbooru`` — ``services.booru_client`` clients.
  They are synchronous (they own a token-bucket limiter that sleeps), so they
  run in a DEDICATED, bounded thread pool (``FEED_THREAD_LIMIT`` workers, a
  matching admission semaphore acquired before dispatch): a timed-out call
  cannot exhaust the shared default executor, because ``wait_for`` cannot kill
  a running thread.
* ``yandere`` — ``backends.yandere.factory.get_yandere_client`` (async, owns its
  session; the caller closes it).

Site identity is the frozen registry in ``sources/``: an id it does not know is
reported per source, never guessed.

## How each source is cut at the boundary

Measured capabilities, not re-derived here:

* **server-side date filter** — ``danbooru`` / ``e621`` / ``yandere`` accept a
  ``date:>=YYYY-MM-DD`` metatag. The server does the cut and its answer is
  trusted; the page ends when a page comes back short.
* **client-side stop** — ``rule34`` / ``gelbooru`` / ``realbooru`` have no date
  filter. They are paged newest-first and the walk STOPS as soon as a post's own
  date is ``<= boundary.post_date``. That is the rule that fixes «после моих
  файлов ещё пять страниц»: the page the owner already owns is not re-read.
* **no date at all** — a post without a date is kept (``date_known: false``) and
  never used as a stop signal; the count is reported in ``per_source`` so the
  page can say why it cannot stop there.

## The cursor

Opaque to the client: urlsafe-base64 of ``{v, sources: {site: {page, offset}},
last}``. ``page`` is 1-based for every site (the DAPI ``pid`` is derived at
request time), ``offset`` is how many posts of that page the previous call
already emitted, and ``last`` is the date of the last emitted post. The next
call therefore continues where each source stopped — it re-reads at most the
last page of a source, never page 1 of everything.

## The wall (``wall_posts``)

The same per-source fetchers and the same date-merge serve the mixed wall: several
selected tags (artist / copyright / character) whose posts MIX instead of filtering
each other, each tag cut at its OWN library boundary. One request per
``(tag, source)`` pair — no site can OR tags in one query — so the per-page request
count is ``active_tags × sources`` (plus bounded refills); see ``wall_posts``.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

from sqlalchemy import text

from sources import get as get_source

from .. import state as _state
from ..config import API_DELAY, load_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from .artist_feeds import (
    DEFAULT_KIND,
    MAX_TAG_LENGTH,
    boundary_payload,
    list_feeds,
    normalize_tag,
    tag_kinds,
    tag_stats,
)
from .search_v2 import parse_created_at

log = get_logger(__name__)

#: The page's default when it sends no ``sources=``.
DEFAULT_SOURCES = ('danbooru', 'rule34')

#: Sites this endpoint knows how to read. The registry decides identity; this
#: table only says which registry entries have an adapter here.
SUPPORTED_SOURCES = frozenset(
    {'danbooru', 'e621', 'yandere', 'gelbooru', 'realbooru', 'rule34'}
)

#: Sites whose API accepts a server-side ``date:>=`` metatag (measured table).
SERVER_DATE_SOURCES = frozenset({'danbooru', 'e621', 'yandere'})

#: Sites with no date filter: newest-first paging plus a LOCAL stop.
CLIENT_STOP_SOURCES = frozenset({'rule34', 'gelbooru', 'realbooru'})

#: What one request to each site may ask for. Mirrors the clients' own clamps;
#: ``api_raw`` hardcodes 100 for both of its search paths.
SOURCE_PAGE_CAPS = {
    'danbooru': 200,
    'e621': 75,
    'yandere': 100,
    'gelbooru': 200,
    'realbooru': 200,
    'rule34': 100,
}

DEFAULT_LIMIT = 24
MAX_LIMIT = 100

#: One page may walk at most this many pages PER SOURCE beyond the one it
#: already sits on. Bounds the wall-clock of a single request; the cursor
#: carries the rest to the next call.
MAX_PAGES_PER_REQUEST = 2

#: Hard ceiling for one source's HTTP work. A dead site answers ``{ok:false}``
#: in this many seconds while the other sources still render.
SOURCE_TIMEOUT = 20.0

#: The three SYNCHRONOUS sites (``e621`` / ``gelbooru`` / ``realbooru``) block
#: inside ``client.search`` — they own a token bucket that sleeps. They run in a
#: worker thread, and ``asyncio.wait_for`` CANNOT stop a thread it already
#: started: a timed-out call keeps burning a worker. A wall request fans out to
#: ``tags × sources`` pairs (``MAX_WALL_TAGS`` × 6 = 48), so an unbounded
#: dispatch would let one search-authorized reader fill the shared default pool
#: with abandoned work.
#:
#: One slot per supported site (6) is the bound: a normal six-source wall still
#: dispatches every blocking site immediately, while no seventh feed thread can
#: exist — pool-wide, for every request at once.
FEED_THREAD_LIMIT = len(SUPPORTED_SOURCES)

#: Dedicated pool for the blocking feed calls, so their abandoned work never
#: occupies the shared default executor.
_feed_executor = ThreadPoolExecutor(
    max_workers=FEED_THREAD_LIMIT,
    thread_name_prefix='artist-feed',
)

#: One admission gate per running loop (a module-level ``asyncio.Semaphore``
#: would bind to whichever loop touched it first). ``asyncio`` objects are not
#: transferable across loops, and the test suite builds one per test.
_feed_gates: dict[object, asyncio.Semaphore] = {}


def _feed_gate() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    gate = _feed_gates.get(loop)
    if gate is None:
        gate = asyncio.Semaphore(FEED_THREAD_LIMIT)
        _feed_gates[loop] = gate
    return gate


async def _run_blocking_feed(fn, *args):
    """Run one blocking feed call in the dedicated, bounded thread pool.

    The semaphore is acquired BEFORE ``run_in_executor``: a request that times
    out while waiting here is cancelled having dispatched no thread at all. The
    slot is released from the future's done-callback — when the thread really
    finishes — not when the awaiting coroutine is cancelled, because
    ``wait_for`` cannot cancel a running thread. ``shield`` keeps the caller's
    cancellation from cancelling the inner future (which would release the slot
    early while the thread still runs).
    """
    gate = _feed_gate()
    await gate.acquire()
    loop = asyncio.get_running_loop()
    try:
        future = loop.run_in_executor(_feed_executor, fn, *args)
    except BaseException:
        gate.release()
        raise

    def _release(_future) -> None:
        try:
            loop.call_soon_threadsafe(gate.release)
        except RuntimeError:  # the loop closed under a still-running thread
            pass

    future.add_done_callback(_release)
    return await asyncio.shield(future)

#: Cached per (tag, sources, cursor, limit) in the shared ``state.api_cache``
#: (5-minute TTL, cleared on a settings write — the same cache tagfetch uses).
CACHE_PREFIX = 'artistfeed'

#: The wall («Что нового» as ONE mixed wall of tags) honours at most this many
#: tags per request. It is the fan-out bound, and it is a real cost: every
#: active tag costs one request PER SOURCE, because no supported site can OR
#: several tags in one query (see ``wall_posts``).
MAX_WALL_TAGS = 8

#: Wall pages live in the SAME ``state.api_cache`` under their own prefix, so a
#: settings write clears them together with the per-artist pages.
WALL_CACHE_PREFIX = 'artistwall'

#: Cursor pair separator. Tag names never contain U+001F, and the flat
#: ``{site<US>tag: {page, offset}}`` map keeps the wall on the SAME cursor
#: encoder/decoder as one artist's feed — a wall cursor is not a second format.
_WALL_KEY_SEP = '\x1f'

#: ``files.name`` convention: a downloaded file starts with the post's md5.
_LOCAL_NAME_WIDTH = 32
_MD5_RE = re.compile(r'(?<![0-9a-fA-F])([0-9a-fA-F]{32})(?![0-9a-fA-F])')

_PAGE_URL = {
    'danbooru': 'https://danbooru.donmai.us/posts/{id}',
    'e621': 'https://e621.net/posts/{id}',
    'yandere': 'https://yande.re/post/show/{id}',
    'gelbooru': 'https://gelbooru.com/index.php?page=post&s=view&id={id}',
    'realbooru': 'https://realbooru.com/index.php?page=post&s=view&id={id}',
    'rule34': 'https://rule34.xxx/index.php?page=post&s=view&id={id}',
}


class _SourceRefused(Exception):
    """A source that must not even be asked (missing credentials)."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


# ── Pure helpers (unit-tested without HTTP or a DB) ────────────────────────


def page_url(source: str, post_id: object) -> str:
    """The human page for a post, or '' for a site this table does not know."""
    template = _PAGE_URL.get(source)
    return template.format(id=post_id) if template else ''


def md5_from_url(url: object) -> str | None:
    """The 32-hex digest embedded in a file URL, or None.

    Every site puts the post's md5 in its file URL (``/original/ab/cd/<md5>.png``,
    ``/image/<md5>/name.png``, ``/data/ab/cd/<md5>.png``), which is what makes an
    owner's download identifiable even when the row predates ``post_id``.
    """
    match = _MD5_RE.search(str(url or ''))
    return match.group(1).lower() if match else None


def _post(
    source: str,
    post_id: object,
    post_date: object,
    *,
    thumb: object = '',
    file_url: object = '',
    tags: object = '',
) -> dict:
    """One wire post in the page's contract shape.

    ``post_date`` is epoch seconds or ``None`` — never 0 and never a guess.
    ``date_known`` is derived from the same value, so the two can never
    disagree. ``tags`` is the source's own space-separated tag string.
    """
    date = int(post_date) if post_date else 0
    pid = str(post_id or '').strip()
    return {
        'id': pid,
        'source': source,
        'post_date': date or None,
        'thumb': str(thumb or ''),
        'file_url': str(file_url or ''),
        'page_url': page_url(source, pid),
        'tags': ' '.join(tags) if isinstance(tags, (list, tuple)) else str(tags or ''),
        'already_local': False,
        'date_known': bool(date),
    }


def _source_date(raw: dict) -> object:
    """The date a post carries, from the FIELD THAT SOURCE ACTUALLY SENDS.

    Measured 2026-11-10 against the live API with the owner's key: Rule34's
    DAPI JSON has **no `created_at` at all** — its keys are `id`, `change`,
    `hash`, `file_url`, `preview_url`, `sample_url`, `rating`, `width`, … So the
    first version of this module read `created_at`, got `''`, and reported
    `undated: 100` for every rule34 page. With no dates the client-side stop can
    never fire, which is the entire mechanism that keeps «пять лишних страниц»
    from coming back.

    `change` is the post's last-modified stamp, not its publication date. The
    owner accepted that explicitly («последние изменения файла — можно
    использовать»), and `content_search_download.py` already falls back to
    `changed_at`/`change` for exactly this reason — this is the same rule, in the
    second place that reads these payloads.

    Order matters: `created_at` first (danbooru/e621/yandere really send it),
    `change` only when it is absent.
    """
    for key in ('created_at', 'changed_at', 'change', 'cid'):
        value = raw.get(key)
        if value not in (None, '', 0, '0'):
            return value
    return None


def _from_api_raw(source: str, raw: dict) -> dict:
    """Map an ``ApiRawBackend.search`` result (danbooru / rule34)."""
    file_url = raw.get('file_url') or raw.get('sample_url') or ''
    return _post(
        source,
        raw.get('id'),
        parse_created_at(_source_date(raw)),
        thumb=raw.get('preview_url') or raw.get('sample_url') or file_url,
        file_url=file_url,
        tags=raw.get('tags') or (),
    )


def _from_booru_client(source: str, raw: dict) -> dict:
    """Map a ``services.booru_client`` result (e621 / gelbooru / realbooru)."""
    file_url = raw.get('image_url') or ''
    return _post(
        source,
        raw.get('id'),
        parse_created_at(_source_date(raw)),
        thumb=raw.get('preview_url') or file_url,
        file_url=file_url,
        tags=raw.get('tags') or (),
    )


def _from_yandere(post: object) -> dict:
    """Map a ``backends.yandere`` model (``created_at`` is already epoch)."""
    return _post(
        'yandere',
        getattr(post, 'id', ''),
        getattr(post, 'created_at', 0),
        thumb=getattr(post, 'preview_url', '') or getattr(post, 'sample_url', ''),
        file_url=getattr(post, 'file_url', '') or getattr(post, 'jpeg_url', ''),
        tags=getattr(post, 'tags', ()) or (),
    )


def local_stop(posts: list[dict], boundary_date: int | None) -> tuple[list[dict], bool, int]:
    """Apply the client-side stop to ONE newest-first page. Pure.

    Returns ``(kept, stopped, undated)``:

    * ``kept`` — posts newer than the boundary; an undated post is always kept
      (there is nothing to compare, and dropping it would be inventing a date);
    * ``stopped`` — at least one DATED post on this page is at/below the
      boundary, so the next page starts inside the owner's library and the walk
      must not continue;
    * ``undated`` — how many kept posts carry no date, so ``per_source`` can say
      that this site could not be stopped by a date.
    """
    if boundary_date is None:
        return list(posts), False, sum(1 for post in posts if not post['date_known'])
    kept: list[dict] = []
    undated = 0
    stopped = False
    for post in posts:
        if not post['date_known']:
            kept.append(post)
            undated += 1
            continue
        if post['post_date'] <= boundary_date:
            stopped = True
            continue
        kept.append(post)
    return kept, stopped, undated


def _sort_key(post: dict) -> tuple:
    """Newest first; an undated post sorts after every dated one."""
    return (1 if post['date_known'] else 0, post['post_date'] or 0, post['id'])


def _cursor_state(raw: dict | None) -> dict[str, dict] | None:
    """Normalise a decoded cursor's per-source state, or None if unusable."""
    if raw is None:
        return None
    sources = raw.get('sources')
    if not isinstance(sources, dict):
        raise ValueError('cursor has no sources')
    cleaned: dict[str, dict] = {}
    for site, state in sources.items():
        if not isinstance(state, dict):
            raise ValueError('cursor source state is not an object')
        try:
            page = int(state.get('page', 1))
            offset = int(state.get('offset', 0))
        except (TypeError, ValueError) as exc:
            raise ValueError('cursor page/offset is not a number') from exc
        if page < 1 or offset < 0 or page > 10_000 or offset > 1_000:
            raise ValueError('cursor page/offset out of range')
        cleaned[str(site)] = {'page': page, 'offset': offset}
    return cleaned


def decode_cursor(cursor: str) -> dict:
    """Opaque cursor → ``{sources, requested, boundary, last}``.

    Raises ``ValueError`` for anything that is not our own base64 JSON — the
    route turns that into ``{'error': 'invalid_cursor'}``.
    """
    token = str(cursor or '').strip()
    if not token:
        raise ValueError('empty cursor')
    padded = token + '=' * (-len(token) % 4)
    try:
        raw = base64.urlsafe_b64decode(padded.encode('ascii'))
        data = json.loads(raw.decode('utf-8'))
    except (binascii.Error, UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
        raise ValueError('cursor is not base64 JSON') from exc
    if not isinstance(data, dict):
        raise ValueError('cursor is not an object')
    states = _cursor_state(data)
    requested = data.get('requested')
    return {
        'sources': states or {},
        'requested': [str(site) for site in requested] if isinstance(requested, list) else [],
        'boundary': data.get('boundary') if isinstance(data.get('boundary'), int) else None,
        'last': data.get('last') if isinstance(data.get('last'), int) else None,
    }


def encode_cursor(states: dict[str, dict], last_date: int | None,
                  requested: list[str] | None = None,
                  boundary_date: int | None = None) -> str:
    """Per-source continuation + the fallback boundary, urlsafe-base64.

    ``requested`` names every source the call asked for, so a finished source
    (absent from ``states``) is never mistaken for a brand-new one.
    ``boundary_date`` is the SOURCE-derived fallback used when the library had
    no dated file — the next page must keep cutting at the same point.
    """
    payload = {
        'v': 1,
        'sources': states,
        'requested': list(requested or []),
        'boundary': boundary_date,
        'last': last_date,
    }
    raw = json.dumps(payload, separators=(',', ':'), sort_keys=True).encode('utf-8')
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def _iso_day(epoch: int) -> str:
    return datetime.fromtimestamp(int(epoch), UTC).strftime('%Y-%m-%d')


def _requested_size(site: str, limit: int) -> int:
    """How many posts the actual client was asked for (its own clamp wins)."""
    cap = SOURCE_PAGE_CAPS.get(site, MAX_LIMIT)
    if site in ('danbooru', 'rule34'):
        # api_raw hardcodes limit=100 on both search paths.
        return min(100, cap)
    return max(1, min(limit, cap))


def _reason_for(exc: BaseException) -> str:
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return 'timeout'
    text_value = str(exc).strip()
    if isinstance(exc, PermissionError):
        return 'no_credentials'
    return text_value[:80] if text_value else 'network_error'


# ── Caching (shared with tagfetch: state.api_cache) ────────────────────────


def clear_feed_cache() -> None:
    """Drop cached feed pages (tests, and any library change).

    Uses the shared ``state.api_cache`` on purpose: a settings write already
    clears it in place (``settings_ops.apply_settings_update``), so a changed
    credential is not served from a stale page.
    """
    _state.api_cache.clear()


def _cache_key(tag: str, sources: list[str], limit: int, cursor: str | None) -> str:
    return f'{CACHE_PREFIX}:{tag}:{",".join(sources)}:{limit}:{cursor or ""}'


def _wall_key(site: str, tag: str) -> str:
    """Cursor key of one ``(source, tag)`` pair — flat, like a single feed."""
    return f'{site}{_WALL_KEY_SEP}{tag}'


def _wall_cache_key(tags: list[str], sources: list[str], limit: int,
                    cursor: str | None) -> str:
    return (f'{WALL_CACHE_PREFIX}:{",".join(tags)}:'
            f'{",".join(sources)}:{limit}:{cursor or ""}')


# ── Per-source fetch ───────────────────────────────────────────────────────


def _rule34_credentials(settings: dict | None) -> dict:
    return ((settings or {}).get('credentials') or {}).get('rule34') or {}


async def _fetch_danbooru(tag: str, page: int, limit: int, since_day: str | None,
                          settings: dict) -> list[dict]:
    from backends import search_tags

    query = f'{tag} date:>={since_day}' if since_day else tag
    data = await search_tags('danbooru', query, page, settings)
    return [
        _from_api_raw('danbooru', raw)
        for raw in (data.get('results') or [])
        if isinstance(raw, dict)
    ]


async def _fetch_rule34(tag: str, page: int, limit: int, since_day: str | None,
                        settings: dict) -> list[dict]:
    from backends import search_tags

    creds = _rule34_credentials(settings)
    if not (creds.get('uid') and creds.get('key')):
        # rule34 answers "Missing authentication" to an unkeyed search; asking
        # would spend a request to learn what settings already say.
        raise _SourceRefused('no_credentials')
    data = await search_tags('rule34', tag, page, settings)
    return [
        _from_api_raw('rule34', raw)
        for raw in (data.get('results') or [])
        if isinstance(raw, dict)
    ]


async def _fetch_booru_client(site: str, tag: str, page: int, limit: int,
                              since_day: str | None, settings: dict) -> list[dict]:
    from .booru_client import BooruClientFactory

    creds = ((settings or {}).get('credentials') or {}).get(site) or {}
    client = BooruClientFactory.get_client(site, credentials=creds)
    if client is None:
        raise _SourceRefused('unsupported_source')
    size = _requested_size(site, limit)
    query = f'{tag} date:>={since_day}' if since_day else tag
    # The booru_client limiter sleeps inside the call, so it must not run on
    # the event loop — and it must not occupy the SHARED default pool either:
    # a timed-out call keeps running and would exhaust the app's thread pool.
    result = await _run_blocking_feed(client.search, query, page, size)
    return [
        _from_booru_client(site, raw)
        for raw in (result.get('results') or [])
        if isinstance(raw, dict)
    ]


async def _fetch_yandere(tag: str, page: int, limit: int, since_day: str | None,
                         settings: dict) -> list[dict]:
    from backends.yandere.factory import get_yandere_client

    query = f'{tag} date:>={since_day}' if since_day else tag
    client = get_yandere_client(settings)
    try:
        page_obj = await client.search(query, page, _requested_size('yandere', limit))
        return [_from_yandere(post) for post in (page_obj.results or [])]
    finally:
        await client.aclose()


async def _fetch_page(site: str, tag: str, page: int, limit: int,
                      boundary_date: int | None, settings: dict) -> tuple[list[dict], bool, int]:
    """One source's page, normalised and already cut at the boundary.

    Returns ``(posts, exhausted, undated)``. ``exhausted`` means the source has
    nothing older to give: a short page, or a dated post at/below the boundary.
    """
    since_day = (
        _iso_day(boundary_date)
        if site in SERVER_DATE_SOURCES and boundary_date
        else None
    )
    if site == 'danbooru':
        posts = await _fetch_danbooru(tag, page, limit, since_day, settings)
    elif site == 'rule34':
        posts = await _fetch_rule34(tag, page, limit, since_day, settings)
    elif site == 'yandere':
        posts = await _fetch_yandere(tag, page, limit, since_day, settings)
    else:
        posts = await _fetch_booru_client(site, tag, page, limit, since_day, settings)

    exhausted = len(posts) < _requested_size(site, limit)
    undated = 0
    if site in CLIENT_STOP_SOURCES:
        posts, stopped, undated = local_stop(posts, boundary_date)
        exhausted = exhausted or stopped
    # Sources are asked newest-first; keep that order defensively even if a
    # site ever reorders a page.
    posts.sort(key=_sort_key, reverse=True)
    return posts, exhausted, undated


async def _safe_fetch(site: str, tag: str, page: int, limit: int,
                      boundary_date: int | None, settings: dict) -> tuple[list[dict], bool, int, str | None]:
    """``_fetch_page`` with a per-source timeout and no exception leakage."""
    try:
        posts, exhausted, undated = await asyncio.wait_for(
            _fetch_page(site, tag, page, limit, boundary_date, settings),
            timeout=SOURCE_TIMEOUT,
        )
        return posts, exhausted, undated, None
    except _SourceRefused as exc:
        return [], True, 0, exc.reason
    except Exception as exc:  # noqa: BLE001 — a dead source must not fail the page
        reason = _reason_for(exc)
        log.error('[ArtistFeed] source failed', source=site, page=page, reason=reason)
        return [], True, 0, reason


# ── already_local ─────────────────────────────────────────────────────────


async def _local_matches(posts: list[dict]) -> tuple[set[tuple[str, str]], set[str]]:
    """``(site, post_id)`` pairs and filename md5s already present in ``files``."""
    pairs = {(post['source'], post['id']) for post in posts if post['id']}
    digests = {
        digest
        for digest in (md5_from_url(post['file_url']) for post in posts)
        if digest
    }
    pair_hits: set[tuple[str, str]] = set()
    digest_hits: set[str] = set()
    async with get_async_session() as session:
        ids = sorted({post_id for _, post_id in pairs})
        if ids:
            marks = ', '.join(f':id{n}' for n in range(len(ids)))
            params = {f'id{n}': value for n, value in enumerate(ids)}
            rows = (await session.execute(
                text(
                    'SELECT post_id, LOWER(COALESCE(source_site, "")) FROM files '  # nosec B608  # the only interpolation is {marks}, i.e. :id0..:idN placeholders; ids are bound
                    f'WHERE post_id IN ({marks})'
                ),
                params,
            )).fetchall()
            pair_hits = {
                (str(site or '').lower(), str(post_id or '').strip())
                for post_id, site in rows
                if post_id
            }
        if digests:
            wanted = sorted(digests)
            marks = ', '.join(f':md{n}' for n in range(len(wanted)))
            params = {f'md{n}': value for n, value in enumerate(wanted)}
            rows = (await session.execute(
                text(
                    f'SELECT LOWER(substr(name, 1, {_LOCAL_NAME_WIDTH})) FROM files '  # nosec B608  # {_LOCAL_NAME_WIDTH} is a module constant int and {marks} are :md0.. placeholders; digests are bound
                    f'WHERE LOWER(substr(name, 1, {_LOCAL_NAME_WIDTH})) IN ({marks})'
                ),
                params,
            )).fetchall()
            digest_hits = {str(row[0]).lower() for row in rows if row[0]}
    return pair_hits, digest_hits


async def mark_already_local(posts: list[dict]) -> None:
    """Flag posts the owner already owns, in place. Never drops one.

    Two matches, strongest first: ``(post_id, source_site)`` — both written by
    the download path — and the md5 in ``file_url`` against the md5 that starts
    a downloaded filename (``_md5_from_filename``'s convention). An owned post
    stays in the list; the page only labels it.
    """
    if not posts:
        return
    pair_hits, digest_hits = await _local_matches(posts)
    for post in posts:
        digest = md5_from_url(post['file_url'])
        post['already_local'] = (
            (post['source'], post['id']) in pair_hits
            or bool(digest and digest in digest_hits)
        )


# ── Boundary ──────────────────────────────────────────────────────────────


async def library_boundary(tag: str) -> dict:
    """The tag's novelty boundary exactly as the feed list reports it.

    Read from ``services.artist_feeds.list_feeds`` so this endpoint and the feed
    card can never disagree about the same artist. An unknown tag is honestly
    ``{'post_date': None, 'source': 'none'}`` — a statement about the library,
    not a failure.
    """
    listed = await list_feeds()
    for feed in listed.get('feeds') or []:
        if feed.get('tag') == tag:
            return feed.get('boundary') or boundary_payload(None)
    return boundary_payload(None)


# ── The page ──────────────────────────────────────────────────────────────


async def _collect(
    tag: str,
    sources: list[str],
    limit: int,
    boundary_date: int | None,
    states: dict[str, dict],
    settings: dict,
) -> tuple[list[dict], dict[str, dict], dict[str, dict]]:
    """Merge the sources newest-first into ONE page of at most ``limit`` posts.

    Returns ``(posts, next_states, per_source)``. ``next_states`` holds the
    continuation for every source that is not finished.
    """
    queues: dict[str, list[dict]] = {}
    exhausted: dict[str, bool] = {}
    pages_done: dict[str, int] = {}
    page_sizes: dict[str, int] = {}
    per_source: dict[str, dict] = {}

    # Everything the cursor says is still open is asked in parallel: a dead
    # source costs its own timeout, not the sum of all timeouts.
    active = [site for site in sources if states.get(site) is not None]
    fetched = await asyncio.gather(
        *(
            _safe_fetch(site, tag, states[site]['page'], limit, boundary_date, settings)
            for site in active
        )
    )
    for site, (posts, done, undated, reason) in zip(active, fetched, strict=True):
        pages_done[site] = 1
        if reason is not None:
            per_source[site] = {'ok': False, 'reason': reason}
            states[site] = None
            continue
        page_sizes[site] = len(posts)
        if boundary_date is None and site in CLIENT_STOP_SOURCES:
            # No library date to cut at: the newest post found THIS page becomes
            # the reference («граница по источнику»), so the page is the answer
            # and the walk does not descend into the artist's history.
            done = True
        exhausted[site] = done
        queues[site] = posts[states[site]['offset']:]
        per_source[site] = {'ok': True, 'got': 0}
        if undated:
            per_source[site]['undated'] = undated

    emitted: list[dict] = []
    while len(emitted) < limit:
        pick: str | None = None
        for site, queue in queues.items():
            if not queue:
                continue
            if pick is None or _sort_key(queue[0]) > _sort_key(queues[pick][0]):
                pick = site
        if pick is None:
            # Every queue is empty. Pull ONE more page from a source that has
            # more, within this request's budget; otherwise the page is done.
            more = False
            for site, state in states.items():
                if state is None or queues.get(site) or exhausted.get(site, True):
                    continue
                if pages_done.get(site, 0) >= MAX_PAGES_PER_REQUEST:
                    continue
                await asyncio.sleep(API_DELAY)
                next_page = state['page'] + 1
                posts, done, undated, reason = await _safe_fetch(
                    site, tag, next_page, limit, boundary_date, settings
                )
                pages_done[site] = pages_done.get(site, 0) + 1
                if reason is not None:
                    states[site] = None
                    if not per_source.get(site, {}).get('got'):
                        per_source[site] = {'ok': False, 'reason': reason}
                    continue
                page_sizes[site] = len(posts)
                exhausted[site] = done
                queues[site] = list(posts)
                states[site] = {'page': next_page, 'offset': 0}
                if undated:
                    per_source[site]['undated'] = undated
                more = True
            if not more:
                break
            continue
        post = queues[pick].pop(0)
        states[pick]['offset'] += 1
        emitted.append(post)
        per_source[pick]['got'] = per_source[pick].get('got', 0) + 1

    next_states: dict[str, dict] = {}
    for site, state in states.items():
        if state is None or exhausted.get(site):
            # A finished source has nothing left inside the boundary; a cursor
            # that kept it open would walk pages forever.
            continue
        if state['offset'] >= page_sizes.get(site, 0):
            next_states[site] = {'page': state['page'] + 1, 'offset': 0}
        else:
            next_states[site] = {'page': state['page'], 'offset': state['offset']}
    return emitted, next_states, per_source


async def feed_posts(
    tag: str,
    sources: list[str] | None = None,
    limit: int = DEFAULT_LIMIT,
    cursor: str | None = None,
) -> dict:
    """One page of the newest posts for *tag*, merged across *sources*.

    The response is exactly the page's contract::

        {tag, boundary: {post_date, source}, posts: [...],
         next_cursor, per_source: {site: {ok, got} | {ok: false, reason}}}

    ``posts`` is sorted by ``post_date`` DESC across sources; an undated post
    sorts last and is flagged ``date_known: false``. A post the owner already
    owns is flagged ``already_local`` and stays in the list.
    """
    tag = normalize_tag(tag)
    if not tag:
        raise ValueError('tag_required')
    if len(tag) > MAX_TAG_LENGTH:
        raise ValueError('tag_too_long')

    sources = list(sources or DEFAULT_SOURCES) or list(DEFAULT_SOURCES)
    try:
        limit = int(limit or DEFAULT_LIMIT)
    except (TypeError, ValueError):
        limit = DEFAULT_LIMIT
    limit = max(1, min(limit, MAX_LIMIT))

    key = _cache_key(tag, sources, limit, cursor)
    cached = _state.api_cache.get(key)
    if cached is not None:
        log.debug('[ArtistFeed] cache HIT', tag=tag[:80], cursor=bool(cursor))
        return cached

    library = await library_boundary(tag)
    boundary_date = library.get('post_date') if library.get('source') == 'library' else None

    decoded = decode_cursor(cursor) if cursor else None
    if boundary_date is None and decoded is not None:
        # The previous page had no library date either and fell back to the
        # newest post it found; keep cutting there.
        boundary_date = decoded.get('boundary')
    states: dict[str, dict] = {
        site: {'page': 1, 'offset': 0} for site in sources
    }
    if decoded is not None:
        saved_states = decoded.get('sources') or {}
        covered = set(decoded.get('requested') or [])
        for site in sources:
            if site in saved_states:
                states[site] = saved_states[site]
            elif site in covered:
                # Asked for last time and absent from the continuation: it
                # contributed everything it had inside the boundary. Re-reading
                # page 1 would replay the first page on every continue.
                states[site] = None
            # A source the cursor never heard of starts at page 1 (it was added
            # to the request after the first page).

    # Registry identity, before any HTTP.
    per_source_errors: dict[str, dict] = {}
    for site in sources:
        if get_source(site) is None:
            per_source_errors[site] = {'ok': False, 'reason': 'unknown_source'}
            states[site] = None
        elif site not in SUPPORTED_SOURCES:
            per_source_errors[site] = {'ok': False, 'reason': 'unsupported_source'}
            states[site] = None

    settings = load_settings()
    posts, next_states, per_source = await _collect(
        tag, sources, limit, boundary_date, states, settings
    )
    per_source = {**{site: {'ok': True, 'got': 0} for site in sources},
                  **per_source, **per_source_errors}

    await mark_already_local(posts)

    boundary = library
    if library.get('source') != 'library':
        # No dated local file: the newest post found on the sources IS the
        # boundary («граница по источнику»). The page's posts are still returned
        # whole, with their own ``date_known`` flags. A continuation keeps the
        # boundary its cursor carried, so it cannot drift younger page by page.
        newest = max((post['post_date'] for post in posts if post['date_known']), default=None)
        if boundary_date is None:
            boundary_date = newest
        boundary = {'post_date': boundary_date, 'source': 'none'}

    next_cursor = (
        encode_cursor(
            next_states,
            posts[-1]['post_date'] if posts else None,
            sources,
            boundary_date if library.get('source') != 'library' else None,
        )
        if next_states
        else None
    )
    response = {
        'tag': tag,
        'boundary': boundary,
        'posts': posts,
        'next_cursor': next_cursor,
        'per_source': {site: per_source[site] for site in sources},
    }
    _state.api_cache[key] = response
    log.info(
        '[ArtistFeed] page',
        tag=tag[:80],
        sources=sources,
        posts=len(posts),
        cursor_continues=bool(next_cursor),
    )
    return response


# ── The wall: several tags mixed (OR), each with its own boundary ──────────


async def wall_posts(
    tags: list[str],
    sources: list[str] | None = None,
    limit: int = DEFAULT_LIMIT,
    cursor: str | None = None,
) -> dict:
    """ONE page of the mixed wall: every selected tag's new posts, mixed.

    ## Why one request per tag per source, and what that costs

    «Смешиваются, а не фильтруют» means the reader's tags are an OR. No
    supported site can express it in one query: ``danbooru``'s ``a b`` is AND,
    ``rule34``/``gelbooru``/``realbooru`` treat a space as AND too, and a
    metatag-OR is not portable across the six clients. So the honest shape is
    one request per ``(tag, source)`` pair, and the cost is stated rather than
    hidden:

        first page of one wall request = len(active_tags) × len(sources)

    With the defaults (2 sources) and the cap ``MAX_WALL_TAGS = 8`` that is at
    most 16 concurrent requests, each under its own ``SOURCE_TIMEOUT``; a
    refill (only when the page is short) adds at most
    ``(MAX_PAGES_PER_REQUEST - 1)`` more per pair. The cursor carries each
    pair's page/offset, so a continuation does not re-read page 1 of anything.
    The blocking sites among those pairs share the dedicated feed pool
    (``FEED_THREAD_LIMIT`` workers); a request that times out waiting for a slot
    has dispatched no thread.

    ## Boundaries are PER TAG, and a dateless tag is dropped

    Each tag keeps its own ``MAX(files.post_date)`` among the owner's local
    files (``artist_feeds.tag_stats`` — one recursive CSV pass for the whole
    tag set). A tag whose ``boundary.source == 'none'`` is removed from the
    fetch AND from the cursor entirely, because the owner's call is «тогда,
    наверное, не показывать ничего» — there is no source-side fallback on the
    wall. It is still reported in ``tags`` with ``source: 'none'`` so the page
    can explain the silence instead of pretending the tag was never chosen.

    ## Response

        {tags: [{tag, kind, boundary}], posts: [...], next_cursor,
         per_source: {site: {ok, got, undated?, failed_tags?} | {ok: false, reason}}}

    A post that answers several selected tags appears ONCE; ``matched_tags``
    names every selected tag it answered. ``already_local`` and the date flags
    are the same per-post contract as the single-feed page.
    """
    selected: list[str] = []
    for raw in tags or []:
        tag = normalize_tag(raw)
        if tag and tag not in selected:
            selected.append(tag)
    if not selected:
        raise ValueError('tags_required')
    if any(len(tag) > MAX_TAG_LENGTH for tag in selected):
        raise ValueError('tag_too_long')
    if len(selected) > MAX_WALL_TAGS:
        raise ValueError('too_many_tags')

    sources = list(sources or DEFAULT_SOURCES) or list(DEFAULT_SOURCES)
    try:
        limit = int(limit or DEFAULT_LIMIT)
    except (TypeError, ValueError):
        limit = DEFAULT_LIMIT
    limit = max(1, min(limit, MAX_LIMIT))

    key = _wall_cache_key(selected, sources, limit, cursor)
    cached = _state.api_cache.get(key)
    if cached is not None:
        log.debug('[ArtistWall] cache HIT', tags=len(selected), cursor=bool(cursor))
        return cached

    stats = await tag_stats(selected)
    boundaries = {
        tag: boundary_payload(stats.get(tag, {}).get('post_date')) for tag in selected
    }
    kinds = await tag_kinds(selected)
    # «нет датированного файла — не показывать ничего»: such a tag never reaches
    # a source and never enters the cursor.
    active_tags = [tag for tag in selected if boundaries[tag]['source'] == 'library']

    try:
        decoded = decode_cursor(cursor) if cursor else None
    except ValueError as exc:
        raise ValueError('invalid_cursor') from exc

    saved_states = (decoded or {}).get('sources') or {}
    covered = set((decoded or {}).get('requested') or [])
    states: dict[tuple[str, str], dict | None] = {}
    requested_keys: list[str] = []
    for tag in active_tags:
        for site in sources:
            pair = (tag, site)
            pair_key = _wall_key(site, tag)
            requested_keys.append(pair_key)
            if pair_key in saved_states:
                states[pair] = saved_states[pair_key]
            elif pair_key in covered:
                # Asked last time and absent from the continuation: that pair
                # gave everything it had inside its tag's boundary.
                states[pair] = None
            else:
                # A brand-new tag/source starts at page 1 (it was selected after
                # the first page).
                states[pair] = {'page': 1, 'offset': 0}

    # Registry identity, before any HTTP.
    per_source_errors: dict[str, dict] = {}
    for site in sources:
        if get_source(site) is None:
            per_source_errors[site] = {'ok': False, 'reason': 'unknown_source'}
        elif site not in SUPPORTED_SOURCES:
            per_source_errors[site] = {'ok': False, 'reason': 'unsupported_source'}
        else:
            continue
        for tag in active_tags:
            states[(tag, site)] = None

    settings = load_settings()
    pairs: list[tuple[str, str]] = [
        (tag, site) for tag in active_tags for site in sources
        if states[(tag, site)] is not None
    ]

    got: dict[str, int] = dict.fromkeys(sources, 0)
    undated: dict[str, int] = {}
    failures: dict[str, list[str]] = {site: [] for site in sources}
    succeeded: dict[str, bool] = dict.fromkeys(sources, False)
    next_states: dict[str, dict] = {}

    if pairs:
        fetched = await asyncio.gather(*(
            _safe_fetch(
                site, tag, states[(tag, site)]['page'], limit,
                boundaries[tag]['post_date'], settings,
            )
            for tag, site in pairs
        ))
        queues: dict[tuple[str, str], list[dict]] = {}
        exhausted: dict[tuple[str, str], bool] = {}
        pages_done: dict[tuple[str, str], int] = {}
        page_sizes: dict[tuple[str, str], int] = {}

        for pair, (page_posts, done, page_undated, reason) in zip(pairs, fetched, strict=True):
            tag, site = pair
            pages_done[pair] = 1
            if reason is not None:
                failures[site].append(reason)
                states[pair] = None
                continue
            succeeded[site] = True
            page_sizes[pair] = len(page_posts)
            if page_undated:
                undated[site] = undated.get(site, 0) + page_undated
            exhausted[pair] = done
            queues[pair] = page_posts[states[pair]['offset']:]

        by_key: dict[tuple[str, str], dict] = {}
        emitted: list[dict] = []
        while len(emitted) < limit:
            pick: tuple[str, str] | None = None
            for pair, queue in queues.items():
                if not queue:
                    continue
                if pick is None or _sort_key(queue[0]) > _sort_key(queues[pick][0]):
                    pick = pair
            if pick is None:
                # No queue has a post. Pull ONE more page from any pair that has
                # more, within this request's per-pair budget.
                more = False
                for pair in pairs:
                    tag, site = pair
                    state = states.get(pair)
                    if state is None or queues.get(pair) or exhausted.get(pair, True):
                        continue
                    if pages_done.get(pair, 0) >= MAX_PAGES_PER_REQUEST:
                        continue
                    await asyncio.sleep(API_DELAY)
                    next_page = state['page'] + 1
                    page_posts, done, page_undated, reason = await _safe_fetch(
                        site, tag, next_page, limit,
                        boundaries[tag]['post_date'], settings,
                    )
                    pages_done[pair] = pages_done.get(pair, 0) + 1
                    if reason is not None:
                        failures[site].append(reason)
                        states[pair] = None
                        continue
                    succeeded[site] = True
                    page_sizes[pair] = len(page_posts)
                    exhausted[pair] = done
                    queues[pair] = list(page_posts)
                    states[pair] = {'page': next_page, 'offset': 0}
                    if page_undated:
                        undated[site] = undated.get(site, 0) + page_undated
                    more = True
                if not more:
                    break
                continue

            post = queues[pick].pop(0)
            states[pick]['offset'] += 1
            tag, site = pick
            ident = (post['source'], post['id'])
            existing = by_key.get(ident)
            if existing is not None:
                # The same post answered another selected tag: one card, and
                # matched_tags accumulates every tag it satisfied.
                if tag not in existing['matched_tags']:
                    existing['matched_tags'].append(tag)
                continue
            entry = dict(post)
            entry['matched_tags'] = [tag]
            by_key[ident] = entry
            emitted.append(entry)
            got[site] = got.get(site, 0) + 1
        posts = emitted

        for pair in pairs:
            state = states.get(pair)
            if state is None or exhausted.get(pair):
                continue
            if state['offset'] >= page_sizes.get(pair, 0):
                next_states[_wall_key(pair[1], pair[0])] = {
                    'page': state['page'] + 1, 'offset': 0,
                }
            else:
                next_states[_wall_key(pair[1], pair[0])] = {
                    'page': state['page'], 'offset': state['offset'],
                }
    else:
        posts = []

    await mark_already_local(posts)

    per_source: dict[str, dict] = {}
    for site in sources:
        if site in per_source_errors:
            entry = dict(per_source_errors[site])
        elif failures[site] and not succeeded[site]:
            entry = {'ok': False, 'reason': failures[site][0]}
        else:
            entry = {'ok': True, 'got': got.get(site, 0)}
            if failures[site]:
                entry['failed_tags'] = len(failures[site])
        if undated.get(site):
            entry['undated'] = undated[site]
        per_source[site] = entry

    next_cursor = (
        encode_cursor(
            next_states,
            posts[-1]['post_date'] if posts else None,
            requested_keys,
            None,
        )
        if next_states
        else None
    )
    response = {
        'tags': [
            {
                'tag': tag,
                'kind': kinds.get(tag, DEFAULT_KIND),
                'boundary': boundaries[tag],
            }
            for tag in selected
        ],
        'posts': posts,
        'next_cursor': next_cursor,
        'per_source': per_source,
    }
    _state.api_cache[key] = response
    log.info(
        '[ArtistWall] page',
        tags=len(selected),
        active_tags=len(active_tags),
        sources=sources,
        requests=len(pairs),
        posts=len(posts),
        cursor_continues=bool(next_cursor),
    )
    return response
