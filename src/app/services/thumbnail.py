"""Генерация и кэширование превью изображений и видео.

Экспорт: get_thumbnail, get_thumbnail_async
"""

import hashlib
import io
import os
import re
import sqlite3
import subprocess
import time

from PIL import Image
from sqlalchemy import text

import app.state

from ..config import (
    _DB_PATH,
    _THUMB_LARGE,
    _THUMB_LONG,
    _THUMB_Q_CROPPED,
    _THUMB_Q_NORMAL,
    _THUMB_RATIO_LIMIT,
    _VIDEO_EXTS,
    load_settings,
)
from ..database import get_async_session
from ..logging_setup import get_logger
from .media_helpers import compute_dhash as _compute_dhash

log = get_logger(__name__)


def _prepare_image_thumb(img: Image.Image) -> tuple[Image.Image, bool]:
    """Centre-crop to 21/9 past the bound, then fit the preview box.

    Единственная реализация: `workers._generate_thumbnail_sync` вызывает её же.
    Обе точки писали в ОДИН кэш `thumbnail_cache` по path+mtime, так что при
    расхождении зритель получал бы байты того маршрута, который отдал их первым.

    Обоснование бокса и требуемых 700px — в `config.py` над константами.
    Возвращает признак сработавшего кропа: по нему выбирается качество AVIF.
    """
    w, h = img.size
    cropped = False
    if w > 0 and h > 0:
        if h / w > _THUMB_RATIO_LIMIT:
            new_h = int(w * _THUMB_RATIO_LIMIT)
            img = img.crop((0, (h - new_h) // 2, w, (h - new_h) // 2 + new_h))
            cropped = True
        elif w / h > _THUMB_RATIO_LIMIT:
            new_w = int(h * _THUMB_RATIO_LIMIT)
            img = img.crop(((w - new_w) // 2, 0, (w - new_w) // 2 + new_w, h))
            cropped = True
    img.thumbnail((_THUMB_LARGE, _THUMB_LONG), Image.Resampling.LANCZOS)
    if img.mode in ('RGBA', 'P'):
        img = img.convert('RGB')
    return img, cropped


def _make_thumbnail_bytes(filepath: str) -> bytes | None:
    """Generate AVIF thumbnail bytes for an image or video file."""
    ext = os.path.splitext(filepath)[1].lower()
    if ext in _VIDEO_EXTS:
        try:
            import tempfile

            t0 = time.time()
            fd, tmp = tempfile.mkstemp(suffix='.avif')
            os.close(fd)
            env = {**os.environ, 'FONTCONFIG_PATH': '/etc/fonts'}
            # ffmpeg has no `--` option terminator: `-i` consumes the next token
            # as its value, so a dash-prefixed filename must be made non-option
            # via a `./` prefix (absolute paths already start with `/`).
            input_arg = filepath if not filepath.startswith('-') else './' + filepath
            r = subprocess.run(
                ['ffmpeg', '-y', '-i', input_arg, '-vframes', '1', '-vf',
                 f'scale={_THUMB_LARGE}:-1', '-c:v', 'libsvtav1',
                 '-preset', '10', '-crf', '30', tmp],
                capture_output=True, timeout=30, env=env)
            elapsed = time.time() - t0
            stderr = r.stderr.decode('utf-8', errors='replace') if r.stderr else ''
            # Extract resolution from ffmpeg output
            res_match = re.search(r'Stream.*Video.* (\d+)x(\d+)', stderr)
            vid_res = 'x'.join(res_match.groups()) if res_match else '?'
            with open(tmp, 'rb') as f:
                data = f.read()
            os.unlink(tmp)
            if data:
                log.debug(
                    '_make_thumbnail VIDEO',
                    path=filepath,
                    res=vid_res,
                    thumb=len(data),
                    time=elapsed,
                )
                return data
            log.debug('_make_thumbnail VIDEO EMPTY', path=filepath, res=vid_res, time=elapsed)
        except subprocess.TimeoutExpired:
            log.debug('_make_thumbnail VIDEO TIMEOUT', path=filepath)
        except Exception as e:
            log.debug('_make_thumbnail VIDEO ERROR', path=filepath, error=e)
        return None
    try:
        t0 = time.time()
        img = Image.open(filepath)
        orig_res = f'{img.size[0]}x{img.size[1]}'
        img, cropped = _prepare_image_thumb(img)
        quality = _THUMB_Q_CROPPED if cropped else _THUMB_Q_NORMAL
        buf = io.BytesIO()
        img.save(buf, 'AVIF', quality=quality)
        data = buf.getvalue()
        elapsed = time.time() - t0
        log.debug(
            '_make_thumbnail IMAGE',
            path=filepath,
            orig=orig_res,
            width=img.size[0],
            height=img.size[1],
            q=quality,
            bytes=len(data),
            time=elapsed,
        )
        return data
    except Exception as e:
        log.debug('_make_thumbnail IMAGE ERROR', path=filepath, error=e)
        return None


def get_thumbnail(filepath: str) -> bytes | None:
    """Get thumbnail bytes for a file — from DB cache or freshly generated.

    Sync-функция: вызывается из воркер-потоков (asyncio.to_thread в media.py
    api_thumbnail и db_mgmt regen). БД — напрямую через sqlite3.connect(_DB_PATH)
    (паттерн db_mgmt.py), т.к. sync-путь get_db упразднён в B7.
    """
    if not filepath or not os.path.exists(filepath):
        log.debug('_get_thumbnail: path missing or not exists', filepath=filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8')).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)
    if os.path.exists(_DB_PATH):
        try:
            conn = sqlite3.connect(_DB_PATH, timeout=30)
            row = conn.execute(
                'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
                [h]
            ).fetchone()
            if row and row[1] == file_mtime:
                conn.close()
                log.debug(
                    '_get_thumbnail CACHE HIT',
                    path=filepath,
                    size=fsize,
                    thumb_bytes=len(row[0]),
                )
                return row[0]
            conn.close()
            if row:
                log.debug(
                    '_get_thumbnail CACHE STALE',
                    path=filepath,
                    row=row[1],
                    file_mtime=file_mtime,
                )
            else:
                log.debug('_get_thumbnail CACHE MISS', path=filepath, size=fsize)
        except Exception as e:
            log.debug('_get_thumbnail cache read error', path=filepath, error=e)
    t0 = time.time()
    data = _make_thumbnail_bytes(filepath)
    elapsed = time.time() - t0
    if data:
        log.debug(
            '_get_thumbnail GENERATED',
            path=filepath,
            size=fsize,
            thumb_bytes=len(data),
            time=elapsed,
        )
        try:
            conn = sqlite3.connect(_DB_PATH, timeout=30)
            conn.execute(
                'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
                [h, sqlite3.Binary(data), file_mtime]
            )
            conn.commit()
            conn.close()
            log.debug('_get_thumbnail SAVED TO DB', path=filepath, thumb_bytes=len(data))
        except Exception as e:
            log.debug('_get_thumbnail db write error', path=filepath, error=e)
    else:
        log.debug('_get_thumbnail FAILED', path=filepath, size=fsize)
    return data


# ── Async API (ProcessPoolExecutor через workers) ──


async def get_thumbnail_async(filepath: str) -> bytes | None:
    """Async-версия get_thumbnail: CPU-bound генерация в ProcessPoolExecutor.

    Кэш БД — через async сессию, генерация thumbnail — в пуле процессов.
    """

    from .workers import generate_thumbnail_async

    if not filepath or not os.path.exists(filepath):
        log.debug('_get_thumbnail_async: path missing or not exists', filepath=filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8')).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)

    # Кэш-чтение — async сессия
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                row = (
                    await session.execute(
                        text('SELECT data, mtime FROM thumbnail_cache WHERE path = :path'),
                        {'path': h},
                    )
                ).fetchone()
                if row and row[1] == file_mtime:
                    log.debug(
                        '_get_thumbnail_async CACHE HIT',
                        path=filepath,
                        size=fsize,
                        thumb_bytes=len(row[0]),
                    )
                    return row[0]
        except Exception as e:
            log.debug('_get_thumbnail_async cache read error', path=filepath, error=e)

    # CPU-bound генерация в ProcessPoolExecutor
    t0 = time.time()
    data = await generate_thumbnail_async(filepath)
    elapsed = time.time() - t0
    if data:
        log.debug(
            '_get_thumbnail_async GENERATED',
            path=filepath,
            size=fsize,
            thumb_bytes=len(data),
            time=elapsed,
        )
        # Кэш-запись — async сессия
        try:
            async with get_async_session() as session:
                await session.execute(
                    text(
                        'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) '
                        'VALUES (:path, :data, :mtime)'
                    ),
                    {'path': h, 'data': data, 'mtime': file_mtime},
                )
                await session.commit()
        except Exception as e:
            log.debug('_get_thumbnail_async db write error', path=filepath, error=e)
    else:
        log.debug('_get_thumbnail_async FAILED', path=filepath, size=fsize)
    return data


# ── Регенерация всех миниатюр ──


def _regen_all_thumbnails() -> None:
    """Regenerate all thumbnails for all image/video files in the DB.

    Sync-функция (выполняется в воркер-потоке через asyncio.to_thread из
    db_mgmt.py) — БД через raw sqlite3.connect (get_db упразднён в B7).
    """
    try:
        s = load_settings()
        media_dir = s.get('media_dir', '')
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        conn.execute('DELETE FROM thumbnail_cache')
        conn.commit()
        files = conn.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        conn.close()
        total = len(files)
        generated = 0
        skipped = 0
        failed = 0
        app.state.thumb_regen_progress = {
            'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all',
            '_started_at': time.time(),
        }
        app.state.thumb_regen_cancel = False
        log.debug('_regen_all_thumbnails: regenerating thumbnails', total=total)
        for i, row in enumerate(files):
            if app.state.thumb_regen_cancel:
                log.debug('_regen_all_thumbnails: cancelled at', index=i, total=total)
                break
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            t0 = time.time()
            if os.path.exists(full):
                try:
                    data = get_thumbnail(full)
                    elapsed = time.time() - t0
                    if data:
                        generated += 1
                        log.debug(
                            '_regen_all_thumbnails GENERATED',
                            index=i + 1,
                            total=total,
                            elapsed=elapsed,
                            row=row[0],
                        )
                    else:
                        failed += 1
                        log.debug(
                            '_regen_all_thumbnails FAILED',
                            index=i + 1,
                            total=total,
                            elapsed=elapsed,
                            row=row[0],
                        )
                except Exception as e:
                    elapsed = time.time() - t0
                    failed += 1
                    log.debug(
                        '_regen_all_thumbnails ERROR',
                        index=i + 1,
                        total=total,
                        elapsed=elapsed,
                        row=row[0],
                        error=e,
                    )
            else:
                elapsed = time.time() - t0
                skipped += 1
                log.debug(
                    '_regen_all_thumbnails SKIP (not found)',
                    index=i + 1,
                    total=total,
                    elapsed=elapsed,
                    row=row[0],
                )
            app.state.thumb_regen_progress['current'] = i + 1
            app.state.thumb_regen_progress['skipped'] = skipped
        log.debug(
            '_regen_all_thumbnails: generated, skipped, failed total',
            generated=generated,
            skipped=skipped,
            failed=failed,
            total=total,
        )
    except Exception as e:
        log.error('_regen_all_thumbnails error', error=e)
    finally:
        app.state.thumb_regen_progress['running'] = False
        app.state.thumb_regen_progress['_started_at'] = None
        app.state.thumb_regen_cancel = False


# Legacy aliases (underscore-prefixed, for routes transitioning from web_app)
_get_thumbnail = get_thumbnail
_get_thumbnail_async = get_thumbnail_async
