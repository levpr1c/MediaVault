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
from ..logging_setup import get_logger
from ..i18n import _t
from ..schemas import (CheckMangaDirResponse, MountCheckResponse, TaskIdResponse,
                       TaskStatusResponse)
from ..services.content_search_manga import check_manga_dir, clamp_page_count, is_numeric_id
from ..services.content_search_gallery import (
    fetch_hentaichan_gallery,
    fetch_joyreactor_gallery,
    fetch_nhentai_gallery,
)
from ..services.content_search_search import search_content
from ..state import spawn_task
from ..tasks.content_search import (
    bg_download_file,
    bg_download_joyreactor,
    bg_download_manga,
    download_tasks,
    download_tasks_lock,
    start_background_task,
)
from .admin import require_permission, require_server_download

log = get_logger(__name__)

content_search_router = APIRouter()

# Идентификатор поста — только ASCII-цифры, и правило живёт ОДНОЙ функцией
# (`services.content_search_manga.is_numeric_id`), потому что идентификаторы
# обоих загрузчиков уходят в имена каталогов: `..`, `/` и абсолютный путь
# отвергаются здесь, на границе, и повторно в самой задаче.


@content_search_router.get('/api/content-mgmt/search', response_model=dict)
async def api_content_search(request: Request, user: dict = Depends(require_permission('search'))):
    """API: parallel search across selected sites."""
    q = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    sites_param = request.query_params.get('sites', 'r34,dan,nhentai,eh')
    filter_ai = request.query_params.get('filter_ai', '0') == '1'
    log.debug(
        '[ContentSearch] api_content_search',
        query=q,
        page=page,
        sites=sites_param,
        filter_ai=filter_ai,
        user=user.get('username', ''),
    )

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


@content_search_router.get('/api/content-mgmt/search/nhentai-gallery', response_model=dict)
async def api_content_search_nhentai_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    gid = (request.query_params.get('gid') or '').strip()
    log.debug('[ContentSearch] nhentai_gallery', gid=gid, user=user.get('username', ''))
    return await fetch_nhentai_gallery(gid)


