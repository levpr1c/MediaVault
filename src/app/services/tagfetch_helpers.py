"""Tagfetch helpers — pure utility functions extracted from routes/tagfetch.py.

Business logic shared by the tagfetch router and its background tasks.
No route handlers, no background coroutines — only reusable helpers.
"""

import hashlib
import os
import re

import httpx

from ..config import HTTP_TIMEOUT_SHORT, proxy_client_kwargs


# ── «Без тегов»: the TWO states of a file that carries no real tag ──────────
#
# An untagged file can be untagged for two different reasons, and the answer is
# already on disk: `scan_results` records whether anybody ever ASKED.
#
#   · no row at all      → `never_fetched` — the lookup never ran. Nothing is
#                          known about this file yet.
#   · tags_found = 0     → `no_match` — both sources answered (mark_tags_not_found
#                          is only written when the sources were reachable) and
#                          neither had the MD5.
#
# The distinction is NOT derivable from `files`: `tags` alone cannot tell "the
# sites had nothing" from "nobody asked". It is also not a `tags = 'photo'`
# string compare — 67 live rows carry only `animated`/`video`/`gif` instead of
# `photo` and are just as untagged; the tag predicate stays `_has_non_meta_tags`.
UNTAGGED_NEVER_FETCHED = 'never_fetched'
UNTAGGED_NO_MATCH = 'no_match'
UNTAGGED_STATES = (UNTAGGED_NEVER_FETCHED, UNTAGGED_NO_MATCH)


def untagged_state(tags_found) -> str:
    """Map `scan_results.tags_found` (None when there is no row) to a section state.

    Only an explicit negative verdict (`0`) is `no_match`. A positive one on a
    row that still has no real tags is a verdict that outlived its data (tags
    cleared by hand, or a save that failed) — that is a file to ASK AGAIN about,
    so it reports `never_fetched` rather than promising a lookup that produced
    nothing. Never returns anything outside UNTAGGED_STATES.
    """
    return UNTAGGED_NO_MATCH if tags_found == 0 else UNTAGGED_NEVER_FETCHED


def untagged_folder(rel_path: str) -> str:
    """Top-level directory of a media-relative path; '' when the file sits at the root.

    The grouping key of the per-folder totals. Deliberately the first segment
    and not `files.folder_type`: folder_type is a coarse downloads/gallery
    classifier, while the owner reads the section as «which directory is not
    covered».
    """
    head, sep, _rest = (rel_path or '').partition('/')
    return head if sep else ''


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
        # Не криптография: тот же идентификатор файла, что и `compute_md5`.
        h = hashlib.md5(usedforsecurity=False)
        with open(filepath, 'rb') as f:
            for chunk in iter(lambda: f.read(8192), b''):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return None
