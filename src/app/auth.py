"""Аутентификация для FastAPI: Depends-функции + exception handler.

Экспорт: require_auth, require_admin,
         _has_users, _has_users_sync, _invalidate_users_cache,
         _admin_required, _auth_required
"""

from __future__ import annotations

import contextlib

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .config import load_settings
from .logging_setup import get_logger

log = get_logger(__name__)

#: Состояния таблицы `users` — их ТРИ, а не два.
#:
#: `unknown` = «БД недоступна». Прежний bool-контракт (`_has_users()`)
#: схлопывал отказ БД в «пользователей нет», а «пользователей нет» открывало
#: синтетического админа: отказ базы выглядел как приглашение. Теперь
#: состояние трёхзначное, и `unknown` всегда ЗАКРЫВАЕТ доступ (503).
USERS_PRESENT = 'present'
USERS_ABSENT = 'absent'
USERS_UNKNOWN = 'unknown'

_has_users_cached = None  # None=unchecked, True/False=has users


def _invalidate_users_cache() -> None:
    """Сброс кэша проверки наличия пользователей."""
    global _has_users_cached
    _has_users_cached = None


async def _query_users_state() -> str:
    """Прочитать таблицу `users` (с кэшем): present | absent | unknown.

    `unknown` означает «БД недоступна»: такой ответ обязан закрывать доступ,
    а не открывать синтетического админа. Состояние НЕ кэшируется — падение
    базы не должно залипать до перезапуска.
    """
    global _has_users_cached
    if _has_users_cached is not None:
        # Решение уже принято (True/False). 'unknown' сюда не попадает.
        return USERS_PRESENT if _has_users_cached else USERS_ABSENT
    try:
        from .database import get_async_session
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT COUNT(*) FROM users'))).one()
    except Exception:
        log.error('users table unreadable — access denied until the database recovers')
        return USERS_UNKNOWN
    _has_users_cached = bool(row and row[0] > 0)
    return USERS_PRESENT if _has_users_cached else USERS_ABSENT


async def _users_state() -> str:
    """'present' | 'absent' | 'unknown' — треугольник вместо bool.

    Обёртка над `_query_users_state()`, которая уважает подмену bool-API:
    тесты открывают «окно нулевых пользователей» именно подменой `_has_users`,
    и гейт обязан смотреть туда же, иначе тест пиновал бы не тот путь.
    """
    if _has_users is not _HAS_USERS_IMPL:
        return USERS_PRESENT if await _has_users() else USERS_ABSENT
    return await _query_users_state()


async def _has_users() -> bool:
    """Проверяет, есть ли в БД хотя бы один пользователь (с кэшированием).

    Async-вариант для async-роутов и middleware (async session).
    Ложь = «пользователей нет» ИЛИ «БД недоступна»; различие живёт в
    `_users_state()`.

    Кэш общий с _has_users_sync.
    """
    return await _query_users_state() == USERS_PRESENT


def _query_users_state_sync() -> str:
    """Sync-вариант `_query_users_state` для legacy sync-кода.

    Используется sync-хелперами _auth_required/_admin_required и sync-роутом
    api_auth_status — там нет event loop. Кэш общий с async-вариантом.
    """
    global _has_users_cached
    if _has_users_cached is not None:
        return USERS_PRESENT if _has_users_cached else USERS_ABSENT
    db = None
    try:
        from .database import get_db
        db = get_db()
        row = db.execute('SELECT COUNT(*) FROM users').fetchone()
    except Exception:
        log.error('users table unreadable — access denied until the database recovers')
        return USERS_UNKNOWN
    finally:
        if db is not None:
            with contextlib.suppress(Exception):
                db.close()
    _has_users_cached = bool(row and row[0] > 0)
    return USERS_PRESENT if _has_users_cached else USERS_ABSENT


def _users_state_sync() -> str:
    """Sync-вариант `_users_state` (уважает подмену bool-API)."""
    if _has_users_sync is not _HAS_USERS_SYNC_IMPL:
        return USERS_PRESENT if _has_users_sync() else USERS_ABSENT
    return _query_users_state_sync()


def _has_users_sync() -> bool:
    """Sync-вариант _has_users для legacy sync-кода.

    Ложь = «пользователей нет» ИЛИ «БД недоступна» (см. `_users_state_sync`).
    """
    return _query_users_state_sync() == USERS_PRESENT


#: Ссылки на исходные реализации bool-API. Нужны, чтобы треугольник
#: `_users_state()` уважал подмену `_has_users` в тестах: иначе подмена
#: открывала бы одно окно, а гейт смотрел бы в другое.
_HAS_USERS_IMPL = _has_users
_HAS_USERS_SYNC_IMPL = _has_users_sync


def _open_access_allowed() -> bool:
    """Разрешён ли открытый доступ при пустой таблице `users`.

    Ноль пользователей = открытый доступ — это удобство ЛИЧНОЙ установки: до
    завершения /setup аккаунта ещё нет, а локальному пользователю нужен API.
    На публичном развёртывании тот же гейт отдал бы анонимному клиенту роль
    admin на сетевом адресе, поэтому там он выключен: /api/* отвечает 401, а
    страницы по-прежнему уводит на /setup `auth_redirect` middleware.

    ⚠ С 2026-11-29 «открытый доступ» сузился: синтетический админ выдаётся
    не всем, а только тому, кто доказал личность установщика (токен установки)
    либо пришёл по ПРЯМОМУ локальному соединению без следов прокси. Остальные
    получают 503 `setup_required`. `_open_access_allowed()` остаётся вторым
    предикатом: на `public` развёртывании синтетического админа нет вовсе.

    Единственный предикат на весь гейт — не разбрасывайте
    `deployment == 'personal'` по вызовам.
    """
    return load_settings().get('deployment', 'personal') == 'personal'