@content_search_router.get('/api/content-mgmt/search/joyreactor-gallery', response_model=dict)
async def api_content_search_joyreactor_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch JoyReactor post gallery pages."""
    post_id = (request.query_params.get('id') or '').strip()
    log.debug('[ContentSearch] joyreactor_gallery', post_id=post_id, user=user.get('username', ''))
    return await fetch_joyreactor_gallery(post_id)


@content_search_router.get('/api/content-mgmt/search/hentaichan-gallery', response_model=dict)
async def api_content_search_hentaichan_gallery(request: Request, user: dict = Depends(require_permission('search'))):
    """Fetch HentaiChan manga metadata + reader pages (url or numeric id)."""
    target = (request.query_params.get('url') or request.query_params.get('id') or '').strip()
    log.debug('[ContentSearch] hentaichan_gallery', target=target[:100], user=user.get('username', ''))
    return await fetch_hentaichan_gallery(target)


@content_search_router.get('/api/content-mgmt/search/check-manga-dir', response_model=CheckMangaDirResponse)
async def api_content_search_check_manga_dir(request: Request, user: dict = Depends(require_server_download())):
    """Check if a manga folder already exists for this gid."""
    gid = (request.query_params.get('gid') or '').strip()
    title = (request.query_params.get('title') or '').strip()
    log.debug(
        '[ContentSearch] check_manga_dir',
        gid=gid,
        title=title,
        user=user.get('username', ''),
    )
    return await check_manga_dir(gid, title)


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
    # The post's publication date, straight from the search payload the caller
    # is already holding (`created_at` is what every booru result carries). It
    # lands in `files.post_date`, which is what derives the "what's new"
    # watermark — so an absent value stays absent instead of being replaced by
    # the download time. sources that cannot supply it (the caller omits the
    # key) simply store NULL.
    post_date = data.get('post_date', data.get('created_at'))
    log.debug(
        '[ContentSearch] download_async',
        source=source,
        url=url[:80] if url else '',
        user=user.get('username', ''),
    )
    if not url or not source:
        log.debug('[ContentSearch] download_async: missing url or source, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing url or source'})

    task_id = start_background_task('single', bg_download_file, url, source, tags_str, tags_by_category, post_id,
                                    post_date)
    log.debug('[ContentSearch] download_async: started', task_id=task_id, source=source)
    from ..services import metrics
    metrics.record_download(source)
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/search/download-manga-async', response_model=TaskIdResponse)
async def api_content_search_download_manga_async(request: Request, user: dict = Depends(require_server_download())):
    """Start a manga download in background. Returns task_id immediately."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    gid = str(data.get('gid') or '').strip()
    media_id = str(data.get('media_id') or '').strip()
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    overwrite = data.get('overwrite') is True
    log.debug(
        '[ContentSearch] download_manga_async',
        gid=gid,
        media_id=media_id,
        pages=data.get('num_pages'),
        title=title,
        overwrite=overwrite,
        user=user.get('username', ''),
    )
    if not gid or not media_id:
        log.debug('[ContentSearch] download_manga_async: missing gid or media_id, returning 400')
        return JSONResponse(status_code=400, content={'error': 'Missing gid or media_id'})

    # `gid` becomes the folder name of the download and `media_id` is built into
    # the page URL template, so both are identifiers, not strings: `../../etc`,
    # `/etc`, `12/../../x` and `1e5` are one refusal, and it happens BEFORE a
    # background task exists. The same rule (`is_numeric_id`) is what the task's
    # `resolve_manga_dir` re-applies to its own path.
    if not is_numeric_id(gid) or not is_numeric_id(media_id):
        log.debug(
            '[ContentSearch] download_manga_async: non-numeric id, returning 400',
            gid=gid,
            media_id=media_id,
        )
        return JSONResponse(status_code=400, content={'error': 'invalid_id'})

    num_pages = clamp_page_count(data.get('num_pages') or 1)
    if num_pages == 0:
        log.debug('[ContentSearch] download_manga_async: bad num_pages, returning 400')
        return JSONResponse(status_code=400, content={'error': 'invalid_num_pages'})

    task_id = start_background_task('manga', bg_download_manga, gid, media_id, num_pages, title, tags_str, overwrite)
    log.debug('[ContentSearch] download_manga_async: started', task_id=task_id, gid=gid)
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
        log.debug('[ContentSearch] download_joyreactor: invalid, returning 400', mode=mode)
        return JSONResponse(status_code=400, content={'error': 'invalid mode'})
    log.debug(
        '[ContentSearch] download_joyreactor',
        post_id=post_id,
        title=title,
        mode=mode,
        user=user.get('username', ''),
    )

    if not is_numeric_id(post_id):
        # Пустой id и любой нечисловой (в т.ч. `1e5`, `-1`, `../../etc`) — один
        # отказ: id участвует в пути каталога поста, а путь от вызывающего не
        # принимается. Та же проверка, что у manga-загрузки (одна копия).
        log.debug('[ContentSearch] download_joyreactor: invalid post_id, returning 400', post_id=post_id)
        return JSONResponse(status_code=400, content={'error': 'invalid_id'})

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'Media directory not configured'})

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return JSONResponse(status_code=400, content={'error': 'storage_empty', 'message': _t('contentSearchStorageEmpty')})

    task_id = start_background_task('joyreactor_download', bg_download_joyreactor,
                                    post_id, title, tags_str, settings, mode)
    log.debug('[ContentSearch] download_joyreactor: started', task_id=task_id, post_id=post_id)
    from ..services import metrics
    metrics.record_download('joyreactor')
    return {'task_id': task_id}


