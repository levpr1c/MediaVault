"""Pages routes: HTML pages extracted from web_app.py.

Экспорт: pages_router
Роуты: favicon, index, mediavault_gallery, mediavault_comics, mediavault_view,
       mediavault_comics_view, popular_tags, comics, comics_view,
       content_mgmt_tags_auto, content_mgmt_tags_manual, content_mgmt_tags_manage,
       content_mgmt_tags_group, content_mgmt_comics_edit, nhentai_search,
       comics_tags, content_search_page.
"""

import json
import os
import urllib.parse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy import text

from .. import render_template
from ..auth import require_admin
from ..config import _VIDEO_EXTS, SETTINGS_FILE
from ..database import get_async_session
from ..i18n import LOCALE, _t, get_lang

pages_router = APIRouter()


# ── Helpers ────────────────────────────────────────────────


def _get_settings():
    """Возвращает настройки из settings.json."""
    try:
        with open(SETTINGS_FILE) as f:
            s = json.load(f)
    except Exception:
        s = {
            'media_dir': '', 'theme': 'dark', 'effects': True,
            'three_bg': True, 'cache_buster': 0, 'startup_scan_count': 0,
            'startup_scan_dir': '', 'fetch_backend': {},
            'browser_cache': 'default', 'gallery_dir': 'Gallery',
            'comics_dir': 'Comics', 'downloads_dir': 'Downloads',
            'log_level': 'info',
        }
    s.setdefault('fetch_backend', {})
    s.setdefault('browser_cache', 'default')
    s.setdefault('three_bg', True)
    s.setdefault('gallery_dir', 'Gallery')
    s.setdefault('comics_dir', 'Comics')
    s.setdefault('downloads_dir', 'Downloads')
    s.setdefault('log_level', 'info')
    return s


def _norm_path(path):
    """Resolve symlinks and normalize path components."""
    return os.path.abspath(os.path.realpath(path))


_RESTRICTED_FOLDERS = ['nhentai', 'comics']


def _is_restricted_path(path):
    parts = path.replace('\\', '/').lower().split('/')
    return any(folder in parts for folder in _RESTRICTED_FOLDERS)


def _safe_media_path(requested_path, allow_restricted=False):
    """Resolve a path (relative or absolute) to an existing file."""
    s = _get_settings()
    result = None
    if os.path.isabs(requested_path):
        c = os.path.realpath(requested_path)
        if os.path.exists(c):
            result = c
    if not result:
        md = s.get('media_dir', '')
        if md:
            md_real = _norm_path(md)
            parts = requested_path.replace('\\', '/').split('/')
            for i in range(len(parts) + 1):
                suffix = '/'.join(parts[i:])
                if not suffix:
                    continue
                candidate = _norm_path(os.path.join(md_real, suffix))
                if os.path.exists(candidate) and candidate.startswith(md_real.rstrip('/') + '/'):
                    result = candidate
                    break
        else:
            c = _norm_path(requested_path)
            if os.path.exists(c):
                result = c
    if result and not allow_restricted and _is_restricted_path(result):
        return None
    return result


async def _find_file_in_db(file_rel_path):
    """Ищет файл в БД по относительному пути."""
    s = _get_settings()
    try:
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if s.get('media_dir'):
            md = s['media_dir'].rstrip('/')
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


