"""Search v2 — "new posts by tag" feed plus the local tag index that feeds it.

This is a NEW surface that sits beside content-search. It never mutates the
content-search endpoints or their services; it only reuses the existing site
clients in ``src/backends`` (dispatched through the frozen ``sources``
registry) and the raw-SQL session helper.

Two halves:

* local — ``top_tags`` / ``search_local_tags`` read ``files.tags`` (a CSV
  column, one tag per comma-separated token) and ``tag_category_members``
  (``tag_name`` is the sole PK, so one category per tag globally). ``META_TAGS``
  from ``config.py`` is excluded so the ``photo`` pill can never surface.
* remote — ``fetch_new_posts`` fans out to the booru/JoyReactor clients with a
  hard bound on sources, page size and the global result count. Per-source
  failures come back in ``errors``; they never fail the request.

Watermarks live in ``search_watermarks(tag, source)`` and are only read in
``mode=since``. ``mode=period`` deliberately ignores them.
"""

from __future__ import annotations

import asyncio
import contextlib
from datetime import UTC, datetime, timedelta

from sqlalchemy import text

from sources import get as get_source

from ..config import META_TAGS, load_settings
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

# ── Bounds (everything the user controls is clamped here) ───────────────────

#: Categories are interleaved round-robin so one huge category cannot fill the
#: whole strip. Up to this many tags per category, then fill by raw count.
TOP_TAGS_PER_CATEGORY = 3
MAX_TOP_TAGS = 50
DEFAULT_TOP_TAGS = 15

MAX_TAG_SEARCH = 50
DEFAULT_TAG_SEARCH = 20
MAX_TAG_LENGTH = 200

#: Sources whose built-in client implements a tag search with created_at.
#: ``sources.get(id)`` still decides identity; this table only says which
#: registry entries this endpoint knows how to read. Anything else is reported
#: per-source instead of being silently dropped.
SUPPORTED_SOURCES = frozenset({'rule34', 'danbooru', 'joyreactor'})
MAX_SOURCES = 5

#: One page per booru source (the clients already cap a page at 100) and at
#: most two 10-post JoyReactor pages. The wall then shows at most 100 cards.
PER_SOURCE_CAP = 50
MAX_RESULTS = 100
JOYREACTOR_PAGES = 2

PERIOD_DAYS = {'day': 1, 'week': 7, 'month': 30}
#: Danbooru's own server-side date metatag (``date:>=YYYY-MM-DD``). rule34's
#: DAPI has no date filter, so it is filtered on ``created_at`` after fetch.
SERVER_DATE_FILTER_SOURCES = frozenset({'danbooru'})

_SOURCE_ALIASES = {'r34': 'rule34', 'dan': 'danbooru', 'jr': 'joyreactor'}

#: AI tag spelling PER SOURCE — the one place this mapping lives.
#:
#: Evidence (all in-tree, no guessing): ``services/content_search_search.py:24-27``
#: already sends ``-ai_generated -AI_Generated -ai-assisted -deepfake`` to rule34
#: and ``-ai-generated -ai-assisted`` to Danbooru, because rule34 tags use
#: underscores while Danbooru tags use hyphens. ``mediavault/components/
#: ContentSearchCard.vue:103-104`` normalises both spellings (``_``/space → ``_``)
#: and recognises ``ai_generated`` / ``deepfake`` / ``ai_assisted`` / ``ai_art``.
#: JoyReactor has no evidenced AI tag in this tree; the hyphenated family is
#: used as detection-only best effort (never sent as a negative tag, because
#: the GraphQL search has no tag-exclusion syntax for it).
AI_TAGS_BY_SOURCE: dict[str, tuple[str, ...]] = {
    'rule34': ('ai_generated', 'ai-assisted', 'deepfake'),
    'danbooru': ('ai-generated', 'ai-assisted'),
    'joyreactor': ('ai-generated', 'ai-assisted'),
}

# ── Pure helpers (unit-tested without a DB or network) ──────────────────────


def normalize_tag(tag: object) -> str:
    """Lowercase a tag and fold underscores/spaces to hyphens for comparison."""
    return '-'.join(str(tag or '').strip().lower().replace('_', ' ').split())


