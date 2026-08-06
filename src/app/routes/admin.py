"""Admin routes: admin_panel, users CRUD, scan, dashboard.

Экспорт: admin_router
"""

import datetime as _dt
import json
import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text

from .. import render_template
from ..auth import _has_users, _invalidate_users_cache, require_admin
from ..config import _DB_PATH, load_settings, save_settings
from ..database import get_async_session
from ..i18n import LOCALE

admin_router = APIRouter()


from ..state import settings as _settings, spawn_task


# ── Routes ────────────────────────────────────────────────────────────────


@admin_router.get('/admin')
async def admin_panel(request: Request):
    if await _has_users():
        if not request.session.get('authenticated'):
            return RedirectResponse('/login', status_code=303)
        if request.session.get('role') != 'admin':
            return RedirectResponse('/', status_code=303)
    s = load_settings()
    theme = s.get('theme', 'dark')
    async with get_async_session() as session:
        row = (await session.execute(text('SELECT id FROM users WHERE id = :uid'),
                                     {'uid': request.session.get('user_id', 0)})).fetchone()
    return render_template(request, 'admin/admin.html', page='admin', theme=theme, s=s,
                           self_id=row[0] if row else 0,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))


@admin_router.get('/content-mgmnt')
async def content_page_legacy(request: Request):
    if request.session.get('role') != 'admin':
        return RedirectResponse('/', status_code=303)
    return RedirectResponse('/content-mgmt/tags-manage', status_code=303)


@admin_router.get('/api/admin/users')
async def api_admin_users(request: Request, user: dict = Depends(require_admin)):
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text('SELECT id, username, role, created_at FROM users ORDER BY id'))).fetchall()
        users = [{'id': r[0], 'username': r[1], 'role': r[2], 'created_at': r[3]} for r in rows]
        return {'users': users}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


@admin_router.post('/api/admin/users')
async def api_admin_add_user(request: Request, user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    username = data.get('username', '').strip()
    password = data.get('password', '')
    role = data.get('role', 'user')
    if not username or len(password) < 4:
        return JSONResponse(status_code=400, content={'error': 'invalid_input'})
    try:
        from werkzeug.security import generate_password_hash
        async with get_async_session() as session:
            await session.execute(
                text('INSERT INTO users (username, password_hash, role) VALUES (:username, :password_hash, :role)'),
                {'username': username, 'password_hash': generate_password_hash(password), 'role': role})
            await session.commit()
        _invalidate_users_cache()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=400, content={'error': str(e)})


@admin_router.delete('/api/admin/users/{user_id}')
async def api_admin_delete_user(user_id: int, request: Request, user: dict = Depends(require_admin)):
    try:
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM users WHERE id = :uid AND role != \'admin\''),
                                  {'uid': user_id})
            await session.commit()
        _invalidate_users_cache()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=400, content={'error': str(e)})


@admin_router.post('/api/admin/users/{user_id}/role')
async def api_admin_set_role(user_id: int, request: Request, user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    role = data.get('role', 'user')
    if role not in ('admin', 'user'):
        return JSONResponse(status_code=400, content={'error': 'invalid_role'})
    try:
        async with get_async_session() as session:
            await session.execute(text('UPDATE users SET role = :role WHERE id = :uid'),
                                  {'role': role, 'uid': user_id})
            await session.commit()
        _invalidate_users_cache()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


@admin_router.post('/api/admin/users/{user_id}/password')
async def api_admin_set_password(user_id: int, request: Request, user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    password = data.get('password', '')
    if len(password) < 4:
        return JSONResponse(status_code=400, content={'error': 'password_too_short'})
    try:
        from werkzeug.security import generate_password_hash
        async with get_async_session() as session:
            await session.execute(text('UPDATE users SET password_hash = :phash WHERE id = :uid'),
                                  {'phash': generate_password_hash(password), 'uid': user_id})
            await session.commit()
        _invalidate_users_cache()
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})


