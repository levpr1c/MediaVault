"""DB indexing for downloaded files — canonical home (P2 merge).

Extracted from the near-identical download blocks: services/content_search_download.py
(single-file + manga) and tasks/content_search_dl_{file,manga,joyreactor}.py.
Behavior preserved exactly per call site via flags.

Also owns ``meta_only_tags`` — the pure CSV filter that ``POST /api/clear_tags``
(db_mgmt.py) uses to reset ``files.tags``. It lives here, next to the module that
merges auto tags into ``files.tags``, so the "what counts as a meta tag" rule has
ONE home (``config.META_TAGS`` + the aspect-ratio token shape).

Contract:
- Computes auto tags + stat + dimensions + aspect-ratio tag + merged tags.
- UPDATE path merges with existing tags; INSERT path adds phash for images.
- source_site stamped on INSERT, backfilled (COALESCE) on UPDATE; never commits.
- post_date / post_id are written on INSERT and backfilled (COALESCE) on
  UPDATE — see ``coerce_post_date`` for why a missing date stays NULL.
- file_tags rows written ONLY when file_tags list is passed
  (dl_file and the single-file block never wrote them).
- Never commits — the caller owns the session.
- Returns {'merged', 'added', 'width', 'height', 'size'} for call-site logging.
"""

import os
import re
import time
from datetime import UTC, datetime

from sqlalchemy import text

from ..config import is_meta_tag
from ..tasks.content_search_helpers import _get_auto_tags
from .media_helpers import compute_dhash, get_aspect_ratio_tag, get_image_dimensions

# The aspect-ratio auto tag is derived per row by
# media_helpers.get_aspect_ratio_tag(w, h) → '16:9', so it is not a literal in
# config.META_TAGS. The PREDICATE that decides "meta or content" is
# config.is_meta_tag(), and the SQL twin is media_helpers._TAG_SURVIVES_SQL; this
# module used to carry a third copy of the regex and that is how the legacy
# `ratio:` shape drifted out of agreement between them.

# Raw download `source` → canonical `files.source_site` (gallery-vue W5-T20,
# recon branch A: site is known at write time, rating is not).
# Mirrors the folder map `content_search_download._SOURCE_FOLDER`
# (r34/dan/nhentai/eh/realbooru/gelbooru/e621); defined HERE — not imported —
# because content_search_download imports this module (reverse import would be
# circular). Single definition: the 5 download twins pass raw `source` through
# and this module canonicalizes. content_rating/content_class are NOT written
# here (unavailable at write time — backfill-at-scan owns them, recon §4).
_RAW_SOURCE_TO_SITE = {
    'r34': 'rule34', 'dan': 'danbooru',
    'nhentai': 'nhentai', 'eh': 'ehentai',
    'realbooru': 'realbooru', 'gelbooru': 'gelbooru', 'e621': 'e621',
    'joyreactor': 'joyreactor',
}

#: Epoch values above this are milliseconds, not seconds. 1e11 seconds is the
#: year 5138, 1e11 milliseconds is 1973 — nothing a booru can publish, so the
#: two scales cannot be confused. See ``coerce_post_date``.
_EPOCH_MS_THRESHOLD = 100_000_000_000


def meta_only_tags(tags: str | None) -> str:
    """Reduce a ``files.tags`` CSV to its meta/auto tokens, spelling and order preserved.

    Exact inverse of ``database._has_non_meta_tags``: a token survives iff that
    predicate rejects it, i.e. it is in ``config.META_TAGS`` or is an
    aspect-ratio auto tag. Contract, and the invariant a caller may assert:
    ``_has_non_meta_tags(meta_only_tags(t)) is False`` for every input.

    The result is '' only when the row had no meta token at all (an extension
    ``config._AUTO_TAG_MAP`` does not cover). Do NOT substitute '' for it: on the
    live DB all 2832 ``files.tags`` values are non-empty and 2829 of them are
    exactly this meta-only set ('photo' x2725, 'animated,sound,video' x60,
    'animated,video' x25, 'animated,gif' x19), while 0 rows hold ''. Blanking a
    row discards the file-type token a rescan re-derives from the extension, and
    'sound' — only an ffprobe probe knows it — for good.
    """
    if not tags:
        return ''
    kept: list[str] = []
    for raw in tags.split(','):
        token = raw.strip()
        if not token or token in kept:
            continue
        if not is_meta_tag(token):
            continue
        kept.append(token)
    return ','.join(kept)


