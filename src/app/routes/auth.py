"""Auth routes: login, logout, set_password, change_username, auth_status.

Экспорт: auth_router
"""

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from werkzeug.security import check_password_hash, generate_password_hash

from ..auth import _has_users, _has_users_sync, require_auth
from ..database import get_db

auth_router = APIRouter()


@auth_router.get('/api/auth_status')
def api_auth_status(request: Request):
    if not _has_users_sync():
        return {'authenticated': True, 'password_set': False}
    return {'authenticated': bool(request.session.get('authenticated')), 'password_set': True,
            'username': request.session.get('username') if request.session.get('authenticated') else None}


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
        db = get_db()
        row = db.execute('SELECT id, username, password_hash, role FROM users WHERE username = ?', [username]).fetchone()
        db.close()
        if row and check_password_hash(row[2], password):
            request.session['authenticated'] = True
            request.session['user_id'] = row[0]
            request.session['username'] = row[1]
            request.session['role'] = row[3]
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
        db = get_db()
        db.execute('UPDATE users SET password_hash = ? WHERE id = ?',
                   [generate_password_hash(password), request.session['user_id']])
        db.commit()
        db.close()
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
        db = get_db()
        row = db.execute('SELECT password_hash FROM users WHERE id = ?', [request.session['user_id']]).fetchone()
        if not row:
            db.close()
            return JSONResponse(status_code=404, content={'error': 'user_not_found'})
        if not check_password_hash(row[0], password):
            db.close()
            return JSONResponse(status_code=403, content={'error': 'wrong_password'})
        db.execute('UPDATE users SET username = ? WHERE id = ?', [username, request.session['user_id']])
        db.commit()
        db.close()
        request.session['username'] = username
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})
