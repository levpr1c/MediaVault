"""DB management routes: 14 routes for DB and cache management.

Экспорт: db_mgmt_router
"""

import asyncio
import contextlib
import json
import os
import secrets
import shutil
import sqlite3
import tempfile
import time
from typing import cast

from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from sqlalchemy.pool import QueuePool
from starlette.background import BackgroundTask
from starlette.responses import FileResponse

from .. import state as _state
from ..auth import _invalidate_users_cache, require_admin
from ..config import _DB_PATH, _ensure_db_dir, _safe_media_path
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
from ..schemas import CacheBusterResult, ImportDbResult, OkResult
from ..services.backup import create_import_backup
from ..services.cache import invalidate_tag_read_caches
from ..services.db_index import meta_only_tags
from ..services.media_helpers import get_image_dimensions as _get_image_dimensions
from ..services.thumbnail import _get_thumbnail, _regen_all_thumbnails
from ..tasks.scan import quick_scan as _quick_scan

db_mgmt_router = APIRouter()


# ── Routes ────────────────────────────────────────────────────────────────


def _vacuum_into(target: str) -> None:
    """Snapshot the live DB into ``target`` (sync; run via asyncio.to_thread).

    VACUUM INTO refuses an existing path, hence mkdtemp + a fixed name.
    """
    conn = sqlite3.connect(_DB_PATH, timeout=30)
    try:
        conn.execute(f"VACUUM INTO '{target.replace(chr(39), chr(39) * 2)}'")
    finally:
        conn.close()


@db_mgmt_router.get('/api/export_db')
async def api_export_db(request: Request, user: dict = Depends(require_admin)):
    """Send a consistent snapshot of the DB file as a download.

    WAL mode is set on every connection (``database._set_sqlite_pragma``), so the
    main file alone is NOT a complete snapshot: any transaction committed since
    the last checkpoint lives in ``-wal`` and would be missing from a plain
    ``FileResponse(_DB_PATH)``. Snapshot through ``VACUUM INTO`` — the same
    mechanism ``services/backup.py`` uses, and the reason its docstring warns
    about exactly this — and stream the snapshot.
    """
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=400, content={'error': 'no database'})
    snap_dir = tempfile.mkdtemp(prefix='mediavault-export-')
    snapshot = os.path.join(snap_dir, 'mediavault.db')
    try:
        await asyncio.to_thread(_vacuum_into, snapshot)
    except BaseException:
        with contextlib.suppress(OSError):
            shutil.rmtree(snap_dir, ignore_errors=True)
        raise
    return FileResponse(
        snapshot,
        media_type='application/octet-stream',
        filename='mediavault.db',
        background=BackgroundTask(shutil.rmtree, snap_dir, True),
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
        except asyncio.CancelledError:
            _remove_db_sidecars()
            os.replace(backup_path, _DB_PATH)
            _remove_db_sidecars()
            await async_engine.dispose()
            raise
        except BaseException:
            _remove_db_sidecars()
            os.replace(backup_path, _DB_PATH)
            _remove_db_sidecars()
            await async_engine.dispose()
            log_error('import_db: swap failed, restored pre-import backup (%s)', backup_path)
            raise


@db_mgmt_router.post('/api/import_db', response_model=ImportDbResult)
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
        invalidate_tag_read_caches(reason='import_db')
        log_info('import_db: swap OK, backup=%s', os.path.basename(backup_path))
        return {'ok': True, 'backup': os.path.basename(backup_path)}
    except ValueError as e:
        log_error('import_db rejected: %s', e)
        return JSONResponse(status_code=400, content={'error': str(e)})
    finally:
        _state.db_import_in_progress = False
        if tmp and os.path.exists(tmp):
            with contextlib.suppress(OSError):
                os.remove(tmp)


@db_mgmt_router.post('/api/clear_thumb_cache', response_model=OkResult)
async def api_clear_thumb_cache(request: Request, user: dict = Depends(require_admin)):
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            result = await session.execute(text('DELETE FROM thumbnail_cache'))
            count = cast(CursorResult, result).rowcount
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log_info('clear_thumb_cache removed %d entries + checkpoint', count)
    return {'ok': True}


@db_mgmt_router.post('/api/regenerate_thumbnails', response_model=OkResult)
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


@db_mgmt_router.get('/api/regenerate_thumbnails_status', response_model=dict)
async def api_regenerate_thumbnails_status(request: Request, user: dict = Depends(require_admin)):
    """Progress of the running thumbnail regeneration.

    Was the one endpoint in the whole router without an auth dependency (the
    routes KB flagged it as "the existing unauthenticated leak"). It leaked the
    media_dir-derived total file count to anyone. Now gated like every sibling;
    both callers (``static/vue/src/admin/composables/useRegenThumbnails.ts``
    and ``static/legacy/tagfetch/api.js``) already ride the admin session.
    """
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


@db_mgmt_router.post('/api/generate_missing_thumbnails', response_model=OkResult)
async def api_generate_missing_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Generate thumbnails for files that don't have one yet (async)."""
    log_info('generate_missing_thumbnails')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})
    _state.spawn_task('regen-missing', _regen_missing_thumbnails())
    from ..services import metrics
    metrics.thumb_regens_total.labels(kind='missing').inc()
    return {'ok': True}


