"""Мультипоточные воркеры: ProcessPoolExecutor для CPU-bound, asyncio.to_thread для I/O-bound.

Экспорт: get_pool, shutdown_pool,
         generate_thumbnail_async, compute_phash_async,
         scan_directory_async, rehash_file_async
"""

import asyncio
import os
from concurrent.futures import ProcessPoolExecutor

from ..logging_setup import get_logger
from .media_helpers import compute_dhash as _compute_phash_sync

log = get_logger(__name__)

# ── Глобальный пул процессов ──

_pool: ProcessPoolExecutor | None = None


def get_pool() -> ProcessPoolExecutor:
    """Ленивая инициализация ProcessPoolExecutor (max_workers=os.cpu_count())."""
    global _pool
    if _pool is None:
        _pool = ProcessPoolExecutor(max_workers=os.cpu_count())
        log.debug('workers: ProcessPoolExecutor created', workers=os.cpu_count() or 1)
    return _pool


def shutdown_pool(wait: bool = True) -> None:
    """Graceful shutdown пула процессов."""
    global _pool
    if _pool is not None:
        _pool.shutdown(wait=wait)
        log.debug('workers: ProcessPoolExecutor shutdown', wait=wait)
        _pool = None


# ── Синхронные функции (исполняются в пуле / потоках) ──


def _generate_thumbnail_sync(filepath: str) -> bytes | None:
    """CPU-bound: генерация AVIF thumbnail через Pillow / FFmpeg.

    Вынесена из thumbnail.py для запуска в ProcessPoolExecutor: функция должна
    быть на уровне модуля, чтобы её можно было пиклить. Сама генерация — одна
    реализация в `thumbnail._make_thumbnail_bytes`; здесь раньше лежала её
    побайтовая копия вместе с кропом 21/9 и качеством AVIF.

    Импорт внутри функции: `thumbnail` импортирует `workers` лениво из
    `get_thumbnail_async`, и на уровне модуля это стало бы циклом.
    """
    from .thumbnail import _make_thumbnail_bytes

    return _make_thumbnail_bytes(filepath)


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