@admin_router.post('/api/rescan/full')
async def api_rescan_full(request: Request, user: dict = Depends(require_admin)):
    from ..helpers import log_debug
    from ..tasks import scan as scan_module
    log_debug('rescan_full: full rescan requested')
    media_dir = _settings.get('media_dir', '')
    if not media_dir:
        log_debug('rescan_full: no media_dir set')
        return JSONResponse(status_code=400, content={'ok': False, 'error': 'no media_dir'})
    if scan_module._scan_in_progress:
        log_debug('rescan_full: scan already in progress')
        return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
    spawn_task('scan-full', scan_module.full_scan())
    from ..services import metrics
    metrics.scans_total.labels(kind='full').inc()
    return {'ok': True, 'async': True}


@admin_router.post('/api/scan_folder')
async def api_scan_folder(request: Request, user: dict = Depends(require_admin)):
    from ..helpers import log_debug
    from ..tasks import scan as scan_module
    log_debug('scan_folder: manual scan requested')
    media_dir = _settings.get('media_dir', '')
    if not media_dir:
        log_debug('scan_folder: no media_dir set')
        return JSONResponse(status_code=400, content={'ok': False, 'error': 'no media_dir'})
    log_debug('scan_folder: media_dir=%s', media_dir)
    if scan_module._scan_in_progress:
        log_debug('scan_folder: scan already in progress')
        return {'ok': True, 'async': True, 'skipped': 'scan_in_progress'}
    spawn_task('scan-quick', scan_module.quick_scan(True))
    from ..services import metrics
    metrics.scans_total.labels(kind='quick').inc()
    return {'ok': True, 'async': True}


@admin_router.get('/api/scan_status')
async def api_scan_status(request: Request, user: dict = Depends(require_admin)):
    from ..tasks import scan as scan_module
    return {'scan_in_progress': scan_module._scan_in_progress}


@admin_router.get('/api/admin/scan-progress')
async def api_admin_scan_progress(request: Request, user: dict = Depends(require_admin)):
    from ..tasks import scan as scan_module
    async with scan_module._scan_progress_lock:
        return {k: scan_module._scan_progress[k] for k in scan_module._scan_progress}


@admin_router.get('/api/admin/dashboard')
async def api_admin_dashboard(request: Request, user: dict = Depends(require_admin)):
    async with get_async_session() as session:
        total = (await session.execute(text('SELECT COUNT(*) FROM files'))).scalar_one()

        comics_total = (await session.execute(
            text('SELECT COUNT(*) FROM comics')
        )).scalar_one()

        db_size = os.path.getsize(_DB_PATH) if os.path.exists(_DB_PATH) else 0
        db_size_str = f'{db_size / 1024 / 1024:.1f} MB' if db_size > 0 else '0 MB'

        _AUTO_TAGS = {'photo', 'video', 'gif', 'animated', 'sound'}
        all_tags_rows = (await session.execute(
            text("SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ''")
        )).fetchall()
        tagged = 0
        auto_tagged = 0
        for row in all_tags_rows:
            file_tags = set(t.strip().lower() for t in row[0].split(',') if t.strip())
            if file_tags - _AUTO_TAGS:
                tagged += 1
            else:
                auto_tagged += 1
        untagged = total - len(all_tags_rows)

        rows = (await session.execute(text("SELECT type, COUNT(*) as cnt FROM files GROUP BY type"))).fetchall()
        img_cnt = video_cnt = other_cnt = 0
        for t, cnt in rows:
            t_lower = t.lower() if t else ''
            if t_lower == 'image':
                img_cnt += cnt
            elif t_lower == 'video':
                video_cnt += cnt
            else:
                other_cnt += cnt

        nhentai_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%nHentai%'"))).scalar_one()
        danbooru_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%Danbooru%'"))).scalar_one()
        rule34_cnt = (await session.execute(text("SELECT COUNT(*) FROM files WHERE path LIKE '%Rule34%'"))).scalar_one()
        known = nhentai_cnt + danbooru_cnt + rule34_cnt
        local_cnt = total - known

        by_date = (await session.execute(
            text('SELECT DATE(created_at, \'unixepoch\') as day, COUNT(*) as cnt FROM files WHERE created_at > 0 GROUP BY day ORDER BY day')
        )).fetchall()
        by_date_list = [{'date': r[0], 'count': r[1]} for r in by_date]

        recent = (await session.execute(
            text('SELECT path, name, type, created_at FROM files WHERE name IS NOT NULL ORDER BY created_at DESC LIMIT 10')
        )).fetchall()
        recent_list = [{
            'id': i + 1,
            'filename': r[1] or '',
            'path': r[0] or '',
            'filetype': (r[2] or '').lstrip('.'),
            'created_at': _dt.datetime.fromtimestamp(r[3]).strftime('%Y-%m-%d %H:%M') if r[3] and r[3] > 0 else '',
        } for i, r in enumerate(recent)]

        return {
            'files_total': total,
            'comics_total': comics_total,
            'db_size': db_size_str,
            'tagged': tagged,
            'auto_tagged': auto_tagged,
            'untagged': untagged,
            'files_by_type': {
                'image': img_cnt,
                'video': video_cnt,
                'other': other_cnt,
            },
            'sources': {
                'rule34': rule34_cnt,
                'danbooru': danbooru_cnt,
                'nhentai': nhentai_cnt,
                'local': local_cnt,
            },
            'by_date': by_date_list,
            'recent_activity': recent_list,
        }