@db_mgmt_router.post('/api/backfill_video_dimensions', response_model=OkResult)
async def api_backfill_video_dimensions(request: Request, user: dict = Depends(require_admin)):
    """Probe every video row whose dimensions are unknown (async).

    `get_image_dimensions` used to be PIL-only, so all 85 video rows carry
    `0/0` and the gallery packs each of them into a square box. The scans now
    persist real dimensions, but that only helps rows written AFTER the fix; this
    repairs the ones already indexed. Returns immediately — the work is a
    background task, exactly like its sibling `generate_missing_thumbnails`.
    """
    log_info('backfill_video_dimensions')
    _state.spawn_task('backfill-video-dims', _backfill_video_dimensions())
    return {'ok': True}


# Commit granularity for the backfill: a batch, not the whole corpus, so a
# cancelled or crashed run keeps what it already measured.
_VIDEO_DIM_BATCH = 50


async def _backfill_video_dimensions() -> None:
    """Fill `files.width`/`height` for video rows that still read 0/0.

    The WHERE is the whole point: `type='video' AND (width=0 OR height=0)`.
    A row that already carries dimensions is left alone — that ratio is the
    indexed truth, not something a re-probe gets to overwrite.
    """
    s = _load_settings()
    async with get_async_session() as session:
        rows = (
            await session.execute(text("SELECT path FROM files WHERE type = 'video' AND (width = 0 OR height = 0)"))
        ).fetchall()
    total = len(rows)
    log_info('backfill_video_dimensions: %d video rows with unknown dimensions', total)

    updated = skipped = 0
    batch: list[dict] = []

    async def _flush() -> None:
        if not batch:
            return
        async with get_async_session() as session:
            for row in batch:
                await session.execute(
                    text('UPDATE files SET width = :w, height = :h WHERE path = :path'),
                    {'w': row['w'], 'h': row['h'], 'path': row['path']},
                )
            await session.commit()
        batch.clear()

    for row in rows:
        rel = row[0]
        # media_dir is a Cryptomator mount: while locked, _safe_media_path
        # resolves nothing. That is a SKIP to be counted, not an error to raise —
        # the vault may simply not be mounted right now.
        safe = _safe_media_path(rel, s)
        if not safe:
            skipped += 1
            continue
        w, h = await asyncio.to_thread(_get_image_dimensions, safe)
        if w and h:
            batch.append({'path': rel, 'w': w, 'h': h})
            updated += 1
        else:
            skipped += 1
        if len(batch) >= _VIDEO_DIM_BATCH:
            await _flush()
    await _flush()

    log_info(
        'backfill_video_dimensions: %d updated, %d skipped / %d total', updated, skipped, total
    )


# ── POST-start + GET-observe split for the thumbnail-regeneration SSE ──────
#
# The stream used to be a bare GET that regenerated every thumbnail (and
# ``DELETE FROM thumbnail_cache``). A GET that writes is reachable by a
# cross-site top-level navigation — the session cookie rides it — and
# ``EventSource`` cannot POST, so the write moved behind a POST that hands out a
# one-time token the stream must present. TTL is 60 s: the client opens the
# EventSource in the same tick as the POST resolves, so the token only has to
# survive one round trip; keeping it far below a page lifetime means a URL that
# escapes into history/logs is dead before anyone can replay it. It is single
# use regardless of the clock — consumed on the first connect.
REGEN_STREAM_TOKEN_TTL = 60
_regen_stream_tokens: dict[str, tuple[float, int | None]] = {}