@content_search_router.post('/api/content-mgmt/iqdb/replace-sample', response_model=dict)
async def api_iqdb_replace_sample(request: Request, user: dict = Depends(require_server_download())):
    """IQDB hit → trash the sample, download the original, classify it.

    Body: ``{sample_id, site, post_id?, post_url?}``. ``post_id`` may be omitted
    when ``post_url`` carries a numeric post number; the URL itself is never
    fetched (the site client resolves the file URL, and that URL then goes
    through the existing SSRF gate).

    Refusals BEFORE anything moves are ordinary ``{'error': snake}`` responses
    (400/404/409/502). Once the sample has been trashed the answer is 200 with
    per-step booleans, because a failed download is a partial result the owner
    must see — not a hidden rollback.
    """
    try:
        data = await request.json()
    except Exception:
        data = None
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_json'})

    sample_id = str(data.get('sample_id') or data.get('id') or '').strip()
    site = str(data.get('site') or data.get('service') or '').strip()
    post_id = str(data.get('post_id') or '').strip()
    post_url = str(data.get('post_url') or data.get('url') or '').strip()
    if not sample_id or not site:
        return JSONResponse(status_code=400, content={'error': 'invalid_request'})

    from .. import state as _state
    from ..services.iqdb_replace import replace_sample

    outcome = await replace_sample(
        sample_id,
        site,
        post_id=post_id,
        post_url=post_url,
        settings=_state.settings,
    )
    if outcome.steps is None:
        status = {
            'sample_not_found': 404,
            'sample_file_missing': 404,
            'original_not_found': 404,
            'not_on_site': 404,
            'invalid_post_id': 400,
            'unsupported_site': 400,
            'no_credentials': 409,
            'network_error': 502,
            'bad_payload': 502,
            'blocked_url': 502,
            'media_dir_not_set': 400,
        }.get(outcome.error or '', 409)
        return JSONResponse(status_code=status, content=outcome.as_dict())

    log.debug(
        '[ContentSearch] iqdb replace',
        sample_id=sample_id,
        site=site,
        post_id=outcome.post_id,
        ok=outcome.ok,
        error=outcome.error,
        user=user.get('username', ''),
    )
    return outcome.as_dict()


@content_search_router.get('/api/content-mgmt/search/task/{task_id}', response_model=TaskStatusResponse)
async def api_content_search_task_status(task_id: str, request: Request, user: dict = Depends(require_auth)):
    """Return status of a background download task."""
    log.debug('[ContentSearch] task_status', task_id=task_id, user=user.get('username', ''))
    async with download_tasks_lock:
        t = download_tasks.get(task_id)
        if not t:
            log.debug('[ContentSearch] task_status: not found', task_id=task_id)
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        log.debug(
            '[ContentSearch] task_status',
            task_id=task_id,
            type=t['type'],
            status=t['status'],
            progress=t['progress'],
            t_total=t['total'],
            errors=t['errors'],
        )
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
    log.debug('[ContentSearch] mount_check', media_dir=media_dir)
    if not media_dir:
        log.debug('[ContentSearch] mount_check: no media_dir configured')
        return {'mounted': False, 'empty': True, 'message': _t('contentSearchStorageEmpty')}
    if not os.path.isdir(media_dir):
        log.debug('[ContentSearch] mount_check: does not exist', media_dir=media_dir)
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
            log.debug('[ContentSearch] mount_check: mounted but empty', media_dir=media_dir)
            return {'mounted': True, 'empty': True, 'message': msg}
        log.debug(
            '[ContentSearch] mount_check: mounted, has content',
            media_dir=media_dir,
            entries=len(entries),
        )
        return {'mounted': True, 'empty': False}
    except Exception as e:
        log.debug('[ContentSearch] mount_check: ERROR', media_dir=media_dir, error=e)
        return {'mounted': False, 'empty': True, 'message': str(e)}


@content_search_router.post('/api/content-mgmt/search/create-folders')
async def api_content_search_create_folders(request: Request, user: dict = Depends(require_admin)):
    """Create Gallery/, Comics/, Downloads/ subdirs in media_dir."""
    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    log.debug('[ContentSearch] create_folders', media_dir=media_dir, user=user.get('username', ''))
    if not media_dir:
        log.debug('[ContentSearch] create_folders: no media_dir configured, returning 400')
        return JSONResponse(status_code=400, content={'error': 'media_dir not configured'})
    if not os.path.isdir(media_dir):
        log.debug('[ContentSearch] create_folders: does not exist', media_dir=media_dir)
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
    log.info(
        '[ContentSearch] Folders',
        created=', '.join(created) or '-',
        existing=', '.join(existing) or '-',
    )
    log.debug('[ContentSearch] create_folders: done', created=created, existing=existing)
    return {'ok': True, 'created': created, 'existing': existing}