@admin_router.get('/api/admin/backends/status')
async def api_admin_backends_status(request: Request, user: dict = Depends(require_admin)):
    from backends import BACKENDS
    result = {}
    for name, backend in BACKENDS.items():
        is_available = getattr(backend, 'is_available', None)
        if is_available is not None:
            try:
                result[name] = is_available()
            except Exception:
                result[name] = False
        else:
            result[name] = True
    return result


@admin_router.get('/api/admin/plugin-credentials')
async def api_admin_plugin_credentials(request: Request, user: dict = Depends(require_admin)):
    pm = getattr(request.app.state, 'plugin_manager', None)
    if not pm:
        return {'credentials': {}}

    schemas = {}
    for info in pm.list_loaded():
        name = info['name']
        cred_schema = info.get('credential_schema', {})
        if cred_schema:
            schemas[name] = cred_schema
    return {'credentials': schemas}


@admin_router.get('/api/admin/plugins')
async def api_admin_plugins(request: Request, user: dict = Depends(require_admin)):
    """List discovered plugins with enabled/disabled status."""
    pm = getattr(request.app.state, 'plugin_manager', None)
    if not pm:
        return {'plugins': []}

    settings = load_settings()
    enabled_map = settings.get('plugins_enabled', {})
    result = []
    for meta in pm.discover():
        name = meta.get('name') or os.path.basename(meta.get('_path', ''))
        is_enabled = enabled_map.get(name, True)
        result.append({
            'name': name,
            'version': meta.get('version', ''),
            'author': meta.get('author', ''),
            'description': meta.get('description', ''),
            'plugin_type': meta.get('plugin_type', 'both'),
            'status': 'loaded' if is_enabled else 'disabled',
            'enabled': is_enabled,
        })
    return {'plugins': result}


@admin_router.post('/api/admin/plugins/{name}/toggle')
async def api_admin_plugins_toggle(name: str, request: Request, user: dict = Depends(require_admin)):
    """Toggle plugin enabled/disabled state."""
    import re
    if not re.match(r'^[a-zA-Z0-9_-]+$', name):
        return JSONResponse(status_code=400, content={'error': 'invalid plugin name'})
    settings = load_settings()
    enabled_map = settings.get('plugins_enabled', {})
    current = enabled_map.get(name, True)
    enabled_map[name] = not current
    settings['plugins_enabled'] = enabled_map
    save_settings(settings)
    return {
        'name': name,
        'enabled': not current,
        'note': 'Restart required to apply changes'
    }
