"""Content-search gallery fetchers — unified per-source gallery logic.

F-31: unifies the gallery fetchers (nhentai and joyreactor) into one module
with per-source fetch functions. The router handlers are thin wrappers over
these.

The plugin fetcher went with the plugin system in pass 2c; the refusal stub
that outlived it, and the dispatcher that routed to it, are gone too — no
endpoint and no SPA call site remains.

Export: fetch_nhentai_gallery, fetch_joyreactor_gallery,
fetch_hentaichan_gallery, _jr_prefetch_cache, _jr_prefetch_cache_ts
"""

import json
import time
from collections.abc import Callable
from urllib.parse import quote

from fastapi.responses import JSONResponse

from backends.joyreactor.factory import get_joyreactor_client

from ..config import load_settings
from ..logging_setup import get_logger
from .cache import TTLCache
from .content_search_manga import is_numeric_id

log = get_logger(__name__)


def _normalize_gallery_url(path: str) -> str:
    """Normalize a gallery/media URL for frontend use.

    External http(s) or /api/ URLs are returned as-is.
    Local paths are wrapped with /api/media?path=... proxy.
    This mirrors the frontend _mediaUrlFn logic server-side.
    """
    if not path:
        return ''
    if path.startswith('http://') or path.startswith('https://') or path.startswith('/api/'):
        return path
    return '/api/media?path=' + quote(path, safe='')


def _make_gallery_page(total: int, pages: list, tags: list, meta: dict) -> dict:
    """Build unified GalleryPage response format.

    Returns a dict with both the new unified fields and preserves
    whatever extra keys are passed in via meta for backward compatibility.
    """
    return {
        'total': total,
        'pages': pages,
        'tags': tags,
        'meta': {
            'title': meta.get('title', ''),
            'artist': meta.get('artist'),
            'type': meta.get('type'),
            'source_url': meta.get('source_url', ''),
            'need_proxy': meta.get('need_proxy', False),
        },
    }


def _build_jr_gallery_result(post, contents: list, post_id: str) -> dict:
    """Build the JoyReactor gallery result dict.

    Shared by _prefetch_jr_pages, fetch_joyreactor_gallery and the unified
    fetch_gallery so the prefetch cache and the direct response can never
    diverge (e.g. a stale single-image cache entry).
    """
    pages = []
    for i, c in enumerate(contents, 1):
        image_url = _normalize_gallery_url(c.url)
        preview_url = _normalize_gallery_url(c.preview_url)
        pages.append({
            'page_number': i,
            'image_url': image_url,
            'preview_url': preview_url,
            'page_url': image_url,
            'poster_url': preview_url,
            'file_url': image_url,
            'width': c.width,
            'height': c.height,
            'type': c.content_type,
        })

    total_pages = len(pages)
    tag_list = [{'name': t.name} for t in post.tags]
    tag_names = [t.name for t in post.tags]
    return {
        'title': post.text or '',
        'pages': pages,
        'total_pages': total_pages,
        'tags': tag_list,
        'author': post.author.username if post.author else '',
        'nsfw': post.nsfw,
        'need_proxy': False,
        'total': total_pages,
        'meta': _make_gallery_page(
            total=total_pages,
            pages=pages,
            tags=tag_names,
            meta={
                'title': post.text or '',
                'artist': post.author.username if post.author else '',
                'type': 'joyreactor',
                'source_url': f'https://joyreactor.cc/post/{post_id}',
                'need_proxy': False,
            },
        )['meta'],
    }


def _build_nhentai_gallery_pages(meta: dict) -> list[dict]:
    """Build unified gallery pages from nhentai meta (pure, no network).

    Each page keeps backward-compatible fields (file_url/page_url/poster_url/type)
    plus optional width/height taken from meta['page_sizes'] by index.
    """
    page_urls = meta.get('page_urls', []) or []
    page_sizes = meta.get('page_sizes') or []
    file_url = meta.get('file_url', '')
    gallery_pages = []
    for i, u in enumerate(page_urls):
        size = page_sizes[i] if isinstance(page_sizes, list) and i < len(page_sizes) else {}
        if not isinstance(size, dict):
            size = {}
        gallery_pages.append({
            'file_url': u,
            'page_url': u,
            'poster_url': file_url,
            'type': 'image',
            'width': size.get('w'),
            'height': size.get('h'),
        })
    return gallery_pages


