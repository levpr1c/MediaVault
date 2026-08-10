"""Pages routes: HTML pages extracted from web_app.py.

Экспорт: pages_router
Роуты: favicon, index, mediavault_gallery, mediavault_comics,
       mediavault_comics_view, mediavault_comics_catchall, popular_tags, comics,
       comics_list, comics_view, content_mgmt_tags_auto, content_mgmt_tags_manual,
       content_mgmt_tags_manage, content_mgmt_tags_group, content_mgmt_comics_edit,
       content_mgmt_index, content_mgmt_catchall.
"""

import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy import text

from .. import render_template
from ..auth import require_admin
from ..config import SETTINGS_FILE
from ..database import get_async_session

pages_router = APIRouter()

# Живые SPA-роуты CM (включая alias'ы router.ts: tags-manage/tags-group/comics-edit).
# /search + /search-legacy намеренно отсутствуют — удалены в C6.
_LIVE_CM_SPA_PATHS = frozenset({
    '', 'tags', 'tags-manage', 'tag-categories', 'tags-group',
    'tag-aliases', 'comics', 'comics-edit', 'tagfetch',
})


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


def _comics_view_redirect_url(request: Request) -> str:
    """Build the SPA comics URL from legacy reader query params.

    Old bookmark: /comics/view?id=<comic_id>&p=<page> →
    /mediavault/comics/<comic_id>?page=<page> (page omitted if absent).
    Without a valid numeric id → SPA base /mediavault/comics/.
    """
    comic_id_str = request.query_params.get('id')
    if comic_id_str and comic_id_str.isdigit():
        url = f'/mediavault/comics/{comic_id_str}'
        page = request.query_params.get('p')
        if page and page.isdigit():
            url += f'?page={page}'
        return url
    return '/mediavault/comics/'


async def _mv_shell_auth(request: Request) -> tuple[str, str]:
    """(role, permissions) для MV SPA-шелла — данные D1 фронт-гейта download.

    role из сессии (записывается при login), permissions из users.permissions
    (JSON-строка {perm: bool}; None/'' → гейт полагается на пресет роли).
    Открытый доступ без пользователей сюда не доходит: auth_redirect_middleware
    уводит неаутентифицированные запросы на /login, а при отсутствии
    пользователей — на /setup.
    """
    role = request.session.get('role', 'user')
    user_id = request.session.get('user_id')
    permissions = ''
    if user_id is not None:
        try:
            async with get_async_session() as session:
                row = (await session.execute(
                    text('SELECT permissions FROM users WHERE id = :id'), {'id': user_id},
                )).fetchone()
            if row and row[0]:
                permissions = row[0]
        except Exception:
            permissions = ''
    return role, permissions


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


@pages_router.get('/mediavault')
async def mediavault_route(request: Request):
    """MV SPA base. Redirect to trailing-slash URL (createWebHistory)."""
    return RedirectResponse('/mediavault/', status_code=303)


@pages_router.get('/mediavault/')
async def mediavault_spa_base(request: Request):
    """MV SPA base shell (catalog)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='comics', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
    )


@pages_router.get('/mediavault/search')
async def mediavault_search_route(request: Request):
    """MV Search SPA shell (D1: ContentSearch перенесён из CM)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='search', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
    )


@pages_router.get('/mediavault/comics')
async def mediavault_comics_route(request: Request):
    """Comics SPA base. Redirect to trailing-slash URL (createWebHistory)."""
    return RedirectResponse('/mediavault/comics/', status_code=303)


@pages_router.get('/mediavault/comics/view')
async def mediavault_comics_view_route(request: Request):
    """MV alias for the legacy reader → SPA comic (bookmark preservation)."""
    return RedirectResponse(_comics_view_redirect_url(request), status_code=303)


@pages_router.get('/mediavault/comics/{path:path}')
async def mediavault_comics_catchall(request: Request, path: str):
    """SPA shell for /mediavault/comics/* deep links (200, not redirect)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='comics', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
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


@pages_router.get('/comics/list')
async def comics_list_route(request: Request):
    """Legacy comics list → SPA base (bookmark preservation)."""
    return RedirectResponse('/mediavault/comics/', status_code=303)


@pages_router.get('/comics/view')
async def comics_view_route(request: Request):
    """Legacy reader → SPA comic reader (bookmark preservation).

    Old URL: /comics/view?id=<comic_id>&p=<page>.
    """
    return RedirectResponse(_comics_view_redirect_url(request), status_code=303)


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
async def content_mgmt_tags_manage(request: Request, user: dict = Depends(require_admin)):
    """Tags management → Content Management SPA shell (tabs Files/Groups)."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s)


@pages_router.get('/content-mgmt/tags-group')
async def content_mgmt_tags_group(request: Request, user: dict = Depends(require_admin)):
    """Tag groups/categories → Content Management SPA shell."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s)


@pages_router.get('/content-mgmt/comics-edit')
async def content_mgmt_comics_edit(request: Request, user: dict = Depends(require_admin)):
    """Comics editor → Content Management SPA shell."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s)


@pages_router.get('/content-mgmt/')
async def content_mgmt_index(request: Request, user: dict = Depends(require_admin)):
    """Content Management SPA base (trailing slash for createWebHistory)."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s)


@pages_router.get('/content-mgmt/{path:path}')
async def content_mgmt_catchall(request: Request, path: str, user: dict = Depends(require_admin)):
    """Content Management SPA deep links (200, not redirect — bookmarks stay).

    Only whitelisted live SPA routes get the shell; anything else is a 404
    (C6: dead URLs like /content-mgmt/search, /search-legacy, /comics-tags
    must NOT fall through to the SPA).
    """
    if path not in _LIVE_CM_SPA_PATHS:
        raise HTTPException(status_code=404, detail='Not Found')
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s)
