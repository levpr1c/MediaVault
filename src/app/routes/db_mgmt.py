"""DB management routes: 14 routes for DB and cache management.

Экспорт: db_mgmt_router
"""

import asyncio
import contextlib
import json
import os
import sqlite3
import time
import traceback
from typing import cast

from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from sqlalchemy.pool import QueuePool
from starlette.responses import FileResponse

from .. import state as _state
from ..auth import _invalidate_users_cache, require_admin
from ..config import _DB_PATH, _ensure_db_dir
from ..config import load_settings as _load_settings
from ..config import save_settings as _save_settings
from ..database import _db_gate, async_engine, get_async_session
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_error,
    log_info,
)
from ..services.backup import create_import_backup
from ..services.thumbnail import _get_thumbnail, _regen_all_thumbnails
from ..tasks.scan import quick_scan as _quick_scan

db_mgmt_router = APIRouter()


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


# ── Import DB (hardened) ──────────────────────────────────────────────

_MAX_IMPORT_BYTES = 1 << 30
_STREAM_CHUNK = 1 << 20
_SQLITE_MAGIC = b'SQLite format 3\x00'
_INTEGRITY_CHECK_LIMIT = 512 << 20  # 512 MiB
_SWAP_DRAIN_TIMEOUT = 60  # секунд


def _validate_db_file(path: str, size: int) -> tuple[bool, str]:
    """Проверяет SQLite-файл: magic-заголовок, целостность, обязательные таблицы."""
    try:
        with open(path, 'rb') as f:
            if f.read(16) != _SQLITE_MAGIC:
                return False, 'not a SQLite database (bad magic header)'
        conn = sqlite3.connect(path, timeout=30)
        try:
            check = 'quick_check' if size > _INTEGRITY_CHECK_LIMIT else 'integrity_check'
            rows = conn.execute(f'PRAGMA {check}').fetchall()
            if rows and rows[0][0] != 'ok':
                return False, f'{check} failed: {rows[0][0]}'
            missing = []
            for table in ('files', 'alembic_version'):
                r = conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
                    (table,),
                ).fetchone()
                if not r:
                    missing.append(table)
            if missing:
                return False, 'missing required table(s): ' + ','.join(missing)
            return True, ''
        finally:
            conn.close()
    except Exception as e:
        return False, str(e)


