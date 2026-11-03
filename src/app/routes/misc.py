"""Misc routes: similar, settings, nhentai, ehentai, credentials, theme/effects, files_without_tags, find_originals, download_original.

Thin router: business logic lives in services/settings_ops.py and
services/download_original.py; background coroutine in tasks/find_originals.py.

Экспорт: misc_router
"""

import json
import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text

import credential_store

from .. import render_template
from .. import state as _state
from ..auth import _auth_required, require_admin, require_auth
from ..config import load_settings, save_settings
from ..database import _has_non_meta_tags, get_async_session
from ..helpers import (
    log_debug,
    log_debug_red,
    log_error,
    log_info,
    log_info_green,
)
from ..i18n import LOCALE
from ..schemas import (CredentialBackendResponse, CredentialStatusResponse, FilesWithoutTagsResponse,
                       FindOriginalsResponse, OkResult, SettingsUpdateResult)
from ..services.download_original import download_and_store_original
from ..services.settings_ops import (
    _SETUP_DEPLOYMENT_MODES,
    _THEME_MODES,
    apply_effects_level,
    apply_settings_update,
    normalize_effects_level,
)
from ..tasks.find_originals import find_sample_originals_task
from .admin import require_permission

misc_router = APIRouter()


# ─── Setup (first run, D5) ──────────────────────────
#
# Первый запуск: пользователей в БД нет, middleware уводит все страницы на
# /setup. Здесь создаётся ЕДИНСТВЕННЫЙ god-аккаунт (D7: god не назначается
# через admin API) + выбирается deployment mode + media_dir + API keys.
# После успешного setup gate _has_users() закрывается — вход обязателен.

_SETUP_PER_SITE_KEYS = {
    'rule34': ['uid', 'key'],
    'danbooru': ['login', 'key'],
    'nhentai': ['key'],
    'ehentai': ['key'],
    'joyreactor': ['username', 'password'],
}


@misc_router.get('/setup')
async def setup_page(request: Request):
    """Первый запуск: страница создания god-аккаунта и базовых настроек."""
    from ..auth import _has_users
    if await _has_users():
        return RedirectResponse('/login', status_code=303)
    s = load_settings()
    return render_template(request, 'setup.html', page='setup', s=s, theme=s.get('theme', 'dark'))


@misc_router.post('/setup')
async def setup_submit(request: Request):
    """Создание god-аккаунта + deployment/media_dir/API keys (только при пустой БД).

    Единственное легальное место создания god-роли: пишем напрямую в users
    (тот же ORM/session-путь, что и admin-эндпоинты, но без god-guard'а).
    """
    from ..auth import _has_users, _invalidate_users_cache
    if await _has_users():
        return JSONResponse(status_code=404, content={'error': 'already_setup'})
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})

    username = str(data.get('username', '')).strip().lower()
    password = str(data.get('password', ''))
    if not username or len(password) < 8:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    deployment = data.get('deployment', 'personal')
    if deployment not in _SETUP_DEPLOYMENT_MODES:
        deployment = 'personal'

    from werkzeug.security import generate_password_hash

    from .admin import preset_permissions

    async with get_async_session() as session:
        taken = (await session.execute(
            text('SELECT 1 FROM users WHERE username = :u'), {'u': username})).fetchone()
        if taken:
            return JSONResponse(status_code=400, content={'error': 'username_taken'})
        await session.execute(
            text('INSERT INTO users (username, password_hash, role, permissions) '
                 'VALUES (:u, :p, :role, :perms)'),
            {'u': username, 'p': generate_password_hash(password),
             'role': 'god', 'perms': preset_permissions('god')},
        )
        await session.commit()

    s = load_settings()
    s['deployment'] = deployment
    media_dir = str(data.get('media_dir') or '').strip()
    if media_dir:
        s['media_dir'] = os.path.expanduser(media_dir)
    theme = data.get('theme')
    if theme in ('dark', 'light'):
        s['theme'] = theme
    raw_level = data.get('effects_level')
    if raw_level is not None:
        try:
            level = int(raw_level)
        except (TypeError, ValueError):
            level = 3
        s['effects_level'] = max(0, min(3, level))
    lang = data.get('lang')
    creds = data.get('credentials')
    if isinstance(creds, dict):
        s.setdefault('credentials', {})
        for site, fields in _SETUP_PER_SITE_KEYS.items():
            site_data = creds.get(site)
            if not isinstance(site_data, dict):
                continue
            for f in fields:
                val = str(site_data.get(f) or '').strip()
                if val:
                    s['credentials'].setdefault(site, {})[f] = val
    save_settings(s)
    # In-place sync ОБОИХ словарей (см. settings_ops): rebind роняет
    # from-import ссылки в admin/dedup/tags/scan (симптом: 'no media_dir'
    # сразу после setup без рестарта сервера).
    fresh = load_settings()
    _state.settings.clear()
    _state.settings.update(fresh)
    app_settings = request.app.state.settings
    if isinstance(app_settings, dict):
        app_settings.clear()
        app_settings.update(fresh)

    _invalidate_users_cache()
    log_info_green('Setup complete: GOD account "%s" created (deployment=%s)', username, deployment)
    resp = JSONResponse({'ok': True, 'redirect': '/login'})
    if lang in ('en', 'ru'):
        # F-21: SameSite=Lax всегда; Secure — когда https или session_https_only.
        secure = request.url.scheme == 'https' or bool(s.get('session_https_only', False))
        resp.set_cookie('mediavault_lang', lang, max_age=31536000, path='/',
                        samesite='lax', secure=secure)
    return resp