def _mint_regen_stream_token(owner: int | None) -> str:
    now = time.time()
    for stale in [t for t, (expires, _) in _regen_stream_tokens.items() if expires <= now]:
        _regen_stream_tokens.pop(stale, None)
    token = secrets.token_urlsafe(32)
    _regen_stream_tokens[token] = (now + REGEN_STREAM_TOKEN_TTL, owner)
    return token


def _consume_regen_stream_token(token: str, owner: int | None) -> bool:
    entry = _regen_stream_tokens.get(token) if token else None
    if entry is None:
        return False
    expires, minted_for = entry
    if expires <= time.time():
        _regen_stream_tokens.pop(token, None)
        return False
    if minted_for != owner:
        return False
    _regen_stream_tokens.pop(token, None)
    return True


@db_mgmt_router.post('/api/regenerate_thumbnails/start', response_model=dict)
async def api_regenerate_thumbnails_start(request: Request, user: dict = Depends(require_admin)):
    """Clear the thumbnail cache and prepare a regeneration; returns the token.

    The destructive part lives HERE, not in the stream, so the only request that
    can wipe ``thumbnail_cache`` is one the admin actually POSTed. The heavy
    lifting still happens in the stream, which the caller opens immediately.
    """
    log_info('regenerate_thumbnails/start')
    if _state.thumb_regen_progress['running']:
        started_at = _state.thumb_regen_progress.get('_started_at')
        if started_at is not None and (time.time() - started_at) > 1800:
            log_info('regenerate_thumbnails/start: stale lock auto-cleared (running for %.0fs)', time.time() - started_at)
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_progress['_started_at'] = None
        else:
            return JSONResponse(status_code=409, content={'error': 'already running'})
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM thumbnail_cache'))
        await session.commit()
    token = _mint_regen_stream_token(request.session.get('user_id'))
    return {'ok': True, 'token': token, 'expires_in': REGEN_STREAM_TOKEN_TTL}


@db_mgmt_router.get('/api/regenerate_thumbnails/stream')
async def api_regen_thumbnails_stream(
    request: Request,
    token: str = '',
    user: dict = Depends(require_admin),
):
    """SSE observer of a thumbnail regeneration started by ``.../start``.

    This endpoint WRITES (it regenerates every thumbnail), so it may not be
    reachable by a bare cross-site GET: the session cookie rides top-level
    navigations and ``<img>``/``<a>`` alike. ``EventSource`` cannot POST, hence
    the split — ``POST /api/regenerate_thumbnails/start`` deletes the cache and
    mints a one-time token, and this stream refuses to run without it. The SSE
    payloads are byte-for-byte what they were before the split.
    """
    if not _consume_regen_stream_token(token, request.session.get('user_id')):
        return JSONResponse(status_code=403, content={'error': 'invalid_token'})
    log_info('regenerate_thumbnails/stream')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})

    async def generate():
        try:
            s = _load_settings()
            media_dir = s.get('media_dir', '')
            async with get_async_session() as session:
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
        except asyncio.CancelledError:
            raise
        except GeneratorExit:
            pass
        except Exception as e:
            log_error('regen_thumbnails/stream error: %s', e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_cancel = False

    return StreamingResponse(generate(), media_type='text/event-stream')


@db_mgmt_router.post('/api/cancel_regen', response_model=OkResult)
async def api_cancel_regen(request: Request, user: dict = Depends(require_admin)):
    """Cancel ongoing thumbnail regeneration."""
    if not _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=400, content={'error': 'not running'})
    _state.thumb_regen_cancel = True
    log_info('cancel_regen: cancellation requested')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_browser_cache', response_model=CacheBusterResult)
async def api_clear_browser_cache(request: Request, user: dict = Depends(require_admin)):
    s = _load_settings()
    s['cache_buster'] = s.get('cache_buster', 0) + 1
    _save_settings(s)
    log_info('clear_browser_cache: busted to %d', s['cache_buster'])
    return {'ok': True, 'cache_buster': s['cache_buster']}


