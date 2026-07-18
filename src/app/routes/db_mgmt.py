"""DB management routes: 14 routes for DB and cache management.

Экспорт: db_mgmt_router
"""

import json
import os
import sqlite3
import threading
import time

from fastapi import APIRouter, Request, Depends
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.responses import FileResponse

from ..auth import require_admin
from ..config import _DB_PATH, _ensure_db_dir
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_error,
    log_info,
)

db_mgmt_router = APIRouter()


# ── Lazy-импорты из web_app (общее состояние, не вынесено yet) ──

def _web():
    import web_app as _wa
    return _wa


def _db_conn():
    return _web()._db_conn()


def _settings():
    return _web().settings


def _load_settings():
    return _web().load_settings()


def _save_settings(s):
    return _web().save_settings(s)


def _thumb_regen_progress():
    return _web()._thumb_regen_progress


def _thumb_regen_cancel_flag():
    return _web()._thumb_regen_cancel


def _regen_all_thumbnails():
    return _web()._regen_all_thumbnails()


def _get_thumbnail(fp):
    return _web()._get_thumbnail(fp)


def _api_cache_ref():
    return _web()._api_cache


def _md5_cache_ref():
    return _web()._md5_cache


def _quick_scan():
    return _web()._quick_scan()


# ── Routes ────────────────────────────────────────────────────────────────


@db_mgmt_router.get('/api/export_db')
async def api_export_db(request: Request, user: dict = Depends(require_admin)):
    """Send the DB file as a download."""
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=400, content={'error': 'no database'})
    return FileResponse(
        _DB_PATH,
        media_type='application/octet-stream',
        filename='mediavault.db',
    )


@db_mgmt_router.post('/api/import_db')
async def api_import_db(request: Request, user: dict = Depends(require_admin)):
    """Replace the DB with an uploaded file."""
    form = await request.form()
    file = form.get('file')
    if file is None:
        return JSONResponse(status_code=400, content={'error': 'no file'})
    if not file.filename:
        return JSONResponse(status_code=400, content={'error': 'empty filename'})
    try:
        _ensure_db_dir()
        tmp = _DB_PATH + '.import_tmp'
        contents = await file.read()
        with open(tmp, 'wb') as f:
            f.write(contents)
        conn = sqlite3.connect(tmp)
        conn.execute('SELECT COUNT(*) FROM files')
        conn.close()
        os.replace(tmp, _DB_PATH)
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


@db_mgmt_router.post('/api/clear_thumb_cache')
async def api_clear_thumb_cache(request: Request, user: dict = Depends(require_admin)):
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            count = db.total_changes
            db.close()
            log_info('clear_thumb_cache removed %d entries + checkpoint', count)
        except Exception as e:
            log_error('clear_thumb_cache error: %s', e)
            return JSONResponse(status_code=500, content={'error': str(e)})
    return {'ok': True}


