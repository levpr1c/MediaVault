"""Misc routes: settings, nhentai, ehentai, credentials, theme/effects, files_without_tags, find_originals, download_original.

Thin router: business logic lives in services/settings_ops.py and
services/download_original.py; background coroutine in tasks/find_originals.py.

Экспорт: misc_router
"""

import html
import json
import os
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from sqlalchemy import text

import credential_store

from .. import render_template
from .. import state as _state
from ..auth import _auth_required, require_admin, require_auth
from ..config import load_settings, save_settings
from ..database import _has_non_meta_tags, get_async_session
from ..i18n import LOCALE
from ..logging_setup import get_logger
from ..schemas import (
    CredentialBackendResponse,
    CredentialStatusResponse,
    FilesWithoutTagsResponse,
    FindOriginalsResponse,
    OkResult,
    SettingsUpdateResult,
)
from ..services.download_original import download_and_store_original
from ..services.settings_ops import (
    _SETUP_DEPLOYMENT_MODES,
    _THEME_MODES,
    apply_effects_level,
    apply_settings_update,
    normalize_effects_level,
)
from ..services.setup_ops import (
    SETUP_STATUS_BUSY,
    SETUP_STATUS_CREATED,
    SETUP_TOKEN_COOKIE,
    SETUP_TOKEN_FILENAME,
    clear_setup_token,
    client_is_direct_local,
    create_first_god,
    ensure_setup_token,
    setup_token_matches,
    supplied_setup_token,
)
from ..static_cache import app_extra_css
from ..tasks.find_originals import find_sample_originals_task

# `require_library_enumerate` is the SAME dependency `/api/gallery` holds
# (`view|tag|comics-edit|admin`, and its 403 body is the project's
# `{'error': 'forbidden'}`). Importing it keeps ONE set and ONE 403 shape;
# copying the tuple here would be a second answer to one question. No cycle:
# `routes/media.py` imports no router module, and this module already imports
# `routes/admin.py` at module level.
from .admin import require_permission
from .media import require_library_enumerate

log = get_logger(__name__)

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

# ── Setup token gate (2026-11-28) ──────────────────────────
#
# `POST /setup` is the one unauthenticated writer in the tree, and until now its
# only gate was "the `users` table is empty" — which proves nothing about WHO
# is calling. Any network client that reached a not-yet-configured instance
# (public/LAN bind, or `deployment: public` left over on a wiped DB) could
# create the god account. The fix is the setup token in `services/setup_ops.py`:
# a 192-bit secret generated server-side, printed to the log and written 0600
# next to the DB, so it is obtainable by whoever installs the machine and not by
# a random LAN client.
#
# Delivery to the browser form: the wizard posts `POST /setup` from the same
# origin with its own JSON body (`portal/setup/wizard.ts`), and the frontend is
# out of scope for this change. So `GET /setup?token=…` validates the token and
# drops an HttpOnly `setup_token` cookie scoped to `/setup`; the POST accepts
# that cookie, the body field `setup_token`, the `X-Setup-Token` header or
# `?token=`. One workflow stays token-free on purpose: a browser on the
# machine itself (loopback), i.e. the person installing. The LAN browser — the
# owner's phone — uses the URL with the token from the log/file.
#
# ⚠ 2026-11-29: «loopback» больше не значит «любой, кто пришёл с 127.0.0.1».
# Прокси на этой же машине приводит чужих клиентов как 127.0.0.1, поэтому
# локальным считается только ПРЯМОЕ соединение: сокет на loopback, НИ ОДНОГО
# заголовка прокси (`X-Forwarded-For` / `X-Real-IP` / `Forwarded` /
# `X-Forwarded-Host`) и Host — loopback-литерал. Всё прочее обязано
# предъявить токен. Правило живёт в `services/setup_ops.py`
# (`client_is_direct_local`), потому что тем же предикатом пользуется гейт
# синтетического админа в `auth.require_auth`.
_SETUP_TOKEN_COOKIE_MAX_AGE = 3600


def _setup_client_is_local(request: Request) -> bool:
    """Совместимость с прежним именем: локальность = ПРЯМОЕ локальное соединение."""
    return client_is_direct_local(request)


