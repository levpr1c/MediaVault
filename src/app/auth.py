"""Аутентификация для FastAPI: Depends-функции + exception handler.

Экспорт: require_auth, require_admin, api_error_handler,
         _has_users, _has_users_sync, _invalidate_users_cache,
         _admin_required, _auth_required
"""

from __future__ import annotations

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from .helpers import LOG_LEVEL, log_debug, log_debug_red, log_error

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


# ── FastAPI Depends-функции ──────────────────────────────


async def require_auth(request: Request) -> dict[str, str | bool]:
    """Depends: проверяет аутентификацию.

    Если пользователей нет — разрешает доступ без логина.
    Возвращает dict с user info или бросает HTTPException.
    """
    if not await _has_users():
        log_debug_red('[Auth] require_auth: path=%s, has_users=False (no users -> auto-auth as admin)', request.url.path)
        return {'authenticated': True, 'username': 'admin', 'role': 'admin'}

    session = request.session
    log_debug_red('[Auth] require_auth: path=%s, has_users=True, session_keys=%s, authenticated=%s, role=%s',
                  request.url.path, list(session.keys()),
                  session.get('authenticated'), session.get('role'))
    if not session.get('authenticated'):
        log_debug_red('[Auth] require_auth FAIL: path=%s session_keys=%s cookies=%s',
                      request.url.path, list(session.keys()),
                      dict(request.cookies).keys())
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
        log_debug_red('[Auth] require_admin: FORBIDDEN user=%s role=%s', user.get('username'), user.get('role'))
        raise HTTPException(status_code=403, detail={'error': 'forbidden', 'message': 'Admin role required'})

    return user


# ── Sync helpers для вызова внутри sync routes (misc.py, tagfetch.py) ──


def _auth_required(request: Request) -> None | JSONResponse:
    """Sync проверка аутентификации: возвращает None (OK) или JSONResponse (401)."""
    if not _has_users_sync():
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


# ── Exception handler для API-роутов ──────────────────────


async def api_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """Exception handler: ловит исключения в API-роутах, возвращает JSON."""
    log_error('API error in %s: %s', request.url.path, exc)
    if LOG_LEVEL == 'debug':
        import traceback
        log_debug('  Traceback:\n%s', traceback.format_exc())
    return JSONResponse(
        status_code=500,
        content={'error': 'internal_error' if LOG_LEVEL != 'debug' else str(exc)},
    )
