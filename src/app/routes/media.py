"""Media routes: gallery, browse, media file, thumbnail, fileinfo, similar, fetch_file.

Экспорт: media_router
"""

import asyncio
import contextlib
import hashlib
import ipaddress
import mimetypes
import os
from typing import cast
import re
import socket
import time
from urllib.parse import urlparse, urljoin

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from PIL import Image
from sqlalchemy import text
from starlette.responses import FileResponse
from starlette.types import Receive, Scope, Send

from .. import state as _state
from ..auth import require_admin, require_auth
from ..config import _DB_PATH, _IMAGE_EXTS, _VIDEO_EXTS, API_DELAY, UA, _safe_media_path
from ..config import load_settings as _get_settings
from ..database import (
    _ensure_categories,
    _has_non_meta_tags,
    get_async_session,
)
from ..helpers import (
    _RESTRICTED_FOLDERS,
    log_debug,
    log_debug_green,
    log_debug_red,
    log_debug_yellow,
    log_error,
    log_info_green,
    log_info_red,
    log_warning,
)
from ..plugins import get_plugin_site_folders
from ..services.thumbnail import get_thumbnail

media_router = APIRouter()

# ── Module-level state (for api_fetch_file) ──

_lock = asyncio.Lock()

# ── HTTP proxy constants ──
PROXY_HEADERS = {
    "User-Agent": UA,
    "Accept": "image/webp,image/apng,image/*,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.5",
    "Accept-Encoding": "gzip, deflate, br",
}

# ── Per-site referers for CDN hosts ──
# CDN отдаёт контент только с referer основного сайта (img*.joyreactor.cc
# → https://joyreactor.cc/, эталон: tasks/content_search.py). Ключ — суффикс hostname (endswith).
REFERER_MAP = {
    '.joyreactor.cc': 'https://joyreactor.cc/',
}

# ── SSRF hardening (R1b) ──
_MAX_REDIRECTS = 5


class _BlockedAddressError(httpx.HTTPError):
    """Raised when a proxy target resolves to a private/multicast/loopback address."""

def _resolve_host(hostname: str) -> list[str]:
    """Resolve hostname to list of IP strings via socket.getaddrinfo. Returns [] on failure."""
    try:
        results = socket.getaddrinfo(hostname, None)
        return list({str(r[4][0]) for r in results})
    except (socket.gaierror, OSError):
        return []

def _is_private_ip(ip: str) -> bool:
    """True if IP is private/loopback/link-local/unspecified/multicast. ValueError → True (fail closed)."""
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return bool(
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_unspecified
        or addr.is_multicast
    )


# ── Helpers ───────────────────────────────────────────────────────────────


def _norm_path(path: str) -> str:
    """Resolve symlinks and normalize path components."""
    return os.path.abspath(os.path.realpath(path))


def _cache_control_header(settings: dict) -> str:
    mode = settings.get('browser_cache', 'default')
    if mode == 'nocache':
        return 'no-cache'
    if mode == 'reduced':
        return 'public, max-age=3600'
    return 'public, max-age=86400, immutable'


# Negative-result memo: a missed full-tree walk is cached per (media_dir, basename) so
# repeated misses (e.g. a comic cover whose file is gone) don't re-walk the whole tree
# on every request — pathological on FUSE mounts, where one miss takes 12-20s.
_relocate_negative_cache: dict[tuple[str, str], float] = {}
_RELOCATE_NEGATIVE_TTL = 600.0


async def _relocate_or_clean(old_rel_path: str, settings: dict) -> str | None:
    """Search for a file by basename in media_dir. Update DB or delete stale record."""
    md = settings.get('media_dir', '')
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    cache_key = (md, basename)
    if time.monotonic() - _relocate_negative_cache.get(cache_key, 0.0) < _RELOCATE_NEGATIVE_TTL:
        return None
    found = None

    def _walk_find():
        for root, _, files in os.walk(md):
            for f in files:
                if f == basename:
                    return os.path.join(root, f)
        return None

    found = await asyncio.to_thread(_walk_find)
    if found:
        _relocate_negative_cache.pop(cache_key, None)
        new_rel = os.path.relpath(found, md)
        if os.path.exists(_DB_PATH):
            try:
                async with get_async_session() as session:
                    await session.execute(
                        text('UPDATE files SET path = :new_path WHERE path = :old_path'),
                        {'new_path': new_rel, 'old_path': old_rel_path},
                    )
                    await session.commit()
                log_info_green('[Relocate] %s → %s', old_rel_path, new_rel)
            except Exception as e:
                log_error('[Relocate] DB update failed: %s', e)
        return found
    # Guard: if media_dir appears unmounted (empty), do NOT delete records
    try:
        entries = [e for e in os.listdir(md) if not e.startswith('.')]
        if not entries:
            log_warning('[Relocate] media_dir empty/unmounted, skip delete for %s', old_rel_path)
            return None
    except Exception:
        return None
    # Not found → delete stale record
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': old_rel_path})
                await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': old_rel_path})
                await session.commit()
            log_info_green('[Relocate] Deleted stale DB record: %s', old_rel_path)
        except Exception as e:
            log_error('[Relocate] DB delete failed: %s', e)
    if len(_relocate_negative_cache) > 512:
        _relocate_negative_cache.clear()
    _relocate_negative_cache[cache_key] = time.monotonic()
    return None


