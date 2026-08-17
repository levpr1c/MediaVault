"""Content search routes: 13 API routes for content search and download.

Экспорт: content_search_router
Миграция из web_app.py (строки 2107-3578).
"""

import asyncio
import contextlib
import os
import re
import time
from types import SimpleNamespace
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from typing import cast

from ..auth import require_admin, require_auth
from ..config import HTTP_TIMEOUT_LONG, HTTP_TIMEOUT_MEDIUM, load_settings
from ..database import (
    _NHENTAI_TYPE_MAP,
    _R34_CAT_PREFIXES,
    _ensure_categories,
    find_file_in_db,
    get_async_session,
)
from ..helpers import log_debug, log_debug_red, log_error, log_info
from ..i18n import _t
from ..plugins import get_plugin_download_folder, get_plugin_for_site
from ..services.booru_client import BooruClientFactory
from ..state import spawn_task
from ..tasks.content_search import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_file_type,
    _get_image_dimensions,
    bg_download_file,
    bg_download_joyreactor,
    bg_download_manga,
    bg_download_plugin,
    download_tasks,
    download_tasks_lock,
    start_background_task,
)
from .admin import require_permission

# AI filter tags per site (meta tags only, not model-specific)
AI_FILTER_TAGS = {
    'rule34': '-ai_generated -AI_Generated -ai-assisted -deepfake',
    'danbooru': '-ai-generated -ai-assisted',
    'gelbooru': '-ai-generated -ai-assisted -ai_art',
    'realbooru': '-ai_generated -deepfake',
}

# AI tag patterns for post-fetch detection (lowercased)
_AI_TAG_PATTERNS = [
    'ai_generated', 'ai-generated', 'ai_assisted', 'ai-assisted',
    'ai_art', 'deepfake', 'ai generated',
]

# Hosts requiring proxy routing for hotlink prevention (e.g. NHentai blocks hotlinks)
NEEDS_PROXY: set[str] = {'nhentai.net'}

content_search_router = APIRouter()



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

    Shared by _prefetch_jr_pages, api_content_search_joyreactor_gallery and the
    unified api_content_search_gallery so the prefetch cache and the direct
    response can never diverge (e.g. a stale single-image cache entry).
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


async def _prefetch_jr_pages(post_ids: list[str], settings: dict) -> None:
    """Background task: prefetch JoyReactor gallery pages for all posts.

    Caches gallery data in _jr_prefetch_cache with TTL so that
    api_content_search_joyreactor_gallery can return data instantly.
    """
    log_debug_red('[JR Prefetch] starting prefetch for %d posts', len(post_ids))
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

    now = time.time()
    for post_id in post_ids:
        # Skip if already cached and fresh
        if post_id in _jr_prefetch_cache:
            if now - _jr_prefetch_cache_ts.get(post_id, 0) < _JR_PREFETCH_TTL:
                continue

        try:
            details = await client.get_post(post_id)
            if not details or not details.post:
                continue

            contents = details.contents or []
            _jr_prefetch_cache[post_id] = _build_jr_gallery_result(details.post, contents, post_id)
            _jr_prefetch_cache_ts[post_id] = time.time()
            log_debug_red('[JR Prefetch] cached post_id=%s pages=%d', post_id, len(contents))
        except Exception as e:
            log_debug_red('[JR Prefetch] failed post_id=%s error=%s', post_id, e)

    log_debug_red('[JR Prefetch] done prefetch for %d posts', len(post_ids))


async def search_joyreactor(query, page=1, settings=None):
    """Поиск через JoyReactor GraphQL API."""
    log_debug_red('[ContentSearch] search_joyreactor: query="%s" page=%d', query, page)

    credentials = (settings or {}).get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')
    log_debug_red('[ContentSearch] search_joyreactor: auth=%s', 'credentials' if username else 'anonymous')

    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()

    result = await client.search(query=query, page=page)

    posts = []
    for p in result.results:
        # Fallback: use file_previews when preview_url/file_url are empty
        # (happens for all-video posts where file_url is None, or posts
        # with no parseable attributes)
        preview_url = p.preview_url or ''
        file_url = p.file_url or ''
        if (not preview_url or not file_url) and p.file_previews:
            first = p.file_previews[0]
            if not preview_url:
                preview_url = first.get('preview_url', '')
            if not file_url:
                file_url = first.get('url', '')

        posts.append({
            'id': str(p.numeric_id),
            'title': p.text or '',
            'tags': [t.name for t in p.tags],
            'preview_url': preview_url,
            'file_url': file_url,
            'source': 'joyreactor',
            'rating': p.rating,
            'nsfw': p.nsfw,
            'file_count': p.file_count,
        })

    log_debug_red('[ContentSearch] search_joyreactor: %d results total=%d', len(posts), result.total)
    return {'results': posts, 'total': result.total}


