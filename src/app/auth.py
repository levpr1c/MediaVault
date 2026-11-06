"""Аутентификация для FastAPI: Depends-функции + exception handler.

Экспорт: require_auth, require_admin,
         _has_users, _has_users_sync, _invalidate_users_cache,
         _admin_required, _auth_required
"""

from __future__ import annotations

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .config import load_settings
from .logging_setup import get_logger

log = get_logger(__name__)

_has_users_cached = None  # None=unchecked, True/False=has users


def _invalidate_users_cache() -> None:
    """Сброс кэша проверки наличия пользователей."""
    global _has_users_cached
    _has_users_cached = None


async def _has_users() -> bool:
    """Проверяет, есть ли в БД хотя бы один пользователь (с кэшированием).

    Async-вариант для async-роутов и middleware (async session).
    Кэш общий с _has_users_sync.
    """
    global _has_users_cached
    if _has_users_cached is None:
        try:
            from .database import get_async_session
            async with get_async_session() as session:
                row = (await session.execute(text('SELECT COUNT(*) FROM users'))).one()
            _has_users_cached = bool(row and row[0] > 0)
        except Exception:
            return False
    return bool(_has_users_cached)


def _has_users_sync() -> bool:
    """Sync-вариант _has_users для legacy sync-кода.

    Используется sync-хелперами _auth_required/_admin_required и sync-роутом
    api_auth_status — там нет event loop. Кэш общий с async-вариантом.
    """
    global _has_users_cached
    if _has_users_cached is None:
        try:
            from .database import get_db
            db = get_db()
            row = db.execute('SELECT COUNT(*) FROM users').fetchone()
            db.close()
            _has_users_cached = bool(row and row[0] > 0)
        except Exception:
            return False
    return bool(_has_users_cached)


def _open_access_allowed() -> bool:
    """Разрешён ли открытый доступ при пустой таблице `users`.

    Ноль пользователей = открытый доступ — это удобство ЛИЧНОЙ установки: до
    завершения /setup аккаунта ещё нет, а локальному пользователю нужен API.
    На публичном развёртывании тот же гейт отдал бы анонимному клиенту роль
    admin на сетевом адресе, поэтому там он выключен: /api/* отвечает 401, а
    страницы по-прежнему уводит на /setup `auth_redirect` middleware.

    Единственный предикат на весь гейт — не разбрасывайте
    `deployment == 'personal'` по вызовам.
    """
    return load_settings().get('deployment', 'personal') == 'personal'


# ── FastAPI Depends-функции ──────────────────────────────


async def require_auth(request: Request) -> dict[str, str | bool]:
    """Depends: проверяет аутентификацию.

    Если пользователей нет — разрешает доступ без логина, но только при
    deployment == 'personal' (_open_access_allowed).
    Возвращает dict с user info или бросает HTTPException.
    """
    if not await _has_users():
        # F-22 (INFO): zero-user open-access gate — synthetic admin until first /setup.
        # ⚠ Only on a PERSONAL deployment (_open_access_allowed): on `public` the
        # same gate would auto-auth every anonymous caller as admin on a
        # network-reachable API. Pages are unaffected — auth_redirect_middleware
        # still 303s non-API paths to /setup while no users exist.
        # Do NOT remove this gate without replacing it with an explicit bootstrap flow.
        if not _open_access_allowed():
            log.debug(
                '[Auth] require_auth: has_users=False, deployment!=personal -> 401',
                path=request.url.path,
            )
            raise HTTPException(status_code=401, detail={'error': 'auth_required'})
        log.debug(
            '[Auth] require_auth: has_users=False (no users -> auto-auth as admin)',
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
        raise HTTPException(status_code=401, detail={'error': 'auth_required'})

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
    """Sync проверка аутентификации: возвращает None (OK) или JSONResponse (401)."""
    if not _has_users_sync():
        if _open_access_allowed():
            return None
        return JSONResponse(status_code=401, content={'error': 'auth_required'})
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

