"""Content search routes: 13 API routes for content search and download.

Экспорт: content_search_router
Миграция из web_app.py (строки 2107-3578).
"""

import contextlib
import os
import re
import time
from types import SimpleNamespace

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_admin, require_auth
from ..database import (
    _NHENTAI_TYPE_MAP,
    _ensure_categories,
    _ensure_db_schema,
    get_db,
)
from ..helpers import log_debug, log_debug_red, log_error, log_info
from ..i18n import _t
from ..plugins import get_plugin_download_folder, get_plugin_for_site
from ..services.booru_client import BooruClientFactory
from ..tasks.content_search import (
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

content_search_router = APIRouter()


def _load_settings():
    """Ленивый импорт load_settings из web_app."""
    from web_app import load_settings
    return load_settings()


def _find_file_in_db(path):
    """Ленивый импорт find_file_in_db из web_app."""
    from web_app import find_file_in_db
    return find_file_in_db(path)


def _safe_get_page_field(page, field, default=''):
    """Извлечь поле из MangaPage object или dict."""
    if hasattr(page, field):
        return getattr(page, field, default)
    if isinstance(page, dict):
        return page.get(field, default)
    return default


def search_joyreactor(query, page=1, settings=None):
    """Поиск через JoyReactor GraphQL API."""
    from backends.joyreactor.client import GraphQLClient

    credentials = (settings or {}).get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')

    client = GraphQLClient(username=username, password=password)
    if username and password:
        client.login()

    result = client.search(query=query, page=page)

    posts = []
    for p in result.results:
        posts.append({
            'id': str(p.numeric_id),
            'title': p.text or '',
            'tags': [t.name for t in p.tags],
            'preview_url': p.preview_url or '',
            'file_url': p.file_url or '',
            'source': 'joyreactor',
            'rating': p.rating,
            'nsfw': p.nsfw,
            'file_count': p.file_count,
        })

    return {'results': posts, 'total': result.total}


@content_search_router.get('/api/content-mgmt/search')
async def api_content_search(request: Request, user: dict = Depends(require_admin)):
    """API: parallel search across selected sites."""
    q = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    sites_param = request.query_params.get('sites', 'r34,dan,nhentai,eh')
    filter_ai = request.query_params.get('filter_ai', '0') == '1'
    if not q:
        return JSONResponse(status_code=400, content={'error': 'no query'})
    import concurrent.futures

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
    log_debug('[ContentSearch API] query="%s" standard=%s plugins=%s page=%d filter_ai=%d', q, standard_sites, plugin_sites, page, filter_ai)
    settings = _load_settings()
    nh_has_key = bool(settings.get('credentials', {}).get('nhentai', {}).get('key', ''))
    nh_key_warning = False
    if 'nhentai' in standard_sites:
        fb = settings.get('fetch_backend', {})
        nh_backend = fb.get('nhentai') or 'gallerydl'
        if nh_backend == 'api_raw':
            log_debug('[NHentai] using api_raw backend (public API v2)')
        log_debug('[NHentai] key_exists=%s backend=%s', nh_has_key, nh_backend)

    # Исключаем joyreactor из пула — обрабатывается отдельно (GraphQL)
    standard_for_pool = [s for s in standard_sites if s != 'joyreactor']
    if standard_for_pool:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(standard_for_pool)) as exc:
            fut = {}
            for s in standard_for_pool:
                site_q = q
                if filter_ai:
                    ai_suffix = AI_FILTER_TAGS.get(s)
                    if ai_suffix:
                        site_q = q + ' ' + ai_suffix
                if s == 'nhentai':
                    log_debug('[NHentai] searching: query="%s" page=%d key_exists=%s', site_q, page, nh_has_key)
                fut[s] = exc.submit(search_tags, s, site_q, page, settings)
            for s in standard_for_pool:
                try:
                    results[s] = fut[s].result(timeout=30)
                    if filter_ai and s == 'nhentai':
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
                    if filter_ai and s == 'ehentai':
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
                    if s == 'nhentai':
                        log_debug('[NHentai] response: %d results total=%d', n, results[s].get('total', n))
                    log_debug('[ContentSearch API] %s: %d results', s, n)
                except Exception as e:
                    results[s] = {'results': [], 'total': 0}
                    if s == 'nhentai':
                        log_debug_red('[NHentai] search ERROR: %s', e)
                    log_debug_red('[ContentSearch API] %s ERROR: %s', s, e)

    # Booru clients: Realbooru, Gelbooru, E621
    if booru_sites:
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
                log_debug('[ContentSearch API] booru %s: no client', site_key)
                continue
            try:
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
                log_debug('[ContentSearch API] booru %s: %d results', site_key, len(mapped))
            except Exception as e:
                results[site_key] = {'results': [], 'total': 0}
                log_debug_red('[ContentSearch API] booru %s ERROR: %s', site_key, e)

    if 'joyreactor' in standard_sites:
        try:
            results['joyreactor'] = search_joyreactor(q, page, settings)
            total += results['joyreactor'].get('total', 0)
            log_debug('[ContentSearch API] joyreactor: %d results', len(results['joyreactor'].get('results', [])))
        except Exception as e:
            results['joyreactor'] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch API] joyreactor ERROR: %s', e)

    for s in plugin_sites:
        instance = plugin_site_map[s]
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
            log_debug('[ContentSearch API] plugin %s: %d results', s, results[s]['total'])
        except Exception as e:
            results[s] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch API] plugin %s ERROR: %s', s, e)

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
        _ensure_db_schema()
        db = get_db()
        db_rows = db.execute('SELECT tag_name, category FROM tag_category_members').fetchall()
        color_rows = db.execute('SELECT name, color FROM tag_categories').fetchall()
        db.close()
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
    log_debug('[ContentSearch API] done: query="%s" total=%d', q, total)
    resp = {'results': results, 'total': total, 'cat_colors': cat_colors}
    if nh_key_warning:
        resp['nhentai_warning'] = True
    return resp