# ── JoyReactor gallery prefetch cache ──
#
# Third control scan (MEDIUM): this was two process-global plain dicts keyed by a
# caller-supplied post id, with no entry bound and no eviction — the TTL was only a
# filter on READ, so every distinct post id ever requested stayed in memory forever.
#
# It is now the project's `services/cache.TTLCache`, which already has the two
# controls the scan asked for: an entry cap (evicting the entry with the nearest
# `expires_at` first, i.e. the oldest write for a uniform TTL) and a sweep of expired
# entries on every write. What TTLCache does NOT have is a notion of the SIZE of one
# value, and it should not: that limit is a property of THIS cache, so
# `_JRResultCache` adds it. An oversized gallery is not cached at all (and any stale
# entry under the same key is dropped) — a 300-page post must not pin half a
# megabyte for five minutes.
_JR_PREFETCH_TTL = 300  # 5 minutes
_JR_PREFETCH_MAX_ENTRIES = 64
_JR_PREFETCH_MAX_BYTES = 262_144  # 256 KiB of serialized JSON per cached gallery


def _jr_payload_bytes(value: object) -> int | None:
    """Serialized size of one cached gallery, or None when it cannot be serialized."""
    try:
        return len(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
    except (TypeError, ValueError):
        return None


class _JRResultCache(TTLCache[str, dict]):
    """TTLCache with a hard cap on the serialized size of ONE cached gallery."""

    def __init__(
        self,
        *,
        ttl: float,
        max_entries: int,
        max_bytes: int,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        super().__init__(ttl=ttl, clock=clock, max_entries=max_entries)
        self._max_bytes = max_bytes

    def __setitem__(self, key: str, value: dict) -> None:
        size = _jr_payload_bytes(value)
        if size is None or size > self._max_bytes:
            log.warning(
                'jr prefetch: gallery too large to cache — dropped',
                post_id=key,
                size_bytes=size,
                limit_bytes=self._max_bytes,
            )
            self.pop(key, None)
            return
        super().__setitem__(key, value)


_jr_prefetch_cache: _JRResultCache = _JRResultCache(
    ttl=float(_JR_PREFETCH_TTL),
    max_entries=_JR_PREFETCH_MAX_ENTRIES,
    max_bytes=_JR_PREFETCH_MAX_BYTES,
)
# Timestamps stay a separate, equally bounded map: consumers compare `time.time()`
# against them (the cache TTL runs on the monotonic clock) and
# `tasks/content_search_jr.py` writes both maps directly, so both have to stay
# dict-shaped — and both have to be capped, or the timestamps would be the leak.
_jr_prefetch_cache_ts: TTLCache[str, float] = TTLCache(
    ttl=float(_JR_PREFETCH_TTL),
    max_entries=_JR_PREFETCH_MAX_ENTRIES,
)


async def fetch_nhentai_gallery(gid: str) -> dict | JSONResponse:
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    # ONE numeric-id rule for every manga entry point (`isdigit()` accepts
    # non-ASCII digits and the manga downloader already had to be tightened).
    if not is_numeric_id(gid):
        return JSONResponse(status_code=400, content={'error': 'invalid gid'})
    settings = load_settings()
    from backends.api_raw import ApiRawBackend
    backend = ApiRawBackend()
    meta = await backend._fetch_nhentai(gid, settings)
    if not meta or not meta.get('media_id'):
        return JSONResponse(status_code=404, content={'error': 'gallery not found'})
    # Нормализуем URL для фронтенда
    meta['file_url'] = _normalize_gallery_url(meta.get('file_url', ''))
    meta['preview_url'] = _normalize_gallery_url(meta.get('preview_url', ''))
    page_urls = [_normalize_gallery_url(u) for u in meta.get('page_urls', [])]
    meta['page_urls'] = page_urls
    # Unified gallery pages (superset of old pages — backward-compatible)
    meta['pages'] = _build_nhentai_gallery_pages(meta)
    meta['total'] = len(page_urls)
    meta['tags'] = meta.get('tags', [])
    artist = (meta.get('tag_artist') or [None])[0] if meta.get('tag_artist') else None
    meta['meta'] = _make_gallery_page(
        total=meta['total'],
        pages=meta['pages'],
        tags=meta['tags'],
        meta={
            'title': meta.get('title', ''),
            'artist': artist,
            'type': 'nhentai',
            'source_url': f'https://nhentai.net/g/{gid}',
            'need_proxy': True,
        },
    )['meta']
    meta['need_proxy'] = True
    return meta


async def fetch_joyreactor_gallery(post_id: str) -> dict | JSONResponse:
    """Fetch JoyReactor post gallery pages."""
    if not post_id:
        return JSONResponse(status_code=400, content={'error': 'missing post id'})

    settings = load_settings()
    # ── Check prefetch cache ──
    if settings.get('prefetch_jr_gallery', True):
        cached = _jr_prefetch_cache.get(post_id)
        if cached and time.time() - _jr_prefetch_cache_ts.get(post_id, 0) < _JR_PREFETCH_TTL:
            return cached

    client = await get_joyreactor_client(settings)

    try:
        details = await client.get_post(post_id)
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})

    if not details or not details.post:
        return JSONResponse(status_code=404, content={'error': 'post not found'})

    post = details.post
    contents = details.contents or []

    result = _build_jr_gallery_result(post, contents, post_id)
    # Write the fresh result into the prefetch cache so a later request within
    # TTL never serves a stale (e.g. single-image) prefetch entry.
    _jr_prefetch_cache[post_id] = result
    _jr_prefetch_cache_ts[post_id] = time.time()

    return result