def is_ai_post(source: str, tags: list[str] | tuple[str, ...]) -> bool:
    """Report whether any tag matches this source's AI spelling."""
    wanted = {normalize_tag(t) for t in AI_TAGS_BY_SOURCE.get(source, ())}
    return any(normalize_tag(tag) in wanted for tag in tags or ())


def ai_query_suffix(source: str, ai_mode: str) -> str:
    """Negative tag suffix for ``ai=exclude`` (empty for other modes)."""
    if ai_mode != 'exclude':
        return ''
    return ' '.join(f'-{tag}' for tag in AI_TAGS_BY_SOURCE.get(source, ()))


def select_top_tags(
    counts: dict[str, int],
    categories: dict[str, str],
    limit: int,
    per_category: int = TOP_TAGS_PER_CATEGORY,
) -> list[dict]:
    """Pick a category-spread top-tag list, highest count first inside a round.

    Rule: group every counted tag by its category (``uncategorized`` when the
    tag has no ``tag_category_members`` row), order groups by their best tag,
    then take one tag per group per round up to ``per_category`` rounds.
    Remaining slots are filled by global count. This guarantees a mix instead
    of an all-``general`` strip while still preferring frequent tags.
    """
    limit = _clamp(limit, 1, MAX_TOP_TAGS)
    per_category = max(1, per_category)
    groups: dict[str, list[tuple[str, int]]] = {}
    for tag, count in counts.items():
        if tag.lower() in META_TAGS:
            continue
        groups.setdefault(categories.get(tag, 'uncategorized'), []).append((tag, count))

    for members in groups.values():
        members.sort(key=lambda item: (-item[1], item[0].lower()))
    ordered = sorted(
        groups.items(),
        key=lambda item: (-item[1][0][1], item[0].lower()),
    )

    picked: list[dict] = []
    seen: set[str] = set()
    for round_no in range(per_category):
        for category, members in ordered:
            if len(picked) >= limit:
                break
            if round_no >= len(members):
                continue
            tag, count = members[round_no]
            if tag in seen:
                continue
            seen.add(tag)
            picked.append({'tag': tag, 'category': category, 'count': count})
        if len(picked) >= limit:
            break

    if len(picked) < limit:
        leftovers = sorted(
            ((tag, count) for tag, count in counts.items() if tag not in seen and tag.lower() not in META_TAGS),
            key=lambda item: (-item[1], item[0].lower()),
        )
        for tag, count in leftovers:
            if len(picked) >= limit:
                break
            picked.append({'tag': tag, 'category': categories.get(tag, 'uncategorized'), 'count': count})
            seen.add(tag)
    return picked


def match_local_tags(
    counts: dict[str, int],
    categories: dict[str, str],
    query: str,
    limit: int,
) -> list[dict]:
    """Case-insensitive substring match over local tag names, capped by limit."""
    needle = query.strip().lower()
    limit = _clamp(limit, 1, MAX_TAG_SEARCH)
    if not needle:
        return []
    names = {tag for tag in counts if needle in tag.lower()}
    names.update(tag for tag in categories if needle in tag.lower())
    found = [
        {'tag': tag, 'category': categories.get(tag, 'uncategorized'), 'count': counts.get(tag, 0)}
        for tag in names
        if tag.lower() not in META_TAGS
    ]
    found.sort(key=lambda item: (-item['count'], item['tag'].lower()))
    return found[:limit]


def filter_source_posts(
    source: str,
    posts: list[dict],
    *,
    cutoff: int | None = None,
    since: int | None = None,
    ai_mode: str = 'include',
    cap: int = PER_SOURCE_CAP,
) -> list[dict]:
    """Apply period/since/AI filters and the per-source cap (newest first)."""
    kept = []
    for post in posts:
        if cutoff is not None and post['created_at'] and post['created_at'] < cutoff:
            continue
        if since is not None and post['id'] <= since:
            continue
        if ai_mode == 'exclude' and post['is_ai']:
            continue
        if ai_mode == 'only' and not post['is_ai']:
            continue
        kept.append(post)
    kept.sort(key=lambda item: (item['created_at'], item['id']), reverse=True)
    return kept[:cap]