@content_search_router.get('/api/content-mgmt/search')
async def api_content_search(request: Request, user: dict = Depends(require_permission('search'))):
    """API: parallel search across selected sites."""
    q = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    sites_param = request.query_params.get('sites', 'r34,dan,nhentai,eh')
    filter_ai = request.query_params.get('filter_ai', '0') == '1'
    log_debug_red('[ContentSearch] api_content_search: query="%s" page=%d sites=%s filter_ai=%d user=%s',
                  q, page, sites_param, filter_ai, user.get('username', ''))
    if not q:
        log_debug_red('[ContentSearch] api_content_search: empty query, returning 400')
        return JSONResponse(status_code=400, content={'error': 'no query'})

    # Аналитика: тип поиска — детерминированное правило. Один тег без
    # пробелов (или запрос с namespace ':') считается tag-поиском,
    # многословный запрос — text-поиском.
    from ..services import metrics
    search_type = 'tag' if (':' in q or ' ' not in q.strip()) else 'text'
    metrics.searches_total.labels(source=sites_param, type=search_type).inc()

    from backends import search_tags
    site_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'eh': 'ehentai', 'jr': 'joyreactor'}
    booru_site_map = {'realbooru': 'realbooru', 'gelbooru': 'gelbooru', 'e621': 'e621'}

    plugin_site_map = {}
    pm = getattr(request.app.state, 'plugin_manager', None)
    loaded_plugins = getattr(request.app.state, 'plugins_loaded', {})
    if pm:
        _loaded = pm.list_loaded()
        for info in _loaded:
            if 'search' not in info.get('methods', []):
                continue
            instance = loaded_plugins.get(info['name'])
            instance_meta = {}
            if instance and hasattr(instance, 'get_metadata'):
                with contextlib.suppress(Exception):
                    instance_meta = instance.get_metadata()
            meta = {**info['metadata'], **instance_meta}
            search_sites = meta.get('search_sites', []) or [info['name']]
            if instance and hasattr(instance, 'search'):
                for sid in search_sites:
                    plugin_site_map[sid] = instance

    set(site_map.keys()) | set(booru_site_map.keys()) | set(plugin_site_map.keys())
    requested_sites = sites_param.split(',') if sites_param else []
    standard_sites = [site_map[s] for s in requested_sites if s in site_map]
    booru_sites = [s for s in requested_sites if s in booru_site_map]
    plugin_sites = [s for s in requested_sites if s in plugin_site_map]

    results = {}
    total = 0
    log_debug_red('[ContentSearch] api_content_search: query="%s" page=%d filter_ai=%d', q, page, filter_ai)
    log_debug_red('[ContentSearch] api_content_search: standard=%s booru=%s plugin=%s', standard_sites, booru_sites, plugin_sites)
    settings = load_settings()
    nh_has_key = bool(settings.get('credentials', {}).get('nhentai', {}).get('key', ''))
    nh_key_warning = False
    if 'nhentai' in standard_sites:
        fb = settings.get('fetch_backend', {})
        nh_backend = fb.get('nhentai') or 'api_raw'
        if nh_backend == 'api_raw':
            log_debug('[NHentai] using api_raw backend (public API v2)')
        log_debug('[NHentai] key_exists=%s backend=%s', nh_has_key, nh_backend)
        log_debug_red('[ContentSearch] nhentai: key=%s backend=%s', nh_has_key, nh_backend)

    # Исключаем joyreactor из пула — обрабатывается отдельно (GraphQL)
    standard_for_pool = [s for s in standard_sites if s != 'joyreactor']
    if standard_for_pool:
        log_debug_red('[ContentSearch] pool search: sites=%s query="%s" page=%d', standard_for_pool, q, page)
        def _make_timed_search(src, query, page, settings):
            async def _search():
                t0 = time.monotonic()
                try:
                    result = await search_tags(src, query, page, settings)
                    dt = time.monotonic() - t0
                    log_debug('[ContentSearch] timing source=%s dt=%.2fs', src, dt)
                    return result
                except Exception as e:
                    dt = time.monotonic() - t0
                    log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', src, dt, e)
                    raise
            return _search

        coros = {}
        for s in standard_for_pool:
            site_q = q
            if filter_ai:
                ai_suffix = AI_FILTER_TAGS.get(s)
                if ai_suffix:
                    site_q = q + ' ' + ai_suffix
            if s == 'nhentai':
                log_debug('[NHentai] searching: query="%s" page=%d key_exists=%s', site_q, page, nh_has_key)
            log_debug_red('[ContentSearch] pool: launching search_tags(%s, "%s", page=%d)', s, site_q, page)
            coros[s] = _make_timed_search(s, site_q, page, settings)()
        results_list = await asyncio.gather(*coros.values(), return_exceptions=True)
        for s, result in zip(coros.keys(), results_list):
            if isinstance(result, Exception):
                results[s] = {'results': [], 'total': 0}
                log_debug_red('[ContentSearch] pool %s ERROR: %s', s, result)
                if s == 'nhentai':
                    log_debug_red('[NHentai] search ERROR: %s', result)
            else:
                results[s] = result
                if filter_ai and s in ('nhentai', 'ehentai'):
                    items = results[s].get('results', [])
                    results[s]['results'] = [
                        item for item in items
                        if not any(
                            p in ' '.join(
                                str(t) for t in item.get('tags', [])
                            ).lower()
                            for p in _AI_TAG_PATTERNS
                        )
                    ]
                n = len(results[s].get('results', []))
                total += results[s].get('total', n)
                log_debug_red('[ContentSearch] pool %s: %d results total=%d', s, n, results[s].get('total', n))
                if s == 'nhentai':
                    log_debug('[NHentai] response: %d results total=%d', n, results[s].get('total', n))
                log_debug('[ContentSearch API] %s: %d results', s, n)

    # Booru clients: Realbooru, Gelbooru, E621
    if booru_sites:
        log_debug_red('[ContentSearch] booru search: sites=%s query="%s" page=%d', booru_sites, q, page)
        _booru_creds = settings.get('credentials', {})
        for site_key in booru_sites:
            site_q = q
            if filter_ai:
                ai_suffix = AI_FILTER_TAGS.get(site_key)
                if ai_suffix:
                    site_q = q + ' ' + ai_suffix
            creds = _booru_creds.get(site_key, {})
            client = BooruClientFactory.get_client(site_key, credentials=creds)
            if not client:
                log_debug_red('[ContentSearch] booru %s: no client available, skipping', site_key)
                continue
            t0 = time.monotonic()
            try:
                log_debug_red('[ContentSearch] booru %s: searching query="%s" page=%d', site_key, site_q, page)
                raw = client.search(site_q, page=page, limit=100)
                items = raw.get('results', [])
                # Map unified format → expected format for frontend
                mapped = []
                for r in items:
                    mapped.append({
                        'id': r.get('id', ''),
                        'tags': r.get('tags', []),
                        'tag_artist': r.get('tag_artist', []),
                        'tag_character': r.get('tag_character', []),
                        'tag_copyright': r.get('tag_copyright', []),
                        'tag_general': r.get('tag_general', []),
                        'tag_meta': r.get('tag_meta', []),
                        'file_url': r.get('image_url', ''),
                        'preview_url': r.get('preview_url', '') or r.get('image_url', ''),
                        'sample_url': r.get('image_url', ''),
                        'width': r.get('width', 0),
                        'height': r.get('height', 0),
                        'created_at': r.get('created_at', ''),
                        'rating': r.get('rating', 'general'),
                    })
                results[site_key] = {
                    'results': mapped,
                    'total': raw.get('total', len(mapped)),
                }
                total += results[site_key]['total']
                dt = time.monotonic() - t0
                log_debug('[ContentSearch] timing source=%s dt=%.2fs', site_key, dt)
                log_debug_red('[ContentSearch] booru %s: %d results total=%d', site_key, len(mapped), results[site_key]['total'])
            except Exception as e:
                dt = time.monotonic() - t0
                log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', site_key, dt, e)
                results[site_key] = {'results': [], 'total': 0}
                log_debug_red('[ContentSearch] booru %s ERROR: %s', site_key, e)

    if 'joyreactor' in standard_sites:
        log_debug_red('[ContentSearch] joyreactor: searching query="%s" page=%d', q, page)
        t0 = time.monotonic()
        try:
            results['joyreactor'] = await search_joyreactor(q, page, settings)
            total += results['joyreactor'].get('total', 0)
            jr_count = len(results['joyreactor'].get('results', []))
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=joyreactor dt=%.2fs', dt)
            log_debug_red('[ContentSearch] joyreactor: %d results total=%d', jr_count, results['joyreactor'].get('total', 0))
        except Exception as e:
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=joyreactor dt=%.2fs ERROR=%s', dt, e)
            results['joyreactor'] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch] joyreactor ERROR: %s', e)

    # ── Background prefetch of JoyReactor gallery pages ──
    jr_data = results.get('joyreactor', {})
    jr_results_list = jr_data.get('results', [])
    if jr_results_list and settings.get('prefetch_jr_gallery', True):
        jr_post_ids = [r.get('id', '') for r in jr_results_list if r.get('id', '')]
        if jr_post_ids:
            log_debug_red('[ContentSearch] launching JR prefetch for %d posts', len(jr_post_ids))
            spawn_task('content-search-jr-prefetch', _prefetch_jr_pages(jr_post_ids, settings))

    for s in plugin_sites:
        instance = plugin_site_map[s]
        log_debug_red('[ContentSearch] plugin %s: searching query="%s" page=%d', s, q, page)
        t0 = time.monotonic()
        try:
            plugin_results = instance.search(q, page=page)
            raw = plugin_results.get('results', [])
            results[s] = {
                'results': [
                    {
                        **r,
                        '_source': s,
                        '_sourceUrl': r.get('url', ''),
                        'file_url': r.get('file_url', r.get('url', '')),
                        'preview_url': r.get('preview_url', r.get('thumbnail', '')),
                    }
                    for r in raw
                ],
                'total': plugin_results.get('total', 0),
            }
            total += results[s]['total']
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=%s dt=%.2fs', s, dt)
            log_debug_red('[ContentSearch] plugin %s: %d results total=%d', s, results[s]['total'], results[s]['total'])
        except Exception as e:
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', s, dt, e)
            results[s] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch] plugin %s ERROR: %s', s, e)

    cat_fields = {
        'tag_artist': 'artist',
        'tag_character': 'character',
        'tag_copyright': 'copyright',
        'tag_translator': 'translator',
        'tag_general': 'general',
        'tag_meta': 'meta',
        'tag_language': 'language',
        'tag_category': 'category',
    }
    cat_colors = {
        'artist': '#ff4444',
        'character': '#44cc44',
        'copyright': '#4488ff',
        'translator': '#ff8800',
        'general': '#cccccc',
        'meta': '#999999',
        'language': '#ffaa00',
        'category': '#aa66ff',
        'uncategorized': '#666666',
    }
    db_cat_map = {}
    try:
        async with get_async_session() as session:
            db_rows = (
                await session.execute(text('SELECT tag_name, category FROM tag_category_members'))
            ).fetchall()
            color_rows = (
                await session.execute(text('SELECT name, color FROM tag_categories'))
            ).fetchall()
        for tag_name, cat_name in db_rows:
            db_cat_map[tag_name] = cat_name
        for cat_name, color in color_rows:
            cat_colors[cat_name] = color
    except Exception:
        pass
    for site_key, site_data in results.items():
        items = site_data.get('results', [])
        for r in items:
            all_categorized = set()
            tags_by_cat = {}
            for field, cat_name in cat_fields.items():
                tags = r.get(field, [])
                if tags:
                    tags_by_cat[cat_name] = tags
                    for t in tags:
                        all_categorized.add(t)
            remaining = [t for t in r.get('tags', []) if t not in all_categorized]
            uncategorized = []
            for t in remaining:
                db_cat = db_cat_map.get(t)
                # Rule34 namespace prefix heuristic (mirrors database._categorize_r34_tag):
                # 'artist:x' → artist, 'character:y' → character, 'series:z' → copyright,
                # even without a DB record. Unknown prefixes stay uncategorized.
                if not db_cat and isinstance(t, str) and ':' in t:
                    db_cat = _R34_CAT_PREFIXES.get(t.split(':', 1)[0].lower())
                if db_cat:
                    tags_by_cat.setdefault(db_cat, []).append(t)
                else:
                    uncategorized.append(t)
            if uncategorized:
                tags_by_cat['uncategorized'] = uncategorized
            r['tags_by_category'] = tags_by_cat
            all_tags_text = ' '.join(
                str(t) for t in (r.get('tags', []) if isinstance(r.get('tags', []), list) else [r.get('tags', '')])
            ).lower()
            r['is_ai_generated'] = any(p in all_tags_text for p in _AI_TAG_PATTERNS)
            if site_key == 'danbooru':
                artists = r.get('tag_artist') or []
                r['author'] = artists[0] if artists else ''
                r.setdefault('created_at', '')
            elif site_key == 'rule34':
                owner = r.get('owner', '')
                if owner:
                    r['author'] = owner
                else:
                    tags = r.get('tags', [])
                    author = ''
                    for tag in tags:
                        if isinstance(tag, str) and tag.startswith('author:'):
                            author = tag[len('author:'):].strip()
                            break
                    r['author'] = author
                r.setdefault('created_at', '')
            elif site_key == 'nhentai':
                artist_tags = r.get('tag_artist') or []
                if artist_tags:
                    r['author'] = artist_tags[0] if isinstance(artist_tags, list) else str(artist_tags)
                else:
                    tags = r.get('tags', [])
                    author = ''
                    for tag in tags:
                        if isinstance(tag, str) and tag.startswith('artist:'):
                            author = tag.split(':', 1)[1].strip()
                            break
                    r['author'] = author
                r.setdefault('created_at', '')
            else:
                r.setdefault('author', '')
                r.setdefault('created_at', '')
    log_debug_red('[ContentSearch] done: query="%s" total=%d sites=%s', q, total, list(results.keys()))
    for site_key, site_data in results.items():
        log_debug_red('[ContentSearch] response %s: %d items total=%d', site_key, len(site_data.get('results', [])), site_data.get('total', 0))
    resp = {'results': results, 'total': total, 'cat_colors': cat_colors}
    if nh_key_warning:
        resp['nhentai_warning'] = True
    return JSONResponse(
        content=resp,
        headers={
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
        },
    )