def _setup_token_required_page() -> HTMLResponse:
    """403 for a remote `GET /setup` that did not bring the token.

    Deliberately static HTML with no inline script/style: it is served before
    the app exists as a configured installation, and it must never echo the
    token (or the supplied value) back.
    """
    from .. import config

    path = os.path.join(config._DB_DIR, SETUP_TOKEN_FILENAME)
    body = (
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
        '<title>Setup token required</title></head><body>'
        '<h1>Setup token required</h1>'
        '<p>This instance has no accounts yet. Creating the first one requires '
        'the setup token, because an empty user table is not proof that the '
        'caller is the person installing the server.</p>'
        '<p>The token is in the server log (the <em>setup token generated</em> '
        'line) and in <code>' + html.escape(path) + '</code> (permissions 0600, '
        'readable only by the server user).</p>'
        '<p>Open <code>/setup?token=YOUR_TOKEN</code> in this browser.</p>'
        '</body></html>'
    )
    return HTMLResponse(body, status_code=403)


@misc_router.get('/setup')
async def setup_page(request: Request):
    """Первый запуск: страница создания god-аккаунта и базовых настроек.

    Remote callers must present the setup token (`?token=` or the cookie it
    sets). A DIRECT local connection (loopback socket, no proxy headers, loopback
    Host) and the in-process test transport are the installer and see the page
    directly. Either way the token is generated here on first use — the
    earliest point where it is actually needed and where "first start" has a
    reliable side effect even if nobody ever POSTs.
    """
    from ..auth import USERS_PRESENT, USERS_UNKNOWN, _users_state
    state = await _users_state()
    if state == USERS_PRESENT:
        # Gate closed: a leftover token file is dead weight and must not linger.
        clear_setup_token()
        return RedirectResponse('/login', status_code=303)
    if state == USERS_UNKNOWN:
        # БД недоступна: «пользователей нет» здесь означало бы «можно
        # создавать god-аккаунт», а это ложь.
        log.error('setup page: user table unreadable — refusing')
        return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})

    supplied = supplied_setup_token(request)
    is_local = _setup_client_is_local(request)
    if is_local:
        ensure_setup_token()
    elif not (supplied and setup_token_matches(supplied)):
        # Generate/log first so the person reading the server can retry.
        ensure_setup_token()
        log.warning('setup page refused: token missing or wrong', host=request.client.host if request.client else None)
        return _setup_token_required_page()

    s = load_settings()
    resp = render_template(request, 'setup.html', page='setup', s=s, theme=s.get('theme', 'dark'),
                           extra_css=app_extra_css('portal'))
    if supplied and not is_local:
        # The wizard's own fetch('/setup') carries no token field (frontend is
        # not part of this lane), so the validated secret rides a scoped cookie.
        resp.set_cookie(
            SETUP_TOKEN_COOKIE, supplied,
            max_age=_SETUP_TOKEN_COOKIE_MAX_AGE, path='/setup',
            httponly=True, samesite='lax',
            secure=request.url.scheme == 'https',
        )
    return resp