# ── Similar ───────────────────────────────────


@misc_router.get('/similar')
async def similar_page(request: Request):
    """Похожие изображения по пересечению тегов."""
    s = load_settings()
    return render_template(request, 'similar.html', page='similar', s=s)


# ─── Settings ────────────────────────────────

# The keys that never leave the server for a non-admin. `secret_key` is in the list
# because it signs the session cookie: leaking it is not "revealing a config value",
# it is handing out the ability to mint `{"authenticated": true, "role": "god"}`.
_SETTINGS_SECRET_KEYS = ('secret_key', 'credentials', 'plugin_credentials', 'metrics_token')


def _settings_for(request: Request, s: dict) -> dict:
    """The settings object this caller is allowed to see.

    ONE filter, because there used to be two answers to that question and only one of
    them was safe: `/api/settings` redacted these keys for non-admins while the
    `/settings` PAGE handed the whole object to `templates/settings.html:12`, which
    dumps it into `data-settings`. The default `user` role preset carries the
    `settings` permission (`config.py:208`), so any logged-in user could read every
    booru API key, the joyreactor password and the session signer out of the HTML —
    and then forge a god cookie. The two paths now ask the same function.
    """
    if request.session.get('role') in ('admin', 'god'):
        return s
    return {k: v for k, v in s.items() if k not in _SETTINGS_SECRET_KEYS}


@misc_router.get('/settings')
async def settings_page(request: Request, user: dict = Depends(require_permission('settings'))):
    """Настройки приложения: вкладки Appearance / API Keys / Database / Account."""
    s = _settings_for(request, load_settings())
    theme = s.get('theme', 'dark')
    username = request.session.get('username', '')
    return render_template(request, 'settings.html', page='settings', theme=theme, s=s,
                           username=username,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))


# ─── API: Settings ───────────────────────────


@misc_router.get('/api/settings', response_model=dict)
async def api_settings_get(request: Request):
    """GET — вернуть настройки (любому авторизованному; admin-гейт снят в D6).

    F-1: не-админ не получает секреты (secret_key/credentials/plugin_credentials);
    админ видит полные настройки — панель API-ключей читает credentials отсюда.
    """
    auth = _auth_required(request)
    if auth:
        return auth
    return _settings_for(request, load_settings())


