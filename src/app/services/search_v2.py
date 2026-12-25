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

Watermarks are NOT a button any more. They are derived from the library: for the
tag being viewed, the newest local files are read (``WATERMARK_SAMPLE`` of them),
their ``files.post_date`` — written by the download paths, never by this module —
gives the cut-off, and the sources are asked for everything published after it.
``period`` survives only as the fallback for a tag with no dated local file, and
the response always says which of the two was used (``watermark.source``).
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

from sqlalchemy import text

from sources import get as get_source

from ..config import is_meta_tag, load_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from .media_helpers import _UNTAGGED_SQL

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

#: How many local files the watermark is derived from. The owner's number: "не
#: сканировать все 50, а взять после 10 скачанных". Ten is enough that one
#: undated or one md5-less row cannot black out a whole tag, and small enough
#: that the query stays one indexed read.
WATERMARK_SAMPLE = 10

#: One page per booru client is 100 posts (the clients clamp `limit=100`). The
#: budget is PAGES, not seconds. Chosen against the live gap: the fern tag had 387
#: posts in 4 pages between the library watermark and "now", and 53 once the
#: default AI filter applied — so the library path rarely needs more than a page or
#: two. 10 is the ceiling that still answers in one wall-clock breath.
MAX_PAGES_PER_SOURCE = 10
#: A WINDOW answer is a preview of an arbitrarily large set (that same tag has
#: 20 055 posts on rule34), and four pages cost ~6 s where ten cost ~15 s. The
#: response says `truncated` either way, so the smaller budget buys latency without
#: buying a lie. The library path keeps the larger one because it walks to a known
#: point and can therefore be complete.
MAX_PAGES_PERIOD = 4
JOYREACTOR_PAGES = 2
BOORU_PAGE_SIZE = 100
PER_SOURCE_CAP = MAX_PAGES_PER_SOURCE * BOORU_PAGE_SIZE
MAX_RESULTS = PER_SOURCE_CAP

#: Cards per page. The owner asked for 50 and the wall is paginated, not infinite.
NEW_PAGE_SIZE = 50
MAX_PAGE_SIZE = 50

#: Pacing between two requests to the SAME source: 2 req/s, the etiquette
#: `services/media_fetch` already follows via `config.API_DELAY`.
SOURCE_INTERVAL = 0.5

#: A fetched feed is reused for the next page request instead of re-asking the
#: sources. Short, because "what's new" is the one page where staleness is the
#: point of the feature.
FEED_CACHE_TTL = 300
FEED_CACHE_MAX = 8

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
        if is_meta_tag(tag):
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
            ((tag, count) for tag, count in counts.items() if tag not in seen and not is_meta_tag(tag)),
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
        if not is_meta_tag(tag)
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


def _iso(epoch: int | None) -> str | None:
    """Epoch seconds → ISO-8601 UTC, or None. Never a fake date for 0/None."""
    if not epoch:
        return None
    return datetime.fromtimestamp(int(epoch), UTC).isoformat()


def paginate(posts: list[dict], page: int, per_page: int = NEW_PAGE_SIZE) -> dict:
    """Slice the fetched feed for ONE page. Pure, and total.

    ``per_page`` is clamped to ``[1, MAX_PAGE_SIZE]`` — the owner's "ограничить на
    50" — so a caller cannot ask the server to render a 1000-card wall in one
    response. ``page`` is clamped to at least 1 and at most the last page, so a
    stale page number after a refresh returns the tail instead of an empty page
    under a non-zero counter (the paginator would then claim pages the reader
    cannot reach).

    ``total`` and ``pages`` always describe the FULL fetched list, the same
    contract `/api/gallery` uses: a counter that summarises something other than
    what was paginated is how a paginator starts lying.
    """
    per_page = _clamp(per_page, 1, MAX_PAGE_SIZE)
    total = len(posts)
    pages = (total + per_page - 1) // per_page
    page = max(1, min(pages or 1, _clamp(page, 1, 10_000)))
    start = (page - 1) * per_page
    return {
        'posts': posts[start:start + per_page],
        'total': total,
        'page': page,
        'per_page': per_page,
        'pages': pages,
    }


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


