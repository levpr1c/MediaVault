"""Content-search gallery fetchers — unified per-source gallery logic.

F-31: unifies the 4 near-identical gallery fetchers (nhentai, joyreactor,
plugin, and the unified dispatcher) into one module with per-source fetch
functions. The router handlers are thin wrappers over these.

Export: fetch_nhentai_gallery, fetch_joyreactor_gallery, fetch_plugin_gallery,
fetch_gallery, _jr_prefetch_cache, _jr_prefetch_cache_ts
"""

import time
from types import SimpleNamespace
from urllib.parse import quote, urlparse

from fastapi.responses import JSONResponse

from ..config import load_settings
from ..helpers import log_debug_red, log_error
from ..plugins import get_plugin_for_site

# Hosts requiring proxy routing for hotlink prevention (e.g. NHentai blocks hotlinks)
NEEDS_PROXY: set[str] = {'nhentai.net'}


def _safe_get_page_field(page, field, default=''):
    """Извлечь поле из MangaPage object или dict."""
    if hasattr(page, field):
        return getattr(page, field, default)
    if isinstance(page, dict):
        return page.get(field, default)
    return default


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
_jr_prefetch_cache: dict[str, dict] = {}
_jr_prefetch_cache_ts: dict[str, float] = {}
_JR_PREFETCH_TTL = 300  # 5 minutes


async def _get_joyreactor_client(settings: dict):
    """Build a JoyReactor GraphQL client (authenticated or anonymous)."""
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')
    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()
    return client


async def fetch_nhentai_gallery(gid: str) -> dict | JSONResponse:
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    if not gid or not gid.isdigit():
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

    client = await _get_joyreactor_client(settings)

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


def _resolve_plugin_fns(instance):
    """Resolve get_pages/get_details callables from a plugin instance."""
    get_pages_fn = None
    get_details_fn = None
    if hasattr(instance, 'scraper') and instance.scraper and hasattr(instance.scraper, 'get_pages'):
        get_pages_fn = instance.scraper.get_pages
        if hasattr(instance.scraper, 'get_details'):
            get_details_fn = instance.scraper.get_details
    elif hasattr(instance, 'get_pages'):
        get_pages_fn = instance.get_pages
        if hasattr(instance, 'get_details'):
            get_details_fn = instance.get_details
    return get_pages_fn, get_details_fn


def _build_plugin_gallery_response(site, manga_url, pages, get_details_fn, instance) -> dict:
    """Build the plugin gallery response dict (shared by both endpoints)."""
    page_urls = [_normalize_gallery_url(_safe_get_page_field(p, 'image_url', '')) for p in pages]
    page_types = [_safe_get_page_field(p, 'type', 'image') for p in pages]
    page_posters = [_normalize_gallery_url(_safe_get_page_field(p, 'preview_url', '')) for p in pages]

    details_obj = None
    if get_details_fn:
        try:
            details = get_details_fn(manga_url)
            if isinstance(details, dict):
                inner = details.get('details') or details
                details_obj = SimpleNamespace(
                    title=inner.get('title', ''),
                    tags=inner.get('tags', []),
                    description=inner.get('description', ''),
                    author=inner.get('author', ''),
                    cover_url=inner.get('cover_url', ''),
                )
            elif details:
                details_obj = details
        except Exception:
            pass

    meta = instance.get_metadata()
    gallery_type = meta.get('gallery_type', 'manga')

    need_proxy = any(host in site for host in NEEDS_PROXY) or any(
        any(host in u for host in NEEDS_PROXY) for u in page_urls
    )
    pages_list = [
        {
            'page_url': page_urls[i],
            'poster_url': page_posters[i] if page_posters[i] else None,
            'file_url': page_urls[i],
            'type': page_types[i],
        }
        for i in range(len(page_urls))
    ]
    plugin_tags = details_obj.tags if details_obj else []
    return {
        'success': True,
        'page_urls': page_urls,
        'page_types': page_types,
        'page_posters': page_posters,
        'pages': pages_list,
        'num_pages': len(pages),
        'title': details_obj.title if details_obj else '',
        'tags': plugin_tags,
        'description': details_obj.description if details_obj else '',
        'author': details_obj.author if details_obj else '',
        'cover_url': _normalize_gallery_url(details_obj.cover_url) if details_obj else '',
        'gallery_type': gallery_type,
        'need_proxy': need_proxy,
        # Unified GalleryPage fields (backward-compatible)
        'total': len(pages),
        'meta': _make_gallery_page(
            total=len(pages),
            pages=pages_list,
            tags=plugin_tags,
            meta={
                'title': details_obj.title if details_obj else '',
                'artist': details_obj.author if details_obj else '',
                'type': gallery_type or 'plugin',
                'source_url': manga_url,
                'need_proxy': need_proxy,
            },
        )['meta'],
    }


async def fetch_plugin_gallery(site: str, manga_url: str) -> dict | JSONResponse:
    """Fetch manga gallery pages via plugin scraper."""
    if not site or not manga_url:
        return JSONResponse(status_code=400, content={'error': 'site and url required'})

    _, instance = get_plugin_for_site(site)
    if not instance:
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" not available'})

    get_pages_fn, get_details_fn = _resolve_plugin_fns(instance)

    if not get_pages_fn:
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" does not support gallery'})

    try:
        pages = get_pages_fn(manga_url)
        if not pages:
            return JSONResponse(status_code=404, content={'error': 'no pages found for this manga'})
        return _build_plugin_gallery_response(site, manga_url, pages, get_details_fn, instance)
    except Exception as e:
        import traceback
        log_error('[plugin-gallery] error site=%s: %s\n%s', site, e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': str(e)})


async def fetch_gallery(source: str, gallery_id: str, gallery_url: str, site: str = '') -> dict | JSONResponse:
    """Unified gallery endpoint dispatching to nhentai/joyreactor/plugin sources.

    Args:
        source (required): nhentai | joyreactor | plugin
        gallery_id: gallery/post id for nhentai/joyreactor
        gallery_url: manga/gallery URL for plugin
        site: plugin site name (extracted from url if omitted)
    """
    if not source:
        return JSONResponse(status_code=400, content={'error': 'source is required (nhentai, joyreactor, or plugin)'})

    # ── NHentai ───────────────────────────────────────────────────────────
    if source == 'nhentai':
        if not gallery_id or not gallery_id.isdigit():
            return JSONResponse(status_code=400, content={'error': 'invalid id for nhentai gallery'})
        return await fetch_nhentai_gallery(gallery_id)

    # ── JoyReactor ────────────────────────────────────────────────────────
    if source == 'joyreactor':
        if not gallery_id:
            return JSONResponse(status_code=400, content={'error': 'id is required for joyreactor gallery'})
        return await fetch_joyreactor_gallery(gallery_id)

    # ── Plugin ────────────────────────────────────────────────────────────
    if source == 'plugin':
        if not gallery_url:
            return JSONResponse(status_code=400, content={'error': 'url is required for plugin gallery'})

        # Determine site from optional site param or extract from URL hostname
        if not site:
            try:
                parsed = urlparse(gallery_url)
                hostname = parsed.hostname or ''
                site = hostname.split('.')[0] if hostname else ''
            except Exception:
                site = ''
        return await fetch_plugin_gallery(site, gallery_url)

    # ── Unknown source ────────────────────────────────────────────────────
    return JSONResponse(status_code=400, content={'error': f'unknown source: {source}. Supported: nhentai, joyreactor, plugin'})