def period_cutoff(period: str) -> int | None:
    """Epoch cutoff for a period, or None for ``all``."""
    days = PERIOD_DAYS.get(period)
    if days is None:
        return None
    return int((datetime.now(UTC) - timedelta(days=days)).timestamp())


def normalize_source_ids(raw: str) -> list[str]:
    """Split ``sources=``, canonicalise known aliases, dedupe, cap the count."""
    ids: list[str] = []
    for token in (raw or '').split(','):
        source_id = _SOURCE_ALIASES.get(token.strip().lower(), token.strip().lower())
        if source_id and source_id not in ids:
            ids.append(source_id)
        if len(ids) >= MAX_SOURCES:
            break
    return ids


def _clamp(value: object, low: int, high: int) -> int:
    try:
        number = int(str(value))
    except (TypeError, ValueError):
        return low
    return max(low, min(high, number))


def _int(value: object) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def parse_created_at(value: object) -> int:
    """Parse a source timestamp into epoch seconds; 0 when unknown."""
    if isinstance(value, (int, float)) and value:
        return int(value)
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=UTC)
        return int(dt.timestamp())
    raw = str(value or '').strip()
    if not raw:
        return 0
    try:
        dt = datetime.fromisoformat(raw.replace('Z', '+00:00'))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return int(dt.timestamp())
    except ValueError:
        pass
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d'):
        try:
            return int(datetime.strptime(raw, fmt).replace(tzinfo=UTC).timestamp())
        except ValueError:
            continue
    return 0


def post_url(source: str, post_id: int) -> str:
    """Canonical post page for a source id."""
    if source == 'danbooru':
        return f'https://danbooru.donmai.us/posts/{post_id}'
    if source == 'joyreactor':
        return f'https://joyreactor.cc/post/{post_id}'
    return f'https://rule34.xxx/index.php?page=post&s=view&id={post_id}'


def _split_tags(raw: object) -> list[str]:
    """``files.tags`` is comma-separated; a booru payload list is already split."""
    if isinstance(raw, (list, tuple)):
        return [str(tag).strip() for tag in raw if str(tag).strip()]
    return [tag.strip() for tag in str(raw or '').split(',') if tag.strip()]


def _like_pattern(query: str) -> str:
    escaped = query.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
    return f'%{escaped}%'


# ── Local tag index (DB) ────────────────────────────────────────────────────


async def _load_tag_counts() -> dict[str, int]:
    """Count every non-meta token in ``files.tags`` across the local library.

    The whole corpus is read because a top-tag list is a frequency question;
    the live library is ~2.8k rows, so this stays a cheap in-process scan.
    """
    async with get_async_session() as session:
        rows = (await session.execute(
            text("SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ''")
        )).fetchall()
    counts: dict[str, int] = {}
    for (raw,) in rows:
        for tag in _split_tags(raw):
            if tag.lower() in META_TAGS:
                continue
            counts[tag] = counts.get(tag, 0) + 1
    return counts


async def _load_categories() -> dict[str, str]:
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT tag_name, category FROM tag_category_members')
        )).fetchall()
    return {name: category or 'uncategorized' for name, category in rows if name}


async def top_tags(limit: int = DEFAULT_TOP_TAGS) -> list[dict]:
    """Most frequent local tags, spread across categories."""
    counts = await _load_tag_counts()
    categories = await _load_categories()
    return select_top_tags(counts, categories, limit)


async def search_local_tags(query: str, limit: int = DEFAULT_TAG_SEARCH) -> list[dict]:
    """Substring tag search over the local index, with the local file count.

    Uses a real ``LIKE`` over ``tag_category_members`` and merges it with the
    distinct tokens of ``files.tags`` so a tag that exists locally but has no
    category row is still returned (with ``category='uncategorized'`` and its
    real count).
    """
    needle = (query or '').strip()[:MAX_TAG_LENGTH]
    if not needle:
        return []
    limit = _clamp(limit, 1, MAX_TAG_SEARCH)
    async with get_async_session() as session:
        rows = (await session.execute(
            text(
                "SELECT tag_name, category FROM tag_category_members "
                "WHERE tag_name LIKE :pattern ESCAPE '\\' "
                'ORDER BY tag_name LIMIT :limit'
            ),
            {'pattern': _like_pattern(needle), 'limit': limit * 4},
        )).fetchall()
    categories = {name: category or 'uncategorized' for name, category in rows if name}
    counts = await _load_tag_counts()
    categories.update(await _load_categories())
    return match_local_tags(counts, categories, needle, limit)