@misc_router.post('/setup')
async def setup_submit(request: Request):
    """Создание god-аккаунта + deployment/media_dir/API keys (только при пустой БД).

    Единственное легальное место создания god-роли: пишем напрямую в users
    (тот же ORM/session-путь, что и admin-эндпоинты, но без god-guard'а).

    Три инварианта (2026-11-28, живой отчёт владельца: полный рескан держал
    write-лок, INSERT ждал 30 с и падал 500-й, админа пришлось вставлять
    руками):

    * **Занятая БД — не 500.** `services/setup_ops.create_first_god` делает
      3 попытки по 20 с busy-wait с паузами 2/5 с (≈67 с worst case). Если не
      вышло — честный 503 `database_busy` («скан идёт, повторите»), и никакой
      строки в `users` при этом нет.
    * **Двойной submit не создаёт второго админа.** Проверка «таблица пуста»
      и INSERT — один statement (`WHERE NOT EXISTS`), поэтому две вкладки не
      могут обе увидеть пустую таблицу; проигравший получает redirect, а не
      ошибку.
    * **Ответ не врёт.** Ровно один смысл у каждого кода: 200/redirect —
      аккаунт существует; 503 — не существует; 400 — невалидный ввод.
    """
    from ..auth import USERS_PRESENT, USERS_UNKNOWN, _invalidate_users_cache, _users_state
    state = await _users_state()
    if state == USERS_PRESENT:
        # Не 404: «уже настроено» — нормальный исход второго submit'а
        # (двойной клик, вторая вкладка), а не ошибка. Middleware в обычном
        # случае уводит сюда же раньше; это defense-in-depth.
        clear_setup_token()
        return RedirectResponse('/login', status_code=303)
    if state == USERS_UNKNOWN:
        # БД недоступна — создавать аккаунт нельзя, но и «пользователей нет»
        # здесь неправда.
        log.error('setup submit: user table unreadable — refusing')
        return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})
    # Тело контролирует клиент: битый JSON и не-объект — 400, не 500. `null`
    # в username/password НЕ должен становиться строкой 'None' (str(None)).
    try:
        data = await request.json()
    except ValueError:
        return JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})

    # Token gate, BEFORE any write. The response is honest about which failure
    # it was: absent ≠ wrong, and neither is a 500. A DIRECT local connection
    # (loopback socket, no proxy headers, loopback Host) is the installer
    # (see the section above); everything else must present the token.
    if not _setup_client_is_local(request):
        ensure_setup_token()
        supplied_token = supplied_setup_token(request, data)
        if not setup_token_matches(supplied_token):
            error = 'setup_token_required' if supplied_token is None else 'setup_token_invalid'
            log.warning(
                'setup submit refused: token missing or wrong',
                error=error,
                host=request.client.host if request.client else None,
            )
            return JSONResponse(
                status_code=403,
                content={
                    'error': error,
                    'message': ('Creating the first account requires the setup token '
                                'printed in the server log and stored next to the database.'),
                },
            )

    username = str(data.get('username') or '').strip().lower()
    password = str(data.get('password') or '')
    if not username or len(password) < 8:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    deployment = data.get('deployment', 'personal')
    if deployment not in _SETUP_DEPLOYMENT_MODES:
        deployment = 'personal'

    from werkzeug.security import generate_password_hash

    from .admin import preset_permissions

    status = await create_first_god(username, generate_password_hash(password),
                                    preset_permissions('god'))
    if status == SETUP_STATUS_BUSY:
        # Аккаунта НЕТ. Говорим именно это, по-человечески, и просим повторить.
        log.warning('Setup blocked: database locked, god account not created', username=username)
        return JSONResponse(
            status_code=503,
            content={
                'error': 'database_busy',
                'message': ('The database is locked by a library scan, so your account '
                            'was not created. Wait for the scan to finish and submit again.'),
                'retry_after': 30,
            },
            headers={'Retry-After': '30'},
        )
    # кэш _has_users сбрасываем ДО любых падений ниже: аккаунт уже существует.
    _invalidate_users_cache()
    # Аккаунт существует → bootstrap-секрет больше не нужен никому. Удаляем
    # файл/лог-значение до сохранения настроек: сбой сохранения не должен
    # оставлять рабочий токен на диске.
    clear_setup_token()
    if status != SETUP_STATUS_CREATED:
        # Проиграли гонку второй вкладке/двойному клику — аккаунт создан не нами,
        # но он есть; «уже настроено» → туда же, куда и обычный успех.
        log.info('Setup already completed by another request', username=username)
        resp = RedirectResponse('/login', status_code=303)
        resp.delete_cookie(SETUP_TOKEN_COOKIE, path='/setup')
        return resp

    s = load_settings()
    s['deployment'] = deployment
    # `load_settings` материализовал `session_https_only` для ПРЕЖНЕГО режима
    # (на первом запуске — 'personal'), а ниже словарь сохраняется целиком.
    # Пересчитываем флаг вместе с deployment, иначе setup публичной установки
    # запишет False в settings.json и он навсегда перекроет вывод: cookie поедет
    # без `Secure`. Флаг — производное от deployment (config.load_settings).
    s['session_https_only'] = deployment == 'public'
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
    # Аккаунт УЖЕ создан и закоммичен, поэтому сбой сохранения настроек не
    # должен превращаться в 500: ответ «аккаунт создан» остаётся правдой, а
    # повтор запроса увёл бы на redirect и настройки не сохранились бы никогда.
    try:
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
    except Exception as e:  # noqa: BLE001 — see comment above; the account is already committed
        log.error('Setup: settings not saved after account creation', error=e)

    log.info('Setup complete: GOD account created', username=username, deployment=deployment)
    resp = JSONResponse({'ok': True, 'redirect': '/login'})
    resp.delete_cookie(SETUP_TOKEN_COOKIE, path='/setup')
    if lang in ('en', 'ru'):
        # F-21: SameSite=Lax всегда; Secure — когда https или session_https_only.
        secure = request.url.scheme == 'https' or bool(s.get('session_https_only', False))
        resp.set_cookie('mediavault_lang', lang, max_age=31536000, path='/',
                        samesite='lax', secure=secure)
    return resp


# ─── Settings ────────────────────────────────