@content_search_router.get('/api/content-mgmt/plugin-sources')
async def api_content_mgmt_plugin_sources(request: Request, user: dict = Depends(require_admin)):
    """Return search sources from loaded plugins that have search() capability."""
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
    return {'sources': sources}


@content_search_router.get('/api/content-mgmt/search/nhentai-gallery')
async def api_content_search_nhentai_gallery(request: Request, user: dict = Depends(require_admin)):
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    gid = (request.query_params.get('gid') or '').strip()
    if not gid or not gid.isdigit():
        return JSONResponse(status_code=400, content={'error': 'invalid gid'})
    settings = _load_settings()
    backend_name = (settings.get('fetch_backend', {}) or {}).get('nhentai', 'api_raw')
    if backend_name == 'gallerydl':
        from backends.gallerydl import GalleryDlBackend
        backend = GalleryDlBackend()
        meta = backend.fetch_gallery(gid, settings)
    else:
        from backends.api_raw import ApiRawBackend
        backend = ApiRawBackend()
        meta = backend._fetch_nhentai(gid, settings)
    if not meta or not meta.get('media_id'):
        return JSONResponse(status_code=404, content={'error': 'gallery not found'})
    return meta


@content_search_router.get('/api/content-mgmt/search/joyreactor-gallery')
async def api_content_search_joyreactor_gallery(request: Request, user: dict = Depends(require_admin)):
    """Fetch JoyReactor post gallery pages."""
    post_id = (request.query_params.get('id') or '').strip()
    if not post_id:
        return JSONResponse(status_code=400, content={'error': 'missing post id'})

    settings = _load_settings()
    credentials = settings.get('credentials', {}).get('joyreactor', {})

    from backends.joyreactor.client import GraphQLClient
    client = GraphQLClient(
        username=credentials.get('username', ''),
        password=credentials.get('password', ''),
    )
    if credentials.get('username') and credentials.get('password'):
        client.login()

    try:
        details = client.get_post(post_id)
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})

    if not details or not details.post:
        return JSONResponse(status_code=404, content={'error': 'post not found'})

    post = details.post
    contents = details.contents or []

    def _wrap_url(url: str) -> str:
        if url and url.startswith('http'):
            return '/api/media?path=' + url
        return url

    pages = []
    for i, c in enumerate(contents, 1):
        pages.append({
            'page_number': i,
            'image_url': _wrap_url(c.url),
            'preview_url': _wrap_url(c.preview_url),
            'width': c.width,
            'height': c.height,
            'type': c.content_type,
        })

    return {
        'title': post.text or '',
        'pages': pages,
        'total_pages': len(pages),
        'tags': [{'name': t.name} for t in post.tags],
        'author': post.author.username if post.author else '',
        'nsfw': post.nsfw,
    }