async def _get_tag_categories() -> tuple[dict, dict]:
    """Returns ({tag: color}, {tag: (category, color)}) dicts."""
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text(
                        'SELECT m.tag_name, m.category, c.color FROM tag_category_members m '
                        'JOIN tag_categories c ON m.category = c.name'
                    )
                )
            ).fetchall()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


def _folder_sql_clause(ft: str, settings: dict, prefix: str = 'folder') -> tuple[str, dict]:
    """Return (sql_fragment, named params) for a folder type filter.

    Именованные параметры :<prefix>_likeN — SQLAlchemy text() не поддерживает
    позиционные `?`; уникальный prefix на каждый вызов позволяет собрать
    несколько OR-частей в одном WHERE без коллизий имён параметров.
    SQL-семантика фрагментов идентична исходному sync-коду (только `?` → `:name`).
    """
    if ft == 'gallery':
        return ("folder_type = 'gallery'", {})
    if ft == 'comics':
        fdir = settings.get('comics_dir', 'Comics')
        dl_dir = settings.get('downloads_dir', 'Downloads')
        return (
            f'(path LIKE :{prefix}_like1 OR path LIKE :{prefix}_like2)',
            {f'{prefix}_like1': fdir + '/%', f'{prefix}_like2': dl_dir + '/nhentai/%'},
        )
    if ft == 'downloads':
        dl_dir = settings.get('downloads_dir', 'Downloads')
        seen_folders = set()
        like_patterns = []
        for builtin in ('Rule34', 'Danbooru'):
            like_patterns.append(f'{dl_dir}/{builtin}/%')
            seen_folders.add(builtin)
        plugin_site_folders = get_plugin_site_folders()
        for _site_name, dl_folder in plugin_site_folders.items():
            if dl_folder and dl_folder not in seen_folders:
                like_patterns.append(f'{dl_dir}/{dl_folder}/%')
                seen_folders.add(dl_folder)
        placeholders = ' OR '.join(f'path LIKE :{prefix}_like{i}' for i in range(1, len(like_patterns) + 1))
        params = {f'{prefix}_like{i}': pat for i, pat in enumerate(like_patterns, start=1)}
        return (f"(folder_type = 'downloads' AND ({placeholders}))", params)
    return ('1=0', {})


async def find_file_in_db(file_rel_path: str, settings: dict) -> dict | None:
    """Ищет файл в БД по относительному пути."""
    if not os.path.exists(_DB_PATH):
        return None
    try:
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if settings.get('media_dir'):
            md = settings['media_dir'].rstrip('/')
            child = os.path.basename(md)
            if child:
                attempts.append(child + '/' + file_rel_path.lstrip('/'))
        attempts.append(os.path.basename(file_rel_path))
        row = None
        async with get_async_session() as session:
            for a in attempts:
                result = await session.execute(
                    text('SELECT path, name, tags, type FROM files WHERE path = :path'),
                    {'path': a},
                )
                row = result.fetchone()
                if row:
                    break
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception:
        pass
    return None


def compute_md5(filepath: str) -> str:
    """CPU-bound MD5 (hashlib + file read). Остаётся sync — из async-роутов
    вызывается через `asyncio.to_thread` (см. api_fetch_file)."""
    h = hashlib.md5()
    with open(filepath, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def _md5_from_filename(filename: str) -> str | None:
    """Extract MD5 hash from filename if it starts with a 32-char hex string.

    Чистый sync-хелпер без I/O (regex) — оставлен sync, вызывается из
    async-роутов напрямую (микросекунды, блокировать loop не может).
    """
    m = re.match(r'^([0-9a-fA-F]{32})', filename)
    return m.group(1).lower() if m else None


async def _ensure_scan_results_table() -> None:
    """Create the scan_results table for persistent found status."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)')
            )
            await session.commit()
    except Exception:
        pass


async def _mark_tags_found(rel_path: str) -> None:
    """Mark a file as having tags found."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 1, :found_at)'),
                {'path': rel_path, 'found_at': int(time.time())},
            )
            await session.commit()
        log_debug_green('tags_found marked for %s', rel_path)
    except Exception:
        pass


