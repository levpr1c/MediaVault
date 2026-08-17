"""Auth routes: login, logout, set_password, change_username, auth_status.

Экспорт: auth_router
"""

import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text
from werkzeug.security import check_password_hash, generate_password_hash

from ..auth import _has_users, _has_users_sync, require_auth
from ..database import get_async_session

auth_router = APIRouter()


@auth_router.get('/api/auth_status')
async def api_auth_status(request: Request):
    if not _has_users_sync():
        return {'authenticated': True, 'password_set': False}
    authenticated = bool(request.session.get('authenticated'))
    role: str | None = None
    permissions: dict[str, object] | None = None
    if authenticated:
        user_id = request.session.get('user_id')
        if user_id is not None:
            try:
                async with get_async_session() as session:
                    row = (
                        await session.execute(
                            text('SELECT role, permissions FROM users WHERE id = :uid'),
                            {'uid': user_id},
                        )
                    ).fetchone()
                    if row:
                        role = row[0]
                        perms_raw = row[1]
                        if perms_raw:
                            try:
                                permissions = json.loads(perms_raw)
                            except (json.JSONDecodeError, TypeError):
                                permissions = None
            except Exception:
                pass
    return {
        'authenticated': authenticated,
        'password_set': True,
        'username': request.session.get('username') if authenticated else None,
        'role': role,
        'permissions': permissions,
    }


@auth_router.post('/api/login')
async def api_login(request: Request):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    if not await _has_users():
        return JSONResponse(status_code=400, content={'error': 'no_users'})
    username = data.get('username', '').strip().lower()
    password = data.get('password', '')
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT id, username, password_hash, role FROM users WHERE username = :username'),
                    {'username': username},
                )
            ).fetchone()
        if row and check_password_hash(row[2], password):
            request.session['authenticated'] = True
            request.session['user_id'] = row[0]
            request.session['username'] = row[1]
            request.session['role'] = row[3]
            from ..services import metrics
            metrics.logins_total.labels(
                device=metrics.classify_user_agent(request.headers.get('User-Agent', '')),
                role=row[3],
            ).inc()
            return {'ok': True}
    except Exception:
        pass
    return JSONResponse(status_code=401, content={'error': 'wrong_credentials'})


@auth_router.post('/api/logout')
def api_logout(request: Request):
    request.session.clear()
    return {'ok': True}


@auth_router.post('/api/set_password')
async def api_set_password(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    password = data.get('password', '')
    if len(password) < 4:
        return JSONResponse(status_code=400, content={'error': 'password_too_short'})
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT password_hash FROM users WHERE id = :id'),
                    {'id': request.session['user_id']},
                )
            ).fetchone()
            if not row:
                return JSONResponse(status_code=404, content={'error': 'user_not_found'})
            if not check_password_hash(row[0], data.get('current_password', '')):
                return JSONResponse(status_code=403, content={'error': 'wrong_password'})
            await session.execute(
                text('UPDATE users SET password_hash = :password_hash WHERE id = :id'),
                {
                    'password_hash': generate_password_hash(password),
                    'id': request.session['user_id'],
                },
            )
            await session.commit()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


@auth_router.post('/api/account/change_username')
async def api_account_change_username(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    username = data.get('username', '').strip()
    password = data.get('password', '')
    if not username:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT password_hash FROM users WHERE id = :id'),
                    {'id': request.session['user_id']},
                )
            ).fetchone()
            if not row:
                return JSONResponse(status_code=404, content={'error': 'user_not_found'})
            if not check_password_hash(row[0], password):
                return JSONResponse(status_code=403, content={'error': 'wrong_password'})
            await session.execute(
                text('UPDATE users SET username = :username WHERE id = :id'),
                {'username': username, 'id': request.session['user_id']},
            )
            await session.commit()
        request.session['username'] = username
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})
