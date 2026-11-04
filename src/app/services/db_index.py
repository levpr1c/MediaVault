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
- file_tags rows written ONLY when file_tags list is passed
  (dl_file and the single-file block never wrote them).
- Never commits — the caller owns the session.
- Returns {'merged', 'added', 'width', 'height', 'size'} for call-site logging.
"""

import os
import re
import time

from sqlalchemy import text

from ..config import META_TAGS
from ..tasks.content_search_helpers import _get_auto_tags
from .media_helpers import compute_dhash, get_aspect_ratio_tag, get_image_dimensions

# The aspect-ratio auto tag is NOT in config.META_TAGS: it is derived per row by
# media_helpers.get_aspect_ratio_tag(w, h) → '16:9'. database._has_non_meta_tags
# exempts it with the same regex, and so does media_helpers._UNTAGGED_SQL.
_ASPECT_RATIO_TOKEN_RE = re.compile(r'^\d+:\d+$')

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
        if token not in META_TAGS and not _ASPECT_RATIO_TOKEN_RE.match(token):
            continue
        kept.append(token)
    return ','.join(kept)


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
                                include_mtime=True, dims_always=False, source=None):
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
    """
    site = canonical_source_site(source)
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
        # site None (unknown source) → column untouched here; backfill-at-scan
        # via infer_site_from_path() owns it. content_rating is never written
        # here (unavailable at write time — recon branch A verdict).
        sql += ' WHERE path=:path'
        await session.execute(text(sql), params)
    else:
        phash = compute_dhash(target_path) if ftype == 'image' else ''
        await session.execute(
            text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, source_site) '
                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :source_site)'),
            {'path': rel_path, 'name': os.path.basename(rel_path), 'type': ftype, 'size': stat.st_size,
             'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
             'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash,
             'source_site': site}
        )
    # `file_tags` is NO LONGER WRITTEN (2026-11-04). Nothing in the app ever read it
    # back — ten writers, zero SELECTs, and the live table holds 0 rows — so every
    # insert was work into the void. The TABLE and the `models.py` model stay (schema
    # rule: never DROP TABLE); only this write path is gone. The `file_tags` argument
    # is kept in the signature so callers do not change, and is simply unused.
    return {'merged': merged, 'added': added, 'width': w, 'height': h, 'size': stat.st_size}