# The keys that never leave the server for a non-admin. `secret_key` is in the list
# because it signs the session cookie: leaking it is not "revealing a config value",
# it is handing out the ability to mint `{"authenticated": true, "role": "god"}`.
#
# `credentials` is the one container for every SITE secret — `rule34.uid`/`.key`,
# `danbooru.login`/`.key`, `nhentai.key`, `ehentai.key` and
# `joyreactor.username`/`.password` — so covering that one key covers the whole
# settings-file surface that embeds cookies/keys (`config.py`, `_PER_SITE` in
# `api_set_credential_backend` below). `metrics_token` is the Prometheus scrape
# bearer. `plugin_credentials` is a persisted leftover of the deleted plugin layer
# (still written and edited, so it stays in the redaction tuple).
#
# `proxy_url` used to be missing even though `config.resolve_proxy_url` documents
# that the URL may carry credentials (`socks5h://user:secret@host:1080`), so a
# `settings`-permission user could read the proxy password straight out of the
# JSON API or the HTML page's `data-settings`. It cannot simply be dropped —
# the page needs to know whether a proxy is configured — so it is REDACTED below.
_SETTINGS_SECRET_KEYS = ('secret_key', 'credentials', 'plugin_credentials', 'metrics_token')


def _redact_proxy_url(value: object) -> str:
    """Structural form of a proxy URL: ``scheme://host[:port]``, userinfo dropped.

    The settings file is the only place the outbound proxy can live
    (`config.resolve_proxy_url`), and it may embed a username and password. A
    non-admin projection keeps enough for a UI to say "configured" without
    handing out the credential. Anything unparseable collapses to ``''`` — a
    value we cannot describe is a value we must not echo.
    """
    text = str(value or '').strip()
    if not text:
        return ''
    try:
        parts = urlsplit(text)
        host = parts.hostname or ''
    except ValueError:
        return ''
    if not host:
        return ''
    try:
        port = parts.port
    except ValueError:
        port = None
    scheme = (parts.scheme or 'http').lower()
    return f'{scheme}://{host}:{port}' if port else f'{scheme}://{host}'


def _non_admin_settings(s: dict) -> dict:
    """The non-admin projection: secrets removed, `proxy_url` redacted.

    ONE function for both surfaces — `/api/settings` and the `/settings` page —
    because they used to answer the question differently and only one of the
    answers was safe. `proxy_configured` is explicit so redacting the URL does
    not erase the only fact the page can act on.
    """
    projected = {k: v for k, v in s.items() if k not in _SETTINGS_SECRET_KEYS}
    projected['proxy_url'] = _redact_proxy_url(s.get('proxy_url'))
    projected['proxy_configured'] = bool(str(s.get('proxy_url') or '').strip())
    return projected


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
    return _non_admin_settings(s)


@misc_router.get('/settings')
async def settings_page(request: Request, user: dict = Depends(require_permission('settings'))):
    """Настройки приложения: вкладки Appearance / API Keys / Database / Account."""
    s = _settings_for(request, load_settings())
    theme = s.get('theme', 'dark')
    username = request.session.get('username', '')
    return render_template(request, 'settings.html', page='settings', theme=theme, s=s,
                           username=username,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False),
                           extra_css=app_extra_css('settings'))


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
async def api_files_without_tags(request: Request, user: dict = Depends(require_library_enumerate())):
    """Строки `files` без единого НЕ-meta тега.

    Гейт — `require_library_enumerate()`, тот же, что у `/api/gallery`: этот
    ответ перечисляет ВСЮ библиотеку (путь, имя, тип, теги, размеры одной строки
    на каждый файл), поэтому вопрос у него ровно один и тот же — «дай список
    библиотеки». До правки здесь стоял `require_auth`: аккаунт без `view`/`tag`/
    `comics-edit`/`admin` (например, только `search`) получал полный список
    строк, обходя гейт перечисления, который уже несли `/api/gallery` и
    теггер (codex-security MEDIUM, 2026-11-29).

    Живых вызывающих у эндпоинта НЕТ: теггер (`content-mgmt`, `tag`) перестал
    его звать — его счётчик «Без тегов» теперь спрашивает `/api/gallery?
    untagged=true&comics_scope=exclude&per_page=1`, потому что этот эндпоинт
    ничего не фильтрует и считал страницы комиксов. Значит расширения чьих-то
    прав правка не отнимает: единственные аккаунты, которые могли его звать,
    — те же, кому перечисление и так разрешено.
    """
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
    log.info('find-originals: starting background task', task_id=task_id)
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
    log.info('find-originals: cancelled task', task_id=task_id)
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
    # Post identity, when the caller already has it from the md5 lookup that
    # produced this URL. Absent stays absent: a NULL `post_date` costs the
    # "what's new" watermark one sample, a fabricated one costs it correctness.
    result = await download_and_store_original(
        md5, file_url, source, tags,
        post_id=data.get('post_id'),
        post_date=data.get('post_date', data.get('created_at')))
    if 'error' in result:
        return JSONResponse(status_code=400, content={'error': result['error']})
    return result