# ── Local library source: the library's OWN vocabulary ──────────────────────
#
# `video` and `photo` are META tags, and every tag list in this app drops them
# on purpose (`config.is_meta_tag`: they sit on ~96% of the rows and say nothing
# about content). They are also the only two words that name a PREDICATE over
# `files` rather than a token inside `files.tags` — "a video", "an image nobody
# tagged" — so they cannot be answered by the text match either: a plain
# `LIKE '%photo%'` would also hit a file literally named `photoshop.png` and
# miss nothing about tagging. Hence one explicit table, interpreted HERE, in
# SQL, so the answer is the whole library rather than the page the client
# happens to hold.
#
# THIS TABLE IS THE MAPPING the UI's `video` / `photo` queries resolve through.
# Deleting an entry silently turns that word back into a substring guess, which
# is why `tests/test_search_meta_tags.py` fails when one is removed.
LOCAL_LIBRARY_SOURCE = 'library'

#: The server's own page size for one local answer — the same 100 the booru
#: clients return per API page, so one "API page" means one page everywhere.
LOCAL_LIBRARY_LIMIT = 100

#: Query word → WHERE clause over `files`. `_UNTAGGED_SQL` is the canonical
#: SQL twin of `database._has_non_meta_tags` (media_helpers.py:583), so `photo`
#: means exactly what the gallery's "untagged" filter means.
LOCAL_META_QUERIES: dict[str, str] = {
    'video': "type = 'video'",
    'photo': "type = 'image' AND " + _UNTAGGED_SQL,
}

#: One row shape for both halves of the answer. `ORDER BY mtime DESC, path ASC`
#: — the `path` tiebreaker is mandatory here: `mtime` is not unique (a whole
#: download batch shares one second), and without it a page turn would repeat
#: and skip rows.
_LOCAL_SELECT = 'SELECT path, name, type, tags, width, height, mtime, source_site FROM files'


def local_query_plan(query: str) -> dict:
    """Translate a typed query into the WHERE clause the local library gets.

    Pure — no DB, no I/O — so the mapping is unit-testable on its own.

    Returns ``{'kind', 'tag', 'where', 'params'}`` where ``kind`` is:

      * ``'empty'``  — nothing typed; ``where`` is a false predicate so the
        caller cannot accidentally answer the whole library;
      * ``'meta'``   — ``video`` / ``photo``, answered by ``LOCAL_META_QUERIES``
        (no bound parameter: the predicate is a literal over `files`);
      * ``'text'``   — anything else, a case-insensitive substring over the
        file name and its CSV tags, the same predicate `/api/gallery?q=` uses.
    """
    needle = (query or '').strip()[:MAX_TAG_LENGTH]
    if not needle:
        return {'kind': 'empty', 'tag': None, 'where': '1 = 0', 'params': {}}
    meta = LOCAL_META_QUERIES.get(normalize_tag(needle))
    if meta is not None:
        return {'kind': 'meta', 'tag': needle.lower(), 'where': meta, 'params': {}}
    return {
        'kind': 'text',
        'tag': None,
        'where': "(LOWER(name) LIKE :q_like ESCAPE '\\'"
                 " OR LOWER(COALESCE(tags, '')) LIKE :q_like ESCAPE '\\')",
        'params': {'q_like': _like_pattern(needle.lower())},
    }