async def _get_tag_categories():
    """Returns ({tag: color}, {tag: (category, color)}) dicts."""
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text(
                        'SELECT m.tag_name, m.category, c.color '
                        'FROM tag_category_members m '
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


# ── Routes ─────────────────────────────────────────────────


@pages_router.get('/favicon.ico')
async def favicon(request: Request):
    return HTMLResponse(
        content=(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
            '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3730a3"/><stop offset="1" stop-color="#818cf8"/></linearGradient></defs>'
            '<rect width="24" height="24" rx="5" fill="url(#g)"/>'
            '<path fill="#ffffff" d="M12 8a3 3 0 0 0 3-3 3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3m0 3.54C9.64 9.35 6.5 8 3 8v11c3.5 0 6.64 1.35 9 3.54 2.36-2.19 5.5-3.54 9-3.54V8c-3.5 0-6.64 1.35-9 3.54"/></svg>'
        ),
        media_type='image/svg+xml',
    )


@pages_router.get('/login')
async def login_page(request: Request):
    """Login page. Redirects to / if already authenticated."""
    if request.session.get('authenticated'):
        return RedirectResponse('/', status_code=303)
    s = _get_settings()
    return render_template(request, 'login.html', page='login', s=s, theme=s.get('theme', 'dark'))


@pages_router.get('/')
async def index(request: Request):
    s = _get_settings()
    username = request.session.get('username') if request.session.get('authenticated') else None
    return render_template(request, 'home.html', page='home', s=s, username=username)


# ───────────────────────────────────────────────────────
# MediaVault — read-only просмотр
# ───────────────────────────────────────────────────────


@pages_router.get('/mediavault/gallery')
async def mediavault_gallery_route(request: Request):
    s = _get_settings()
    return render_template(request, 'shared/gallery.html', page='mediavault', subview='gallery', s=s)


@pages_router.get('/mediavault/comics')
async def mediavault_comics_route(request: Request):
    s = _get_settings()
    return render_template(
        request, 'shared/comics-list.html', page='mediavault', subview='comics',
        mode='view', s=s,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_router.get('/mediavault/view')
async def mediavault_view_route(request: Request):
    raw_path = request.query_params.get('path', '')
    order_str = request.query_params.get('order', '')
    s = _get_settings()
    media_dir = s.get('media_dir', '')
    if not raw_path or not media_dir:
        raise HTTPException(404)
    safe_path = _safe_media_path(raw_path, allow_restricted=True)
    if not safe_path or not os.path.exists(safe_path):
        raise HTTPException(404)
    filename = os.path.basename(safe_path)
    ext = os.path.splitext(filename)[1].lower()
    is_video = ext in _VIDEO_EXTS
    if order_str:
        nav_paths = order_str.split('|')
    else:
        nav_paths = [raw_path]
    from urllib.parse import quote
    nav_paths_q = [quote(p, safe='') for p in nav_paths]
    current_raw = raw_path
    current_idx = -1
    for i, p in enumerate(nav_paths):
        if p == current_raw:
            current_idx = i
            break
    has_prev = current_idx > 0
    has_next = current_idx >= 0 and current_idx < len(nav_paths) - 1
    prev_path_q = nav_paths_q[current_idx - 1] if has_prev else ''
    next_path_q = nav_paths_q[current_idx + 1] if has_next else ''
    order_qs = '&order=' + quote(order_str, safe='') if order_str else ''
    rel_for_db = raw_path
    if raw_path.startswith(media_dir):
        rel_for_db = os.path.relpath(raw_path, media_dir)
    row = await _find_file_in_db(rel_for_db)
    tags_html = ''
    if row and row['tags']:
        db_tags = [t.strip() for t in row['tags'].split(',') if t.strip()]
        if db_tags:
            try:
                _, cat_map = await _get_tag_categories()
            except Exception:
                cat_map = {}
            groups = {}
            for tag in db_tags:
                if tag in cat_map:
                    cat_name, color = cat_map[tag]
                    groups.setdefault((cat_name, color), []).append(tag)
                else:
                    groups.setdefault(('General', '#888888'), []).append(tag)
            parts = []
            for (cat_name, color), tags in sorted(groups.items()):
                dot = f'<span class="cat-dot" style="background:{color}"></span>'
                header = f'<div class="cat-hdr">{dot}{cat_name}</div>'
                chips = ''.join(
                    f'<a class="tag" href="/mediavault?q=%23{tag}" '
                    f'target="_blank" style="background:{color}22;color:{color}">'
                    f'#{tag}</a>'
                    for tag in sorted(tags)
                )
                parts.append(
                    f'<div class="cat-group">{header}'
                    f'<div class="tags-wrap">{chips}</div></div>'
                )
            tags_html = (
                ''.join(parts)
                if parts
                else '<div class="empty-tags">' + _t('svNoTags') + '</div>'
            )
        else:
            tags_html = '<div class="empty-tags">' + _t('svNoTags') + '</div>'
    else:
        tags_html = '<div class="empty-tags">' + _t('svNoTags') + '</div>'
    return render_template(
        request, 'shared/view.html', mode='standalone',
        theme=s.get('theme', 'dark'),
        s=s,
        page='mediavault',
        filename=filename,
        path_q=quote(raw_path, safe=''),
        is_video=is_video,
        has_prev=has_prev,
        has_next=has_next,
        prev_path_q=prev_path_q,
        next_path_q=next_path_q,
        order_qs=order_qs,
        tags_html=tags_html,
    )


@pages_router.get('/mediavault/comics/view')
async def mediavault_comics_view_route(request: Request):
    query = str(request.url.query) if request.url.query else ''
    return RedirectResponse(
        '/comics/view' + ('?' + query if query else ''),
        status_code=303,
    )


@pages_router.get('/popular-tags')
async def popular_tags_route(request: Request):
    s = _get_settings()
    return render_template(request, 'shared/popular_tags.html', page='popular_tags', s=s)


# ───────────────────────────────────────────────────────
# Comics (legacy, read-only) + MV comics aliases
# ───────────────────────────────────────────────────────


@pages_router.get('/comics')
async def comics_route(request: Request):
    return RedirectResponse('/mediavault/comics', status_code=303)


@pages_router.get('/comics/view')
async def comics_view_route(request: Request):
    comic_id_str = request.query_params.get('id')
    comic_id = int(comic_id_str) if comic_id_str else None
    preview = request.query_params.get('preview')
    s = _get_settings()
    lang = get_lang()
    if comic_id:
        try:
            async with get_async_session() as session:
                comic = (
                    await session.execute(
                        text('SELECT id, title, cover_path, created_at FROM comics WHERE id = :id'),
                        {'id': comic_id},
                    )
                ).fetchone()
                if not comic:
                    return RedirectResponse('/comics', status_code=303)
                pages = (
                    await session.execute(
                        text(
                            'SELECT id, page_number, file_path FROM comic_pages '
                            'WHERE comic_id = :comic_id ORDER BY page_number'
                        ),
                        {'comic_id': comic_id},
                    )
                ).fetchall()
        except Exception:
            return RedirectResponse('/comics', status_code=303)
        pages_data = [
            {'id': p[0], 'num': p[1], 'path': urllib.parse.quote(p[2])}
            for p in pages
        ]
        comic_data = {'id': comic[0], 'title': comic[1], 'cover': comic[2]}
        return render_template(
            request, 'shared/view.html', mode='comics', comic=comic_data,
            pages=pages_data, theme=s.get('theme', 'dark'), s=s,
            page='mediavault', preview=False,
        )
    elif preview:
        paths_raw = request.query_params.get('paths', '')
        if not paths_raw:
            return RedirectResponse('/comics', status_code=303)
        paths = [
            urllib.parse.unquote(p) for p in paths_raw.split('|') if p
        ]
        pages_data = [
            {'id': 0, 'num': i + 1, 'path': urllib.parse.quote(paths[i])}
            for i in range(len(paths))
        ]
        comic_data = {
            'title': LOCALE.get(lang, {}).get('quickPreview', 'Quick Preview'),
            'cover': paths[0] if paths else '',
        }
        return render_template(
            request, 'shared/view.html', mode='comics', comic=comic_data,
            pages=pages_data, theme=s.get('theme', 'dark'), s=s,
            page='mediavault', preview=True,
        )
    return RedirectResponse('/comics', status_code=303)


# ───────────────────────────────────────────────────────
# Content Management — admin-only
# ───────────────────────────────────────────────────────


@pages_router.get('/content-mgmt/tags-auto')
async def content_mgmt_tags_auto(request: Request):
    """TagFetch Auto: SSE-поток поиска тегов."""
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    s = _get_settings()
    return render_template(
        request, 'tagfetch/auto.html', page='tagfetch', subview='auto', s=s, cm_tab='auto',
    )


@pages_router.get('/content-mgmt/tags-manual')
async def content_mgmt_tags_manual(request: Request):
    """TagFetch Manual: браузер файлов + ручной fetch тегов."""
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    s = _get_settings()
    return render_template(
        request, 'tagfetch/manual.html', page='tagfetch', subview='manual', s=s, cm_tab='manual',
    )


@pages_router.get('/content-mgmt/tags-manage')
async def content_mgmt_tags_manage(request: Request):
    """Управление тегами: вкладки Files (галерея) и Groups (категории)."""
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    s = _get_settings()
    tab = request.query_params.get('tab', 'gallery')
    theme = s.get('theme', 'dark')
    return render_template(
        request, 'content-mgmt/tags.html', page='content-mgmt', theme=theme,
        s=s, tab=tab, cm_tab=tab,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_router.get('/content-mgmt/tags-group')
async def content_mgmt_tags_group(request: Request):
    """Управление группами/категориями тегов."""
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    s = _get_settings()
    theme = s.get('theme', 'dark')
    return render_template(
        request, 'content-mgmt/tags.html', page='content-mgmt', theme=theme,
        s=s, tab='groups', cm_tab='groups',
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_router.get('/content-mgmt/comics-edit')
async def content_mgmt_comics_edit(request: Request, user: dict = Depends(require_admin)):
    """Редактор комиксов: создание/удаление/сортировка страниц."""
    s = _get_settings()
    return render_template(
        request, 'shared/comics-list.html', page='content-mgmt', mode='edit', s=s,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_router.get('/nhentai-search')
async def nhentai_search_page(request: Request, user: dict = Depends(require_admin)):
    """Redirect to new content search with NHentai tab."""
    return RedirectResponse('/content-mgmt/search?site=nhentai', status_code=303)


@pages_router.get('/content-mgmt/comics-tags')
async def comics_tags_page(request: Request, user: dict = Depends(require_admin)):
    """Comics grid + tag panel drag-to-tag."""
    s = _get_settings()
    return render_template(request, 'content-mgmt/tags.html', page='content-mgmt/comics-tags', s=s)


@pages_router.get('/content-mgmt/search')
async def content_search_page(request: Request, user: dict = Depends(require_admin)):
    """New unified search page (R34, Danbooru, NHentai)."""
    s = _get_settings()
    return render_template(request, 'content-search.html', page='content-search', s=s)


@pages_router.get('/content-mgmt/search-legacy')
async def content_search_legacy(request: Request, user: dict = Depends(require_admin)):
    s = _get_settings()
    return render_template(request, 'content-search.html', page='content-search', s=s)
