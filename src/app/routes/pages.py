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
from ..config import SETTINGS_FILE
from ..database import get_async_session
from ..static_cache import app_extra_css
from .admin import require_any_permission, require_permission

pages_router = APIRouter()


def _extra_css(app: str) -> list[str]:
    """Hashed shared-chunk stylesheets for `app`'s shell ([] when dist/ is unbuilt).

    `templates/**` is hand-written HTML, so Vite never injects the `<link>` for
    a stylesheet owned by a SHARED chunk — the per-app entry CSS is hardcoded in
    the template, everything else comes from `dist/app-css.json` through this
    helper. The build fact lives in `app.static_cache`; this is only the call
    site, so every shell renders from one source.
    """
    return app_extra_css(app)

# Живые SPA-роуты CM (включая alias'ы router.ts: tags-manage/tags-group/comics-edit).
# /search + /search-legacy намеренно отсутствуют — удалены в C6.
_LIVE_CM_SPA_PATHS = frozenset({
    '', 'tags', 'tags-manage', 'tag-categories', 'tags-group',
    'comics', 'comics-edit', 'comics/wizard', 'tagfetch',
    'tagfetch/manual', 'tagfetch/auto',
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
    return render_template(request, 'login.html', page='login', s=s, theme=s.get('theme', 'dark'),
                           extra_css=_extra_css('portal'))


@pages_router.get('/')
async def index(request: Request, user: dict = Depends(require_permission('view'))):
    s = _get_settings()
    media_dir = s.get('media_dir', '')
    media_dir_empty = True
    if media_dir:
        import os
        media_dir_empty = not (os.path.isdir(media_dir) and os.listdir(media_dir))
    mv_home_config = {'media_dir': media_dir, 'media_dir_empty': media_dir_empty}
    return render_template(
        request, 'home.html', page='home', s=s, mv_home_config=mv_home_config, theme=s.get('theme', 'dark'),
        extra_css=_extra_css('portal'),
    )


# ───────────────────────────────────────────────────────
# MediaVault — read-only просмотр
# ───────────────────────────────────────────────────────


@pages_router.get('/mediavault/gallery')
async def mediavault_gallery_route(request: Request, user: dict = Depends(require_permission('view'))):
    """The gallery page. Serves the Vue SPA shell AT THIS URL — no redirect.

    Owner, 2026-11-08: «в прод должно уйти, что /mediavault/gallery открывает
    /mediavault/gallery», i.e. the canonical gallery address is `/mediavault/gallery`
    and the thing behind it is the Vue gallery. A redirect would leave the user
    (and every bookmark) on a second URL for the same screen, which is exactly
    what a canonical address is for.

    There is exactly ONE gallery address, this one, and exactly one route that
    serves it: the migration-era `/gallery-v2` / `/gallery-vue` routes are deleted
    rather than redirected (owner, 2026-11-08: «не нужно старые бесполезные URL»).
    A stale bookmark is a 404 — deliberately, because a compatibility alias is an
    address nobody re-checks.

    The vanilla-JS gallery that used to live at `/mediavault/gallery-legacy` is
    GONE (owner, pass 2: «у нас уже галерея v2, так что очищай»): its route,
    `templates/shared/gallery.html` and all of `static/legacy/` were removed, so
    `/mediavault/gallery-legacy` is now an ordinary 404.
    """
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='gallery', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault')
async def mediavault_route(request: Request, user: dict = Depends(require_permission('view'))):
    """MV SPA base. Redirect to trailing-slash URL (createWebHistory)."""
    return RedirectResponse('/mediavault/', status_code=303)


@pages_router.get('/mediavault/')
async def mediavault_spa_base(request: Request, user: dict = Depends(require_permission('view'))):
    """MV SPA base shell (catalog)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='comics', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault/search')
async def mediavault_search_route(request: Request, user: dict = Depends(require_permission('search'))):
    """MV Search SPA shell (D1: ContentSearch перенесён из CM)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='search', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault/new')
async def mediavault_new_route(request: Request, user: dict = Depends(require_permission('search'))):
    """MV Search-v2 SPA shell («что нового по тегу»). Same bundle and same perm as
    `/mediavault/search`: it is the same reader asking a different question, and a
    separate permission would be a second gate for one page pair."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='new', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault')
async def mediavault_route(request: Request, user: dict = Depends(require_permission('view'))):
    """MV SPA base. Redirect to trailing-slash URL (createWebHistory)."""
    return RedirectResponse('/mediavault/', status_code=303)


@pages_router.get('/mediavault/')
async def mediavault_spa_base(request: Request, user: dict = Depends(require_permission('view'))):
    """MV SPA base shell (catalog)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='comics', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault/search')
async def mediavault_search_route(request: Request, user: dict = Depends(require_permission('search'))):
    """MV Search SPA shell (D1: ContentSearch перенесён из CM)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='search', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault/new')
async def mediavault_new_route(request: Request, user: dict = Depends(require_permission('search'))):
    """MV Search-v2 SPA shell («что нового по тегу»). Same bundle and same perm as
    `/mediavault/search`: it is the same reader asking a different question, and a
    separate permission would be a second gate for one page pair."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='new', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
    )


@pages_router.get('/mediavault/comics')
async def mediavault_comics_route(request: Request, user: dict = Depends(require_permission('comics'))):
    """Comics SPA base. Redirect to trailing-slash URL (createWebHistory)."""
    return RedirectResponse('/mediavault/comics/', status_code=303)


@pages_router.get('/mediavault/comics/view')
async def mediavault_comics_view_route(request: Request, user: dict = Depends(require_permission('comics'))):
    """MV alias for the legacy reader → SPA comic (bookmark preservation)."""
    return RedirectResponse(_comics_view_redirect_url(request), status_code=303)


@pages_router.get('/mediavault/comics/{path:path}')
async def mediavault_comics_catchall(request: Request, path: str, user: dict = Depends(require_permission('comics'))):
    """SPA shell for /mediavault/comics/* deep links (200, not redirect)."""
    s = _get_settings()
    mv_role, mv_permissions = await _mv_shell_auth(request)
    return render_template(
        request, 'mediavault.html', page='mediavault', subview='comics', s=s,
        mv_role=mv_role, mv_permissions=mv_permissions,
        extra_css=_extra_css('mediavault'),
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
async def content_mgmt_tags_auto(request: Request, user: dict = Depends(require_permission('tag'))):
    """TagFetch Auto: SSE-поток поиска тегов."""
    s = _get_settings()
    return render_template(
        request, 'tagfetch/auto.html', page='tagfetch', subview='auto', s=s, cm_tab='auto',
    )


@pages_router.get('/content-mgmt/tags-manual')
async def content_mgmt_tags_manual(request: Request, user: dict = Depends(require_permission('tag'))):
    """TagFetch Manual: браузер файлов + ручной fetch тегов."""
    s = _get_settings()
    return render_template(
        request, 'tagfetch/manual.html', page='tagfetch', subview='manual', s=s, cm_tab='manual',
    )


@pages_router.get('/content-mgmt/tags-manage')
async def content_mgmt_tags_manage(request: Request, user: dict = Depends(require_permission('tag'))):
    """Tags management → Content Management SPA shell (tabs Files/Groups)."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s, extra_css=_extra_css('content-mgmt'))


@pages_router.get('/content-mgmt/tags-group')
async def content_mgmt_tags_group(request: Request, user: dict = Depends(require_permission('tag'))):
    """Tag groups/categories → Content Management SPA shell."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s, extra_css=_extra_css('content-mgmt'))


@pages_router.get('/content-mgmt/comics-edit')
async def content_mgmt_comics_edit(request: Request, user: dict = Depends(require_permission('comics-edit'))):
    """Comics editor → Content Management SPA shell."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s, extra_css=_extra_css('content-mgmt'))


@pages_router.get('/content-mgmt/')
async def content_mgmt_index(request: Request, user: dict = Depends(require_any_permission('tag', 'comics-edit'))):
    """Content Management SPA base (trailing slash for createWebHistory)."""
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s, extra_css=_extra_css('content-mgmt'))


@pages_router.get('/content-mgmt/{path:path}')
async def content_mgmt_catchall(request: Request, path: str, user: dict = Depends(require_any_permission('tag', 'comics-edit'))):
    """Content Management SPA deep links (200, not redirect — bookmarks stay).

    Only whitelisted live SPA routes get the shell; anything else is a 404
    (C6: dead URLs like /content-mgmt/search, /search-legacy, /comics-tags
    must NOT fall through to the SPA).
    """
    if path not in _LIVE_CM_SPA_PATHS:
        raise HTTPException(status_code=404, detail='Not Found')
    s = _get_settings()
    return render_template(request, 'content-mgmt.html', page='content-mgmt', s=s, extra_css=_extra_css('content-mgmt'))