@misc_router.post('/api/settings', response_model=SettingsUpdateResult)
async def api_settings_post(request: Request):
    """POST — обновить указанные поля настроек.

    Доступно всем авторизованным. Не-админ может менять только косметические
    поля (_USER_EDITABLE_SETTINGS_KEYS); admin-only поля из его payload
    отбрасываются, а не применяются.
    """
    auth = _auth_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    is_admin = request.session.get('role') in ('admin', 'god')
    return apply_settings_update(data, is_admin=is_admin)


# ─── NHentai / E-Hentai ──────────────────────


@misc_router.get('/api/nhentai/search', response_model=dict)
async def api_nhentai_search(request: Request, user: dict = Depends(require_auth)):
    query = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    if not query:
        return JSONResponse(status_code=400, content={'error': 'no query'})
    from backends import search_tags
    log_debug('[NHentai API] search: query="%s" page=%d', query, page)
    result = await search_tags('nhentai', query, page, load_settings())
    n = len(result.get('results', []))
    total = result.get('total', 0)
    log_debug('[NHentai API] search: %d results, %d total for query="%s"', n, total, query)
    if result.get('error'):
        log_debug_red('[NHentai API] search ERROR: %s', result['error'])
    return result


@misc_router.get('/api/ehentai/gallery', response_model=dict)
async def api_ehentai_gallery(request: Request, user: dict = Depends(require_auth)):
    """Get E-Hentai gallery metadata via official API (gdata method)."""
    gid = (request.query_params.get('gid') or '').strip()
    token = (request.query_params.get('token') or '').strip()
    if not gid or not token:
        return JSONResponse(status_code=400, content={'error': 'Missing gid or token'})
    from backends.api_raw import ApiRawBackend
    backend = ApiRawBackend()
    result = await backend._fetch_ehentai(f'{gid}:{token}', load_settings())
    return result


# ── API: Credentials ─────────────────────────


@misc_router.get('/api/credential_status', response_model=CredentialStatusResponse)
async def api_credential_status(request: Request, user: dict = Depends(require_auth)):
    """Вернуть текущий бэкенд хранения API-ключей."""
    active = _state.credential_store.name() if _state.credential_store else 'plain'
    available = ['KeyringStore', 'plain']
    return {'active': active, 'available': available}


@misc_router.post('/api/set_credential_backend', response_model=CredentialBackendResponse)
async def api_set_credential_backend(request: Request, user: dict = Depends(require_admin)):
    """Сменить бэкенд хранения ключей."""
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    name = data.get('backend', '')
    _PER_SITE = [('rule34', ['uid', 'key']), ('danbooru', ['login', 'key']), ('nhentai', ['key']), ('ehentai', ['key']), ('joyreactor', ['username', 'password'])]
    if name == 'KeyringStore':
        ks = credential_store.KeyringStore()
        if not ks.is_available():
            return JSONResponse(status_code=400, content={'error': 'KeyringStore not available', 'current': _state.credential_store.name() if _state.credential_store else 'plain'})
        s = load_settings()
        for site, keys in _PER_SITE:
            site_cred = s.get('credentials', {}).get(site, {})
            for k in keys:
                v = site_cred.get(k, '')
                if v:
                    ks.set(f'api:{site}:{k}', v)
        _state.credential_store = ks
        s['credential_backend'] = 'KeyringStore'
        save_settings(s)
        return {'ok': True, 'current': 'KeyringStore'}
    elif name == 'plain':
        s = load_settings()
        if _state.credential_store:
            cred = s.setdefault('credentials', {})
            for site, keys in _PER_SITE:
                for k in keys:
                    v = _state.credential_store.get(f'api:{site}:{k}')
                    if v:
                        cred.setdefault(site, {})[k] = v
        _state.credential_store = None
        s['credential_backend'] = 'plain'
        save_settings(s)
        return {'ok': True, 'current': 'plain'}
    return JSONResponse(status_code=400, content={'error': 'unknown backend'})


# ── API: Theme / Effects ─────────────────────