async def _mark_tags_not_found(rel_path: str) -> None:
    """Mark a file as checked but no API tags found."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 0, :found_at)'),
                {'path': rel_path, 'found_at': int(time.time())},
            )
            await session.commit()
        log_error('tags_not_found marked for %s', rel_path)
    except Exception:
        pass


# ══════════════════════════════════════════════════════════════
# Routes
# ══════════════════════════════════════════════════════════════


# ── /api/gallery pagination + search contract (plan task 3, 7) ──
_GALLERY_PER_PAGE_CAP = 200
_GALLERY_SORT_ORDERS: dict[str, str] = {
    'name': 'name COLLATE NOCASE ASC',
    'newest': 'mtime DESC',
    'oldest': 'mtime ASC',
}

# NOT EXISTS поверх рекурсивного CSV-split колонки files.tags: строка «untagged»,
# когда ни один токен не пережил trim, исключение мета-тегов
# ({sound,animated,photo,video,gif}) и исключение аспект-тегов (^\d+:\d+$ —
# в чистом SQLite: только цифры/двоеточия ∧ ровно одно двоеточие ∧ длина ≥ 3).
# Семантика зеркалит фронтовый noTagsOnly → NOT _has_non_meta_tags(tags).
_UNTAGGED_SQL = (
    "NOT EXISTS ("
    " WITH RECURSIVE _sp(_tok, _rest) AS ("
    "   SELECT '', COALESCE(files.tags, '') || ','"
    "   UNION ALL"
    "   SELECT substr(_rest, 1, instr(_rest, ',') - 1), substr(_rest, instr(_rest, ',') + 1)"
    "   FROM _sp WHERE _rest <> ''"
    " )"
    " SELECT 1 FROM _sp"
    " WHERE TRIM(_sp._tok) <> ''"
    " AND LOWER(TRIM(_sp._tok)) NOT IN ('sound', 'animated', 'photo', 'video', 'gif')"
    " AND NOT (TRIM(_sp._tok) NOT GLOB '*[^0-9:]*'"
    "   AND (LENGTH(TRIM(_sp._tok)) - LENGTH(REPLACE(TRIM(_sp._tok), ':', ''))) = 1"
    "   AND LENGTH(TRIM(_sp._tok)) >= 3)"
    ")"
)


@media_router.get('/api/gallery')
async def api_gallery(request: Request, user: dict = Depends(require_auth)):
    """Return files from DB with pagination for MediaVault gallery.

    Query params:
        page: 1-based page number (default 1); <1 или не-integer → 400.
        per_page: элементов на страницу; >200 клампится до 200 (документированный
            выбор вместо 400). ``per_page=0`` (и отрицательные) сохраняют LEGACY
            fetch-all поведение — DEPRECATED, поддерживается до переезда фронта
            на серверную пагинацию (plan task 7).
        q: case-insensitive подстрока по name ИЛИ tags (паритет со старым
            клиентским предикатом TagManagerView.applyFilters()).
        untagged: 'true'/'1'/'yes' → только строки без реальных тегов, т.е.
            NOT _has_non_meta_tags(tags) (мета-теги и N:N аспекты не считаются).
        sort: 'name' (COLLATE NOCASE ASC), 'newest' (mtime DESC),
            'oldest' (mtime ASC); неизвестное/пустое → fallback 'name'.

    Ответ сохраняет все прежние ключи и добавляет ``pages`` =
    ceil(total/per_page) (1 в legacy fetch-all режиме).
    """
    settings = _get_settings()
    if not os.path.exists(_DB_PATH):
        return {'files': [], 'categories': {}, 'total': 0, 'media_dir_set': False, 'folder_counts': {}}
    try:
        try:
            page = int(request.query_params.get('page') or '1')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'page must be an integer'})
        if page < 1:
            return JSONResponse(status_code=400, content={'error': 'page must be >= 1'})
        try:
            per_page = int(request.query_params.get('per_page') or '0')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'per_page must be an integer'})
        # >200 — clamp (задокументировано в докстринге); <0 ведёт себя как 0 (legacy fetch-all)
        per_page = min(per_page, _GALLERY_PER_PAGE_CAP)
        from_date_str = request.query_params.get('from_date')
        to_date_str = request.query_params.get('to_date')
        from_date = int(from_date_str) if from_date_str else None
        to_date = int(to_date_str) if to_date_str else None
        folder = request.query_params.get('folder')
        folders_str = request.query_params.get('folders')
        # Асинхронный доступ через Core text() с ЯВНЫМ списком колонок — НЕ
        # через select(File): живая БД имеет files с 11 колонками (без
        # content_rating/content_class/source_site), baseline-миграция идемпотентна
        # и НЕ делает ALTER существующих таблиц → ORM-запрос упал бы
        # "no such column: content_rating". Решение зафиксировано: text() + named params.
        async with get_async_session() as session:
            where_clauses = []
            params = {}
            if from_date is not None:
                where_clauses.append('mtime >= :from_date')
                params['from_date'] = from_date
            if to_date is not None:
                where_clauses.append('mtime <= :to_date')
                params['to_date'] = to_date
            _VALID_FOLDERS = ('gallery', 'comics', 'downloads')
            if folders_str:
                ftypes = [f.strip() for f in folders_str.split(',') if f.strip() in _VALID_FOLDERS]
                if ftypes:
                    or_parts = []
                    for ft_idx, ft in enumerate(ftypes):
                        cl, p = _folder_sql_clause(ft, settings, prefix=f'folder{ft_idx}')
                        or_parts.append(cl)
                        params.update(p)
                    where_clauses.append('(' + ' OR '.join(or_parts) + ')')
                folder = ','.join(ftypes)
            elif folder and folder in _VALID_FOLDERS:
                cl, p = _folder_sql_clause(folder, settings, prefix='folder')
                where_clauses.append(cl)
                params.update(p)
            q_raw = (request.query_params.get('q') or '').strip().lower()
            if q_raw:
                escaped = q_raw.replace('\\', '\\\\').replace('%', r'\%').replace('_', r'\_')
                where_clauses.append(
                    "(LOWER(name) LIKE :q_like ESCAPE '\\' OR LOWER(COALESCE(tags, '')) LIKE :q_like ESCAPE '\\')"
                )
                params['q_like'] = f'%{escaped}%'
            if (request.query_params.get('untagged') or '').strip().lower() in ('1', 'true', 'yes'):
                where_clauses.append(_UNTAGGED_SQL)
            sort_raw = (request.query_params.get('sort') or 'name').strip().lower()
            order_by = _GALLERY_SORT_ORDERS.get(sort_raw, _GALLERY_SORT_ORDERS['name'])
            where_sql = ' WHERE ' + ' AND '.join(where_clauses) if where_clauses else ''
            if per_page > 0:
                offset = (page - 1) * per_page
                result = await session.execute(
                    text(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY {order_by} LIMIT :limit OFFSET :offset'),
                    {**params, 'limit': per_page, 'offset': offset},
                )
                rows = result.fetchall()
            else:
                result = await session.execute(
                    text(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY {order_by}'),
                    params,
                )
                rows = result.fetchall()
            tag_colors, _ = await _get_tag_categories()
            categories = tag_colors
            seen = set()
            files = []
            for r in rows:
                if r[0] in seen:
                    continue
                seen.add(r[0])
                files.append({'path': r[0], 'name': r[1], 'tags': r[2] or '', 'type': r[3], 'width': r[4], 'height': r[5], 'mtime': r[6], 'fetched': _has_non_meta_tags(r[2] or '')})
            total = len(files) if per_page <= 0 else (await session.execute(text('SELECT COUNT(DISTINCT path) FROM files' + where_sql), params)).scalar_one()
            pages = max(1, -(-total // per_page)) if per_page > 0 else 1
            comics_dir = settings.get('comics_dir', 'Comics')
            downloads_dir = settings.get('downloads_dir', 'Downloads')
            combined_query = text(
                "SELECT"
                "  SUM(CASE WHEN folder_type = 'gallery' THEN 1 ELSE 0 END) AS gallery,"
                "  SUM(CASE WHEN path LIKE :comics_like1 OR path LIKE :comics_like2 THEN 1 ELSE 0 END) AS comics,"
                "  SUM(CASE WHEN folder_type = 'downloads' AND (path LIKE :dl_like1 OR path LIKE :dl_like2) THEN 1 ELSE 0 END) AS downloads"
                " FROM files"
            )
            combined_row = (await session.execute(
                combined_query,
                {
                    'comics_like1': comics_dir + '/%',
                    'comics_like2': downloads_dir + '/nhentai/%',
                    'dl_like1': f'{downloads_dir}/Rule34/%',
                    'dl_like2': f'{downloads_dir}/Danbooru/%',
                },
            )).one()
            folder_counts = {}
            if combined_row[0]:
                folder_counts['gallery'] = combined_row[0]
            if combined_row[1]:
                folder_counts['comics'] = combined_row[1]
            if combined_row[2]:
                folder_counts['downloads'] = combined_row[2]
            log_debug('api_gallery: folder=%s page=%d per_page=%d → %d files, %d total',
                      folder or 'all', page, per_page, len(files), total)
            return {
                'files': files,
                'categories': categories,
                'total': total,
                'pages': pages,
                'page': page,
                'per_page': per_page,
                'media_dir_set': bool(settings.get('media_dir', '')),
                'folder_counts': folder_counts,
                'current_folder': folder or 'all'
            }
    except Exception as e:
        log_error('api_gallery: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


@media_router.post('/api/pick_folder')
async def api_pick_folder(request: Request, user: dict = Depends(require_admin)):
    """Open system folder picker dialog.

    Hybrid (F-7): try zenity → kdialog as before, but when neither is available
    (FileNotFoundError, timeout, or empty stdout) return ``{'path': None}`` so the
    frontend can fall back to a manual-input modal instead of failing with 400.
    """
    import subprocess
    try:
        data = await request.json()
    except Exception:
        data = {}
    pick_type = data.get('type', 'folder')
    if pick_type == 'folder':
        zenity_cmd = ['zenity', '--file-selection', '--directory', '--title=Select folder']
        kdialog_cmd = ['kdialog', '--getexistingdirectory', '--title=Select folder']
        for cmd in [zenity_cmd, kdialog_cmd]:
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                if r.returncode == 0 and r.stdout.strip():
                    return {'path': r.stdout.strip()}
            except FileNotFoundError:
                continue
            except subprocess.TimeoutExpired:
                continue
    return {'path': None}


@media_router.get('/api/browse')
async def api_browse(request: Request, user: dict = Depends(require_admin)):
    """Browse filesystem directories, confined to the media_dir root (F-2).

    Browse works ONLY inside ``settings['media_dir']`` (the root chosen in the
    admin DatabaseView). Any requested path that resolves outside that root —
    e.g. ``/etc``, ``/home``, ``/`` — is rejected with 403. The resolved path is
    also run through ``_safe_media_path()`` (the SSRF containment contour).
    """
    settings = _get_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        # No media_dir configured → nothing to browse.
        return {'path': None, 'parent': None, 'entries': []}
    root = _norm_path(media_dir)
    path = request.query_params.get('path', '')
    if not path:
        safe_path = root
    else:
        requested = _norm_path(path)
        if requested == root:
            # The root itself is not "inside" itself for _safe_media_path, so
            # allow it explicitly.
            safe_path = root
        else:
            # Resolve through the SSRF containment contour, then enforce strict
            # media_dir-root containment (browse must not escape media_dir).
            safe_path = _safe_media_path(path, settings, allow_restricted=True)
            if safe_path is None or not safe_path.startswith(root.rstrip('/') + '/'):
                return JSONResponse(status_code=403, content={'error': 'forbidden'})
    try:
        entries = await asyncio.to_thread(_list_dir_sync, safe_path, media_dir)
        parent = os.path.dirname(safe_path) if safe_path != root else None
        return {'path': safe_path, 'parent': parent, 'entries': entries}
    except OSError as e:
        return JSONResponse(status_code=400, content={'error': str(e)})


def _list_dir_sync(safe_path: str, media_dir: str) -> list[dict]:
    entries = []
    for name in sorted(os.listdir(safe_path), key=lambda n: (not os.path.isdir(os.path.join(safe_path, n)), n.lower())):
        full = os.path.join(safe_path, name)
        if name.lower() in _RESTRICTED_FOLDERS:
            continue
        try:
            rel_path = ''
            if media_dir:
                rp = os.path.relpath(full, media_dir)
                if not rp.startswith('..'):
                    rel_path = rp
            entries.append({'name': name, 'path': full, 'rel_path': rel_path, 'is_dir': os.path.isdir(full), 'mtime': int(os.path.getmtime(full)) if not os.path.isdir(full) else 0})
        except OSError:
            pass
    return entries


def _compute_referer(netloc: str, scheme: str) -> str:
    if 'donmai.us' in netloc:
        return 'https://danbooru.donmai.us/'
    referer = f'{scheme}://{netloc}/'
    for suffix, site_referer in REFERER_MAP.items():
        if netloc.endswith(suffix):
            return site_referer
    return referer


async def _fetch_once(url: str, referer: str, timeout: float) -> httpx.Response:
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, headers=PROXY_HEADERS) as client:
        return await client.get(url, headers={**PROXY_HEADERS, "Referer": referer})


async def _proxy_with_retry(url: str, max_retries: int = 5) -> httpx.Response:
    timeouts = [5, 10, 15, 20, 30]  # seconds — total budget ~80s
    current_url = url
    for _redirect_idx in range(_MAX_REDIRECTS + 1):
        parsed = urlparse(current_url)
        if parsed.scheme not in ('http', 'https'):
            raise _BlockedAddressError(f'unsupported scheme: {parsed.scheme}')
        hostname = parsed.hostname
        if not hostname:
            raise _BlockedAddressError(f'no hostname in URL: {current_url}')
        ips = await asyncio.to_thread(_resolve_host, hostname)
        if not ips or any(_is_private_ip(ip) for ip in ips):
            raise _BlockedAddressError(f'blocked private address: {hostname} -> {ips}')
        referer = _compute_referer(parsed.netloc, parsed.scheme)
        for attempt in range(max_retries):
            timeout = timeouts[attempt]
            try:
                resp = await _fetch_once(current_url, referer, timeout)
                if resp.status_code == 200:
                    log_debug_green('api_media: proxy success for %s (attempt %d, %.1fs)', current_url, attempt + 1, timeout)
                    return resp
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get('location')
                    if location:
                        current_url = urljoin(current_url, location)
                        break
                log_debug_yellow('api_media: upstream returned %d for %s', resp.status_code, current_url)
                return resp
            except _BlockedAddressError:
                raise
            except (httpx.TimeoutException, httpx.ConnectError, httpx.ReadTimeout) as e:
                if attempt < max_retries - 1:
                    log_debug_yellow('api_media: retry %d/%d for %s (timeout=%.1fs, error=%s)',
                                     attempt + 1, max_retries, current_url, timeout, e)
                else:
                    log_debug_red('api_media: all %d retries failed for %s: %s', max_retries, current_url, e)
                    raise
            except httpx.HTTPError:
                raise
        else:
            continue
    raise _BlockedAddressError(f'too many redirects (>{_MAX_REDIRECTS}) for {url}')


class SafeFileResponse(FileResponse):
    """FileResponse that catches client disconnect errors."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except Exception as e:
            if 'ASGI' in str(e) or 'send' in str(e):
                log_debug('SafeFileResponse: client disconnected during send: %s', e)
            else:
                raise