def coerce_post_date(value):
    """Normalise a source post date to unix SECONDS, or ``None``.

    ── WHY THIS REFUSES TO GUESS ───────────────────────────────────────────────
    The column exists so that "what's new" can cut at the newest POST the owner
    already has, instead of at the newest FILE. Those two are not the same
    instant and they never can be: a file is downloaded after its post is
    published, so ``mtime`` is always LATER than the post date. Substituting one
    for the other would silently hide every post published between the upload
    and the download — the exact defect the column was added to remove. So any
    value this function cannot read confidently answers ``None`` and the row
    keeps ``post_date IS NULL``; ``search_v2`` reports ``watermark_source:
    'period'`` when that leaves it without a date, rather than pretending.

    Accepted, because these are the shapes the sources actually serve:
      * ``int`` / ``float`` epoch seconds (rule34 ``change``, nhentai
        ``upload_date``, danbooru ``created_at`` after JSON parse);
      * epoch MILLISECONDS — anything past ``_MS_THRESHOLD`` is divided by 1000
        (a 1970-second date is impossible for a booru post, a 1970-millisecond
        one is 55 years out, so the split is unambiguous);
      * ISO-8601 strings (danbooru / yande.re ``created_at``), with or without
        ``Z``, naive treated as UTC;
      * ``datetime`` (JoyReactor's ``Post.created_at``), naive treated as UTC.

    Rejected: ``0``/negative (no source sends a real post dated 1970, and 0 is
    what a ``.get()`` default produces — that is "absent", not a date), bools
    (``True`` is not a timestamp), and every unparseable string.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        dt = value if value.tzinfo else value.replace(tzinfo=UTC)
        try:
            epoch = int(dt.timestamp())
        except (OverflowError, OSError, ValueError):
            return None
        return epoch if epoch > 0 else None
    if isinstance(value, (int, float)):
        number = int(value)
        if number > _EPOCH_MS_THRESHOLD:
            number //= 1000
        return number if number > 0 else None
    raw = str(value).strip()
    if not raw:
        return None
    try:
        return coerce_post_date(int(raw))
    except ValueError:
        pass
    try:
        dt = datetime.fromisoformat(raw.replace('Z', '+00:00'))
    except ValueError:
        for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d'):
            try:
                dt = datetime.strptime(raw, fmt).replace(tzinfo=UTC)
                break
            except ValueError:
                continue
        else:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    epoch = int(dt.timestamp())
    return epoch if epoch > 0 else None


def coerce_post_id(value):
    """Post id as a stripped string, or ``None``. Never invented, never numeric."""
    if value is None or isinstance(value, bool):
        return None
    raw = str(value).strip()
    return raw or None


def canonical_source_site(raw_source):
    """Map a raw download `source` to canonical `files.source_site`.

    Known raws (r34/dan/nhentai/eh/realbooru/gelbooru/e621/joyreactor) map via
    _RAW_SOURCE_TO_SITE; any other token-shaped raw (a source id the map does
    not know) passes through as-is, lowercased; anything else
    (empty/non-string/non-token) is unknown → None
    (stored as NULL, backfill-at-scan via infer_site_from_path() owns it).
    Idempotent: already-canonical values pass through unchanged.
    """
    if not raw_source or not isinstance(raw_source, str):
        return None
    s = raw_source.strip().lower()
    if not s:
        return None
    if s in _RAW_SOURCE_TO_SITE:
        return _RAW_SOURCE_TO_SITE[s]
    if re.match(r'^[a-z0-9]+$', s):
        return s
    return None


async def index_downloaded_file(session, *, rel_path, target_path, ftype, existing,
                                extra_tags='', file_tags=None, folder_map=None,
                                include_mtime=True, dims_always=False, source=None,
                                post_date=None, post_id=None):
    """Index one downloaded file into files (+ optionally file_tags).

    existing: row-mapping with ['tags']/.get('width'/'height'), or None
        (caller's lookup: find_file_in_db for the download twins, or a
        SELECT tags wrapped as {'tags','width':0,'height':0}).
    extra_tags: CSV string or iterable of tags merged over auto tags.
    file_tags: None (skip) or iterable of (tag, source) rows.
    folder_map: {first_dir: folder_type}; defaults to gallery fallback.
    include_mtime: persist mtime on UPDATE (single-file twins only).
    dims_always: measure dimensions even for non-images
        (manga twins hardcode ftype='image').
    source: raw download source token ('r34', 'dan', 'nhentai', 'eh',
        'realbooru', 'gelbooru', 'e621', 'joyreactor', or any other source id).
        Canonicalized via canonical_source_site(); None (default) preserves
        the old behavior for callers that don't pass a site.
    post_date: the SOURCE's publication time for this file (epoch seconds, ISO
        string, ms epoch or datetime — normalised by ``coerce_post_date``).
        ``None`` (default) stores NULL: callers that do not know the post must
        not pass ``mtime`` instead. Read by ``services.search_v2`` to derive the
        "what's new" watermark.
    post_id: the post this file came from, same source. ``None`` stores NULL.
    """
    site = canonical_source_site(source)
    stamp_date = coerce_post_date(post_date)
    stamp_id = coerce_post_id(post_id)
    if isinstance(extra_tags, str):
        extra_iter = (t.strip() for t in extra_tags.split(','))
    else:
        extra_iter = extra_tags
    auto_tags = _get_auto_tags(target_path)
    auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
    for t in extra_iter:
        t = t.strip() if isinstance(t, str) else t
        if t:
            auto_set.add(t)
    added = len(auto_set)
    stat = os.stat(target_path)
    if dims_always or ftype in ('image', 'video'):
        w, h = get_image_dimensions(target_path)
    else:
        w, h = 0, 0
    ar_tag = get_aspect_ratio_tag(w, h) if w and h else ''
    if ar_tag:
        auto_set.add(ar_tag)
    merged = ','.join(sorted(auto_set))
    first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
    folder_type = (folder_map or {}).get(first_dir, 'gallery')
    if existing is not None:
        existing_tags = existing['tags'] or ''
        existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
        existing_set.update(auto_set)
        merged = ','.join(sorted(existing_set))
        params = {'tags': merged, 'width': w or existing.get('width', 0),
                  'height': h or existing.get('height', 0), 'path': rel_path}
        sql = 'UPDATE files SET tags=:tags, width=:width, height=:height'
        if include_mtime:
            sql += ', mtime=:mtime'
            params['mtime'] = int(os.path.getmtime(target_path))
        if site is not None:
            # Backfill-only: COALESCE never clobbers an already-set site.
            # (find_file_in_db doesn't return source_site, so existing can't
            # tell NULL from set — SQL-side backfill is the safe form.)
            sql += ', source_site=COALESCE(source_site, :source_site)'
            params['source_site'] = site
        if stamp_date is not None:
            # Same backfill-only shape as source_site, for the same reason: the
            # UPDATE path also fires for a re-download whose caller could not
            # read a date, and NULL must not erase a date already stored.
            sql += ', post_date=COALESCE(post_date, :post_date)'
            params['post_date'] = stamp_date
        if stamp_id is not None:
            sql += ', post_id=COALESCE(post_id, :post_id)'
            params['post_id'] = stamp_id
        # site None (unknown source) → column untouched here; backfill-at-scan
        # via infer_site_from_path() owns it. content_rating is never written
        # here (unavailable at write time — recon branch A verdict).
        sql += ' WHERE path=:path'
        await session.execute(text(sql), params)
    else:
        phash = compute_dhash(target_path) if ftype == 'image' else ''
        await session.execute(
            text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, source_site, post_date, post_id) '
                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :source_site, :post_date, :post_id)'),
            {'path': rel_path, 'name': os.path.basename(rel_path), 'type': ftype, 'size': stat.st_size,
             'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
             'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash,
             'source_site': site, 'post_date': stamp_date, 'post_id': stamp_id}
        )
    # `file_tags` is NO LONGER WRITTEN (2026-11-04). Nothing in the app ever read it
    # back — ten writers, zero SELECTs, and the live table holds 0 rows — so every
    # insert was work into the void. The TABLE and the `models.py` model stay (schema
    # rule: never DROP TABLE); only this write path is gone. The `file_tags` argument
    # is kept in the signature so callers do not change, and is simply unused.
    return {'merged': merged, 'added': added, 'width': w, 'height': h, 'size': stat.st_size}