@content_search_router.get('/api/content-mgmt/plugin-sources')
async def api_content_mgmt_plugin_sources(request: Request, user: dict = Depends(require_permission('search'))):
    """Return search sources from loaded plugins that have search() capability."""
    log_debug_red('[ContentSearch] plugin_sources: user=%s', user.get('username', ''))
    sources = []
    pm = getattr(request.app.state, 'plugin_manager', None)
    loaded_plugins = getattr(request.app.state, 'plugins_loaded', {})
    if pm:
        for info in pm.list_loaded():
            if 'search' not in info.get('methods', []):
                continue
            name = info['name']
            instance = loaded_plugins.get(name)
            instance_meta = {}
            if instance:
                with contextlib.suppress(Exception):
                    instance_meta = instance.get_metadata()
            meta = {**info['metadata'], **instance_meta}
            search_sites = meta.get('search_sites', []) or [name]
            for site_id in search_sites:
                is_gallery = False
                if instance:
                    with contextlib.suppress(Exception):
                        is_gallery = (hasattr(instance, 'scraper') and hasattr(instance.scraper, 'get_pages')) or hasattr(instance, 'get_pages')
                sources.append({
                    'id': site_id,
                    'label': meta.get('description', site_id),
                    'type': 'gallery' if is_gallery else 'single',
                    'gallery_type': meta.get('gallery_type', 'manga') if is_gallery else None,
                })
    log_debug_red('[ContentSearch] plugin_sources: %d sources found', len(sources))
    return {'sources': sources}


