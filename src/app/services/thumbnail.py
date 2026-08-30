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
    _THUMB_RATIO_LIMIT,
    _THUMB_XL,
    _VIDEO_EXTS,
    load_settings,
)
from ..database import get_async_session
from ..helpers import log_debug, log_debug_green, log_debug_red, log_error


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
                log_debug('_make_thumbnail VIDEO  path=%s res=%s thumb=%d time=%.2fs', filepath, vid_res, len(data), elapsed)
                return data
            log_debug('_make_thumbnail VIDEO EMPTY  path=%s res=%s time=%.2fs', filepath, vid_res, elapsed)
        except subprocess.TimeoutExpired:
            log_debug('_make_thumbnail VIDEO TIMEOUT  path=%s', filepath)
        except Exception as e:
            log_debug('_make_thumbnail VIDEO ERROR  path=%s: %s', filepath, e)
        return None
    try:
        t0 = time.time()
        img = Image.open(filepath)
        w, h = img.size
        orig_res = f'{w}x{h}'
        max_size = _THUMB_LARGE
        if w > 0 and h > 0:
            hw = h / w
            wh = w / h
            if hw > _THUMB_RATIO_LIMIT:
                new_h = int(w * _THUMB_RATIO_LIMIT)
                img = img.crop((0, (h - new_h) // 2, w, (h - new_h) // 2 + new_h))
                h = new_h
                max_size = _THUMB_XL
            elif wh > _THUMB_RATIO_LIMIT:
                new_w = int(h * _THUMB_RATIO_LIMIT)
                img = img.crop(((w - new_w) // 2, 0, (w - new_w) // 2 + new_w, h))
                w = new_w
                max_size = _THUMB_XL
            else:
                max_size = _THUMB_LARGE
        quality = 95 if max_size == _THUMB_XL else 85
        img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)
        if img.mode in ('RGBA', 'P'):
            img = img.convert('RGB')
        buf = io.BytesIO()
        img.save(buf, 'AVIF', quality=quality)
        data = buf.getvalue()
        elapsed = time.time() - t0
        log_debug('_make_thumbnail IMAGE  path=%s orig=%s thumb=%d max=%d q=%d time=%.2fs', filepath, orig_res, len(data), max_size, quality, elapsed)
        return data
    except Exception as e:
        log_debug('_make_thumbnail IMAGE ERROR  path=%s: %s', filepath, e)
        return None


def _compute_dhash(filepath: str) -> str:
    """Compute difference hash (dHash) for an image file. Returns 16-char hex string or empty string on failure."""
    try:
        Image.MAX_IMAGE_PIXELS = None  # disable decompression bomb check
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.Resampling.LANCZOS)
            data = small.tobytes()
            bits = []
            for y in range(8):
                row = y * 9
                for x in range(8):
                    bits.append('1' if data[row + x] > data[row + x + 1] else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''


def get_thumbnail(filepath: str) -> bytes | None:
    """Get thumbnail bytes for a file — from DB cache or freshly generated.

    Sync-функция: вызывается из воркер-потоков (asyncio.to_thread в media.py
    api_thumbnail и db_mgmt regen). БД — напрямую через sqlite3.connect(_DB_PATH)
    (паттерн db_mgmt.py), т.к. sync-путь get_db упразднён в B7.
    """
    if not filepath or not os.path.exists(filepath):
        log_debug('_get_thumbnail: path missing or not exists: %s', filepath)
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
                log_debug('_get_thumbnail CACHE HIT  path=%s size=%d thumb_bytes=%d', filepath, fsize, len(row[0]))
                return row[0]
            conn.close()
            if row:
                log_debug('_get_thumbnail CACHE STALE path=%s (mtime changed: cached=%d current=%d)', filepath, row[1], file_mtime)
            else:
                log_debug('_get_thumbnail CACHE MISS  path=%s size=%d', filepath, fsize)
        except Exception as e:
            log_debug('_get_thumbnail cache read error path=%s: %s', filepath, e)
    t0 = time.time()
    data = _make_thumbnail_bytes(filepath)
    elapsed = time.time() - t0
    if data:
        log_debug('_get_thumbnail GENERATED  path=%s size=%d thumb_bytes=%d time=%.2fs', filepath, fsize, len(data), elapsed)
        try:
            conn = sqlite3.connect(_DB_PATH, timeout=30)
            conn.execute(
                'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
                [h, sqlite3.Binary(data), file_mtime]
            )
            conn.commit()
            conn.close()
            log_debug('_get_thumbnail SAVED TO DB  path=%s thumb_bytes=%d', filepath, len(data))
        except Exception as e:
            log_debug('_get_thumbnail db write error path=%s: %s', filepath, e)
    else:
        log_debug('_get_thumbnail FAILED  path=%s size=%d', filepath, fsize)
    return data


# ── Async API (ProcessPoolExecutor через workers) ──


async def get_thumbnail_async(filepath: str) -> bytes | None:
    """Async-версия get_thumbnail: CPU-bound генерация в ProcessPoolExecutor.

    Кэш БД — через async сессию, генерация thumbnail — в пуле процессов.
    """

    from .workers import generate_thumbnail_async

    if not filepath or not os.path.exists(filepath):
        log_debug('_get_thumbnail_async: path missing or not exists: %s', filepath)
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
                    log_debug('_get_thumbnail_async CACHE HIT  path=%s size=%d thumb_bytes=%d', filepath, fsize, len(row[0]))
                    return row[0]
        except Exception as e:
            log_debug('_get_thumbnail_async cache read error path=%s: %s', filepath, e)

    # CPU-bound генерация в ProcessPoolExecutor
    t0 = time.time()
    data = await generate_thumbnail_async(filepath)
    elapsed = time.time() - t0
    if data:
        log_debug('_get_thumbnail_async GENERATED  path=%s size=%d thumb_bytes=%d time=%.2fs', filepath, fsize, len(data), elapsed)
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
            log_debug('_get_thumbnail_async db write error path=%s: %s', filepath, e)
    else:
        log_debug('_get_thumbnail_async FAILED  path=%s size=%d', filepath, fsize)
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
        log_debug('_regen_all_thumbnails: regenerating %d thumbnails', total)
        for i, row in enumerate(files):
            if app.state.thumb_regen_cancel:
                log_debug('_regen_all_thumbnails: cancelled at %d/%d', i, total)
                break
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            t0 = time.time()
            if os.path.exists(full):
                try:
                    data = get_thumbnail(full)
                    elapsed = time.time() - t0
                    if data:
                        generated += 1
                        log_debug_green('_regen_all_thumbnails [%d/%d] GENERATED (%.2fs) %s', i + 1, total, elapsed, row[0])
                    else:
                        failed += 1
                        log_debug_red('_regen_all_thumbnails [%d/%d] FAILED (%.2fs) %s', i + 1, total, elapsed, row[0])
                except Exception as e:
                    elapsed = time.time() - t0
                    failed += 1
                    log_debug_red('_regen_all_thumbnails [%d/%d] ERROR (%.2fs) %s: %s', i + 1, total, elapsed, row[0], e)
            else:
                elapsed = time.time() - t0
                skipped += 1
                log_debug('_regen_all_thumbnails [%d/%d] SKIP (not found) (%.2fs) %s', i + 1, total, elapsed, row[0])
            app.state.thumb_regen_progress['current'] = i + 1
            app.state.thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_all_thumbnails: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
    except Exception as e:
        log_error('_regen_all_thumbnails error: %s', e)
    finally:
        app.state.thumb_regen_progress['running'] = False
        app.state.thumb_regen_progress['_started_at'] = None
        app.state.thumb_regen_cancel = False


# Legacy aliases (underscore-prefixed, for routes transitioning from web_app)
_get_thumbnail = get_thumbnail
_get_thumbnail_async = get_thumbnail_async
