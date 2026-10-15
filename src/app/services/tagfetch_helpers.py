"""Tagfetch helpers — pure utility functions extracted from routes/tagfetch.py.

Business logic shared by the tagfetch router and its background tasks.
No route handlers, no background coroutines — only reusable helpers.
"""

import hashlib
import os
import re

import httpx

from ..config import HTTP_TIMEOUT_SHORT, proxy_client_kwargs


def _natural_sort_key(s: str) -> list:
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r'(\d+)', s)]


async def _check_internet():
    """Quick internet connectivity check against the real API hosts."""
    for url in ('https://api.rule34.xxx/', 'https://danbooru.donmai.us/posts.json?limit=1'):
        try:
            async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_SHORT, **proxy_client_kwargs()) as client:
                r = await client.get(url)
            if r.status_code < 500:
                return True
        except Exception:
            continue
    return False


def merge_tags(existing, new):
    """Merge existing comma-separated tags with new tag list, dedup and sort."""
    parts = {t.strip() for t in existing.split(',') if t.strip()}
    for t in new:
        parts.add(t.strip())
    return ','.join(sorted(parts))


def _walk_tree(media_dir):
    """Собирает (root, dirs, files) из os.walk, отфильтровывая dot-каталоги.

    CPU-bound (os.walk): выполняется в отдельном потоке через asyncio.to_thread.
    """
    result = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        result.append((root, dirs, files))
    return result


def _filter_paths_by_folders(all_files, folders):
    """Include-only фильтр rel-путей по выбранным папкам (task 21).

    Путь остаётся, если он РАВЕН префиксу или лежит внутри него
    (rel == prefix или rel.startswith(prefix + '/')) хотя бы для одного
    префикса. Голой '' в folders означает «выбран весь media_dir» —
    фильтрация отключается. Пустой/отсутствующий список — тоже (legacy
    walk-all). Граница пути строгая: 'gallery' не матчит 'gallery2/x'.
    """
    if not folders:
        return list(all_files)
    prefixes = [f for f in folders if f]
    if len(prefixes) != len(folders):
        return list(all_files)
    matched = []
    for rel in all_files:
        for prefix in prefixes:
            if rel == prefix or rel.startswith(prefix + '/'):
                matched.append(rel)
                break
    return matched


def _content_md5_sync(filepath):
    """Content MD5 (CPU-bound файловое чтение): в отдельном потоке."""
    try:
        h = hashlib.md5()
        with open(filepath, 'rb') as f:
            for chunk in iter(lambda: f.read(8192), b''):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return None
