"""Content-search download helpers — R34 category typing for downloads.

`_ensure_r34_download_categories` is the only operation left here: it is
imported by `tasks/content_search_dl_file.py` (the live download path). The
`_SOURCE_FOLDER` table below stays the canonical folder map the other
download/index modules point at.

No route handlers here — only callable operations.
"""

import asyncio
import os
from urllib.parse import urlparse

from ..config import _AUDIO_EXTS, _IMAGE_EXTS, _VIDEO_EXTS
from ..database import _ensure_r34_categories
from ..logging_setup import get_logger
from .media_helpers import compute_md5

log = get_logger(__name__)

# ── Remote filename clamp ─────────────────────────────────────────────────
# A download's extension comes from a REMOTE URL, i.e. from third-party JSON,
# and it decides two things: the name on disk and — via the media serve layer
# — what a browser later renders when that file is opened. A booru that names
# its file `x.html` or `x.svg` would otherwise plant an executable document in
# media_dir. Only the project's own media extensions survive; anything else
# falls back to the historical default. This is not cosmetic sanitisation.
_SAFE_DOWNLOAD_EXTS = _IMAGE_EXTS | _VIDEO_EXTS | _AUDIO_EXTS


def safe_download_extension(url: str, default: str = '.jpg') -> str:
    """Return the URL-path extension only if it is a real media extension."""
    try:
        ext = os.path.splitext(urlparse(url).path)[1].lower()
    except (TypeError, ValueError):
        return default
    if ext in _SAFE_DOWNLOAD_EXTS:
        return ext
    if ext:
        log.warning('download: dropped unsafe remote extension', ext=ext)
    return default

_SOURCE_FOLDER = {
    'r34': 'Rule34', 'dan': 'Danbooru',
    'nhentai': 'nHentai', 'eh': 'E-Hentai',
    'realbooru': 'Realbooru', 'gelbooru': 'Gelbooru', 'e621': 'E621',
    'hentaichan': 'HentaiChan',
    # yande.re downloads land in Downloads/Yandere/. `content_classifier.
    # PATH_FOLDER_TO_SITE` maps the folder back, case-insensitively.
    'yandere': 'Yandere',
    # Canonical site ids resolve to the SAME folder as their raw aliases: a post
    # saved by the search page (source='dan') and by the «Что нового» wall
    # (source='danbooru') must not split into two directories. Additive only —
    # no existing key changed.
    'rule34': 'Rule34', 'danbooru': 'Danbooru', 'ehentai': 'E-Hentai',
}

#: Sites whose md5 tag search returns a dated post row (`created_at`). rule34 is
#: absent on purpose: it answers through ``resolve_r34_post_stamp`` instead, and
#: nhentai/hentaichan/joyreactor have no md5 lookup at all.
_POST_STAMP_SOURCES = frozenset({'danbooru', 'realbooru', 'gelbooru', 'e621'})


async def _ensure_r34_download_categories(*, source, tags, post_id='', settings=None, target_path=''):
    """Categorize R34 content-search download tags with authoritative types.

    Preferred: keyed JSON lookup by post id (s=post&q=index&id={id}&fields=tag_info&json=1);
    fallback when id is absent: keyed md5 lookup of the downloaded file via the existing
    _fetch_rule34 path (tags=md5:{md5}&fields=tag_info). Both reuse the rule34:[uid,key]
    credential plumbing (presence-logging only, never key values) and the shared
    _parse_r34_tag_info / _ensure_r34_categories machinery (wire strings only,
    merge-only upsert with source='rule34'). Without creds (or on lookup failure)
    falls back to the existing :-prefix heuristic inside _ensure_r34_categories —
    behavior never regresses. Non-R34 sources and empty tag lists are no-ops.

    Returns the post identity it learned on the way, for ``files.post_date`` /
    ``files.post_id`` (see ``resolve_r34_post_stamp``). Annotating categories and
    learning the post date are the SAME lookup, which is why this returns it
    instead of a second function making a second request.
    """
    s = (source or '').strip().lower()
    if s not in ('r34', 'rule34'):
        return {'post_id': None, 'post_date': None}
    tag_list = [t.strip() for t in tags.split(',') if t.strip()] if isinstance(tags, str) else []
    if not tag_list:
        return {'post_id': None, 'post_date': None}
    creds = ((settings or {}).get('credentials', {}) or {}).get('rule34', {}) or {}
    uid, key = creds.get('uid', ''), creds.get('key', '')
    log.debug(
        '[ContentSearch] r34 categories',
        tags=len(tag_list),
        post_id=post_id or 'NONE',
        uid='SET' if uid else 'MISSING',
        key_state='SET' if key else 'MISSING',
    )
    tag_info = {}
    res = {}
    if uid and key:
        try:
            from backends.api_raw import ApiRawBackend
            backend = ApiRawBackend()
            if post_id and str(post_id).strip().isdigit():
                res = await backend._fetch_rule34_by_id(str(post_id).strip(), uid, key)
            elif target_path:
                md5 = await asyncio.to_thread(compute_md5, target_path)
                if md5:
                    res = await backend._fetch_rule34(md5, uid, key)
            tag_info = (res or {}).get('tag_info', {}) or {}
        except Exception as e:
            log.debug('[ContentSearch] r34 categories: tag_info lookup ERROR', error=e)
            tag_info = {}
            res = {}
    await _ensure_r34_categories(tag_list, tag_info or None)
    return resolve_r34_post_stamp(res, post_id)


