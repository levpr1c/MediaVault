"""Content search routes: thin router for content search and download.

Business logic lives in services/content_search_{search,gallery,download}.py;
background coroutines in tasks/content_search.py.

Export: content_search_router
"""

import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..auth import require_admin, require_auth
from ..config import load_settings
from ..helpers import log_debug_red, log_info
from ..i18n import _t
from ..plugins import get_plugin_for_site
from ..schemas import (CheckMangaDirResponse, DownloadContentResult, DownloadMangaResult,
                       MountCheckResponse, PluginSourcesResponse, TaskIdResponse, TaskStatusResponse)
from ..services.content_search_download import _download_content, download_manga
from ..services.content_search_manga import check_manga_dir
from ..services.content_search_gallery import (
    fetch_gallery,
    fetch_joyreactor_gallery,
    fetch_nhentai_gallery,
    fetch_plugin_gallery,
)
from ..services.content_search_search import search_content
from ..state import spawn_task
from ..tasks.content_search import (
    bg_download_file,
    bg_download_joyreactor,
    bg_download_manga,
    bg_download_plugin,
    download_tasks,
    download_tasks_lock,
    start_background_task,
)
from .admin import require_permission, require_server_download

content_search_router = APIRouter()


@content_search_router.get('/api/content-mgmt/search', response_model=dict)
async def api_content_search(request: Request, user: dict = Depends(require_permission('search'))):
    """API: parallel search across selected sites."""
    q = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    sites_param = request.query_params.get('sites', 'r34,dan,nhentai,eh')
    filter_ai = request.query_params.get('filter_ai', '0') == '1'
    log_debug_red('[ContentSearch] api_content_search: query="%s" page=%d sites=%s filter_ai=%d user=%s',
                  q, page, sites_param, filter_ai, user.get('username', ''))

    request.state.log_extra = {'sources': sites_param, 'q': q[:80], 'page': page}
    data = await search_content(q, page, sites_param, filter_ai, request)
    try:
        results = data.get('results', {}) if isinstance(data, dict) else {}
        counts = ','.join(
            f"{k}:{len((v or {}).get('results') or [])}" for k, v in (results or {}).items()
        )
        total = data.get('total') if isinstance(data, dict) else None
        request.state.log_extra = {
            'sources': sites_param, 'q': q[:80], 'page': page,
            'found': counts, 'total': total,
        }
    except Exception:
        pass
    return data


@content_search_router.get('/api/content-mgmt/plugin-sources', response_model=PluginSourcesResponse)
async def api_content_mgmt_plugin_sources(request: Request, user: dict = Depends(require_permission('search'))):
    """Return search sources from loaded plugins that have search() capability."""
    log_debug_red('[ContentSearch] plugin_sources: user=%s', user.get('username', ''))
    sources = []
    pm = getattr(request.app.state, 'plugin_manager', None)
    loaded_plugins = getattr(request.app.state, 'plugins_loaded', {})
    if pm:
        import contextlib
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


@content_search_router.get('/api/content-mgmt/search/nhentai-gallery', response_model=dict)
async def api_content_search_nhentai_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    gid = (request.query_params.get('gid') or '').strip()
    log_debug_red('[ContentSearch] nhentai_gallery: gid="%s" user=%s', gid, user.get('username', ''))
    return await fetch_nhentai_gallery(gid)


@content_search_router.get('/api/content-mgmt/search/joyreactor-gallery', response_model=dict)
async def api_content_search_joyreactor_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch JoyReactor post gallery pages."""
    post_id = (request.query_params.get('id') or '').strip()
    log_debug_red('[ContentSearch] joyreactor_gallery: post_id="%s" user=%s', post_id, user.get('username', ''))
    return await fetch_joyreactor_gallery(post_id)


@content_search_router.get('/api/content-mgmt/search/plugin-gallery', response_model=dict)
async def api_content_search_plugin_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch manga gallery pages via plugin scraper."""
    site = (request.query_params.get('site') or request.query_params.get('source') or '')
    manga_url = request.query_params.get('url', '')
    log_debug_red('[ContentSearch] plugin_gallery: site="%s" url="%s" user=%s', site, manga_url, user.get('username', ''))
    return await fetch_plugin_gallery(site, manga_url)