@content_search_router.get('/api/content-mgmt/search/plugin-gallery')
async def api_content_search_plugin_gallery(request: Request, user: dict = Depends(require_admin)):
    """Fetch manga gallery pages via plugin scraper."""
    site = (request.query_params.get('site') or request.query_params.get('source') or '')
    manga_url = request.query_params.get('url', '')
    if not site or not manga_url:
        return JSONResponse(status_code=400, content={'error': 'site and url required'})

    _, instance = get_plugin_for_site(site)
    if not instance:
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
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" does not support gallery'})

    try:
        pages = get_pages_fn(manga_url)
        if not pages:
            return JSONResponse(status_code=404, content={'error': 'no pages found for this manga'})

        page_urls = [_safe_get_page_field(p, 'image_url', '') for p in pages]
        page_types = [_safe_get_page_field(p, 'type', 'image') for p in pages]
        page_posters = [_safe_get_page_field(p, 'preview_url', '') for p in pages]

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

        return {
            'success': True,
            'page_urls': page_urls,
            'page_types': page_types,
            'page_posters': page_posters,
            'num_pages': len(pages),
            'title': details_obj.title if details_obj else '',
            'tags': details_obj.tags if details_obj else [],
            'description': details_obj.description if details_obj else '',
            'author': details_obj.author if details_obj else '',
            'cover_url': details_obj.cover_url if details_obj else '',
            'gallery_type': gallery_type,
        }
    except Exception as e:
        import traceback
        log_error('[plugin-gallery] error site=%s: %s\n%s', site, e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': str(e)})


@content_search_router.get('/api/content-mgmt/search/download')
async def api_content_search_download_get(request: Request, user: dict = Depends(require_auth)):
    """Download a remote file (GET version)."""
    url = (request.query_params.get('url') or '').strip()
    source = (request.query_params.get('source') or '').strip()
    tags_str = (request.query_params.get('tags') or '').strip()
    tags_by_category = {}
    return await _download_content(url, source, tags_str, tags_by_category)


@content_search_router.post('/api/content-mgmt/search/download')
async def api_content_search_download_post(request: Request, user: dict = Depends(require_auth)):
    """Download a remote file (POST version)."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    return await _download_content(url, source, tags_str, tags_by_category)


async def _download_content(url, source, tags_str, tags_by_category):
    """Shared logic for download endpoint."""
    if not url or not source:
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    settings = _load_settings()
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
            r = httpx.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=60, stream=True)
            r.raise_for_status()
            with open(target_path, 'wb') as f:
                for chunk in r.iter_content(chunk_size=8192):
                    f.write(chunk)
            log_info('[ContentSearch] Downloaded: %s -> %s', url, target_path)
            was_downloaded = True
        except Exception as e:
            return JSONResponse(status_code=500, content={'error': 'Download failed: ' + str(e)})

    rel_path = os.path.relpath(target_path, media_dir)
    _ensure_db_schema()

    if tags_str:
        existing = _find_file_in_db(rel_path)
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
        db = get_db()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=?, mtime=? WHERE path=?',
                       [merged, width or existing.get('width', 0), height or existing.get('height', 0),
                        int(os.path.getmtime(target_path)), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, name, ftype, stat.st_size, int(stat.st_mtime), merged, width, height,
                 int(time.time()), folder_type]
            )
        db.commit()
        db.close()
        log_info('[ContentSearch] Saved tags for %s: %d tags', rel_path, len(auto_set))

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dan_result = {}
        for short_cat, tag_list in tags_by_category.items():
            if isinstance(tag_list, list):
                dan_result['tag_' + short_cat] = tag_list
        _ensure_categories(dan_result)

    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}


@content_search_router.get('/api/content-mgmt/search/check-manga-dir')
async def api_content_search_check_manga_dir(request: Request, user: dict = Depends(require_auth)):
    """Check if a manga folder already exists for this gid."""
    gid = (request.query_params.get('gid') or '').strip()
    (request.query_params.get('media_id') or '').strip()
    title = (request.query_params.get('title') or '').strip()
    if not gid:
        return JSONResponse(status_code=400, content={'error': 'Missing gid'})

    s = _load_settings()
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
        db = get_db()
        row = db.execute('SELECT id, title FROM comics WHERE source=? AND source_id=?',
                         ['nhentai', str(gid)]).fetchone()
        if row:
            existing_comics = {'id': row[0], 'title': row[1]}
        db.close()
    except Exception:
        pass

    return {
        'exists': dir_exists,
        'dir': target_dir if media_dir else '',
        'comics': existing_comics
    }


@content_search_router.post('/api/content-mgmt/search/download-manga')
async def api_content_search_download_manga(request: Request, user: dict = Depends(require_auth)):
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

    if not gid or not media_id:
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    settings = _load_settings()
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

    _ensure_db_schema()
    gd = settings.get('gallery_dir', 'Gallery')
    cd = settings.get('comics_dir', 'Comics')
    dd = settings.get('downloads_dir', 'Downloads')

    from concurrent.futures import ThreadPoolExecutor, as_completed

    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        r = httpx.get(f'https://nhentai.net/api/v2/galleries/{gid}',
                        headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'}, timeout=15)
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
    except Exception:
        pass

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

    def _dl_page(url, path):
        r = httpx.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=30)
        r.raise_for_status()
        with open(path, 'wb') as f:
            f.write(r.content)

    downloaded = {}
    errors = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {}
        for n, url in enumerate(page_urls, 1):
            ext = url.rsplit('.', 1)[-1]
            filename = str(n) + '.' + ext
            target_path = os.path.join(target_dir, filename)
            if os.path.exists(target_path):
                downloaded[n] = (target_path, filename, ext)
                continue
            futs[pool.submit(_dl_page, url, target_path)] = (n, filename, ext)

        for f in as_completed(futs):
            n, filename, ext = futs[f]
            try:
                f.result()
                downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
            except Exception as e:
                log_error('[ContentSearch] manga page %d FAILED: %s', n, e)
                errors += 1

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

        existing = _find_file_in_db(rel_path)
        db = get_db()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=? WHERE path=?',
                       [merged, w or existing.get('width', 0), h or existing.get('height', 0), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, filename, ftype, stat.st_size, int(stat.st_mtime), merged, w, h,
                 int(time.time()), folder_type]
            )
        if api_tags:
            for tag in api_tags:
                db.execute('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
                           [rel_path, tag, 'nhentai'])
        db.commit()
        db.close()
        count += 1

    log_info('[ContentSearch] Manga downloaded: gid=%s, %d pages, %d errors', gid, count, errors)

    comics_id = None
    if count > 0:
        try:
            db = get_db()
            existing = db.execute('SELECT id FROM comics WHERE source=? AND source_id=?',
                                  ['nhentai', str(gid)]).fetchone()
            if existing:
                comics_id = existing[0]
                log_info('[ContentSearch] manga gid=%s: comics already exists id=%d, skipping', gid, comics_id)
                db.close()
            else:
                pages_rel = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f))
                )
                pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                comics_title = title or 'NHentai #' + str(gid)
                cover = pages_rel[0] if pages_rel else None
                c = db.execute('INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                               [comics_title, cover, 'nhentai', str(gid), tags_str or None])
                comics_id = c.lastrowid
                for i, p in enumerate(pages_rel):
                    db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                               [comics_id, i + 1, p])
                db.commit()
                if api_tags and api_tag_types:
                    try:
                        for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                       [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
                        for tag_name in api_tags:
                            ntype = api_tag_types.get(tag_name, 'tag')
                            cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                            db.execute("""
                                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                                VALUES (?, ?, 'nhentai', ?)
                                ON CONFLICT(tag_name) DO UPDATE SET
                                    category = excluded.category,
                                    source = 'nhentai',
                                    last_updated = excluded.last_updated
                            """, [tag_name, cat, int(time.time())])
                        db.commit()
                        log_info('[ContentSearch] manga gid=%s: inserted %d tags into tag_category_members',
                                 gid, len(api_tags))
                    except Exception as e:
                        log_error('[ContentSearch] Failed to insert NHentai categories for gid=%s: %s', gid, e)
                db.close()
                log_info('[ContentSearch] Comics auto-created: id=%d title="%s" pages=%d', comics_id, comics_title, len(pages_rel))
        except Exception as e:
            log_error('[ContentSearch] Comics auto-create failed: %s', e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


@content_search_router.post('/api/content-mgmt/search/download-async')
async def api_content_search_download_async(request: Request, user: dict = Depends(require_auth)):
    """Start a single-file download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    if not url or not source:
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    task_id = start_background_task('single', bg_download_file, url, source, tags_str, tags_by_category)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-manga-async')
async def api_content_search_download_manga_async(request: Request, user: dict = Depends(require_auth)):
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
    if not gid or not media_id:
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    task_id = start_background_task('manga', bg_download_manga, gid, media_id, num_pages, title, tags_str, overwrite)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-joyreactor')
async def api_content_search_download_joyreactor(request: Request, user: dict = Depends(require_auth)):
    """Start a JoyReactor post download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})

    post_id = (data.get('id') or '').strip()
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()

    if not post_id:
        return JSONResponse(status_code=400, content={'error': 'missing post id'})

    settings = _load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    task_id = start_background_task('joyreactor_download', bg_download_joyreactor,
                                    post_id, title, tags_str, settings)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-plugin-async')
async def api_content_search_download_plugin_async(request: Request, user: dict = Depends(require_admin)):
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
    if not site or not manga_url:
        return JSONResponse(status_code=400, content={'error': 'site and url required'})

    _, instance = get_plugin_for_site(site)
    if not instance or not hasattr(instance, 'scraper') or not instance.scraper:
        return JSONResponse(status_code=503, content={'error': f'plugin for site "{site}" not available'})

    task_id = start_background_task(site, bg_download_plugin, site, manga_url, title, tags_str, instance.scraper, request_comic, comic_title)
    return {'task_id': task_id}


@content_search_router.get('/api/content-mgmt/search/task/{task_id}')
async def api_content_search_task_status(task_id: str, request: Request, user: dict = Depends(require_auth)):
    """Return status of a background download task."""
    with download_tasks_lock:
        t = download_tasks.get(task_id)
        if not t:
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        return {
            'type': t['type'], 'status': t['status'],
            'progress': t['progress'], 'total': t['total'], 'errors': t['errors'],
            'message': t.get('message', ''),
            'result': t.get('result_data')
        }


@content_search_router.get('/api/mount-check')
async def api_mount_check(request: Request, user: dict = Depends(require_auth)):
    """Check if media_dir is mounted (has files)."""
    settings = _load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return {'mounted': False, 'empty': True, 'message': _t('contentSearchStorageEmpty')}
    if not os.path.isdir(media_dir):
        return {'mounted': False, 'empty': True, 'message': _t('contentSearchStorageEmpty')}
    try:
        entries = os.listdir(media_dir)
        has_content = any(not e.startswith('.') for e in entries)
        if not has_content:
            if 'Cryptomator' in media_dir:
                msg = _t('storageEmptyVaultLocked')
            else:
                msg = _t('contentSearchStorageEmpty')
            return {'mounted': True, 'empty': True, 'message': msg}
        return {'mounted': True, 'empty': False}
    except Exception as e:
        return {'mounted': False, 'empty': True, 'message': str(e)}


@content_search_router.post('/api/content-mgmt/search/create-folders')
async def api_content_search_create_folders(request: Request, user: dict = Depends(require_admin)):
    """Create Gallery/, Comics/, Downloads/ subdirs in media_dir."""
    settings = _load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'media_dir not configured'})
    if not os.path.isdir(media_dir):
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
    return {'ok': True, 'created': created, 'existing': existing}