def _local_card(row) -> dict:
    """One `files` row → the result shape the search cards already render."""
    path, name, ftype, tags, width, height, mtime, source_site = row
    encoded = quote(path or '', safe='/')
    thumb = f'/api/thumbnail?path={encoded}'
    return {
        'id': path,
        'path': path,
        'name': name or '',
        'title': name or '',
        'type': ftype or '',
        # META tokens are dropped before they can become chips — the same rule
        # the gallery follows (`config.META_TAGS`: `photo` sits on ~96% of the
        # rows and would make every card say the same thing). The TYPE is not
        # lost: it travels as `type`, and the card's badge reads it.
        'tags': [tag for tag in _split_tags(tags) if not is_meta_tag(tag)],
        'width': _int(width),
        'height': _int(height),
        'mtime': _int(mtime),
        'source_site': source_site,
        'thumbnail': thumb,
        'preview_url': thumb,
        # The ORIGINAL file, not the thumbnail: the card opens it in the shared
        # lightbox, which walks `/api/media?path=` (see `views/gallery/core/
        # lightbox/bridge.ts` for the same rule on the wall).
        'sample_url': f'/api/media?path={encoded}',
        'file_url': f'/api/media?path={encoded}',
    }


async def search_local_library(
    query: str,
    page: int = 1,
    limit: int = LOCAL_LIBRARY_LIMIT,
) -> dict:
    """One page of the LOCAL library for *query*, in the content-search shape.

    ``total`` is a real ``COUNT(*)`` over the same WHERE clause, so the
    paginator's page count describes the filtered set rather than the page it
    was handed. ``kind`` travels in the answer so the client can label a
    meta-tag answer differently from a text one.
    """
    plan = local_query_plan(query)
    if plan['kind'] == 'empty':
        return {'results': [], 'total': 0, 'kind': 'empty'}
    limit = _clamp(limit, 1, LOCAL_LIBRARY_LIMIT)
    page = _clamp(page, 1, 10_000)
    offset = (page - 1) * limit
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text(
                    _LOCAL_SELECT  # nosec B608  # where-clause comes from local_query_plan(): literal predicates only, values bound
                    + ' WHERE ' + plan['where']
                    + ' ORDER BY mtime DESC, path ASC LIMIT :limit OFFSET :offset'
                ),
                {**plan['params'], 'limit': limit, 'offset': offset},
            )).fetchall()
            total = (await session.execute(
                text('SELECT COUNT(*) FROM files WHERE ' + plan['where']),  # nosec B608  # same literal predicate as above
                plan['params'],
            )).scalar_one()
    except Exception as exc:
        # A dead DB must not take the whole fan-out down: every other source
        # answers, and this bucket carries a readable reason (the per-source
        # error channel the page already renders).
        log.error('[SearchV2] local library failed', error=exc)
        return {'results': [], 'total': 0, 'kind': plan['kind'], 'error': 'library_failed'}
    cards = [_local_card(row) for row in rows]
    log.debug(
        '[SearchV2] local library',
        kind=plan['kind'],
        query=query[:80],
        page=page,
        count=len(cards),
        total=int(total),
    )
    return {'results': cards, 'total': int(total), 'kind': plan['kind']}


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
            if is_meta_tag(tag):
                continue
            counts[tag] = counts.get(tag, 0) + 1
    return counts


async def tag_frequencies() -> dict:
    """Document frequencies for every non-meta local tag + total file count.

    Used by the search UI to rank a post's tags by TF-IDF-like rarity so the
    three most distinctive tags lead instead of the most common ones.
    """
    counts = await _load_tag_counts()
    async with get_async_session() as session:
        total = (await session.execute(text('SELECT COUNT(*) FROM files'))).scalar_one()
    return {'counts': counts, 'total': int(total or 0)}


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


# ── Watermark: derived from the LOCAL LIBRARY ──────────────────────────────

#: Booru disambiguation suffix: a bare ``fern`` and the tag the site actually
#: carries, ``fern_(sousou_no_frieren)``, are the same character. Matching both
#: is why the owner can type "fern" and still get a watermark (measured on the
#: live library: 44 files, ALL tagged `fern_(sousou_no_frieren)`, zero bare
#: `fern`). `instr` rather than LIKE: `_` is a LIKE wildcard and would need
#: escaping at every call site.
_TAG_PREFIX_SUFFIX = '_('