@db_mgmt_router.post('/api/clear_tag_cache', response_model=OkResult)
async def api_clear_tag_cache(request: Request, user: dict = Depends(require_admin)):
    """Clear API cache, MD5 cache, tag read caches, and scan_results table."""
    log_info('clear_tag_cache')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    invalidate_tag_read_caches(reason='clear_tag_cache')
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM scan_results'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log_info('clear_tag_cache: cleared api/md5/tag_read caches, scan_results + checkpoint')
    return {'ok': True}


@db_mgmt_router.post('/api/reset_negative_verdicts', response_model=dict)
async def api_reset_negative_verdicts(request: Request, user: dict = Depends(require_admin)):
    """Drop ONLY the poisoned ``tags_found = 0`` verdicts and their retry latches.

    The scoped sibling of :func:`api_clear_tag_cache`. That handler is unusable
    for remediation: its ``DELETE FROM scan_results`` is UNSCOPED, so it destroys
    the positive verdicts (the fetched progress that must survive) AND it never
    touches ``auto_scan``, so it does not actually unblock the retry latch it was
    pressed for. :func:`api_clear_tags` is worse for this purpose: it rewrites
    ``files.tags`` and empties ``file_tags`` + ``tag_category_members``, i.e. the
    exact data that has to stay.

    ORDER IS THE CONTRACT. ``auto_scan`` is pruned FIRST because its sub-select
    reads the paths that the second DELETE is about to remove; the other order
    matches zero rows, leaves the latch engaged and reports a confident
    ``cleared_auto: 0``. ``files``, ``file_tags``, ``tag_category_members``,
    ``tag_categories``, ``thumbnail_cache`` and every ``tags_found = 1`` row are
    never referenced by either statement.

    Deliberately NOT an Alembic revision: a revision owns SCHEMA, while these
    rows are per-vault DATA whose poisonedness is a property of network history
    at a moment in time. A migration would fire on every future clone at upgrade
    time with no way to know which verdicts were poisoned.

    Returns counts rather than a bare ``{'ok': True}``: a destructive action that
    reports how much it removed and how much it kept is auditable, and one that
    only says OK is how the unscoped clears became mysteries.
    """
    log_info('reset_negative_verdicts')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    cleared_auto = cleared_negative = preserved_positive = 0
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            cleared_auto = cast(
                CursorResult,
                await session.execute(
                    text('DELETE FROM auto_scan WHERE path IN (SELECT path FROM scan_results WHERE tags_found = 0)')
                ),
            ).rowcount
            cleared_negative = cast(
                CursorResult, await session.execute(text('DELETE FROM scan_results WHERE tags_found = 0'))
            ).rowcount
            preserved_positive = (
                await session.execute(text('SELECT COUNT(*) FROM scan_results WHERE tags_found = 1'))
            ).scalar_one()
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log_info(
            'reset_negative_verdicts: dropped %d negative verdicts + %d auto_scan latches, '
            'preserved %d positive + checkpoint',
            cleared_negative,
            cleared_auto,
            preserved_positive,
        )
    invalidate_tag_read_caches(reason='reset_negative_verdicts')
    return {
        'ok': True,
        'cleared_auto': cleared_auto,
        'cleared_negative': cleared_negative,
        'preserved_positive': preserved_positive,
    }


@db_mgmt_router.post('/api/clear_database', response_model=OkResult)
async def api_clear_database(request: Request, user: dict = Depends(require_admin)):
    """Clear files, file_tags, thumb_cache, scan_results, auto_scan. Start fresh scan.

    ``file_tags`` is deleted explicitly, before ``files``: its
    ``ON DELETE CASCADE`` (baseline migration) never fires because
    ``database._set_sqlite_pragma`` does not set ``PRAGMA foreign_keys = ON``
    and SQLite defaults it OFF per connection (measured: ``PRAGMA
    foreign_keys`` = 0 on the live DB). Deleting ``files`` alone orphans every
    ``file_tags`` row. This mirrors the 5 existing delete sites, which all do
    the same pair: dedup.py:77-78 / :239-240, media_helpers.py:99,
    database.py:435 and :484, scan_markers.py:149.
    """
    log_info('clear_database')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if not os.path.exists(_DB_PATH):
        return {'ok': True}
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM file_tags'))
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
    log_info('clear_database: cleared files, file_tags, thumb_cache, scan_results, auto_scan + checkpoint')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_all', response_model=OkResult)