@content_search_router.get('/api/content-mgmt/search/nhentai-gallery')
async def api_content_search_nhentai_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    gid = (request.query_params.get('gid') or '').strip()
    log_debug_red('[ContentSearch] nhentai_gallery: gid="%s" user=%s', gid, user.get('username', ''))
    if not gid or not gid.isdigit():
        log_debug_red('[ContentSearch] nhentai_gallery: invalid gid="%s", returning 400', gid)
        return JSONResponse(status_code=400, content={'error': 'invalid gid'})
    settings = load_settings()
    backend_name = (settings.get('fetch_backend', {}) or {}).get('nhentai', 'api_raw')
    log_debug_red('[ContentSearch] nhentai_gallery: gid=%s backend=%s', gid, backend_name)
    from backends.api_raw import ApiRawBackend
    backend = ApiRawBackend()
    meta = await backend._fetch_nhentai(gid, settings)
    if not meta or not meta.get('media_id'):
        log_debug_red('[ContentSearch] nhentai_gallery: gid=%s not found (404)', gid)
        return JSONResponse(status_code=404, content={'error': 'gallery not found'})
    log_debug_red('[ContentSearch] nhentai_gallery: gid=%s found, media_id=%s tags=%d', gid, meta.get('media_id'), len(meta.get('tags', [])))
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