def _tag_match_sql() -> str:
    return (
        "(instr(',' || IFNULL(tags, '') || ',', ',' || :tag || ',') > 0 "
        "OR instr(IFNULL(tags, ''), :tag_prefix) > 0)"
    )


async def recent_local_files(tag: str, limit: int = WATERMARK_SAMPLE) -> list[dict]:
    """The newest local files carrying *tag*, dated rows first.

    ── WHY DATED ROWS COME FIRST, NOT NEWEST-FIRST ─────────────────────────────
    Only a row that HAS ``post_date`` can contribute to the watermark, so if the
    ten newest by mtime were all undated, a dated row from three downloads ago
    would be invisible and the tag would silently fall back to `period`. Sorting
    dated rows first makes the sample answer the only question being asked ("what
    is the newest post I own?"), and `mtime DESC` inside each group keeps the
    order stable when ``post_date`` ties (a variant set shares one post).
    """
    limit = _clamp(limit, 1, WATERMARK_SAMPLE)
    async with get_async_session() as session:
        rows = (await session.execute(
            text(
                'SELECT path, name, mtime, source_site, post_date, post_id '  # nosec B608  # _tag_match_sql() is a static fragment; the tag travels as :tag/:tag_prefix
                'FROM files WHERE ' + _tag_match_sql() + ' '
                'ORDER BY CASE WHEN post_date IS NULL THEN 1 ELSE 0 END, '
                'post_date DESC, mtime DESC, path ASC LIMIT :limit'
            ),
            {'tag': tag, 'tag_prefix': f'{tag}{_TAG_PREFIX_SUFFIX}', 'limit': limit},
        )).fetchall()
    return [
        {
            'path': path,
            'name': name,
            'mtime': _int(mtime),
            'source_site': source_site,
            'post_date': _int(post_date) or None,
            'post_id': post_id,
        }
        for path, name, mtime, source_site, post_date, post_id in rows
    ]


def summarize_watermark(rows: list[dict], source_ids: list[str]) -> dict:
    """Pure: the newest dated local row, or ``source='period'`` when there is none.

    ── THE ONE RULE ────────────────────────────────────────────────────────────
    The watermark is the MAXIMUM non-NULL ``post_date`` in the sample, full stop.
    Rows without a date contribute nothing and are never stood in for: `mtime` is
    the download time, which is always LATER than the post, so substituting it
    would hide every post published between upload and download — exactly the
    silence this feature exists to end.

    ``source='period'`` therefore means "this tag has no dated local file", which
    is a statement about the library, not a failure. ``dated`` says how many of
    the ``sampled`` rows could contribute, so a watermark resting on 1 of 10 is
    visibly thinner than one resting on 10 of 10.
    """
    dated = [row for row in rows if row.get('post_date')]
    base = {
        'sampled': len(rows),
        'dated': len(dated),
        'downloaded_at': _iso(max((row['mtime'] for row in rows), default=0)),
    }
    if not dated:
        return {'source': 'period', 'post_date': None, 'post_id': None,
                'from_source': None, **base}
    newest = max(dated, key=lambda row: (row['post_date'], row['mtime']))
    from_source = newest.get('source_site')
    if from_source not in source_ids:
        from_source = None
    return {
        'source': 'library',
        'post_date': newest['post_date'],
        'post_id': str(newest['post_id']).strip() if newest.get('post_id') else None,
        'from_source': from_source,
        **base,
    }


async def library_watermark(tag: str, source_ids: list[str]) -> dict:
    """``summarize_watermark`` over the live library for this tag."""
    rows = await recent_local_files(tag)
    summary = summarize_watermark(rows, source_ids)
    log.debug(
        '[SearchV2] watermark',
        tag=tag[:80],
        source=summary['source'],
        sampled=summary['sampled'],
        dated=summary['dated'],
        post_date=summary['post_date'],
        post_id=summary['post_id'],
    )
    return summary