@content_search_router.get('/api/content-mgmt/search/gallery', response_model=dict)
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

    site = (request.query_params.get('site') or '').strip()
    return await fetch_gallery(source, gallery_id, gallery_url, site)


@content_search_router.get('/api/content-mgmt/search/download', response_model=DownloadContentResult)
async def api_content_search_download_get(request: Request, user: dict = Depends(require_server_download())):
    """Download a remote file (GET version)."""
    url = (request.query_params.get('url') or '').strip()
    source = (request.query_params.get('source') or '').strip()
    tags_str = (request.query_params.get('tags') or '').strip()
    post_id = (request.query_params.get('post_id') or request.query_params.get('id') or '').strip()
    log_debug_red('[ContentSearch] download(GET): source="%s" url="%s" tags=%d user=%s', source, url[:80], len(tags_str.split(',')) if tags_str else 0, user.get('username', ''))
    tags_by_category = {}
    return await _download_content(url, source, tags_str, tags_by_category, post_id)


@content_search_router.post('/api/content-mgmt/search/download', response_model=DownloadContentResult)
async def api_content_search_download_post(request: Request, user: dict = Depends(require_server_download())):
    """Download a remote file (POST version)."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    post_id = str(data.get('post_id') or data.get('id') or '').strip()
    log_debug_red('[ContentSearch] download(POST): source="%s" url="%s" tags=%d cats=%s user=%s',
                  source, url[:80], len(tags_str.split(',')) if tags_str else 0,
                  list(tags_by_category.keys()) if tags_by_category else [], user.get('username', ''))
    return await _download_content(url, source, tags_str, tags_by_category, post_id)


@content_search_router.get('/api/content-mgmt/search/check-manga-dir', response_model=CheckMangaDirResponse)
async def api_content_search_check_manga_dir(request: Request, user: dict = Depends(require_server_download())):
    """Check if a manga folder already exists for this gid."""
    gid = (request.query_params.get('gid') or '').strip()
    (request.query_params.get('media_id') or '').strip()
    title = (request.query_params.get('title') or '').strip()
    log_debug_red('[ContentSearch] check_manga_dir: gid="%s" title="%s" user=%s', gid, title, user.get('username', ''))
    return await check_manga_dir(gid, title)


@content_search_router.post('/api/content-mgmt/search/download-manga', response_model=DownloadMangaResult)
async def api_content_search_download_manga(request: Request, user: dict = Depends(require_server_download())):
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
    return await download_manga(gid, media_id, num_pages, title, tags_str)


@content_search_router.post('/api/content-mgmt/search/download-async', response_model=TaskIdResponse)
async def api_content_search_download_async(request: Request, user: dict = Depends(require_server_download())):
    """Start a single-file download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    post_id = str(data.get('post_id') or data.get('id') or '').strip()
    log_debug_red('[ContentSearch] download_async: source="%s" url="%s" user=%s', source, url[:80] if url else '', user.get('username', ''))
    if not url or not source:
        log_debug_red('[ContentSearch] download_async: missing url or source, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    task_id = start_background_task('single', bg_download_file, url, source, tags_str, tags_by_category, post_id)
    log_debug_red('[ContentSearch] download_async: started task_id=%s source="%s"', task_id, source)
    from ..services import metrics
    metrics.record_download(source)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-manga-async', response_model=TaskIdResponse)
async def api_content_search_download_manga_async(request: Request, user: dict = Depends(require_server_download())):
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


@content_search_router.post('/api/content-mgmt/search/download-joyreactor', response_model=TaskIdResponse)
async def api_content_search_download_joyreactor(request: Request, user: dict = Depends(require_server_download())):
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


@content_search_router.post('/api/content-mgmt/search/download-plugin-async', response_model=TaskIdResponse)
async def api_content_search_download_plugin_async(request: Request, user: dict = Depends(require_server_download())):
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


@content_search_router.get('/api/content-mgmt/search/task/{task_id}', response_model=TaskStatusResponse)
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


@content_search_router.get('/api/mount-check', response_model=MountCheckResponse)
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
            from .. import state as _state
            _vm = _state.vault_manager
            _vst = _vm.status() if _vm is not None else {}
            if (_vst.get('vault_configured') and _vst.get('state') != 'ready') or 'Cryptomator' in media_dir:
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
