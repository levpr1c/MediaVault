"""Pages Blueprint — HTML-страницы (вынесены из web_app.py).

Blueprint: pages_bp
Роуты: favicon, index, mediavault_gallery, mediavault_comics, mediavault_view,
       mediavault_comics_view, popular_tags, comics, comics_view,
       content_mgmt_tags_auto, content_mgmt_tags_manual, content_mgmt_tags_manage,
       content_mgmt_tags_group, content_mgmt_comics_edit, nhentai_search,
       comics_tags, content_search_page.
"""

import json
import os
import urllib.parse

from flask import (
    Blueprint, session, request, render_template,
    redirect, abort, current_app,
)

from ..config import SETTINGS_FILE, _VIDEO_EXTS
from ..database import get_db
from ..auth import admin_required
from ..i18n import LOCALE, _t, get_lang
from ..helpers import log_debug

pages_bp = Blueprint('pages', __name__)


# ── Вспомогательные функции ──────────────────────────────


def _get_settings():
    """Возвращает настройки: из current_app.settings или из файла."""
    try:
        return current_app.settings
    except RuntimeError:
        pass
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
    for folder in _RESTRICTED_FOLDERS:
        if folder in parts:
            return True
    return False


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


def _find_file_in_db(file_rel_path):
    """Ищет файл в БД по относительному пути."""
    s = _get_settings()
    try:
        db = get_db()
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
        for a in attempts:
            row = db.execute(
                'SELECT path, name, tags, type FROM files WHERE path = ?', [a]
            ).fetchone()
            if row:
                break
        db.close()
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception:
        pass
    return None


def _get_tag_categories():
    """Returns ({tag: color}, {tag: (category, color)}) dicts."""
    try:
        db = get_db()
        rows = db.execute(
            'SELECT m.tag_name, m.category, c.color '
            'FROM tag_category_members m '
            'JOIN tag_categories c ON m.category = c.name'
        ).fetchall()
        db.close()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


# ── Главная страница ─────────────────────────────────────


@pages_bp.route('/favicon.ico')
def favicon():
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
        '<rect width="32" height="32" rx="6" fill="#6c5ce7"/>'
        '<text x="16" y="22" text-anchor="middle" font-size="18" '
        'font-weight="bold" fill="white">M</text></svg>',
        200,
        {'Content-Type': 'image/svg+xml'},
    )


@pages_bp.route('/')
def index():
    s = _get_settings()
    username = session.get('username') if session.get('authenticated') else None
    return render_template('home.html', page='home', s=s, username=username)


# ───────────────────────────────────────────────────────
# MediaVault — read-only просмотр
# ───────────────────────────────────────────────────────


@pages_bp.route('/mediavault/gallery')
def mediavault_gallery_route():
    s = _get_settings()
    return render_template('shared/gallery.html', page='mediavault', subview='gallery', s=s)