def resolve_r34_post_stamp(payload, requested_id=''):
    """Post id + post date out of a rule34 DAPI post payload.

    ── WHY ``change`` AND NOT ``created_at`` ───────────────────────────────────
    rule34 is a gelbooru-0.2 fork and its post listing carries NO ``created_at``:
    measured against the live API, neither the ``json=1`` nor the XML response
    has that field, and asking for ``fields=created_at`` does not add it. The one
    date it serves is ``change`` — last-modified, which for a post that was never
    edited is its upload time (verified against four downloaded fern posts: each
    ``change`` precedes that file's mtime, and it rises with post id).

    So the stored value is honestly "the source's own date for this post", with
    the r34 caveat recorded here rather than hidden. Anything unrecognised →
    ``None``, never ``mtime``.
    """
    from .db_index import coerce_post_date, coerce_post_id

    if not isinstance(payload, dict):
        return {'post_id': coerce_post_id(requested_id), 'post_date': None}
    stamp_id = coerce_post_id(payload.get('post_id')) or coerce_post_id(requested_id)
    stamp_date = coerce_post_date(payload.get('created_at')) or coerce_post_date(payload.get('changed_at'))
    return {'post_id': stamp_id, 'post_date': stamp_date}


async def resolve_post_stamp(source, *, md5='', post_id='', settings=None):
    """Post id + date for a file being written, from ONE source lookup.

    Used by the samples→original path (`services/download_original.py`), which is
    handed an md5 and a file URL but no post: the md5 IS the post key on every
    booru this app talks to (`tags=md5:<hash>`), so one lookup answers both
    `post_id` and the date.

    ── WHAT EACH SOURCE CAN ACTUALLY ANSWER ────────────────────────────────────
    rule34  — keyed JSON by id or md5; date comes from `change` (the API has no
              `created_at`; see `resolve_r34_post_stamp`). Without credentials
              the keyed payload is unreachable, so the date stays NULL.
    others  — the md5 tag search, whose rows carry `created_at`.

    Bounded and best-effort ON PURPOSE: one request, no retry logic of its own
    (the clients already retry), every failure answers NULLs. A download must not
    fail because a date could not be read, and NULL is the honest outcome — never
    a fallback to `mtime`.
    """
    from .db_index import canonical_source_site

    empty = {'post_id': str(post_id or '').strip() or None, 'post_date': None}
    site = canonical_source_site(source)
    if site == 'rule34':
        creds = ((settings or {}).get('credentials', {}) or {}).get('rule34', {}) or {}
        uid, key = creds.get('uid', ''), creds.get('key', '')
        if not (uid and key):
            return empty
        try:
            from backends.api_raw import ApiRawBackend
            backend = ApiRawBackend()
            if post_id and str(post_id).strip().isdigit():
                payload = await backend._fetch_rule34_by_id(str(post_id).strip(), uid, key)
            elif md5:
                payload = await backend._fetch_rule34(md5, uid, key)
            else:
                return empty
        except Exception as e:
            log.debug('[ContentSearch] post stamp lookup failed', source=site, error=e)
            return empty
        return resolve_r34_post_stamp(payload, post_id)

    if site not in _POST_STAMP_SOURCES or not md5:
        return empty
    try:
        from backends import search_tags
        data = await search_tags(site, f'md5:{md5}', 1, settings)
    except Exception as e:
        log.debug('[ContentSearch] post stamp lookup failed', source=site, error=e)
        return empty
    results = data.get('results') if isinstance(data, dict) else None
    if not results or not isinstance(results[0], dict):
        return empty
    first = results[0]
    from .db_index import coerce_post_date, coerce_post_id
    return {
        'post_id': coerce_post_id(first.get('id')),
        'post_date': coerce_post_date(first.get('created_at')),
    }
