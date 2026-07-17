"""Декораторы аутентификации для Flask.

Экспорт: admin_required, auth_required, api_error_handler,
         _has_users, _invalidate_users_cache
"""

from functools import wraps

from flask import jsonify, session, request
from werkzeug.exceptions import HTTPException

from .helpers import log_error, log_debug, LOG_LEVEL

_has_users_cached = None  # None=unchecked, True/False=has users


def _invalidate_users_cache() -> None:
    """Сброс кэша проверки наличия пользователей."""
    global _has_users_cached
    _has_users_cached = None


def _has_users() -> bool:
    """Проверяет, есть ли в БД хотя бы один пользователь (с кэшированием)."""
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


def _auth_required():
    """Check if user is authenticated. Returns error response or None."""
    if not _has_users():
        return None
    if not session.get('authenticated'):
        return jsonify({'error': 'auth_required'}), 401
    return None


def _admin_required():
    """Check if user is authenticated AND has admin role. Returns error response or None."""
    auth = _auth_required()
    if auth:
        return auth
    if session.get('role') != 'admin':
        return jsonify({'error': 'forbidden', 'message': 'Admin role required'}), 403
    return None


def auth_required(f):
    """Decorator: require authentication for a route."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        auth = _auth_required()
        if auth:
            return auth
        return f(*args, **kwargs)
    return wrapper


def admin_required(f):
    """Decorator: require admin role for a route."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        auth = _admin_required()
        if auth:
            return auth
        return f(*args, **kwargs)
    return wrapper


def api_error_handler(f):
    """Decorator: catch exceptions in API routes, return consistent JSON error."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        try:
            return f(*args, **kwargs)
        except HTTPException:
            raise  # let Flask handle real HTTP errors (404, 403, etc.)
        except Exception as e:
            log_error('API error in %s: %s', f.__name__, e)
            if LOG_LEVEL == 'debug':
                import traceback
                log_debug('  Traceback:\n%s', traceback.format_exc())
            return jsonify({'error': str(e)}), 500
    return wrapper