async def api_clear_all(request: Request, user: dict = Depends(require_admin)):
    """Clear everything: tag cache, thumb cache, database — then rescan in background.

    Delegates to the three clear_* handlers instead of re-implementing their SQL.
    The previous inline copies had drifted (they never deleted ``file_tags``)
    and each swallowed its exception into a green 200 — the exact "button said
    OK and nothing was cleared" failure. A DB error now propagates.
    """
    log_info('clear_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    await api_clear_tag_cache(request=request, user=user)
    await api_clear_thumb_cache(request=request, user=user)
    await api_clear_database(request=request, user=user)
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log_info('clear_all: done, background scan started')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_tags', response_model=OkResult)
async def api_clear_tags(request: Request, user: dict = Depends(require_admin)):
    """Clear every stored tag. Keep the tag_categories palette.

    Tags live in THREE places and all three are cleared here:
      1. ``files.tags``     — the CSV every gallery card and search reads.
      2. ``file_tags``      — the normalised N:N rows db_index writes.
      3. ``tag_category_members`` — the tag→category assignment.
    Plus scan_results/auto_scan, and the tag read caches.

    What survives on purpose: ``files.tags`` keeps its META tokens (``photo``,
    ``video,animated``, the ``16:9`` aspect auto-tag) — see
    ``db_index.meta_only_tags`` for why '' is the wrong reset value — and
    ``tag_categories`` keeps the name→colour palette, so the Categories page
    renders identically after a reset. tag_category_members IS deleted: the
    palette is the categories, not the assignments, which are the tags.
    """
    log_info('clear_tags: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            rows = (await session.execute(text('SELECT path, tags FROM files'))).fetchall()
            updates = [
                {'path': path, 'tags': meta} for path, tags in rows if (meta := meta_only_tags(tags)) != (tags or '')
            ]
            if updates:
                await session.execute(
                    text('UPDATE files SET tags = :tags WHERE path = :path'), updates
                )
            await session.execute(text('DELETE FROM file_tags'))
            await session.execute(text('DELETE FROM tag_category_members'))
            await session.execute(text('DELETE FROM scan_results'))
            await session.execute(text('DELETE FROM auto_scan'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log_info(
            'clear_tags: reset files.tags on %d/%d rows, cleared file_tags, '
            'tag_category_members, scan_results, auto_scan + checkpoint',
            len(updates),
            len(rows),
        )
    invalidate_tag_read_caches(reason='clear_tags')
    return {'ok': True}


@db_mgmt_router.post('/api/delete_all', response_model=OkResult)
async def api_delete_all(request: Request, user: dict = Depends(require_admin)):
    """Delete everything except users, comics, comic_pages, tag_aliases. Rescan in background.

    ``tag_aliases`` is a legacy table with no writer and no reader since the
    alias feature was removed; it is still deliberately retained here because
    the schema rule is never to drop tables, and the SQL below only ever
    deletes media/tag-index data.

    ``file_tags`` is deleted explicitly before ``files`` because its
    ``ON DELETE CASCADE`` never fires — ``PRAGMA foreign_keys`` is OFF. See
    ``api_clear_database``.
    """
    log_info('delete_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            await session.execute(text('PRAGMA busy_timeout=15000'))
            await session.execute(text('DELETE FROM file_tags'))
            await session.execute(text('DELETE FROM files'))
            await session.execute(text('DELETE FROM tag_categories'))
            await session.execute(text('DELETE FROM tag_category_members'))
            await session.execute(text('DELETE FROM scan_results'))
            await session.execute(text('DELETE FROM auto_scan'))
            await session.execute(text('DELETE FROM thumbnail_cache'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log_info('delete_all: cleared files, file_tags, categories, scan data, thumbs + checkpoint')
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    invalidate_tag_read_caches(reason='delete_all')
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log_info('delete_all: done, background scan started')
    return {'ok': True}