def since_for_source(watermark: dict, source: str) -> int | None:
    """The id cut-off this watermark supports for *source*, or None.

    A post id orders a site's own stream exactly, and every source this endpoint
    reads returns one — so an id is preferred whenever the watermark's dated row
    came from the SAME site. Two things disqualify it, both deliberately:

      * a different site — ids are per-site, and 19153933 on rule34 is not a
        position on danbooru;
      * a non-numeric id — ``filter_source_posts`` compares with ``<=``, so only
        an int is a safe id comparison.

    None means "filter this source by the date instead", which
    ``filter_source_posts`` already does through ``cutoff``.
    """
    if watermark.get('source') != 'library':
        return None
    if watermark.get('from_source') != source:
        return None
    post_id = watermark.get('post_id')
    if not post_id or not str(post_id).isdigit():
        return None
    return int(post_id)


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
        # Dimensions come with the same payload the cards already use and let the
        # masonry wall size a tile before its preview loads. 0 means "unknown"
        # (rule34 omits them for some posts) and the wall then falls back to its
        # default ratio — never to a guessed aspect.
        'width': _int(raw.get('width')),
        'height': _int(raw.get('height')),
        'is_ai': is_ai_post(source, tags),
    }


def _map_joyreactor_post(post) -> dict:
    tags = [tag.name for tag in (post.tags or [])]
    post_id = _int(post.numeric_id)
    preview_url = post.preview_url or ''
    file_url = post.file_url or ''
    width = 0
    height = 0
    if (not preview_url or not file_url) and post.file_previews:
        first = post.file_previews[0] or {}
        preview_url = preview_url or first.get('preview_url', '')
        file_url = file_url or first.get('url', '')
        width = _int(first.get('width'))
        height = _int(first.get('height'))
    return {
        'source': 'joyreactor',
        'id': post_id,
        'url': post_url('joyreactor', post_id),
        'preview_url': preview_url,
        'file_url': file_url,
        'tags': tags,
        'score': _int(post.rating),
        'created_at': parse_created_at(post.created_at),
        'width': width,
        'height': height,
        'is_ai': is_ai_post('joyreactor', tags),
    }


def _booru_query(source: str, tag: str, ai_mode: str, since_date: str | None = None) -> str:
    """Build the source query: tag + optional negative AI tags + server date.

    ``since_date`` is a ``YYYY-MM-DD`` bound used ONLY by sources that accept a
    server-side date metatag. It now carries the LIBRARY watermark's date rather
    than "now minus a period": a `date:>=` bound of one week would silently drop
    the untagged part of a two-week-old watermark, which is the same class of
    silent truncation the watermark exists to remove.
    """
    parts = [tag]
    suffix = ai_query_suffix(source, ai_mode)
    if suffix:
        parts.append(suffix)
    if since_date and source in SERVER_DATE_FILTER_SOURCES and 'date:' not in tag:
        parts.append(f'date:>={since_date}')
    return ' '.join(parts)


