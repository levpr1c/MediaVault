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

from ..config import (
    _DB_PATH,
    _THUMB_LARGE,
    _THUMB_XL,
    _THUMB_RATIO_LIMIT,
    _VIDEO_EXTS,
)
from ..database import get_db, _ensure_db_schema
from ..helpers import log_debug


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
            r = subprocess.run(
                ['ffmpeg', '-y', '-i', filepath, '-vframes', '1', '-vf',
                 'scale=%d:-1' % _THUMB_LARGE, '-c:v', 'libsvtav1',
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
        orig_res = '%dx%d' % (w, h)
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
        img.thumbnail((max_size, max_size), Image.LANCZOS)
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


def get_thumbnail(filepath: str) -> bytes | None:
    """Get thumbnail bytes for a file — from DB cache or freshly generated."""
    if not filepath or not os.path.exists(filepath):
        log_debug('_get_thumbnail: path missing or not exists: %s', filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8')).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)
    if os.path.exists(_DB_PATH):
        try:
            db = get_db()
            row = db.execute(
                'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
                [h]
            ).fetchone()
            if row and row[1] == file_mtime:
                db.close()
                log_debug('_get_thumbnail CACHE HIT  path=%s size=%d thumb_bytes=%d', filepath, fsize, len(row[0]))
                return row[0]
            db.close()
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
            db = get_db()
            _ensure_db_schema()
            db.execute(
                'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
                [h, sqlite3.Binary(data), file_mtime]
            )
            db.commit()
            db.close()
            log_debug('_get_thumbnail SAVED TO DB  path=%s thumb_bytes=%d', filepath, len(data))
        except Exception as e:
            log_debug('_get_thumbnail db write error path=%s: %s', filepath, e)
    else:
        log_debug('_get_thumbnail FAILED  path=%s size=%d', filepath, fsize)
    return data


# ── Async API (ProcessPoolExecutor через workers) ──


async def get_thumbnail_async(filepath: str) -> bytes | None:
    """Async-версия get_thumbnail: CPU-bound генерация в ProcessPoolExecutor.

    Кэш БД — синхронный (быстрый), генерация thumbnail — в пуле процессов.
    """
    import asyncio

    from .workers import generate_thumbnail_async

    if not filepath or not os.path.exists(filepath):
        log_debug('_get_thumbnail_async: path missing or not exists: %s', filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8')).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)

    # Кэш-чтение — синхронное (SQLite WAL, быстрое)
    if os.path.exists(_DB_PATH):
        try:
            db = get_db()
            row = db.execute(
                'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
                [h]
            ).fetchone()
            if row and row[1] == file_mtime:
                db.close()
                log_debug('_get_thumbnail_async CACHE HIT  path=%s size=%d thumb_bytes=%d', filepath, fsize, len(row[0]))
                return row[0]
            db.close()
        except Exception as e:
            log_debug('_get_thumbnail_async cache read error path=%s: %s', filepath, e)

    # CPU-bound генерация в ProcessPoolExecutor
    t0 = time.time()
    data = await generate_thumbnail_async(filepath)
    elapsed = time.time() - t0
    if data:
        log_debug('_get_thumbnail_async GENERATED  path=%s size=%d thumb_bytes=%d time=%.2fs', filepath, fsize, len(data), elapsed)
        # Кэш-запись — синхронная
        try:
            db = get_db()
            _ensure_db_schema()
            db.execute(
                'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
                [h, sqlite3.Binary(data), file_mtime]
            )
            db.commit()
            db.close()
        except Exception as e:
            log_debug('_get_thumbnail_async db write error path=%s: %s', filepath, e)
    else:
        log_debug('_get_thumbnail_async FAILED  path=%s size=%d', filepath, fsize)
    return data