@content_search_router.get('/api/content-mgmt/search/joyreactor-gallery')
async def api_content_search_joyreactor_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch JoyReactor post gallery pages."""
    post_id = (request.query_params.get('id') or '').strip()
    log_debug_red('[ContentSearch] joyreactor_gallery: post_id="%s" user=%s', post_id, user.get('username', ''))
    if not post_id:
        log_debug_red('[ContentSearch] joyreactor_gallery: missing post_id, returning 400')
        return JSONResponse(status_code=400, content={'error': 'missing post id'})

    settings = load_settings()
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    auth = 'credentials' if credentials.get('username') else 'anonymous'
    log_debug_red('[ContentSearch] joyreactor_gallery: post_id=%s auth=%s', post_id, auth)

    # ── Check prefetch cache ──
    if settings.get('prefetch_jr_gallery', True):
        cached = _jr_prefetch_cache.get(post_id)
        if cached and time.time() - _jr_prefetch_cache_ts.get(post_id, 0) < _JR_PREFETCH_TTL:
            log_debug_red('[ContentSearch] joyreactor_gallery: returning cached prefetch for post_id=%s', post_id)
            return cached

    username = credentials.get('username', '')
    password = credentials.get('password', '')
    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()

    try:
        details = await client.get_post(post_id)
    except Exception as e:
        log_debug_red('[ContentSearch] joyreactor_gallery: post_id=%s ERROR: %s', post_id, e)
        return JSONResponse(status_code=500, content={'error': str(e)})

    if not details or not details.post:
        log_debug_red('[ContentSearch] joyreactor_gallery: post_id=%s not found', post_id)
        return JSONResponse(status_code=404, content={'error': 'post not found'})

    post = details.post
    contents = details.contents or []

    result = _build_jr_gallery_result(post, contents, post_id)
    # Write the fresh result into the prefetch cache so a later request within
    # TTL never serves a stale (e.g. single-image) prefetch entry.
    _jr_prefetch_cache[post_id] = result
    _jr_prefetch_cache_ts[post_id] = time.time()

    log_debug_red('[ContentSearch] joyreactor_gallery: post_id=%s pages=%d tags=%d', post_id, len(contents), len(post.tags))
    return result


@content_search_router.get('/api/content-mgmt/search/plugin-gallery')
async def api_content_search_plugin_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch manga gallery pages via plugin scraper."""
    site = (request.query_params.get('site') or request.query_params.get('source') or '')
    manga_url = request.query_params.get('url', '')
    log_debug_red('[ContentSearch] plugin_gallery: site="%s" url="%s" user=%s', site, manga_url, user.get('username', ''))
    if not site or not manga_url:
        log_debug_red('[ContentSearch] plugin_gallery: missing site or url, returning 400')
        return JSONResponse(status_code=400, content={'error': 'site and url required'})

    _, instance = get_plugin_for_site(site)
    if not instance:
        log_debug_red('[ContentSearch] plugin_gallery: no plugin for site="%s", returning 503', site)
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" not available'})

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

    if not get_pages_fn:
        log_debug_red('[ContentSearch] plugin_gallery: site="%s" has no get_pages support', site)
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" does not support gallery'})

    try:
        log_debug_red('[ContentSearch] plugin_gallery: fetching pages for url="%s"', manga_url)
        pages = get_pages_fn(manga_url)
        if not pages:
            log_debug_red('[ContentSearch] plugin_gallery: no pages found for url="%s"', manga_url)
            return JSONResponse(status_code=404, content={'error': 'no pages found for this manga'})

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

        log_debug_red('[ContentSearch] plugin_gallery: site="%s" pages=%d gallery_type=%s', site, len(pages), gallery_type)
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
    except Exception as e:
        import traceback
        log_debug_red('[ContentSearch] plugin_gallery ERROR: site="%s" url="%s" error=%s', site, manga_url, e)
        log_error('[plugin-gallery] error site=%s: %s\n%s', site, e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': str(e)})


@content_search_router.get('/api/content-mgmt/search/gallery')
async def api_content_search_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Unified gallery endpoint dispatching to nhentai/joyreactor/plugin sources.

    Query params:
        source (required): nhentai | joyreactor | plugin
        id    (conditional): gallery/post id for nhentai/joyreactor
        url   (conditional): manga/gallery URL for plugin
        type  (optional): manga | gallery | post
        site  (optional): plugin site name (extracted from url if omitted)
    """
    source = (request.query_params.get('source') or '').strip().lower()
    gallery_id = (request.query_params.get('id') or '').strip()
    gallery_url = (request.query_params.get('url') or '').strip()
    gallery_type_param = (request.query_params.get('type') or '').strip()

    log_debug_red('[ContentSearch] gallery: source="%s" id="%s" url="%s" type="%s" user=%s',
                  source, gallery_id, gallery_url[:80] if gallery_url else '', gallery_type_param, user.get('username', ''))

    if not source:
        log_debug_red('[ContentSearch] gallery: missing source param, returning 400')
        return JSONResponse(status_code=400, content={'error': 'source is required (nhentai, joyreactor, or plugin)'})

    # ── NHentai ───────────────────────────────────────────────────────────
    if source == 'nhentai':
        if not gallery_id or not gallery_id.isdigit():
            log_debug_red('[ContentSearch] gallery: nhentai invalid id="%s", returning 400', gallery_id)
            return JSONResponse(status_code=400, content={'error': 'invalid id for nhentai gallery'})

        settings = load_settings()
        from backends.api_raw import ApiRawBackend
        backend = ApiRawBackend()
        meta = await backend._fetch_nhentai(gallery_id, settings)
        if not meta or not meta.get('media_id'):
            log_debug_red('[ContentSearch] gallery: nhentai gid=%s not found (404)', gallery_id)
            return JSONResponse(status_code=404, content={'error': 'gallery not found'})

        meta['file_url'] = _normalize_gallery_url(meta.get('file_url', ''))
        meta['preview_url'] = _normalize_gallery_url(meta.get('preview_url', ''))
        page_urls = [_normalize_gallery_url(u) for u in meta.get('page_urls', [])]
        meta['page_urls'] = page_urls
        file_url = meta.get('file_url', '')
        gallery_pages = [
            {'file_url': u, 'page_url': u, 'poster_url': file_url, 'type': 'image'}
            for u in page_urls
        ]
        meta['pages'] = gallery_pages
        meta['total'] = len(page_urls)
        meta['tags'] = meta.get('tags', [])
        artist = (meta.get('tag_artist') or [None])[0] if meta.get('tag_artist') else None
        meta['meta'] = _make_gallery_page(
            total=meta['total'],
            pages=gallery_pages,
            tags=meta['tags'],
            meta={
                'title': meta.get('title', ''),
                'artist': artist,
                'type': 'nhentai',
                'source_url': f'https://nhentai.net/g/{gallery_id}',
                'need_proxy': True,
            },
        )['meta']
        meta['need_proxy'] = True
        return meta

    # ── JoyReactor ────────────────────────────────────────────────────────
    if source == 'joyreactor':
        if not gallery_id:
            log_debug_red('[ContentSearch] gallery: joyreactor missing id, returning 400')
            return JSONResponse(status_code=400, content={'error': 'id is required for joyreactor gallery'})

        settings = load_settings()
        credentials = settings.get('credentials', {}).get('joyreactor', {})
        if settings.get('prefetch_jr_gallery', True):
            cached = _jr_prefetch_cache.get(gallery_id)
            if cached and time.time() - _jr_prefetch_cache_ts.get(gallery_id, 0) < _JR_PREFETCH_TTL:
                log_debug_red('[ContentSearch] gallery: joyreactor returning cached prefetch for id=%s', gallery_id)
                return cached

        username = credentials.get('username', '')
        password = credentials.get('password', '')
        if username and password:
            from backends.joyreactor.client import GraphQLClient
            client = GraphQLClient(username=username, password=password)
            await client.login()
        else:
            from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
            client = JoyReactorGraphQLNoLogin()

        try:
            details = await client.get_post(gallery_id)
        except Exception as e:
            log_debug_red('[ContentSearch] gallery: joyreactor id=%s ERROR: %s', gallery_id, e)
            return JSONResponse(status_code=500, content={'error': str(e)})

        if not details or not details.post:
            log_debug_red('[ContentSearch] gallery: joyreactor id=%s not found', gallery_id)
            return JSONResponse(status_code=404, content={'error': 'post not found'})

        post = details.post
        contents = details.contents or []

        result = _build_jr_gallery_result(post, contents, gallery_id)
        # Fresh result into the prefetch cache — same desync fix as the
        # dedicated joyreactor-gallery endpoint.
        _jr_prefetch_cache[gallery_id] = result
        _jr_prefetch_cache_ts[gallery_id] = time.time()
        return result

    # ── Plugin ────────────────────────────────────────────────────────────
    if source == 'plugin':
        if not gallery_url:
            log_debug_red('[ContentSearch] gallery: plugin missing url, returning 400')
            return JSONResponse(status_code=400, content={'error': 'url is required for plugin gallery'})

        # Determine site from optional site param or extract from URL hostname
        site = (request.query_params.get('site') or '').strip()
        if not site:
            try:
                parsed = urlparse(gallery_url)
                hostname = parsed.hostname or ''
                site = hostname.split('.')[0] if hostname else ''
            except Exception:
                site = ''

        _, instance = get_plugin_for_site(site)
        if not instance:
            log_debug_red('[ContentSearch] gallery: plugin no plugin for site="%s", returning 503', site)
            return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" not available'})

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

        if not get_pages_fn:
            log_debug_red('[ContentSearch] gallery: plugin site="%s" has no get_pages support', site)
            return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" does not support gallery'})

        try:
            pages = get_pages_fn(gallery_url)
            if not pages:
                log_debug_red('[ContentSearch] gallery: plugin no pages found for url="%s"', gallery_url)
                return JSONResponse(status_code=404, content={'error': 'no pages found for this manga'})

            page_urls = [_normalize_gallery_url(_safe_get_page_field(p, 'image_url', '')) for p in pages]
            page_types = [_safe_get_page_field(p, 'type', 'image') for p in pages]
            page_posters = [_normalize_gallery_url(_safe_get_page_field(p, 'preview_url', '')) for p in pages]

            details_obj = None
            if get_details_fn:
                try:
                    details = get_details_fn(gallery_url)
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
            plugin_gallery_type = meta.get('gallery_type', 'manga')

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
                'gallery_type': plugin_gallery_type,
                'need_proxy': need_proxy,
                'total': len(pages),
                'meta': _make_gallery_page(
                    total=len(pages),
                    pages=pages_list,
                    tags=plugin_tags,
                    meta={
                        'title': details_obj.title if details_obj else '',
                        'artist': details_obj.author if details_obj else '',
                        'type': plugin_gallery_type or 'plugin',
                        'source_url': gallery_url,
                        'need_proxy': need_proxy,
                    },
                )['meta'],
            }
        except Exception as e:
            import traceback
            log_debug_red('[ContentSearch] gallery: plugin site="%s" url="%s" error=%s', site, gallery_url, e)
            log_error('[content-search-gallery] plugin error site=%s: %s\n%s', site, e, traceback.format_exc())
            return JSONResponse(status_code=500, content={'error': str(e)})

    # ── Unknown source ────────────────────────────────────────────────────
    log_debug_red('[ContentSearch] gallery: unknown source="%s", returning 400', source)
    return JSONResponse(status_code=400, content={'error': f'unknown source: {source}. Supported: nhentai, joyreactor, plugin'})


@content_search_router.get('/api/content-mgmt/search/download')
async def api_content_search_download_get(request: Request, user: dict = Depends(require_permission('download'))):
    """Download a remote file (GET version)."""
    url = (request.query_params.get('url') or '').strip()
    source = (request.query_params.get('source') or '').strip()
    tags_str = (request.query_params.get('tags') or '').strip()
    log_debug_red('[ContentSearch] download(GET): source="%s" url="%s" tags=%d user=%s', source, url[:80], len(tags_str.split(',')) if tags_str else 0, user.get('username', ''))
    tags_by_category = {}
    return await _download_content(url, source, tags_str, tags_by_category)


@content_search_router.post('/api/content-mgmt/search/download')
async def api_content_search_download_post(request: Request, user: dict = Depends(require_permission('download'))):
    """Download a remote file (POST version)."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    log_debug_red('[ContentSearch] download(POST): source="%s" url="%s" tags=%d cats=%s user=%s',
                  source, url[:80], len(tags_str.split(',')) if tags_str else 0,
                  list(tags_by_category.keys()) if tags_by_category else [], user.get('username', ''))
    return await _download_content(url, source, tags_str, tags_by_category)


