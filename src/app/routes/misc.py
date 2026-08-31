"""Misc routes: similar, settings, nhentai, ehentai, credentials, theme/effects, files_without_tags, find_originals, download_original.

Экспорт: misc_router
"""

import asyncio
import json
import os
import time

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text

from backends import fetch_tags

from .. import state as _state
from ..config import HTTP_TIMEOUT_MEDIUM, load_settings, save_settings
from ..database import _remove_stale_record
from ..i18n import LOCALE
from ..tasks.scan import quick_scan as _quick_scan

import credential_store

from .. import render_template
from ..auth import _admin_required, _auth_required, require_admin, require_auth
from ..config import UA
from ..database import _has_non_meta_tags, get_async_session
from .admin import require_permission
from ..helpers import (
    _set_log_level,
    log_debug,
    log_debug_red,
    log_debug_yellow,
    log_error,
    log_info,
    log_info_green,
    log_warning,
)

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

_SETUP_DEPLOYMENT_MODES = frozenset({'personal', 'public'})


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
    _state.settings = load_settings()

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


@misc_router.get('/settings')
async def settings_page(request: Request, user: dict = Depends(require_permission('settings'))):
    """Настройки приложения: вкладки Appearance / API Keys / Database / Account."""
    s = load_settings()
    theme = s.get('theme', 'dark')
    username = request.session.get('username', '')
    return render_template(request, 'settings.html', page='settings', theme=theme, s=s,
                           username=username,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))


# ─── API: Settings ───────────────────────────

# Пути/бэкенды/метрики/креды меняет только admin; это косметика (D6).
_USER_EDITABLE_SETTINGS_KEYS = frozenset({'theme', 'effects_level', 'effects', 'three_bg', 'browser_cache'})


@misc_router.get('/api/settings')
async def api_settings_get(request: Request):
    """GET — вернуть настройки (любому авторизованному; admin-гейт снят в D6).

    F-1: не-админ не получает секреты (secret_key/credentials/plugin_credentials);
    админ видит полные настройки — панель API-ключей читает credentials отсюда.
    """
    auth = _auth_required(request)
    if auth:
        return auth
    s = load_settings()
    if request.session.get('role') not in ('admin', 'god'):
        s = {k: v for k, v in s.items() if k not in ('secret_key', 'credentials', 'plugin_credentials')}
    return s


@misc_router.post('/api/settings')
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
    if request.session.get('role') not in ('admin', 'god'):
        data = {k: v for k, v in data.items() if k in _USER_EDITABLE_SETTINGS_KEYS}
    s = load_settings()
    old_media_dir = s.get('media_dir', '')
    if 'credentials' in data:
        s['credentials'] = data['credentials']
    if 'plugin_credentials' in data:
        s['plugin_credentials'] = data['plugin_credentials']
    # backward compat: accept old flat keys, convert to per-site
    for old_k, site, cred_k in [('r34_uid', 'rule34', 'uid'), ('r34_key', 'rule34', 'key'),
                                 ('dan_login', 'danbooru', 'login'), ('dan_key', 'danbooru', 'key'),
                                 ('nh_key', 'nhentai', 'key'), ('eh_key', 'ehentai', 'key')]:
        if old_k in data:
            s.setdefault('credentials', {}).setdefault(site, {})[cred_k] = data[old_k]
    for k in ('media_dir', 'theme', 'fetch_backend', 'browser_cache', 'gallery_dir', 'comics_dir', 'downloads_dir'):
        if k in data:
            s[k] = os.path.expanduser(data[k]) if k == 'media_dir' else data[k]
    if 'deployment' in data:
        s['deployment'] = data['deployment'] if data['deployment'] in _SETUP_DEPLOYMENT_MODES else 'personal'
    if 'effects_level' in data or 'effects' in data or 'three_bg' in data:
        # effects_level — источник истины; legacy effects/three_bg переводятся
        # в уровень, после чего bool-производные пересчитываются всегда.
        if 'effects_level' in data:
            try:
                level = int(data['effects_level'])
            except (TypeError, ValueError):
                level = 3
            level = max(0, min(3, level))
        else:
            effects = data.get('effects', s.get('effects', True))
            three_bg = data.get('three_bg', s.get('three_bg', True))
            if not effects:
                level = 1
            elif not three_bg:
                level = 2
            else:
                level = 3
        s['effects_level'] = level
        s['effects'] = level >= 2
        s['three_bg'] = level >= 3
    if 'log_level' in data:
        s['log_level'] = data['log_level']
        _set_log_level(data['log_level'])
    if 'metrics_snapshot_interval_sec' in data:
        s['metrics_snapshot_interval_sec'] = max(30, int(data['metrics_snapshot_interval_sec']))
    if 'metrics_retention_days' in data:
        s['metrics_retention_days'] = max(1, int(data['metrics_retention_days']))
    if 'metrics_token' in data:
        s['metrics_token'] = str(data['metrics_token']).strip()
    save_settings(s)
    _state.settings = load_settings()
    # .clear(), а не переприсваивание: tagfetch/media держат ссылки на эти dict
    # (from ..state import api_cache, md5_cache) — переприсваивание их не очистило бы.
    _state.api_cache.clear()
    _state.md5_cache.clear()
    scan_needed = bool(s.get('media_dir')) and s['media_dir'] != old_media_dir
    if scan_needed:
        s['startup_scan_count'] = 0
        save_settings(s)
    return {'ok': True, 'scan_needed': scan_needed}