@db_mgmt_router.post('/api/regenerate_thumbnails')
async def api_regenerate_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Regenerate all thumbnails in background thread."""
    log_info('regenerate_thumbnails')
    if _thumb_regen_progress()['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})
    threading.Thread(target=_regen_all_thumbnails, daemon=True).start()
    return {'ok': True}


@db_mgmt_router.get('/api/regenerate_thumbnails_status')
async def api_regenerate_thumbnails_status(request: Request):
    return _thumb_regen_progress()


def _regen_missing_thumbnails():
    _wa = _web()
    try:
        s = _load_settings()
        media_dir = s.get('media_dir', '')
        db = _db_conn()
        files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        db.close()
        total = len(files)
        generated = 0
        skipped = 0
        _wa._thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'missing'}
        log_debug('_regen_missing_thumbnails: checking %d files', total)
        for i, row in enumerate(files):
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            if os.path.exists(full):
                data = _get_thumbnail(full)
                if data:
                    generated += 1
                else:
                    skipped += 1
            else:
                skipped += 1
            _wa._thumb_regen_progress['current'] = i + 1
            _wa._thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_missing_thumbnails: %d generated, %d skipped / %d total', generated, skipped, total)
    except Exception as e:
        log_error('_regen_missing_thumbnails error: %s', e)
    finally:
        _wa._thumb_regen_progress['running'] = False


@db_mgmt_router.post('/api/generate_missing_thumbnails')
async def api_generate_missing_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Generate thumbnails for files that don't have one yet (async)."""
    log_info('generate_missing_thumbnails')
    if _thumb_regen_progress()['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})
    threading.Thread(target=_regen_missing_thumbnails, daemon=True).start()
    return {'ok': True}


@db_mgmt_router.get('/api/regenerate_thumbnails/stream')
async def api_regen_thumbnails_stream(request: Request, user: dict = Depends(require_admin)):
    """SSE stream: clear cache + regenerate all thumbnails with live progress."""
    log_info('regenerate_thumbnails/stream')
    if _thumb_regen_progress()['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})

    _wa = _web()

    def generate():
        try:
            s = _load_settings()
            media_dir = s.get('media_dir', '')
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.commit()
            files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
            db.close()
            total = len(files)
            generated = 0
            skipped = 0
            failed = 0
            _wa._thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'}
            _wa._thumb_regen_cancel = False

            log_debug('regen_thumbnails/stream: regenerating %d thumbnails', total)
            yield f'data: {json.dumps({"type": "start", "total": total})}\n\n'

            for i, row in enumerate(files):
                if _wa._thumb_regen_cancel:
                    yield f'data: {json.dumps({"type": "cancelled", "current": i, "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
                    log_debug('regen_thumbnails/stream: cancelled at %d/%d', i, total)
                    return

                full = os.path.join(media_dir, row[0]) if media_dir else row[0]
                t0 = time.time()
                status = 'skipped'

                if os.path.exists(full):
                    try:
                        data = _get_thumbnail(full)
                        elapsed = time.time() - t0
                        if data:
                            status = 'generated'
                            generated += 1
                            log_debug_green('regen_thumbnails [%d/%d] GENERATED (%.2fs) %s', i + 1, total, elapsed, row[0])
                        else:
                            status = 'failed'
                            failed += 1
                            log_debug_red('regen_thumbnails [%d/%d] FAILED (%.2fs) %s', i + 1, total, elapsed, row[0])
                    except Exception as e:
                        elapsed = time.time() - t0
                        status = 'failed'
                        failed += 1
                        log_debug_red('regen_thumbnails [%d/%d] ERROR (%.2fs) %s: %s', i + 1, total, elapsed, row[0], e)
                else:
                    elapsed = time.time() - t0
                    skipped += 1
                    log_debug('regen_thumbnails [%d/%d] SKIP (not found) (%.2fs) %s', i + 1, total, elapsed, row[0])

                _wa._thumb_regen_progress['current'] = i + 1
                _wa._thumb_regen_progress['skipped'] = skipped

                yield f'data: {json.dumps({"type": "progress", "current": i + 1, "total": total, "status": status, "path": row[0], "generated": generated, "skipped": skipped, "failed": failed})}\n\n'

            yield f'data: {json.dumps({"type": "done", "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
            log_debug('regen_thumbnails/stream: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
        except GeneratorExit:
            pass
        except Exception as e:
            log_error('regen_thumbnails/stream error: %s', e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _wa._thumb_regen_progress['running'] = False
            _wa._thumb_regen_cancel = False

    return StreamingResponse(generate(), media_type='text/event-stream')


@db_mgmt_router.post('/api/cancel_regen')
async def api_cancel_regen(request: Request, user: dict = Depends(require_admin)):
    """Cancel ongoing thumbnail regeneration."""
    _wa = _web()
    if not _wa._thumb_regen_progress['running']:
        return JSONResponse(status_code=400, content={'error': 'not running'})
    _wa._thumb_regen_cancel = True
    log_info('cancel_regen: cancellation requested')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_browser_cache')
async def api_clear_browser_cache(request: Request, user: dict = Depends(require_admin)):
    s = _load_settings()
    s['cache_buster'] = s.get('cache_buster', 0) + 1
    _save_settings(s)
    log_info('clear_browser_cache: busted to %d', s['cache_buster'])
    return {'ok': True, 'cache_buster': s['cache_buster']}


@db_mgmt_router.post('/api/clear_tag_cache')
async def api_clear_tag_cache(request: Request, user: dict = Depends(require_admin)):
    """Clear API cache, MD5 cache, and scan_results table."""
    log_info('clear_tag_cache')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM scan_results')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tag_cache: cleared scan_results + checkpoint')
        except Exception as e:
            log_error('clear_tag_cache error: %s', e)
            return JSONResponse(status_code=500, content={'error': str(e)})
    return {'ok': True}


@db_mgmt_router.post('/api/clear_database')
async def api_clear_database(request: Request, user: dict = Depends(require_admin)):
    """Clear files, thumb_cache, scan_results, auto_scan. Start fresh scan."""
    log_info('clear_database')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if not os.path.exists(_DB_PATH):
        return {'ok': True}
    try:
        db = _db_conn()
        db.execute('DELETE FROM files')
        db.execute('DELETE FROM thumbnail_cache')
        db.execute('DELETE FROM scan_results')
        db.execute('DELETE FROM auto_scan')
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        db.commit()
        db.close()
        s = _load_settings()
        s['startup_scan_count'] = 0
        _save_settings(s)
        log_info('clear_database: cleared files, thumb_cache, scan_results, auto_scan + checkpoint')
        return {'ok': True}
    except Exception as e:
        log_error('clear_database error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


@db_mgmt_router.post('/api/clear_all')
async def api_clear_all(request: Request, user: dict = Depends(require_admin)):
    """Clear everything: tag cache, thumb cache, database — then rescan in background."""
    log_info('clear_all: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    # Call the inner logic directly (these are just functions, not route handlers)
    log_info('clear_tag_cache')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM scan_results')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
        except Exception:
            pass
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
        except Exception:
            pass
    log_info('clear_database')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM files')
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            s = _load_settings()
            s['startup_scan_count'] = 0
            _save_settings(s)
        except Exception:
            pass
    if _settings().get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('clear_all: done, background scan started')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_tags')
async def api_clear_tags(request: Request, user: dict = Depends(require_admin)):
    """Clear tags tables, API cache, MD5 cache, scan_results, auto_scan. Keep categories."""
    log_info('clear_tags: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tags: cleared tag_category_members, scan_results, auto_scan + checkpoint')
        except Exception as e:
            log_error('clear_tags db error: %s', e)
            return JSONResponse(status_code=500, content={'error': str(e)})
    return {'ok': True}


@db_mgmt_router.post('/api/delete_all')
async def api_delete_all(request: Request, user: dict = Depends(require_admin)):
    """Delete everything except users, comics, comic_pages. Rescan in background."""
    log_info('delete_all: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('PRAGMA busy_timeout=15000')
            db.execute('DELETE FROM files')
            db.execute('DELETE FROM tag_categories')
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('delete_all: cleared files, categories, scan data, thumbs + checkpoint')
        except Exception as e:
            log_error('delete_all db error: %s', e)
            return JSONResponse(status_code=500, content={'error': str(e)})
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    if _settings().get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('delete_all: done, background scan started')
    return {'ok': True}