class SafeStreamingResponse(StreamingResponse):
    """StreamingResponse that catches client disconnect errors."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except Exception as e:
            if 'ASGI' in str(e) or 'send' in str(e):
                log_debug('SafeStreamingResponse: client disconnected during stream: %s', e)
            else:
                raise


@media_router.api_route('/api/media', methods=['GET', 'HEAD'])
async def api_media(request: Request, user: dict = Depends(require_auth)):
    """Serve media file with Range support for video."""
    is_head = request.method == 'HEAD'
    filepath = request.query_params.get('path', '')
    if not filepath:
        log_debug_yellow('api_media: missing path')
        raise HTTPException(404)
    settings = _get_settings()
    safe = _safe_media_path(filepath, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        # HTTP URLs should skip _relocate_or_clean — it does os.walk across entire media_dir
        if not filepath.startswith('http'):
            safe = await _relocate_or_clean(filepath, settings)
        if not safe:
            if filepath.startswith('http'):
                log_debug('api_media: proxying external URL=%s', filepath)
                try:
                    upstream = await _proxy_with_retry(filepath)
                    if upstream.status_code != 200:
                        if upstream.status_code in (403, 404):
                            # Pass through CDN blocks / not found as a plain Response
                            # (cannot return httpx.Response — FastAPI jsonable_encoder hits TransportSocket)
                            return Response(
                                content=upstream.content[:10 * 1024 * 1024],
                                status_code=upstream.status_code,
                                media_type=upstream.headers.get('content-type', 'text/plain'),
                            )
                        log_warning('api_media: upstream returned %d %s for %s',
                                    upstream.status_code, upstream.reason_phrase, filepath)
                        raise HTTPException(502, detail=f'Upstream returned {upstream.status_code}')
                    ct = upstream.headers.get('content-type', 'application/octet-stream')
                    if not ct.startswith('image/') and not ct.startswith('video/'):
                        log_debug_yellow('api_media: upstream content-type %s is not an image or video', ct)
                        if 'text/html' in ct:
                            log_warning('api_media: upstream returned non-image content (text/html) %d %s for %s',
                                        upstream.status_code, upstream.reason_phrase, filepath)
                            raise HTTPException(502, detail='Upstream returned non-image content (text/html)')
                        raise HTTPException(404)
                    _PROXY_MAX_BYTES = 10 * 1024 * 1024
                    body = upstream.content[:_PROXY_MAX_BYTES]
                    if is_head:
                        return Response(
                            content=b'',
                            media_type=ct,
                            headers={
                                'Content-Length': str(len(body)),
                                'X-Content-Type-Options': 'nosniff',
                            },
                        )
                    return Response(
                        content=body,
                        media_type=ct,
                        headers={'X-Content-Type-Options': 'nosniff'},
                    )
                except httpx.HTTPError as e:
                    log_debug_yellow('api_media: proxy error for %s: %s', filepath, e)
                    raise HTTPException(502, detail=f'Proxy error: {e}') from e
            log_debug_yellow('api_media: not found path=%s', filepath)
            raise HTTPException(404)
        log_debug_green('api_media: relocated path=%s → %s', filepath, safe)
    ext = os.path.splitext(safe)[1].lower()
    fsize = os.path.getsize(safe)
    mtime = os.path.getmtime(safe)
    etag = f'"{int(mtime)}-{fsize}"'
    cache_control = _cache_control_header(settings)
    # Read file and serve with proper headers
    # For video, support Range requests via StreamingResponse
    if ext in _VIDEO_EXTS:
        if is_head:
            return Response(
                content=b'',
                media_type=f'video/{ext[1:]}',
                headers={
                    'Content-Length': str(fsize),
                    'Accept-Ranges': 'bytes',
                    'Cache-Control': cache_control,
                    'ETag': etag,
                },
            )
        range_header = request.headers.get('range')
        if range_header:
            # Parse Range header
            range_match = re.match(r'bytes=(\d+)-(\d*)', range_header)
            if range_match:
                start = int(range_match.group(1))
                end = int(range_match.group(2)) if range_match.group(2) else fsize - 1
                end = min(end, fsize - 1)
                content_length = end - start + 1

                def iter_range():
                    with open(safe, 'rb') as f:
                        f.seek(start)
                        remaining = content_length
                        while remaining > 0:
                            try:
                                chunk_size = min(65536, remaining)
                                data = f.read(chunk_size)
                                if not data:
                                    break
                                remaining -= len(data)
                                yield data
                            except GeneratorExit:
                                log_debug('api_media: client disconnected during video range stream')
                                return

                return SafeStreamingResponse(
                    iter_range(),
                    status_code=206,
                    media_type=f'video/{ext[1:]}',
                    headers={
                        'Content-Range': f'bytes {start}-{end}/{fsize}',
                        'Accept-Ranges': 'bytes',
                        'Content-Length': str(content_length),
                        'Cache-Control': cache_control,
                        'ETag': etag,
                    },
                )
        # No range request — serve full video
        def iter_file():
            with open(safe, 'rb') as f:
                while True:
                    try:
                        data = f.read(65536)
                        if not data:
                            break
                        yield data
                    except GeneratorExit:
                        log_debug('api_media: client disconnected during video stream')
                        return

        return SafeStreamingResponse(
            iter_file(),
            media_type=f'video/{ext[1:]}',
            headers={
                'Accept-Ranges': 'bytes',
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
            },
        )
    # Non-video: serve full file
    log_debug('api_media: path=%s → %s (%d bytes)', filepath, safe, fsize)
    if is_head:
        ct = mimetypes.guess_type(safe)[0] or 'application/octet-stream'
        return Response(
            content=b'',
            media_type=ct,
            headers={
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
            },
        )
    return SafeFileResponse(
        safe,
        headers={
            'Cache-Control': cache_control,
            'ETag': etag,
        },
    )


@media_router.get('/api/thumbnail')
async def api_thumbnail(request: Request, user: dict = Depends(require_auth)):
    """Serve thumbnail. If no thumbnail exists, serve original for images."""
    filepath = request.query_params.get('path', '')
    if not filepath:
        log_debug_yellow('api_thumbnail: missing path')
        raise HTTPException(404)
    settings = _get_settings()
    safe = _safe_media_path(filepath, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        safe = await _relocate_or_clean(filepath, settings)
        if not safe:
            log_debug_yellow('api_thumbnail: not found path=%s', filepath)
            raise HTTPException(404)
    data = await asyncio.to_thread(get_thumbnail, safe)
    if data:
        cache_control = _cache_control_header(settings)
        etag = f'"{int(os.path.getmtime(safe))}-{len(data)}"'
        return Response(
            content=data,
            media_type='image/avif',
            headers={
                'Cache-Control': cache_control,
                'ETag': etag,
                'Content-Length': str(len(data)),
            },
        )
    ext = os.path.splitext(safe)[1].lower()
    if ext in _VIDEO_EXTS:
        raise HTTPException(404)
    cache_control = _cache_control_header(settings)
    mtime = os.path.getmtime(safe)
    fsize = os.path.getsize(safe)
    etag = f'"{int(mtime)}-{fsize}"'
    return SafeFileResponse(
        safe,
        headers={
            'Cache-Control': cache_control,
            'ETag': etag,
        },
    )


@media_router.get('/api/fileinfo')
async def api_fileinfo(request: Request, user: dict = Depends(require_auth)):
    """File info: size, dimensions, DB tags."""
    settings = _get_settings()
    raw_path = request.query_params.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not media_dir or not raw_path:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    safe = _safe_media_path(raw_path, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        return JSONResponse(status_code=404, content={'error': 'file not found'})
    info = {}
    stat = os.stat(safe)
    size = stat.st_size
    if size < 1024:
        info['size'] = f'{size} B'
    elif size < 1024 * 1024:
        info['size'] = f'{size / 1024:.1f} KB'
    else:
        info['size'] = f'{size / 1024 / 1024:.1f} MB'
    ext = os.path.splitext(raw_path)[1].lower()
    if ext in _IMAGE_EXTS:
        try:
            def _open_image():
                with Image.open(safe) as img:
                    return f'{img.width}×{img.height}'
            info['dimensions'] = await asyncio.to_thread(_open_image)
        except Exception:
            pass
    if os.path.exists(_DB_PATH):
        rel_for_db = raw_path
        if media_dir and raw_path.startswith(media_dir):
            rel_for_db = os.path.relpath(raw_path, media_dir)
        row = await find_file_in_db(rel_for_db, settings)
        if row:
            info['db_tags'] = row['tags']
            try:
                tag_colors, _ = await _get_tag_categories()
                info['tag_categories'] = tag_colors
            except Exception:
                info['tag_categories'] = {}
        else:
            info['db_tags'] = ''
            info['tag_categories'] = {}
    return info


@media_router.get('/api/similar')
async def api_similar(request: Request, user: dict = Depends(require_auth)):
    """Find similar images by tag intersection."""
    path = request.query_params.get('path', '')
    if not path:
        return JSONResponse(status_code=400, content={'error': 'no path'})
    if not os.path.exists(_DB_PATH):
        return {'results': []}
    # text() с явными колонками, НЕ select(File): живая БД files имеет 11 колонок
    # без content_rating/content_class/source_site → ORM-запрос упал бы
    # "no such column". Решение зафиксировано (см. api_gallery).
    async with get_async_session() as session:
        row = (await session.execute(text("SELECT tags FROM files WHERE path = :path"), {'path': path})).fetchone()
        if not row or not row[0]:
            return {'results': []}
        tags = [t.strip() for t in row[0].split(',') if t.strip()]
        if not tags:
            return {'results': []}
        similar = {}
        for tag in tags:
            result = await session.execute(text("""
                SELECT path, tags FROM files
                WHERE (',' || tags || ',') LIKE ('%,' || :tag || ',%')
                AND path != :path
            """), {'tag': tag, 'path': path})
            rows = result.fetchall()
            for fpath, ftags in rows:
                if fpath not in similar:
                    similar[fpath] = {'path': fpath, 'overlap': 0, 'total_tags': len(ftags.split(',')) if ftags else 0}
                similar[fpath]['overlap'] += 1
    results = sorted(similar.values(), key=lambda x: x['overlap'], reverse=True)[:50]
    return {'results': results}


@media_router.get('/api/fetch_file')
async def api_fetch_file(request: Request, user: dict = Depends(require_admin)):
    """Fetch tags by MD5 from Rule34 and Danbooru."""
    settings = _get_settings()
    rel_path = request.query_params.get('path', '')
    media_dir = settings.get('media_dir', '')
    log_debug_red('[FetchFile] entry: rel_path=%s, media_dir=%s', rel_path, media_dir)
    if not rel_path or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return JSONResponse(status_code=404, content={'error': 'file not found'})
    # Единый кеш API/MD5 живёт в state (state.api_cache/md5_cache) — тот же,
    # что используют tagfetch и кнопки очистки. Рост dict не ограничен (L4, вне scope).
    api_cache, md5_cache = _state.api_cache, _state.md5_cache
    async with _lock:
        fname_md5 = _md5_from_filename(os.path.basename(rel_path))
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = fname_md5 or await asyncio.to_thread(compute_md5, filepath)
            md5_cache[rel_path] = md5
        log_debug_red('[FetchFile] md5=%s (fname_md5=%s)', md5, fname_md5)
        creds = settings.get('credentials', {})
        log_debug('api_fetch_file API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
                  'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
                  'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')
        r34_result = api_cache.get(f'{md5}_r34')
        if r34_result is None:
            from backends import fetch_tags
            r34_result = await fetch_tags('rule34', md5, settings)
            api_cache[f'{md5}_r34'] = r34_result
            await asyncio.sleep(API_DELAY)
        else:
            log_debug_red('[FetchFile] r34 cache HIT')
        dan_result = api_cache.get(f'{md5}_dan')
        if dan_result is None:
            from backends import fetch_tags
            dan_result = await fetch_tags('danbooru', md5, settings)
            api_cache[f'{md5}_dan'] = dan_result
            await asyncio.sleep(API_DELAY)
        else:
            log_debug_red('[FetchFile] dan cache HIT')
        # If MD5 came from filename and only one site found tags → try content MD5 for the other
        r34_tags0 = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags0 = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        if fname_md5 and md5 == fname_md5 and (bool(r34_tags0) != bool(dan_tags0)):
            content_md5 = await asyncio.to_thread(compute_md5, filepath)
            if content_md5 != fname_md5:
                missing_r34 = not r34_tags0
                log_debug('api_fetch_file filename MD5 only found %s, trying content MD5 %s for %s',
                          'dan' if dan_tags0 else 'r34', content_md5, rel_path)
                if missing_r34:
                    r34_result = api_cache.get(f'{content_md5}_r34')
                    if r34_result is None:
                        from backends import fetch_tags
                        r34_result = await fetch_tags('rule34', content_md5, settings)
                        api_cache[f'{content_md5}_r34'] = r34_result
                        await asyncio.sleep(API_DELAY)
                else:
                    dan_result = api_cache.get(f'{content_md5}_dan')
                    if dan_result is None:
                        from backends import fetch_tags
                        dan_result = await fetch_tags('danbooru', content_md5, settings)
                        api_cache[f'{content_md5}_dan'] = dan_result
                        await asyncio.sleep(API_DELAY)
    # Save Danbooru categories to DB on fetch
    if isinstance(dan_result, dict) and dan_result.get('tags'):
        with contextlib.suppress(Exception):
            await _ensure_categories(dan_result)
    tag_categories = {}
    db_tags = ''
    if os.path.exists(_DB_PATH):
        row = await find_file_in_db(rel_path, settings)
        if row:
            db_tags = row['tags']
        try:
            tag_colors, _ = await _get_tag_categories()
            tag_categories = tag_colors
        except Exception:
            pass
    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
    log_debug_red('[FetchFile] r34 tags=%d, dan tags=%d', len(r34_tags), len(dan_tags))
    if r34_tags or dan_tags:
        await _ensure_scan_results_table()
        await _mark_tags_found(rel_path)
    else:
        await _ensure_scan_results_table()
        await _mark_tags_not_found(rel_path)
    if r34_tags or dan_tags:
        log_info_green('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    else:
        log_info_red('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    r34_map = cast(dict, r34_result)
    dan_map = cast(dict, dan_result)
    return {
        'r34': r34_map.get('tags', []),
        'r34_image': r34_map.get('file_url', ''),
        'r34_preview': r34_map.get('preview_url', ''),
        'dan': dan_map.get('tags', []),
        'dan_general': dan_map.get('tag_general', []),
        'dan_artist': dan_map.get('tag_artist', []),
        'dan_character': dan_map.get('tag_character', []),
        'dan_copyright': dan_map.get('tag_copyright', []),
        'dan_meta': dan_map.get('tag_meta', []),
        'dan_image': dan_map.get('large_file_url', '') or dan_map.get('file_url', ''),
        'dan_preview': dan_map.get('large_file_url', '') or dan_map.get('preview_url', ''),
        'db_tags': db_tags,
        'tag_categories': tag_categories,
        'md5': md5
    }