# ─── NHentai / E-Hentai ──────────────────────


@misc_router.get('/api/nhentai/search')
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


@misc_router.get('/api/ehentai/gallery')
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


@misc_router.get('/api/credential_status')
async def api_credential_status(request: Request, user: dict = Depends(require_auth)):
    """Вернуть текущий бэкенд хранения API-ключей."""
    active = _state.credential_store.name() if _state.credential_store else 'plain'
    available = ['KeyringStore', 'plain']
    return {'active': active, 'available': available}


@misc_router.post('/api/set_credential_backend')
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


@misc_router.post('/api/theme')
async def api_theme(request: Request, user: dict = Depends(require_auth)):
    """Переключение темы."""
    data = await request.json()
    if data and 'theme' in data:
        s = load_settings()
        s['theme'] = data['theme']
        save_settings(s)
        _state.settings = s
    return {'ok': True}


@misc_router.post('/api/effects')
async def api_effects(request: Request, user: dict = Depends(require_auth)):
    """Уровень визуальных эффектов 0..3; legacy {effects: bool} переводится в уровень."""
    data = await request.json()
    if data and ('effects_level' in data or 'effects' in data):
        s = load_settings()
        if 'effects_level' in data:
            try:
                level = int(data['effects_level'])
            except (TypeError, ValueError):
                level = 3
            level = max(0, min(3, level))
        else:
            level = 3 if bool(data['effects']) else 1
        s['effects_level'] = level
        s['effects'] = level >= 2
        s['three_bg'] = level >= 3
        save_settings(s)
        _state.settings = s
    return {'ok': True}


# ── Files Without Real Tags ──


@misc_router.get('/api/content-mgmt/files-without-tags')
async def api_files_without_tags(request: Request, user: dict = Depends(require_auth)):
    try:
        async with get_async_session() as session:
            rows = (await session.execute(text("SELECT path, name, type, COALESCE(tags,'') as tags, width, height, mtime FROM files ORDER BY name ASC"))).fetchall()
            result = []
            for path, name, ftype, tags, width, height, mtime in rows:
                if not _has_non_meta_tags(tags):
                    result.append({'path': path, 'name': name, 'type': ftype, 'tags': tags, 'width': width, 'height': height, 'mtime': mtime})
            return {'ok': True, 'files': result}
    except Exception as e:
        log_error('files-without-tags error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Find Originals (sample_XXX → MD5 → booru API) ──


async def _find_sample_originals_task(task_id):
    """Background task: query DB for sample_XXX files, look up on booru APIs, store progress."""
    try:
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id] = {'status': 'running', 'total': 0, 'found': 0, 'errors': 0, 'done': 0, 'results': {}}
        media_dir = _state.settings.get('media_dir', '')
        async with get_async_session() as session:
            result = await session.execute(
                text("SELECT path, name, COALESCE(tags,'') as tags FROM files WHERE name LIKE 'sample_%'")
            )
            rows = result.fetchall()

            # Stale check: skip + remove sample records whose files no longer exist
            valid_rows = []
            stale_count = 0
            for path, name, tags in rows:
                full = os.path.join(media_dir, path) if media_dir else path
                if os.path.exists(full):
                    valid_rows.append((path, name, tags))
                else:
                    await _remove_stale_record(session, path, 'find-originals: sample file not on disk')
                    stale_count += 1
            if stale_count:
                log_debug_yellow('find-originals: removed %d stale sample_ records', stale_count)
                await session.commit()
            rows = valid_rows

        md5_map = {}
        for path, name, tags in rows:
            basename = os.path.splitext(name)[0]
            if basename.startswith('sample_'):
                md5 = basename[7:]
                if md5 and len(md5) == 32 and all(c in '0123456789abcdef' for c in md5.lower()):
                    md5_map.setdefault(md5, []).append({'path': path, 'name': name, 'tags': tags})
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['total'] = len(md5_map)
        results = {}
        for i, md5 in enumerate(md5_map):
            if i > 0:
                await asyncio.sleep(1)
            async with _state.find_originals_lock:
                if _state.find_originals_progress[task_id]['status'] == 'cancelled':
                    return
            sample_names = ', '.join(s['name'] for s in md5_map[md5])
            originals = []
            r34 = await fetch_tags('rule34', md5, _state.settings)
            if r34.get('tags'):
                log_debug('find-originals[%s] r34 FOUND for %s [md5=%s] (%d tags)', task_id, sample_names, md5, len(r34['tags']))
                originals.append({'source': 'rule34', 'file_url': r34.get('file_url', ''), 'tags': r34['tags']})
            else:
                log_debug('find-originals[%s] r34 NOT FOUND for %s [md5=%s]', task_id, sample_names, md5)
            dan = await fetch_tags('danbooru', md5, _state.settings)
            if dan.get('tags'):
                log_debug('find-originals[%s] dan FOUND for %s [md5=%s] (%d tags)', task_id, sample_names, md5, len(dan['tags']))
                flat_tags = dan['tags']
                if dan.get('tag_general'):
                    flat_tags.extend(dan['tag_general'])
                originals.append({'source': 'danbooru', 'file_url': dan.get('large_file_url', '') or dan.get('file_url', ''), 'tags': flat_tags})
            else:
                log_debug('find-originals[%s] dan NOT FOUND for %s [md5=%s]', task_id, sample_names, md5)
            if originals:
                results[md5] = {'sample_files': md5_map[md5], 'originals': originals}
            async with _state.find_originals_lock:
                p = _state.find_originals_progress[task_id]
                p['done'] += 1
                if originals:
                    p['found'] += 1
                p['results'] = results
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['status'] = 'done'
            _state.find_originals_progress[task_id]['results'] = results
    except Exception as e:
        log_error('find-originals task error: %s', e)
        async with _state.find_originals_lock:
            _state.find_originals_progress[task_id]['status'] = 'error'
            _state.find_originals_progress[task_id]['error'] = str(e)