async def _download_content(url: str, source: str, tags_str: str, tags_by_category: dict):
    """Shared logic for download endpoint."""
    log_debug_red('[ContentSearch] _download_content: source="%s" url="%s"', source, url[:80] if url else '')
    raw_source = source
    if not url or not source:
        log_debug_red('[ContentSearch] _download_content: missing url or source, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    if not re.match(r'^[a-zA-Z0-9]+$', source):
        return JSONResponse(status_code=400, content={'error': 'Invalid source name'})

    _SOURCE_FOLDER = {
        'r34': 'Rule34', 'dan': 'Danbooru',
        'nhentai': 'nHentai', 'eh': 'E-Hentai',
        'realbooru': 'Realbooru', 'gelbooru': 'Gelbooru', 'e621': 'E621',
    }
    plugin_folder = get_plugin_download_folder(source)
    source = plugin_folder or _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = settings.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': 'Cannot create directory: ' + str(e)})

    from urllib.parse import urlparse
    parsed = urlparse(url)
    filename = os.path.basename(parsed.path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        try:
            log_debug_red('[ContentSearch] download: fetching url="%s" -> "%s"', url[:80], target_path)
            async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG) as client:
                _headers: dict[str, str] = {'User-Agent': 'MediaVault/1.0'}
                if 'donmai.us' in parsed.netloc:
                    _headers['Referer'] = 'https://danbooru.donmai.us/'
                async with client.stream('GET', url, headers=_headers) as r:
                    r.raise_for_status()
                    with open(target_path, 'wb') as f:
                        async for chunk in r.aiter_bytes(chunk_size=8192):
                            f.write(chunk)
            log_info('[ContentSearch] Downloaded: %s -> %s', url, target_path)
            was_downloaded = True
        except Exception as e:
            log_debug_red('[ContentSearch] download: fetch ERROR url="%s" error=%s', url[:80], e)
            return JSONResponse(status_code=500, content={'error': 'Download failed: ' + str(e)})
    else:
        log_debug_red('[ContentSearch] download: file already exists: "%s"', target_path)

    rel_path = os.path.relpath(target_path, media_dir)

    if tags_str:
        existing = await find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        name = os.path.basename(rel_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        gd = settings.get('gallery_dir', 'Gallery')
        cd = settings.get('comics_dir', 'Comics')
        dd = settings.get('downloads_dir', 'Downloads')
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height, mtime=:mtime WHERE path=:path'),
                    {'tags': merged, 'width': width or existing.get('width', 0),
                     'height': height or existing.get('height', 0),
                     'mtime': int(os.path.getmtime(target_path)), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': name, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': width, 'height': height,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            await session.commit()
        log_info('[ContentSearch] Saved tags for %s: %d tags', rel_path, len(auto_set))

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dan_result = {}
        for short_cat, tag_list in tags_by_category.items():
            if isinstance(tag_list, list):
                dan_result['tag_' + short_cat] = tag_list
        await _ensure_categories(dan_result)

    log_debug_red('[ContentSearch] _download_content: done path="%s" downloaded=%s tags_saved=%s', target_path, was_downloaded, bool(tags_str))
    from ..services import metrics
    metrics.record_download(raw_source)
    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}


@content_search_router.get('/api/content-mgmt/search/check-manga-dir')
async def api_content_search_check_manga_dir(request: Request, user: dict = Depends(require_permission('download'))):
    """Check if a manga folder already exists for this gid."""
    gid = (request.query_params.get('gid') or '').strip()
    (request.query_params.get('media_id') or '').strip()
    title = (request.query_params.get('title') or '').strip()
    log_debug_red('[ContentSearch] check_manga_dir: gid="%s" title="%s" user=%s', gid, title, user.get('username', ''))
    if not gid:
        return JSONResponse(status_code=400, content={'error': 'Missing gid'})

    s = load_settings()
    media_dir = s.get('media_dir', '')
    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name) if media_dir else ''
    dir_exists = bool(target_dir and os.path.isdir(target_dir) and os.listdir(target_dir))

    existing_comics = None
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT id, title FROM comics WHERE source=:source AND source_id=:source_id'),
                    {'source': 'nhentai', 'source_id': str(gid)},
                )
            ).fetchone()
        if row:
            existing_comics = {'id': row[0], 'title': row[1]}
    except Exception:
        pass

    log_debug_red('[ContentSearch] check_manga_dir: gid=%s dir_exists=%s comics=%s', gid, dir_exists, bool(existing_comics))
    return {
        'exists': dir_exists,
        'dir': target_dir if media_dir else '',
        'comics': existing_comics
    }