# ── Watermarks (DB) ────────────────────────────────────────────────────────


async def load_watermarks(tag: str, source_ids: list[str]) -> dict[str, int]:
    """Stored ``last_id`` per source for this tag (missing source = absent)."""
    if not source_ids:
        return {}
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT source, last_id FROM search_watermarks WHERE tag = :tag'),
            {'tag': tag},
        )).fetchall()
    wanted = set(source_ids)
    return {source: int(last_id) for source, last_id in rows if source in wanted}


async def advance_watermark(tag: str, source: str, last_id: int) -> None:
    """Upsert the watermark; it only ever moves forward.

    ``last_seen`` is ISO-8601 UTC and is refreshed even when the id is not
    larger, so the row records that the user checked for news.
    """
    now = datetime.now(UTC).isoformat()
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO search_watermarks (tag, source, last_id, last_seen) '
                'VALUES (:tag, :source, :last_id, :last_seen) '
                'ON CONFLICT(tag, source) DO UPDATE SET '
                'last_id = CASE WHEN excluded.last_id > search_watermarks.last_id '
                'THEN excluded.last_id ELSE search_watermarks.last_id END, '
                'last_seen = excluded.last_seen'
            ),
            {'tag': tag, 'source': source, 'last_id': last_id, 'last_seen': now},
        )
        await session.commit()
    log.debug('[SearchV2] watermark advanced', tag=tag, source=source, last_id=last_id)


# ── Remote posts ───────────────────────────────────────────────────────────


def _map_booru_post(source: str, raw: dict) -> dict:
    post_id = _int(raw.get('id'))
    tags = _split_tags(raw.get('tags'))
    return {
        'source': source,
        'id': post_id,
        'url': post_url(source, post_id),
        'preview_url': raw.get('preview_url') or raw.get('sample_url') or '',
        'file_url': raw.get('file_url') or raw.get('sample_url') or '',
        'tags': tags,
        'score': _int(raw.get('score')),
        'created_at': parse_created_at(raw.get('created_at')),
        'is_ai': is_ai_post(source, tags),
    }


def _map_joyreactor_post(post) -> dict:
    tags = [tag.name for tag in (post.tags or [])]
    post_id = _int(post.numeric_id)
    preview_url = post.preview_url or ''
    file_url = post.file_url or ''
    if (not preview_url or not file_url) and post.file_previews:
        first = post.file_previews[0] or {}
        preview_url = preview_url or first.get('preview_url', '')
        file_url = file_url or first.get('url', '')
    return {
        'source': 'joyreactor',
        'id': post_id,
        'url': post_url('joyreactor', post_id),
        'preview_url': preview_url,
        'file_url': file_url,
        'tags': tags,
        'score': _int(post.rating),
        'created_at': parse_created_at(post.created_at),
        'is_ai': is_ai_post('joyreactor', tags),
    }


def _booru_query(source: str, tag: str, period: str, ai_mode: str) -> str:
    """Build the source query: tag + optional negative AI tags + server date."""
    parts = [tag]
    suffix = ai_query_suffix(source, ai_mode)
    if suffix:
        parts.append(suffix)
    if period != 'all' and source in SERVER_DATE_FILTER_SOURCES and 'date:' not in tag:
        days = PERIOD_DAYS[period]
        since_date = (datetime.now(UTC) - timedelta(days=days)).strftime('%Y-%m-%d')
        parts.append(f'date:>={since_date}')
    return ' '.join(parts)


async def _fetch_booru(source: str, tag: str, period: str, ai_mode: str, settings: dict) -> list[dict]:
    # Existing client through the backends dispatcher — no new HTTP client.
    from backends import search_tags as booru_search

    query = _booru_query(source, tag, period, ai_mode)
    log.debug('[SearchV2] search', source=source, query=query)
    data = await booru_search(source, query, 1, settings)
    return [_map_booru_post(source, raw) for raw in (data.get('results') or []) if isinstance(raw, dict)]