@misc_router.post('/api/find-originals')
async def api_find_originals(request: Request, user: dict = Depends(require_admin)):
    try:
        async with _state.find_originals_lock:
            _state.find_originals_task_counter += 1
            task_id = str(_state.find_originals_task_counter)
        log_info('find-originals: starting background task %s', task_id)
        _state.spawn_task('find-originals', _find_sample_originals_task(task_id))
        return {'ok': True, 'task_id': task_id}
    except Exception as e:
        log_error('find-originals error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


@misc_router.get('/api/find-originals-progress/{task_id}')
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
    try:
        media_dir = _state.settings.get('media_dir', '')
        if not media_dir:
            return JSONResponse(status_code=400, content={'error': 'media_dir not set'})
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_MEDIUM) as client:
            r = await client.get(file_url, headers={'User-Agent': UA})
        if r.status_code != 200:
            return JSONResponse(status_code=400, content={'error': f'HTTP {r.status_code}'})
        ext = os.path.splitext(file_url.split('?')[0])[1] or '.jpg'
        filename = f'{md5}{ext}'

        # Map source to download directory (same logic as content-search)
        source_map = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
        source_dir = source_map.get(source.lower(), source.lower())
        if not source_dir or source_dir == 'unknown':
            source_dir = 'unknown'

        dl_dir = _state.settings.get('downloads_dir', 'Downloads')
        rel_dir = os.path.join(dl_dir, source_dir)
        rel_path = os.path.join(rel_dir, filename)
        dest_dir = os.path.join(media_dir, rel_dir)
        os.makedirs(dest_dir, exist_ok=True)
        dest = os.path.join(dest_dir, filename)
        with open(dest, 'wb') as f:
            f.write(r.content)
        tags_str = ','.join(tags) if isinstance(tags, list) else tags
        ftype = 'image'
        mtime = int(time.time())
        async with get_async_session() as session:
            # Remove sample files from disk first
            sample_rows = (await session.execute(
                text('SELECT path FROM files WHERE name LIKE :pattern'), {'pattern': f'sample_{md5}%'}
            )).fetchall()
            for (spath,) in sample_rows:
                sample_full = os.path.join(media_dir, spath) if media_dir else spath
                try:
                    if os.path.exists(sample_full):
                        os.remove(sample_full)
                except OSError as e:
                    log_warning('download-original: could not delete sample file %s: %s', spath, e)
            # Remove sample entries for this md5
            await session.execute(text('DELETE FROM files WHERE name LIKE :pattern'), {'pattern': f'sample_{md5}%'})
            # Insert new file
            await session.execute(
                text('INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (:path, :name, :type, :size, :mtime, :tags)'),
                {'path': rel_path, 'name': filename, 'type': ftype, 'size': len(r.content), 'mtime': mtime, 'tags': tags_str},
            )
            await session.commit()
        log_info_green('download-original: saved %s with %d tags from %s', filename, len(tags) if isinstance(tags, list) else 1, source)
        return {'ok': True, 'path': rel_path, 'tags': tags_str}
    except Exception as e:
        log_error('download-original error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})