@content_search_router.post('/api/content-mgmt/search/download-manga')
async def api_content_search_download_manga(request: Request, user: dict = Depends(require_permission('download'))):
    """Download all pages of an NHentai gallery into a subfolder."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})

    (data.get('source') or '').strip()
    gid = data.get('gid')
    media_id = data.get('media_id')
    num_pages = int(data.get('num_pages') or 1)
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    log_debug_red('[ContentSearch] download_manga: gid=%s media_id=%s pages=%d title="%s" user=%s',
                  gid, media_id, num_pages, title, user.get('username', ''))

    if not gid or not media_id:
        log_debug_red('[ContentSearch] download_manga: missing gid or media_id, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    dl_dir = settings.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': 'Cannot create directory: ' + str(e)})

    gd = settings.get('gallery_dir', 'Gallery')
    cd = settings.get('comics_dir', 'Comics')
    dd = settings.get('downloads_dir', 'Downloads')

    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        log_debug_red('[ContentSearch] download_manga: fetching nhentai api for gid=%s', gid)
        async with httpx.AsyncClient() as client:
            r = await client.get(f'https://nhentai.net/api/v2/galleries/{gid}', timeout=HTTP_TIMEOUT_MEDIUM,
                                headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'})
            if r.status_code == 200:
                d = r.json()
                for t in d.get('tags', []):
                    name = t.get('name', '')
                    ttype = t.get('type', 'tag')
                    if name:
                        api_tags.append(name)
                        api_tag_types[name] = ttype
                pages = d.get('pages', [])
                for _i, pg in enumerate(pages, 1):
                    path = pg.get('path', '')
                    if path:
                        page_urls.append(f"https://i.nhentai.net/{path}")
                log_debug_red('[ContentSearch] download_manga: nhentai api ok, tags=%d page_urls=%d', len(api_tags), len(page_urls))
            else:
                log_debug_red('[ContentSearch] download_manga: nhentai api status=%d, using fallback urls', r.status_code)
    except Exception as e:
        log_debug_red('[ContentSearch] download_manga: nhentai api ERROR: %s, using fallback urls', e)

    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))

    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    log_info('[ContentSearch] Manga start: gid=%s title="%s" pages=%d dir=%s',
             gid, title or '(no title)', len(page_urls), target_dir)

    async def _dl_page(url, path):
        async with httpx.AsyncClient() as client:
            r = await client.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    downloaded = {}
    errors = 0
    dl_tasks = []
    dl_meta = []
    for n, url in enumerate(page_urls, 1):
        ext = url.rsplit('.', 1)[-1]
        filename = str(n) + '.' + ext
        target_path = os.path.join(target_dir, filename)
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(_dl_page(url, target_path))
        dl_meta.append((n, filename, ext))

    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[ContentSearch] manga page %d FAILED: %s', n, result)
            errors += 1
        else:
            downloaded[n] = (os.path.join(target_dir, filename), filename, ext)

    count = 0
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path)

        ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')

        log_debug('[ContentSearch] manga page %d/%d: OK %dx%d %.1fKB tags=%d',
                 n, len(page_urls), w, h, stat.st_size / 1024, len(auto_set))

        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            if existing:
                existing_tags = existing['tags'] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height WHERE path=:path'),
                    {'tags': merged, 'width': w or existing.get('width', 0),
                     'height': h or existing.get('height', 0), 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': filename, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': 'nhentai'},
                    )
            await session.commit()
        count += 1

    log_info('[ContentSearch] Manga downloaded: gid=%s, %d pages, %d errors', gid, count, errors)
    log_debug_red('[ContentSearch] download_manga: done gid=%s count=%d errors=%d dir=%s', gid, count, errors, target_dir)

    comics_id = None
    if count > 0:
        try:
            async with get_async_session() as session:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': 'nhentai', 'source_id': str(gid)},
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    log_info('[ContentSearch] manga gid=%s: comics already exists id=%d, skipping', gid, comics_id)
                else:
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f))
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    comics_title = title or 'NHentai #' + str(gid)
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover_path, :source, :source_id, :tags)'),
                        {'title': comics_title, 'cover_path': cover, 'source': 'nhentai',
                         'source_id': str(gid), 'tags': tags_str or None},
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                                 'VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p},
                        )
                    await session.commit()
                    if api_tags and api_tag_types:
                        try:
                            for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                                await session.execute(
                                    text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                                    {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')},
                                )
                            for tag_name in api_tags:
                                ntype = api_tag_types.get(tag_name, 'tag')
                                cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                                await session.execute(
                                    text("""
                                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                                        VALUES (:tag_name, :cat, 'nhentai', :ts, '')
                                        ON CONFLICT(tag_name) DO UPDATE SET
                                            category = excluded.category,
                                            source = 'nhentai',
                                            last_updated = excluded.last_updated,
                                            site_id = excluded.site_id
                                    """),
                                    {'tag_name': tag_name, 'cat': cat, 'ts': int(time.time())},
                                )
                            await session.commit()
                            log_info('[ContentSearch] manga gid=%s: inserted %d tags into tag_category_members',
                                     gid, len(api_tags))
                        except Exception as e:
                            log_error('[ContentSearch] Failed to insert NHentai categories for gid=%s: %s', gid, e)
                    log_info('[ContentSearch] Comics auto-created: id=%d title="%s" pages=%d', comics_id, comics_title, len(pages_rel))
        except Exception as e:
            log_error('[ContentSearch] Comics auto-create failed: %s', e)

    from ..services import metrics
    metrics.record_download('nhentai')
    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


@content_search_router.post('/api/content-mgmt/search/download-async')
async def api_content_search_download_async(request: Request, user: dict = Depends(require_permission('download'))):
    """Start a single-file download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    log_debug_red('[ContentSearch] download_async: source="%s" url="%s" user=%s', source, url[:80] if url else '', user.get('username', ''))
    if not url or not source:
        log_debug_red('[ContentSearch] download_async: missing url or source, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    task_id = start_background_task('single', bg_download_file, url, source, tags_str, tags_by_category)
    log_debug_red('[ContentSearch] download_async: started task_id=%s source="%s"', task_id, source)
    from ..services import metrics
    metrics.record_download(source)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-manga-async')
async def api_content_search_download_manga_async(request: Request, user: dict = Depends(require_permission('download'))):
    """Start a manga download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    gid = data.get('gid')
    media_id = data.get('media_id')
    num_pages = int(data.get('num_pages') or 1)
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    overwrite = data.get('overwrite') is True
    log_debug_red('[ContentSearch] download_manga_async: gid=%s media_id=%s pages=%d title="%s" overwrite=%s user=%s',
                  gid, media_id, num_pages, title, overwrite, user.get('username', ''))
    if not gid or not media_id:
        log_debug_red('[ContentSearch] download_manga_async: missing gid or media_id, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    task_id = start_background_task('manga', bg_download_manga, gid, media_id, num_pages, title, tags_str, overwrite)
    log_debug_red('[ContentSearch] download_manga_async: started task_id=%s gid=%s', task_id, gid)
    from ..services import metrics
    metrics.record_download('nhentai')
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-joyreactor')
async def api_content_search_download_joyreactor(request: Request, user: dict = Depends(require_permission('download'))):
    """Start a JoyReactor post download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})

    post_id = str(data.get('id') or '').strip()
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    mode = (data.get('mode') or 'set').strip()
    if mode not in ('files', 'set'):
        log_debug_red('[ContentSearch] download_joyreactor: invalid mode="%s", returning 400', mode)
        return JSONResponse(status_code=400, content={'error': 'invalid mode'})
    log_debug_red('[ContentSearch] download_joyreactor: post_id="%s" title="%s" mode="%s" user=%s',
                  post_id, title, mode, user.get('username', ''))

    if not post_id:
        log_debug_red('[ContentSearch] download_joyreactor: missing post_id, returning 400')
        return JSONResponse(status_code=400, content={'error': 'missing post id'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    task_id = start_background_task('joyreactor_download', bg_download_joyreactor,
                                    post_id, title, tags_str, settings, mode)
    log_debug_red('[ContentSearch] download_joyreactor: started task_id=%s post_id=%s', task_id, post_id)
    from ..services import metrics
    metrics.record_download('joyreactor')
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-plugin-async')
async def api_content_search_download_plugin_async(request: Request, user: dict = Depends(require_permission('download'))):
    """Start async download of plugin manga pages. Returns task_id."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    site = (data.get('site') or data.get('source') or '').strip()
    manga_url = (data.get('url') or '').strip()
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    request_comic = data.get('request_comic', True)
    comic_title = (data.get('comic_title') or '').strip()
    log_debug_red('[ContentSearch] download_plugin_async: site="%s" url="%s" title="%s" user=%s',
                  site, manga_url[:80] if manga_url else '', title, user.get('username', ''))
    if not site or not manga_url:
        log_debug_red('[ContentSearch] download_plugin_async: missing site or url, returning 400')
        return JSONResponse(status_code=400, content={'error': 'site and url required'})

    _, instance = get_plugin_for_site(site)
    if not instance or not hasattr(instance, 'scraper') or not instance.scraper:
        log_debug_red('[ContentSearch] download_plugin_async: no plugin for site="%s", returning 503', site)
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" not available'})

    task_id = start_background_task(site, bg_download_plugin, site, manga_url, title, tags_str, instance.scraper, request_comic, comic_title)
    log_debug_red('[ContentSearch] download_plugin_async: started task_id=%s site="%s"', task_id, site)
    from ..services import metrics
    metrics.record_download(site)
    return {'task_id': task_id}


@content_search_router.get('/api/content-mgmt/search/task/{task_id}')
async def api_content_search_task_status(task_id: str, request: Request, user: dict = Depends(require_auth)):
    """Return status of a background download task."""
    log_debug_red('[ContentSearch] task_status: task_id="%s" user=%s', task_id, user.get('username', ''))
    async with download_tasks_lock:
        t = download_tasks.get(task_id)
        if not t:
            log_debug_red('[ContentSearch] task_status: task_id="%s" not found', task_id)
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        log_debug_red('[ContentSearch] task_status: task_id="%s" type=%s status=%s progress=%d/%d errors=%d',
                      task_id, t['type'], t['status'], t['progress'], t['total'], t['errors'])
        return {
            'type': t['type'], 'status': t['status'],
            'progress': t['progress'], 'total': t['total'], 'errors': t['errors'],
            'message': t.get('message', ''),
            'result': t.get('result_data')
        }


@content_search_router.get('/api/mount-check')
async def api_mount_check(request: Request, user: dict = Depends(require_auth)):
    """Check if media_dir is mounted (has files)."""
    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    log_debug_red('[ContentSearch] mount_check: media_dir="%s"', media_dir)
    if not media_dir:
        log_debug_red('[ContentSearch] mount_check: no media_dir configured')
        return {'mounted': False, 'empty': True, 'message': _t('contentSearchStorageEmpty')}
    if not os.path.isdir(media_dir):
        log_debug_red('[ContentSearch] mount_check: media_dir="%s" does not exist', media_dir)
        return {'mounted': False, 'empty': True, 'message': _t('contentSearchStorageEmpty')}
    try:
        entries = os.listdir(media_dir)
        has_content = any(not e.startswith('.') for e in entries)
        if not has_content:
            if 'Cryptomator' in media_dir:
                msg = _t('storageEmptyVaultLocked')
            else:
                msg = _t('contentSearchStorageEmpty')
            log_debug_red('[ContentSearch] mount_check: mounted but empty media_dir="%s"', media_dir)
            return {'mounted': True, 'empty': True, 'message': msg}
        log_debug_red('[ContentSearch] mount_check: mounted, has content media_dir="%s" entries=%d', media_dir, len(entries))
        return {'mounted': True, 'empty': False}
    except Exception as e:
        log_debug_red('[ContentSearch] mount_check: ERROR media_dir="%s" error=%s', media_dir, e)
        return {'mounted': False, 'empty': True, 'message': str(e)}


@content_search_router.post('/api/content-mgmt/search/create-folders')
async def api_content_search_create_folders(request: Request, user: dict = Depends(require_admin)):
    """Create Gallery/, Comics/, Downloads/ subdirs in media_dir."""
    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    log_debug_red('[ContentSearch] create_folders: media_dir="%s" user=%s', media_dir, user.get('username', ''))
    if not media_dir:
        log_debug_red('[ContentSearch] create_folders: no media_dir configured, returning 400')
        return JSONResponse(status_code=400, content={'error': 'media_dir not configured'})
    if not os.path.isdir(media_dir):
        log_debug_red('[ContentSearch] create_folders: media_dir="%s" does not exist', media_dir)
        return JSONResponse(status_code=400, content={'error': 'media_dir does not exist'})
    created = []
    existing = []
    for sub in [settings.get('gallery_dir', 'Gallery'), settings.get('comics_dir', 'Comics'), settings.get('downloads_dir', 'Downloads')]:
        path = os.path.join(media_dir, sub)
        try:
            if os.path.isdir(path):
                existing.append(sub)
            else:
                os.makedirs(path, exist_ok=True)
                created.append(sub)
        except Exception as e:
            return JSONResponse(status_code=500, content={'error': 'Cannot create ' + sub + ': ' + str(e)})
    log_info('[ContentSearch] Folders: created=%s existing=%s', ', '.join(created) or '-', ', '.join(existing) or '-')
    log_debug_red('[ContentSearch] create_folders: done created=%s existing=%s', created, existing)
    return {'ok': True, 'created': created, 'existing': existing}