@pages_bp.route('/mediavault/comics')
def mediavault_comics_route():
    s = _get_settings()
    return render_template(
        'shared/comics-list.html', page='mediavault', subview='comics',
        mode='view', s=s,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_bp.route('/mediavault/view')
def mediavault_view_route():
    raw_path = request.args.get('path', '')
    order_str = request.args.get('order', '')
    s = _get_settings()
    media_dir = s.get('media_dir', '')
    if not raw_path or not media_dir:
        abort(404)
    safe_path = _safe_media_path(raw_path, allow_restricted=True)
    if not safe_path or not os.path.exists(safe_path):
        abort(404)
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
    row = _find_file_in_db(rel_for_db)
    tags_html = ''
    if row and row['tags']:
        db_tags = [t.strip() for t in row['tags'].split(',') if t.strip()]
        if db_tags:
            try:
                _, cat_map = _get_tag_categories()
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
        'shared/view.html', mode='standalone',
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


@pages_bp.route('/mediavault/comics/view')
def mediavault_comics_view_route():
    return redirect(
        '/comics/view'
        + ('?' + request.query_string.decode() if request.query_string else '')
    )


@pages_bp.route('/popular-tags')
def popular_tags_route():
    s = _get_settings()
    return render_template('shared/popular_tags.html', page='popular_tags', s=s)


# ───────────────────────────────────────────────────────
# Comics (legacy, read-only) + MV comics aliases
# ───────────────────────────────────────────────────────


@pages_bp.route('/comics')
def comics_route():
    return redirect('/mediavault/comics')


@pages_bp.route('/comics/view')
def comics_view_route():
    comic_id = request.args.get('id', type=int)
    preview = request.args.get('preview')
    s = _get_settings()
    lang = get_lang()
    if comic_id:
        try:
            db = get_db()
            comic = db.execute(
                'SELECT id, title, cover_path, created_at FROM comics WHERE id = ?',
                [comic_id],
            ).fetchone()
            if not comic:
                db.close()
                return redirect('/comics')
            pages = db.execute(
                'SELECT id, page_number, file_path FROM comic_pages '
                'WHERE comic_id = ? ORDER BY page_number',
                [comic_id],
            ).fetchall()
            db.close()
        except Exception:
            return redirect('/comics')
        pages_data = [
            {'id': p[0], 'num': p[1], 'path': urllib.parse.quote(p[2])}
            for p in pages
        ]
        comic_data = {'id': comic[0], 'title': comic[1], 'cover': comic[2]}
        return render_template(
            'shared/view.html', mode='comics', comic=comic_data,
            pages=pages_data, theme=s.get('theme', 'dark'), s=s,
            page='mediavault', preview=False,
        )
    elif preview:
        paths_raw = request.args.get('paths', '')
        if not paths_raw:
            return redirect('/comics')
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
            'shared/view.html', mode='comics', comic=comic_data,
            pages=pages_data, theme=s.get('theme', 'dark'), s=s,
            page='mediavault', preview=True,
        )
    return redirect('/comics')


# ───────────────────────────────────────────────────────
# Content Management — admin-only
# ───────────────────────────────────────────────────────


@pages_bp.route('/content-mgmt/tags-auto')
def content_mgmt_tags_auto():
    """TagFetch Auto: SSE-поток поиска тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = _get_settings()
    return render_template(
        'tagfetch/auto.html', page='tagfetch', subview='auto', s=s, cm_tab='auto',
    )


@pages_bp.route('/content-mgmt/tags-manual')
def content_mgmt_tags_manual():
    """TagFetch Manual: браузер файлов + ручной fetch тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = _get_settings()
    return render_template(
        'tagfetch/manual.html', page='tagfetch', subview='manual', s=s, cm_tab='manual',
    )


@pages_bp.route('/content-mgmt/tags-manage')
def content_mgmt_tags_manage():
    """Управление тегами: вкладки Files (галерея) и Groups (категории)."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = _get_settings()
    tab = request.args.get('tab', 'gallery')
    theme = s.get('theme', 'dark')
    return render_template(
        'content-mgmt/tags.html', page='content-mgmt', theme=theme,
        s=s, tab=tab, cm_tab=tab,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_bp.route('/content-mgmt/tags-group')
def content_mgmt_tags_group():
    """Управление группами/категориями тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = _get_settings()
    theme = s.get('theme', 'dark')
    return render_template(
        'content-mgmt/tags.html', page='content-mgmt', theme=theme,
        s=s, tab='groups', cm_tab='groups',
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_bp.route('/content-mgmt/comics-edit')
@admin_required
def content_mgmt_comics_edit():
    """Редактор комиксов: создание/удаление/сортировка страниц."""
    s = _get_settings()
    return render_template(
        'shared/comics-list.html', page='content-mgmt', mode='edit', s=s,
        LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
    )


@pages_bp.route('/nhentai-search')
@admin_required
def nhentai_search_page():
    """Redirect to new content search with NHentai tab."""
    return redirect('/content-mgmt/search?site=nhentai')


@pages_bp.route('/content-mgmt/comics-tags')
@admin_required
def comics_tags_page():
    """Comics grid + tag panel drag-to-tag."""
    s = _get_settings()
    return render_template('content-mgmt/tags.html', page='content-mgmt/comics-tags', s=s)


@pages_bp.route('/content-mgmt/search')
@admin_required
def content_search_page():
    """New unified search page (R34, Danbooru, NHentai)."""
    s = _get_settings()
    return render_template('content-search.html', page='content-search', s=s)