async def _fetch_booru(source: str, tag: str, settings: dict, *,
                       ai_mode: str = 'exclude', since_date: str | None = None,
                       stop_at_id: int | None = None,
                       max_pages: int = MAX_PAGES_PER_SOURCE) -> tuple[list[dict], bool]:
    """Every page of this source's tag search, newest first, within the budget.

    ── WHY IT PAGES AT ALL ─────────────────────────────────────────────────────
    "Everything published after my newest local copy" is not one page: the live
    fern tag had 387 such posts. One `limit=100` request would have reported 100
    and called it done, which is the truncation the owner asked to stop.

    ── HOW IT STOPS, AND WHEN IT SAYS SO ───────────────────────────────────────
    Three exits, and only the last one is truncation: a short page (the source ran
    out), a page that reaches `stop_at_id` (we walked past the watermark — exact,
    so no date arithmetic is involved), or `MAX_PAGES_PER_SOURCE` (the budget ran
    out → `truncated=True`). Requests are spaced by ``SOURCE_INTERVAL`` — 2 req/s
    is the etiquette this repo already follows.
    """
    from backends import search_tags as booru_search

    query = _booru_query(source, tag, ai_mode, since_date)
    log.debug('[SearchV2] search', source=source, query=query, stop_at_id=stop_at_id)
    max_pages = _clamp(max_pages, 1, MAX_PAGES_PER_SOURCE)
    posts: list[dict] = []
    for page in range(1, max_pages + 1):
        data = await booru_search(source, query, page, settings)
        batch = [
            _map_booru_post(source, raw)
            for raw in (data.get('results') or [])
            if isinstance(raw, dict)
        ]
        posts.extend(batch)
        if len(batch) < BOORU_PAGE_SIZE:
            return posts, False
        lowest = min(post['id'] for post in batch if post['id'])
        if stop_at_id is not None and lowest and lowest <= stop_at_id:
            return posts, False
        if page < max_pages:
            await asyncio.sleep(SOURCE_INTERVAL)
    return posts, True


async def _fetch_joyreactor(tag: str, settings: dict, *,
                            stop_at_id: int | None = None) -> tuple[list[dict], bool]:
    """Newest-first fetch; its GraphQL search has no date or tag-exclusion filter."""
    from backends.joyreactor.factory import get_joyreactor_client

    client = await get_joyreactor_client(settings)
    posts: list[dict] = []
    try:
        for page in range(1, JOYREACTOR_PAGES + 1):
            result = await client.search(query=tag, page=page)
            batch = [_map_joyreactor_post(post) for post in (result.results or [])]
            posts.extend(batch)
            # JoyReactor returns 10 posts per page; a short page is the last one.
            if len(batch) < 10:
                return posts, False
            lowest = min((post['id'] for post in batch if post['id']), default=0)
            if stop_at_id is not None and lowest and lowest <= stop_at_id:
                return posts, False
    finally:
        session = getattr(client, 'session', None)
        if session is not None:
            with contextlib.suppress(Exception):
                await session.aclose()
    return posts, True


async def _fetch_one(source: str, tag: str, settings: dict, **kwargs) -> tuple[list[dict], bool]:
    if source == 'joyreactor':
        return await _fetch_joyreactor(tag, settings, stop_at_id=kwargs.get('stop_at_id'))
    return await _fetch_booru(
        source, tag, settings,
        ai_mode=kwargs.get('ai_mode', 'exclude'),
        since_date=kwargs.get('since_date'),
        stop_at_id=kwargs.get('stop_at_id'),
        max_pages=kwargs.get('max_pages', MAX_PAGES_PER_SOURCE),
    )


#: Keyed by the request that produced it. A page turn must NOT re-ask the
#: sources: 4 pages of rule34 is ~2 s and 400 posts, and re-fetching them to
#: render page 2 would be both slower and a fresh chance to answer differently
#: from the page the reader is looking at.
_feed_cache: dict[tuple, tuple[float, dict]] = {}


def _cache_get(key: tuple) -> dict | None:
    hit = _feed_cache.get(key)
    if hit is None:
        return None
    if time.time() - hit[0] > FEED_CACHE_TTL:
        _feed_cache.pop(key, None)
        return None
    return hit[1]


def _cache_put(key: tuple, feed: dict) -> None:
    if len(_feed_cache) >= FEED_CACHE_MAX:
        # Oldest-first eviction; the dict is tiny and insertion-ordered.
        for stale in list(_feed_cache)[:len(_feed_cache) - FEED_CACHE_MAX + 1]:
            _feed_cache.pop(stale, None)
    _feed_cache[key] = (time.time(), feed)


def clear_feed_cache() -> None:
    """Drop every cached feed (tests, and a settings/tag change)."""
    _feed_cache.clear()