async def fetch_hentaichan_gallery(url_or_id: str) -> dict | JSONResponse:
    """Fetch a HentaiChan manga: metadata plus the reader's page list.

    Accepts a manga URL from a search card or a bare numeric id (the id path
    re-resolves through search, which is how the site's broken ``/manga/`` pages
    are avoided). ``pages`` follows the same unified shape as nhentai's, so the
    manga viewer needs no per-source branch for the page list.

    Download links the site publishes as RAR archives are NOT returned: the app
    downloads pages, one at a time, through the normal single-file endpoint.
    """
    target = (url_or_id or '').strip()
    if not target:
        return JSONResponse(status_code=400, content={'error': 'missing url'})

    from backends.hentaichan import HentaiChanError, get_hentaichan_client

    client = get_hentaichan_client(load_settings())
    try:
        details = await client.get_details(target)
        if details is None:
            return JSONResponse(status_code=404, content={'error': 'gallery not found'})
        pages = await client.get_pages(details.url) or []
    except HentaiChanError as exc:
        status = 404 if exc.reason == 'not_found' else 502
        return JSONResponse(status_code=status, content={'error': exc.reason})
    finally:
        await client.aclose()

    gallery_pages = [
        {
            'page_number': page.page_number,
            'file_url': _normalize_gallery_url(page.image_url),
            'page_url': _normalize_gallery_url(page.image_url),
            # The site publishes no separate thumbnails for reader pages.
            'poster_url': _normalize_gallery_url(page.image_url),
            'type': 'image',
            'width': page.width,
            'height': page.height,
        }
        for page in pages
    ]

    total = len(gallery_pages)
    return {
        'id': details.id,
        'title': details.title,
        'pages': gallery_pages,
        'total_pages': total,
        'total': total,
        'tags': [{'name': tag} for tag in details.tags],
        'author': details.author or '',
        'description': details.description or '',
        'translator': details.translator or '',
        'language': details.language or '',
        'cover_url': details.cover_url or '',
        'need_proxy': False,
        'meta': _make_gallery_page(
            total=total,
            pages=gallery_pages,
            tags=details.tags,
            meta={
                'title': details.title,
                'artist': details.author,
                'type': 'hentaichan',
                'source_url': details.url,
                'need_proxy': False,
            },
        )['meta'],
    }

