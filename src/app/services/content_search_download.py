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
}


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
    """
    s = (source or '').strip().lower()
    if s not in ('r34', 'rule34'):
        return
    tag_list = [t.strip() for t in tags.split(',') if t.strip()] if isinstance(tags, str) else []
    if not tag_list:
        return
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
    if uid and key:
        try:
            from backends.api_raw import ApiRawBackend
            backend = ApiRawBackend()
            res = {}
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
    await _ensure_r34_categories(tag_list, tag_info or None)
