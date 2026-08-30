"""Мультипоточные воркеры: ProcessPoolExecutor для CPU-bound, asyncio.to_thread для I/O-bound.

Экспорт: get_pool, shutdown_pool,
         generate_thumbnail_async, compute_phash_async,
         scan_directory_async, rehash_file_async
"""

import asyncio
import os
from concurrent.futures import ProcessPoolExecutor

from ..helpers import log_debug

# ── Глобальный пул процессов ──

_pool: ProcessPoolExecutor | None = None


def get_pool() -> ProcessPoolExecutor:
    """Ленивая инициализация ProcessPoolExecutor (max_workers=os.cpu_count())."""
    global _pool
    if _pool is None:
        _pool = ProcessPoolExecutor(max_workers=os.cpu_count())
        log_debug('workers: ProcessPoolExecutor created (max_workers=%d)', os.cpu_count() or 1)
    return _pool


def shutdown_pool(wait: bool = True) -> None:
    """Graceful shutdown пула процессов."""
    global _pool
    if _pool is not None:
        _pool.shutdown(wait=wait)
        log_debug('workers: ProcessPoolExecutor shutdown (wait=%s)', wait)
        _pool = None


# ── Синхронные функции (исполняются в пуле / потоках) ──


def _generate_thumbnail_sync(filepath: str) -> bytes | None:
    """CPU-bound: генерация AVIF thumbnail через Pillow / FFmpeg.

    Вынесена из thumbnail.py для запуска в ProcessPoolExecutor.
    """
    import io
    import re
    import subprocess
    import tempfile
    import time

    from PIL import Image

    from ..config import _THUMB_LARGE, _THUMB_RATIO_LIMIT, _THUMB_XL, _VIDEO_EXTS

    ext = os.path.splitext(filepath)[1].lower()

    # Видео → FFmpeg
    if ext in _VIDEO_EXTS:
        try:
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
            res_match = re.search(r'Stream.*Video.* (\d+)x(\d+)', stderr)
            vid_res = 'x'.join(res_match.groups()) if res_match else '?'
            with open(tmp, 'rb') as f:
                data = f.read()
            os.unlink(tmp)
            if data:
                log_debug('_gen_thumb VIDEO  path=%s res=%s thumb=%d time=%.2fs', filepath, vid_res, len(data), elapsed)
                return data
            log_debug('_gen_thumb VIDEO EMPTY  path=%s res=%s time=%.2fs', filepath, vid_res, elapsed)
        except subprocess.TimeoutExpired:
            log_debug('_gen_thumb VIDEO TIMEOUT  path=%s', filepath)
        except Exception as e:
            log_debug('_gen_thumb VIDEO ERROR  path=%s: %s', filepath, e)
        return None

    # Изображение → Pillow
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
        log_debug('_gen_thumb IMAGE  path=%s orig=%s thumb=%d max=%d q=%d time=%.2fs', filepath, orig_res, len(data), max_size, quality, elapsed)
        return data
    except Exception as e:
        log_debug('_gen_thumb IMAGE ERROR  path=%s: %s', filepath, e)
        return None


def _compute_phash_sync(filepath: str) -> str:
    """CPU-bound: вычисление dHash через Pillow (16-char hex)."""
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None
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


def _scan_directory_sync(media_dir: str) -> set[str]:
    """I/O-bound: рекурсивный обход директории, возврат относительных путей медиа-файлов."""
    from ..config import _MEDIA_EXTS
    disk_paths: set[str] = set()
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            ext = os.path.splitext(f)[1].lower()
            if ext not in _MEDIA_EXTS:
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, media_dir)
            disk_paths.add(rel)
    return disk_paths


def _rehash_file_sync(filepath: str) -> str:
    """I/O-bound + CPU: вычисление dHash для одного файла (для rehash endpoint)."""
    return _compute_phash_sync(filepath)


# ── Async обёртки ──


async def generate_thumbnail_async(filepath: str) -> bytes | None:
    """CPU-bound (ProcessPoolExecutor): генерация AVIF thumbnail."""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(get_pool(), _generate_thumbnail_sync, filepath)


async def compute_phash_async(filepath: str) -> str:
    """CPU-bound (ProcessPoolExecutor): вычисление dHash."""
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(get_pool(), _compute_phash_sync, filepath)


async def scan_directory_async(media_dir: str) -> set[str]:
    """I/O-bound (asyncio.to_thread): обход директории."""
    return await asyncio.to_thread(_scan_directory_sync, media_dir)


async def rehash_file_async(filepath: str) -> str:
    """I/O-bound (asyncio.to_thread): dHash для одного файла."""
    return await asyncio.to_thread(_rehash_file_sync, filepath)