async def fetch_new_posts(
    tag: str,
    source_ids: list[str],
    period: str = 'week',
    ai_mode: str = 'exclude',
    page: int = 1,
    per_page: int = NEW_PAGE_SIZE,
) -> dict:
    """Everything published for *tag* after the library's own newest post.

    ── THE CUT-OFF, AND WHAT IT IS NOT ─────────────────────────────────────────
    It is NOT a button and NOT a stored watermark. ``library_watermark`` reads
    the newest local files carrying the tag and takes their maximum
    ``files.post_date``; this function only consumes that number. ``period`` is
    the fallback when the library has no dated row for the tag, and the response
    always names which of the two applied, so the page can say "новое после
    <date> · из вашей библиотеки" instead of implying a date it did not use.

    Per source, the filter is the strongest evidence available: the watermark's
    own post id when that row came from this site (an exact cut in the site's own
    stream), otherwise the date. rule34 needs the id path — its API serves no
    per-post date at all, so a date filter would drop every post it returned.

    Bounds: at most ``MAX_PAGES_PER_SOURCE`` pages per source, at most
    ``PER_SOURCE_CAP`` posts from each and ``MAX_RESULTS`` overall; ``truncated``
    is true whenever a budget — not the data — ended the walk. Per-source
    failures land in ``errors`` and never fail the request.
    """
    watermark = await library_watermark(tag, source_ids)
    settings = load_settings()

    if watermark['source'] == 'library':
        cutoff = None
        since_date = watermark['post_date']
        since_date_str = (
            datetime.fromtimestamp(int(since_date), UTC).strftime('%Y-%m-%d')
            if since_date else None
        )
    else:
        cutoff = period_cutoff(period)
        since_date_str = None

    plan: list[tuple[str, str | None]] = []
    for source_id in source_ids:
        source = get_source(source_id)
        if source is None:
            plan.append((source_id, 'unknown_source'))
        elif source_id not in SUPPORTED_SOURCES:
            plan.append((source_id, 'unsupported_source'))
        else:
            plan.append((source_id, None))

    stopped: dict[str, int | None] = {
        source_id: since_for_source(watermark, source_id) for source_id, _ in plan
    }

    page_budget = MAX_PAGES_PER_SOURCE if watermark['source'] == 'library' else MAX_PAGES_PERIOD
    cache_key = (tag, tuple(source_ids), watermark['source'], watermark['post_date'],
                 cutoff, ai_mode, period)
    feed = _cache_get(cache_key)

    if feed is None:
        coros = [
            _fetch_one(
                source_id, tag, settings,
                ai_mode=ai_mode, since_date=since_date_str,
                stop_at_id=stopped[source_id],
                max_pages=page_budget,
            )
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
            posts, cut = result
            truncated = truncated or cut
            kept = filter_source_posts(
                source_id,
                posts,
                cutoff=cutoff,
                since=stopped[source_id],
                ai_mode=ai_mode,
            )
            if len(kept) >= PER_SOURCE_CAP:
                truncated = True
            by_source[source_id] = kept[:PER_SOURCE_CAP]

        merged = [post for posts in by_source.values() for post in posts]
        # Mixed feeds order by date when it exists and by id otherwise; rule34
        # posts carry no date at all, so `created_at` alone would scramble them.
        merged.sort(key=lambda item: (item['created_at'], item['id']), reverse=True)
        if len(merged) > MAX_RESULTS:
            merged = merged[:MAX_RESULTS]
            truncated = True
        feed = {'posts': merged, 'truncated': truncated, 'errors': errors}
        _cache_put(cache_key, feed)
    else:
        log.debug('[SearchV2] feed cache HIT', tag=tag[:80])

    return {
        **paginate(feed['posts'], page, per_page),
        'watermark': watermark,
        'truncated': feed['truncated'],
        'errors': feed['errors'],
    }


def _error_text(exc: BaseException) -> str:
    text = str(exc).strip()
    if not text:
        text = type(exc).__name__
    return text[:200]