def _installer_proven(request: Request) -> bool:
    """Доказал ли звонящий, что он ставит этот сервер?

    Два канала:

    * **Токен установки** — тот же, что у `POST /setup` (тело, заголовок
      `X-Setup-Token`, cookie или `?token=`). Это единственный канал для
      любого удалённого клиента.
    * **Прямое локальное соединение** — сокет на loopback, НИ ОДНОГО
      заголовка прокси (`X-Forwarded-For` / `X-Real-IP` / `Forwarded` /
      `X-Forwarded-Host`) и Host — loopback-литерал. Наивная проверка
      «пир — 127.0.0.1» не годится: прокси на этой же машине приводит
      любого клиента как 127.0.0.1.
    """
    from .services.setup_ops import client_is_direct_local, setup_token_proven

    if setup_token_proven(request):
        return True
    return client_is_direct_local(request)


# ── FastAPI Depends-функции ──────────────────────────────


async def require_auth(request: Request) -> dict[str, str | bool]:
    """Depends: проверяет аутентификацию.

    Окно нулевых пользователей (до первого /setup) — это НЕ «синтетический
    админ для всех». Власть в этом окне выдаётся только тому, кто доказал
    личность установщика: токеном установки или прямым локальным соединением
    без следов прокси. Всё остальное получает 503 `setup_required`, а не
    admin. Отказ БД (состояние `unknown`) — тоже 503, никогда admin.
    """
    state = await _users_state()
    if state == USERS_UNKNOWN:
        log.error(
            '[Auth] require_auth: user table unreadable -> 503',
            path=request.url.path,
        )
        raise HTTPException(status_code=503, detail='auth_unavailable')
    if state == USERS_ABSENT:
        # F-22 (INFO): zero-user open-access gate — synthetic admin until first /setup.
        # ⚠ Since 2026-11-29 the gate is no longer "the table is empty": the
        # synthetic admin goes only to a caller that proved installer identity
        # (setup token) or came in over a verified-direct loopback connection.
        # A network client gets 503 `setup_required` instead of admin.
        # Do NOT remove this gate without replacing it with an explicit bootstrap flow.
        if not _open_access_allowed():
            log.debug(
                '[Auth] require_auth: has_users=False, deployment!=personal -> 401',
                path=request.url.path,
            )
            raise HTTPException(status_code=401, detail='auth_required')
        if not _installer_proven(request):
            log.warning(
                '[Auth] require_auth: bootstrap window without installer proof -> 503',
                path=request.url.path,
                host=request.client.host if request.client else None,
            )
            raise HTTPException(status_code=503, detail='setup_required')
        log.debug(
            '[Auth] require_auth: has_users=False, installer proven (auto-auth as admin)',
            path=request.url.path,
        )
        return {'authenticated': True, 'username': 'admin', 'role': 'admin'}

    session = request.session
    log.debug(
        '[Auth] require_auth: has_users=True',
        path=request.url.path,
        session_keys=list(session.keys()),
        authenticated=session.get('authenticated'),
        role=session.get('role'),
    )
    if not session.get('authenticated'):
        log.debug(
            '[Auth] require_auth FAIL',
            path=request.url.path,
            session_keys=list(session.keys()),
            cookies=dict(request.cookies).keys(),
        )
        raise HTTPException(status_code=401, detail='auth_required')

    return {
        'authenticated': True,
        'username': session.get('username', ''),
        'role': session.get('role', 'user'),
    }


async def require_admin(request: Request) -> dict[str, str | bool]:
    """Depends: проверяет admin роль.

    Использование: Depends(require_admin) — вызывает require_auth.
    """
    user = await require_auth(request)

    if not user.get('authenticated'):
        raise HTTPException(status_code=401, detail={'error': 'auth_required'})

    if user.get('role') not in ('admin', 'god'):
        log.debug(
            '[Auth] require_admin: FORBIDDEN',
            user=user.get('username'),
            role=user.get('role'),
        )
        raise HTTPException(status_code=403, detail={'error': 'forbidden', 'message': 'Admin role required'})

    return user


# ── Sync helpers для вызова внутри sync routes (misc.py, tagfetch.py) ──


def _auth_required(request: Request) -> None | JSONResponse:
    """Sync проверка аутентификации: возвращает None (OK) или JSONResponse (401/503).

    В отличие от `require_auth`, синхронный гейт НИКОГДА не выдаёт прав:
    он только спрашивает «есть ли сессия», а роль читает `_admin_required` из
    сессии (в окне нулевых пользователей там пусто → 403). Поэтому
    «открытый доступ» здесь — это чтение редактированных настроек и
    косметическая запись, а не админ, и сужать его до токена установки
    незачем. Отказ БД (`unknown`) закрывает и его.
    """
    state = _users_state_sync()
    if state == USERS_UNKNOWN:
        # БД недоступна — закрываем, а не открываем.
        return JSONResponse(status_code=503, content={'error': 'auth_unavailable'})
    if state == USERS_ABSENT:
        if not _open_access_allowed():
            return JSONResponse(status_code=401, content={'error': 'auth_required'})
        return None
    session = request.session
    if not session.get('authenticated'):
        return JSONResponse(status_code=401, content={'error': 'auth_required'})
    return None


def _admin_required(request: Request) -> None | JSONResponse:
    """Sync проверка admin роли: возвращает None (OK) или JSONResponse (401/403)."""
    err = _auth_required(request)
    if err:
        return err
    session = request.session
    if session.get('role') not in ('admin', 'god'):
        return JSONResponse(status_code=403, content={'error': 'forbidden', 'message': 'Admin role required'})
    return None