async def _run_alembic_upgrade_on(db_path: str) -> None:
    """Запускает alembic upgrade head против конкретного файла.

    env.py читает MEDIAVAULT_ALEMBIC_DB_PATH override → живой движок не
    затрагивается; миграция в потоке (asyncio.run внутри env.py легален
    только вне event loop).
    """
    from pathlib import Path

    from alembic.config import Config

    from alembic import command

    cfg = Config(str(Path(__file__).parent.parent.parent / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    os.environ['MEDIAVAULT_ALEMBIC_DB_PATH'] = db_path
    try:
        await asyncio.to_thread(command.upgrade, cfg, 'head')
    finally:
        os.environ.pop('MEDIAVAULT_ALEMBIC_DB_PATH', None)


def _remove_db_sidecars() -> None:
    """Удаляет -wal/-shm рядом с БД (подавляет FileNotFoundError)."""
    for side in ('-wal', '-shm'):
        with contextlib.suppress(FileNotFoundError):
            os.remove(_DB_PATH + side)


async def _swap_db_file(tmp: str, backup_path: str) -> None:
    """Quiesce БД, меняет файлы, валидирует, откатывается при failure."""
    async with _db_gate.write():
        await async_engine.dispose()
        # belt: при gate reader'ы уже 0, но ловим in-flight checkedout-сессии
        deadline = time.monotonic() + _SWAP_DRAIN_TIMEOUT
        while cast(QueuePool, async_engine.sync_engine.pool).checkedout() > 0:
            if time.monotonic() > deadline:
                raise RuntimeError('timeout waiting for in-flight DB sessions')
            await asyncio.sleep(0.05)

        _remove_db_sidecars()
        try:
            os.replace(tmp, _DB_PATH)
            ok, err = await asyncio.to_thread(_validate_db_file, _DB_PATH, os.path.getsize(_DB_PATH))
            if not ok:
                raise RuntimeError(f'post-swap validation failed: {err}')
        except BaseException:
            _remove_db_sidecars()
            os.replace(backup_path, _DB_PATH)
            _remove_db_sidecars()
            await async_engine.dispose()
            log_error('import_db: swap failed, restored pre-import backup (%s)', backup_path)
            raise


@db_mgmt_router.post('/api/import_db')
async def api_import_db(file: UploadFile = File(...), user: dict = Depends(require_admin)):
    """Replace the DB with an uploaded file (validated, backed up, swap-safe)."""
    if not file.filename:
        return JSONResponse(status_code=400, content={'error': 'empty filename'})
    if _state.db_import_in_progress:
        return JSONResponse(status_code=409, content={'error': 'import already in progress'})
    _state.db_import_in_progress = True
    tmp = None
    try:
        _ensure_db_dir()
        tmp = _DB_PATH + '.import_tmp'

        # стриминг аплоада с жёстким лимитом (не читаем всё в RAM)
        written = 0
        with open(tmp, 'wb') as f:
            while True:
                chunk = await file.read(_STREAM_CHUNK)
                if not chunk:
                    break
                written += len(chunk)
                if written > _MAX_IMPORT_BYTES:
                    raise ValueError(f'file too large (> {_MAX_IMPORT_BYTES >> 20} MiB)')
                f.write(chunk)
        if written == 0:
            raise ValueError('empty file')
        log_info('import_db: received %d bytes', written)

        ok, err = await asyncio.to_thread(_validate_db_file, tmp, written)
        if not ok:
            raise ValueError(f'invalid database: {err}')

        await _run_alembic_upgrade_on(tmp)

        backup_path = await asyncio.to_thread(create_import_backup)
        if not backup_path:
            raise RuntimeError('failed to create pre-import backup')

        await _swap_db_file(tmp, backup_path)
        tmp = None  # consumed by swap

        _invalidate_users_cache()
        _state.api_cache.clear()
        _state.md5_cache.clear()
        log_info('import_db: swap OK, backup=%s', os.path.basename(backup_path))
        return {'ok': True, 'backup': os.path.basename(backup_path)}
    except ValueError as e:
        log_error('import_db rejected: %s', e)
        return JSONResponse(status_code=400, content={'error': str(e)})
    except Exception as e:
        log_error('import_db error: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})
    finally:
        _state.db_import_in_progress = False
        if tmp and os.path.exists(tmp):
            with contextlib.suppress(OSError):
                os.remove(tmp)


@db_mgmt_router.post('/api/clear_thumb_cache')
async def api_clear_thumb_cache(request: Request, user: dict = Depends(require_admin)):
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                result = await session.execute(text('DELETE FROM thumbnail_cache'))
                count = cast(CursorResult, result).rowcount
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
            log_info('clear_thumb_cache removed %d entries + checkpoint', count)
        except Exception as e:
            log_error('clear_thumb_cache error: %s\n%s', e, traceback.format_exc())
            return JSONResponse(status_code=500, content={'error': 'internal_error'})
    return {'ok': True}


@db_mgmt_router.post('/api/regenerate_thumbnails')
async def api_regenerate_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Regenerate all thumbnails in background thread."""
    log_info('regenerate_thumbnails')
    if _state.thumb_regen_progress['running']:
        started_at = _state.thumb_regen_progress.get('_started_at')
        if started_at is not None and (time.time() - started_at) > 1800:
            log_info('regenerate_thumbnails: stale lock auto-cleared (running for %.0fs)', time.time() - started_at)
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_progress['_started_at'] = None
        else:
            return JSONResponse(status_code=409, content={'error': 'already running'})
    _state.spawn_task('regen-thumbs', asyncio.to_thread(_regen_all_thumbnails))
    from ..services import metrics
    metrics.thumb_regens_total.labels(kind='all').inc()
    return {'ok': True}


@db_mgmt_router.get('/api/regenerate_thumbnails_status')
async def api_regenerate_thumbnails_status(request: Request):
    return _state.thumb_regen_progress


async def _regen_missing_thumbnails():
    try:
        s = _load_settings()
        media_dir = s.get('media_dir', '')
        async with get_async_session() as session:
            result = await session.execute(text('SELECT path FROM files WHERE type IN ("image", "video")'))
            files = result.fetchall()
        total = len(files)
        generated = 0
        skipped = 0
        _state.thumb_regen_progress.clear()
        _state.thumb_regen_progress.update({'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'missing'})
        log_debug('_regen_missing_thumbnails: checking %d files', total)
        for i, row in enumerate(files):
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            if os.path.exists(full):
                data = await asyncio.to_thread(_get_thumbnail, full)
                if data:
                    generated += 1
                else:
                    skipped += 1
            else:
                skipped += 1
            _state.thumb_regen_progress['current'] = i + 1
            _state.thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_missing_thumbnails: %d generated, %d skipped / %d total', generated, skipped, total)
    except Exception as e:
        log_error('_regen_missing_thumbnails error: %s', e)
    finally:
        _state.thumb_regen_progress['running'] = False


@db_mgmt_router.post('/api/generate_missing_thumbnails')
async def api_generate_missing_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Generate thumbnails for files that don't have one yet (async)."""
    log_info('generate_missing_thumbnails')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})
    _state.spawn_task('regen-missing', _regen_missing_thumbnails())
    from ..services import metrics
    metrics.thumb_regens_total.labels(kind='missing').inc()
    return {'ok': True}


@db_mgmt_router.get('/api/regenerate_thumbnails/stream')
async def api_regen_thumbnails_stream(request: Request, user: dict = Depends(require_admin)):
    """SSE stream: clear cache + regenerate all thumbnails with live progress."""
    log_info('regenerate_thumbnails/stream')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})

    async def generate():
        try:
            s = _load_settings()
            media_dir = s.get('media_dir', '')
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM thumbnail_cache'))
                await session.commit()
                result = await session.execute(text('SELECT path FROM files WHERE type IN ("image", "video")'))
                files = result.fetchall()
            total = len(files)
            generated = 0
            skipped = 0
            failed = 0
            _state.thumb_regen_progress.clear()
            _state.thumb_regen_progress.update({'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'})
            _state.thumb_regen_cancel = False

            log_debug('regen_thumbnails/stream: regenerating %d thumbnails', total)
            yield f'data: {json.dumps({"type": "start", "total": total})}\n\n'

            for i, row in enumerate(files):
                if _state.thumb_regen_cancel:
                    yield f'data: {json.dumps({"type": "cancelled", "current": i, "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
                    log_debug('regen_thumbnails/stream: cancelled at %d/%d', i, total)
                    return

                full = os.path.join(media_dir, row[0]) if media_dir else row[0]
                t0 = time.time()
                status = 'skipped'

                if os.path.exists(full):
                    try:
                        data = await asyncio.to_thread(_get_thumbnail, full)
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

                _state.thumb_regen_progress['current'] = i + 1
                _state.thumb_regen_progress['skipped'] = skipped

                yield f'data: {json.dumps({"type": "progress", "current": i + 1, "total": total, "status": status, "path": row[0], "generated": generated, "skipped": skipped, "failed": failed})}\n\n'

            yield f'data: {json.dumps({"type": "done", "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
            log_debug('regen_thumbnails/stream: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
        except GeneratorExit:
            pass
        except Exception as e:
            log_error('regen_thumbnails/stream error: %s', e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_cancel = False

    return StreamingResponse(generate(), media_type='text/event-stream')


@db_mgmt_router.post('/api/cancel_regen')
async def api_cancel_regen(request: Request, user: dict = Depends(require_admin)):
    """Cancel ongoing thumbnail regeneration."""
    if not _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=400, content={'error': 'not running'})
    _state.thumb_regen_cancel = True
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
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM scan_results'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
            log_info('clear_tag_cache: cleared scan_results + checkpoint')
        except Exception as e:
            log_error('clear_tag_cache error: %s\n%s', e, traceback.format_exc())
            return JSONResponse(status_code=500, content={'error': 'internal_error'})
    return {'ok': True}


@db_mgmt_router.post('/api/clear_database')
async def api_clear_database(request: Request, user: dict = Depends(require_admin)):
    """Clear files, thumb_cache, scan_results, auto_scan. Start fresh scan."""
    log_info('clear_database')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if not os.path.exists(_DB_PATH):
        return {'ok': True}
    try:
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM files'))
            await session.execute(text('DELETE FROM thumbnail_cache'))
            await session.execute(text('DELETE FROM scan_results'))
            await session.execute(text('DELETE FROM auto_scan'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        s = _load_settings()
        s['startup_scan_count'] = 0
        _save_settings(s)
        log_info('clear_database: cleared files, thumb_cache, scan_results, auto_scan + checkpoint')
        return {'ok': True}
    except Exception as e:
        log_error('clear_database error: %s\n%s', e, traceback.format_exc())
        return JSONResponse(status_code=500, content={'error': 'internal_error'})


@db_mgmt_router.post('/api/clear_all')
async def api_clear_all(request: Request, user: dict = Depends(require_admin)):
    """Clear everything: tag cache, thumb cache, database — then rescan in background."""
    log_info('clear_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    # Call the inner logic directly (these are just functions, not route handlers)
    log_info('clear_tag_cache')
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM scan_results'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        except Exception:
            pass
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM thumbnail_cache'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        except Exception:
            pass
    log_info('clear_database')
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM files'))
                await session.execute(text('DELETE FROM thumbnail_cache'))
                await session.execute(text('DELETE FROM scan_results'))
                await session.execute(text('DELETE FROM auto_scan'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
            s = _load_settings()
            s['startup_scan_count'] = 0
            _save_settings(s)
        except Exception:
            pass
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log_info('clear_all: done, background scan started')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_tags')
async def api_clear_tags(request: Request, user: dict = Depends(require_admin)):
    """Clear tags tables, API cache, MD5 cache, scan_results, auto_scan. Keep categories."""
    log_info('clear_tags: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM tag_category_members'))
                await session.execute(text('DELETE FROM scan_results'))
                await session.execute(text('DELETE FROM auto_scan'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
            log_info('clear_tags: cleared tag_category_members, scan_results, auto_scan + checkpoint')
        except Exception as e:
            log_error('clear_tags db error: %s\n%s', e, traceback.format_exc())
            return JSONResponse(status_code=500, content={'error': 'internal_error'})
    return {'ok': True}


@db_mgmt_router.post('/api/delete_all')
async def api_delete_all(request: Request, user: dict = Depends(require_admin)):
    """Delete everything except users, comics, comic_pages. Rescan in background."""
    log_info('delete_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('PRAGMA busy_timeout=15000'))
                await session.execute(text('DELETE FROM files'))
                await session.execute(text('DELETE FROM tag_categories'))
                await session.execute(text('DELETE FROM tag_category_members'))
                await session.execute(text('DELETE FROM scan_results'))
                await session.execute(text('DELETE FROM auto_scan'))
                await session.execute(text('DELETE FROM thumbnail_cache'))
                await session.commit()
                # TRUNCATE checkpoint must run outside an open transaction
                await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
            log_info('delete_all: cleared files, categories, scan data, thumbs + checkpoint')
        except Exception as e:
            log_error('delete_all db error: %s\n%s', e, traceback.format_exc())
            return JSONResponse(status_code=500, content={'error': 'internal_error'})
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log_info('delete_all: done, background scan started')
    return {'ok': True}