def _sync_settings_state(request: Request) -> None:
    """Refresh the two settings holders IN PLACE — never rebind.

    Десятки модулей держат `from ..state import settings`, поэтому
    `_state.settings = load_settings()` навсегда оставляет их со старым dict
    (симптом: 'no media_dir' сразу после setup, без рестарта). Регрессия уже
    ловилась трижды: /setup, apply_settings_update, /api/theme + /api/effects.
    """
    fresh = load_settings()
    _state.settings.clear()
    _state.settings.update(fresh)
    app_settings = request.app.state.settings
    if isinstance(app_settings, dict):
        app_settings.clear()
        app_settings.update(fresh)


@misc_router.post('/api/theme', response_model=OkResult)
async def api_theme(request: Request, user: dict = Depends(require_auth)):
    """Переключение темы."""
    data = await request.json()
    if not data or data.get('theme') not in _THEME_MODES:
        return JSONResponse(status_code=400, content={'error': 'invalid_setting_value'})
    s = load_settings()
    s['theme'] = data['theme']
    save_settings(s)
    _sync_settings_state(request)
    return {'ok': True}


@misc_router.post('/api/effects', response_model=OkResult)
async def api_effects(request: Request, user: dict = Depends(require_auth)):
    """Уровень визуальных эффектов 0..3; legacy {effects: bool} переводится в уровень."""
    data = await request.json()
    if not data or not ('effects_level' in data or 'effects' in data):
        return JSONResponse(status_code=400, content={'error': 'invalid_setting_value'})
    s = load_settings()
    apply_effects_level(s, normalize_effects_level(data, s))
    save_settings(s)
    _sync_settings_state(request)
    return {'ok': True}


# ── Files Without Real Tags ──


@misc_router.get('/api/content-mgmt/files-without-tags', response_model=FilesWithoutTagsResponse)
async def api_files_without_tags(request: Request, user: dict = Depends(require_auth)):
    async with get_async_session() as session:
        rows = (await session.execute(text("SELECT path, name, type, COALESCE(tags,'') as tags, width, height, mtime FROM files ORDER BY name ASC"))).fetchall()
        result = []
        for path, name, ftype, tags, width, height, mtime in rows:
            if not _has_non_meta_tags(tags):
                result.append({'path': path, 'name': name, 'type': ftype, 'tags': tags, 'width': width, 'height': height, 'mtime': mtime})
        return {'ok': True, 'files': result}


# ── Find Originals (sample_XXX → MD5 → booru API) ──


@misc_router.post('/api/find-originals', response_model=FindOriginalsResponse)
async def api_find_originals(request: Request, user: dict = Depends(require_admin)):
    async with _state.find_originals_lock:
        _state.find_originals_task_counter += 1
        task_id = str(_state.find_originals_task_counter)
    log_info('find-originals: starting background task %s', task_id)
    _state.spawn_task('find-originals', find_sample_originals_task(task_id))
    return {'ok': True, 'task_id': task_id}


@misc_router.get('/api/find-originals-progress/{task_id}', response_model=dict)
async def api_find_originals_progress(task_id: str, request: Request, user: dict = Depends(require_admin)):
    async with _state.find_originals_lock:
        p = _state.find_originals_progress.get(task_id)
        if p is None:
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        return {k: p[k] for k in p}


@misc_router.post('/api/find-originals-cancel/{task_id}')
async def api_find_originals_cancel(task_id: str, request: Request, user: dict = Depends(require_admin)):
    async with _state.find_originals_lock:
        p = _state.find_originals_progress.get(task_id)
        if p is None:
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        p['status'] = 'cancelled'
    log_info('find-originals: cancelled task %s', task_id)
    return {'ok': True}


# ── Download Original ────────────────────────


@misc_router.post('/api/download-original')
async def api_download_original(request: Request, user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'invalid json'})
    md5 = data.get('md5', '')
    file_url = data.get('file_url', '')
    source = data.get('source', '')
    tags = data.get('tags', [])
    if not md5 or not file_url:
        return JSONResponse(status_code=400, content={'error': 'md5 and file_url required'})
    result = await download_and_store_original(md5, file_url, source, tags)
    if 'error' in result:
        return JSONResponse(status_code=400, content={'error': result['error']})
    return result
