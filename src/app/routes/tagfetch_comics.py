"""Routes for tagfetch background-task launchers (comics + gallery auto-fetch).

Thin router: business logic lives in tasks/tagfetch_*.py. Kept separate from
routes/tagfetch.py to keep each module under the 400-LOC ceiling.

Export: tagfetch_comics_router
"""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..auth import _admin_required
from ..helpers import log_debug
from ..schemas import ScanLaunchResponse
from ..services.tagfetch_helpers import _check_internet
from ..state import settings, spawn_task
from ..tasks.scan import _scan_in_progress, _scan_lock
from ..tasks.tagfetch_comics import _comics_auto_create_bg, _comics_auto_tagfetch_bg
from ..tasks.tagfetch_comics_enrich import _comics_enrich_metadata_bg
from ..tasks.tagfetch_gallery import _gallery_auto_tagfetch_bg

tagfetch_comics_router = APIRouter()


# Запуск comics auto-tagfetch (POST).
@tagfetch_comics_router.post('/api/comics/auto-tagfetch', response_model=ScanLaunchResponse,
                                  response_model_exclude_unset=True)
async def api_comics_auto_tagfetch(request: Request):
    auth = _admin_required(request)
    if auth:
        return auth
    if not await _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'})

    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})

    async with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        spawn_task('comics-auto-tagfetch', _comics_auto_tagfetch_bg(media_dir))
    return {'ok': True, 'async': True}


@tagfetch_comics_router.post('/api/comics/enrich-metadata', response_model=ScanLaunchResponse,
                                  response_model_exclude_unset=True)
async def api_comics_enrich_metadata(request: Request):
    """Start background task to enrich existing comics: metadata.json + NHentai tag fetch."""
    auth = _admin_required(request)
    if auth:
        return auth
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    async with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        spawn_task('comics-enrich-metadata', _comics_enrich_metadata_bg(media_dir))
    return {'ok': True, 'async': True}


@tagfetch_comics_router.post('/api/comics/auto-fetch', response_model=ScanLaunchResponse,
                                  response_model_exclude_unset=True)
async def api_comics_auto_fetch(request: Request):
    """Start background task to auto-create comics from folders in Comics/ and Downloads/nHentai/."""
    auth = _admin_required(request)
    if auth:
        return auth
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    async with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        spawn_task('comics-auto-create', _comics_auto_create_bg(media_dir))
    return {'ok': True, 'async': True}


@tagfetch_comics_router.post('/api/auto-fetch-gallery', response_model=ScanLaunchResponse,
                                  response_model_exclude_unset=True)
async def api_auto_fetch_gallery(request: Request):
    """Start background task to auto-fetch tags for gallery files."""
    auth = _admin_required(request)
    if auth:
        return auth
    if not await _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection.'})
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    async with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
        spawn_task('gallery-auto-tagfetch', _gallery_auto_tagfetch_bg(media_dir))
    return {'ok': True, 'async': True}


@tagfetch_comics_router.post('/api/auto-fetch-all', response_model=ScanLaunchResponse,
                                  response_model_exclude_unset=True)
async def api_auto_fetch_all(request: Request):
    """Start both gallery tag-fetch and comics auto-create in sequence."""
    auth = _admin_required(request)
    if auth:
        return auth
    if not await _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection.'})
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})
    async with _scan_lock:
        if _scan_in_progress:
            return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}

        async def _run_both(md):
            await _gallery_auto_tagfetch_bg(md)
            await _comics_auto_create_bg(md)

        spawn_task('auto-fetch-all', _run_both(media_dir))
    return {'ok': True, 'async': True}