async def _fetch_joyreactor(tag: str, settings: dict) -> list[dict]:
    """Newest-first fetch; its GraphQL search has no date or tag-exclusion filter."""
    from backends.joyreactor.factory import get_joyreactor_client

    client = await get_joyreactor_client(settings)
    posts: list[dict] = []
    try:
        for page in range(1, JOYREACTOR_PAGES + 1):
            result = await client.search(query=tag, page=page)
            page_posts = [_map_joyreactor_post(post) for post in (result.results or [])]
            posts.extend(page_posts)
            # JoyReactor returns 10 posts per page; a short page is the last one.
            if len(page_posts) < 10:
                break
    finally:
        session = getattr(client, 'session', None)
        if session is not None:
            with contextlib.suppress(Exception):
                await session.aclose()
    return posts


async def _fetch_one(source: str, tag: str, period: str, ai_mode: str, settings: dict) -> list[dict]:
    if source == 'joyreactor':
        return await _fetch_joyreactor(tag, settings)
    return await _fetch_booru(source, tag, period, ai_mode, settings)


async def fetch_new_posts(
    tag: str,
    source_ids: list[str],
    period: str = 'week',
    ai_mode: str = 'exclude',
    mode: str = 'period',
) -> dict:
    """Fan out to the selected sources and return a capped, filtered feed.

    Caps: at most ``MAX_SOURCES`` sources, one page per booru client (the
    clients themselves cap a page at 100), at most two 10-post JoyReactor
    pages, ``PER_SOURCE_CAP`` posts per source and ``MAX_RESULTS`` overall.
    ``truncated`` is true when any of those caps cut a larger result set.

    Period: only Danbooru has a server-side date filter (the ``date:``
    metatag); rule34 and JoyReactor are fetched newest-first and filtered on
    ``created_at`` here. ``ai=exclude`` also adds the source's negative AI
    tags to the query; ``ai=only`` can only be applied here because booru tag
    syntax ANDs terms, so positive AI tags cannot express "any of them".
    """
    settings = load_settings()
    since_map = await load_watermarks(tag, source_ids) if mode == 'since' else {}
    cutoff = period_cutoff(period) if mode == 'period' else None

    plan: list[tuple[str, str | None]] = []
    for source_id in source_ids:
        source = get_source(source_id)
        if source is None:
            plan.append((source_id, 'unknown_source'))
        elif source_id not in SUPPORTED_SOURCES:
            plan.append((source_id, 'unsupported_source'))
        else:
            plan.append((source_id, None))

    coros = [
        _fetch_one(source_id, tag, period, ai_mode, settings)
        for source_id, error in plan
        if error is None
    ]
    fetched = await asyncio.gather(*coros, return_exceptions=True) if coros else []
    by_source: dict[str, list[dict]] = {}
    errors: list[dict] = [{'source': source_id, 'error': error} for source_id, error in plan if error]

    index = 0
    truncated = False
    for source_id, error in plan:
        if error is not None:
            continue
        result = fetched[index]
        index += 1
        if isinstance(result, BaseException):
            if isinstance(result, asyncio.CancelledError):
                raise result
            log.error('[SearchV2] failed', source_id=source_id, error=result)
            errors.append({'source': source_id, 'error': _error_text(result)})
            continue
        kept = filter_source_posts(
            source_id,
            result,
            cutoff=cutoff,
            since=since_map.get(source_id),
            ai_mode=ai_mode,
        )
        truncated = truncated or len(kept) == PER_SOURCE_CAP
        by_source[source_id] = kept

    merged = [post for posts in by_source.values() for post in posts]
    merged.sort(key=lambda item: (item['created_at'], item['id']), reverse=True)
    if len(merged) > MAX_RESULTS:
        merged = merged[:MAX_RESULTS]
        truncated = True

    return {
        'posts': merged,
        'since': max(since_map.values()) if since_map else None,
        'truncated': truncated,
        'errors': errors,
    }


def _error_text(exc: BaseException) -> str:
    text = str(exc).strip()
    if not text:
        text = type(exc).__name__
    return text[:200]
