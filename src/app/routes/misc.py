"""Misc routes: similar, settings, nhentai, ehentai, kemono, credentials, theme/effects, files_without_tags, find_originals, download_original.

Экспорт: misc_router
"""

import json
import os
import threading
import time

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

import web_app
from web_app import (
    LOCALE,
    _quick_scan,
    _remove_stale_record,
    credential_store,
    fetch_danbooru,
    fetch_rule34,
    load_settings,
    save_settings,
)

from .. import render_template
from ..auth import _admin_required, require_admin, require_auth
from ..config import UA
from ..database import _has_non_meta_tags, get_db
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


# ── Similar ───────────────────────────────────


@misc_router.get('/similar')
async def similar_page(request: Request):
    """Похожие изображения по пересечению тегов."""
    s = load_settings()
    return render_template(request, 'similar.html', page='similar', s=s)


# ─── Settings ────────────────────────────────


@misc_router.get('/settings')
async def settings_page(request: Request):
    """Настройки приложения: вкладки Appearance / API Keys / Database / Account."""
    s = load_settings()
    theme = s.get('theme', 'dark')
    username = request.session.get('username', '')
    return render_template(request, 'settings.html', page='settings', theme=theme, s=s,
                           username=username,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))


# ─── API: Settings ───────────────────────────


@misc_router.get('/api/settings')
async def api_settings_get(request: Request):
    """GET — вернуть все настройки."""
    auth = _admin_required(request)
    if auth:
        return auth
    return load_settings()


@misc_router.post('/api/settings')
async def api_settings_post(request: Request):
    """POST — обновить указанные поля настроек."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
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
    for k in ('media_dir', 'theme', 'three_bg', 'fetch_backend', 'browser_cache', 'gallery_dir', 'comics_dir', 'downloads_dir'):
        if k in data:
            s[k] = os.path.expanduser(data[k]) if k == 'media_dir' else data[k]
    if 'log_level' in data:
        s['log_level'] = data['log_level']
        _set_log_level(data['log_level'])
    save_settings(s)
    web_app.settings = load_settings()
    web_app._api_cache = {}
    web_app._md5_cache = {}
    scan_needed = bool(s.get('media_dir')) and s['media_dir'] != old_media_dir
    if scan_needed:
        s['startup_scan_count'] = 0
        save_settings(s)
    return {'ok': True, 'scan_needed': scan_needed}


# ─── NHentai / E-Hentai ──────────────────────


@misc_router.get('/api/nhentai/search')
async def api_nhentai_search(request: Request):
    query = (request.query_params.get('q') or '').strip()
    page = int(request.query_params.get('page') or '1')
    if not query:
        return JSONResponse(status_code=400, content={'error': 'no query'})
    from backends import search_tags
    log_debug('[NHentai API] search: query="%s" page=%d', query, page)
    result = search_tags('nhentai', query, page, load_settings())
    n = len(result.get('results', []))
    total = result.get('total', 0)
    log_debug('[NHentai API] search: %d results, %d total for query="%s"', n, total, query)
    if result.get('error'):
        log_debug_red('[NHentai API] search ERROR: %s', result['error'])
    return result


@misc_router.get('/api/ehentai/gallery')
async def api_ehentai_gallery(request: Request):
    """Get E-Hentai gallery metadata via official API (gdata method)."""
    gid = (request.query_params.get('gid') or '').strip()
    token = (request.query_params.get('token') or '').strip()
    if not gid or not token:
        return JSONResponse(status_code=400, content={'error': 'Missing gid or token'})
    from backends.api_raw import ApiRawBackend
    backend = ApiRawBackend()
    result = backend._fetch_ehentai(f'{gid}:{token}', load_settings())
    return result


# ── Kemono/Coomer Import ─────────────────────


@misc_router.get('/api/kemono/mirrors')
async def api_kemono_mirrors(request: Request, user: dict = Depends(require_admin)):
    from backends.gallerydl import GalleryDlBackend
    return {'mirrors': GalleryDlBackend.get_mirrors()}


@misc_router.get('/kemono-import')
async def kemono_import_page(request: Request, user: dict = Depends(require_admin)):
    s = load_settings()
    return render_template(request, 'kemono_import.html', page='kemono-import', s=s)


@misc_router.get('/api/kemono/info')
async def api_kemono_info(request: Request, user: dict = Depends(require_admin)):
    url = (request.query_params.get('url') or '').strip()
    if not url:
        return JSONResponse(status_code=400, content={'error': 'no URL'})
    from backends.gallerydl import GalleryDlBackend
    backend = GalleryDlBackend()
    result = backend.get_info(url)
    return result


@misc_router.post('/api/kemono/download')
async def api_kemono_download(request: Request, user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    url = data.get('url', '').strip()
    if not url:
        return JSONResponse(status_code=400, content={'error': 'no URL'})
    media_dir = web_app.settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'media_dir not set'})
    dest = os.path.join(media_dir, 'Downloads', 'kemono')
    from backends.gallerydl import GalleryDlBackend
    backend = GalleryDlBackend()
    info = backend.get_info(url)
    artist = info.get('artist', 'unknown') if info.get('ok') else 'unknown'
    dest_sub = os.path.join(dest, artist)
    os.makedirs(dest_sub, exist_ok=True)
    result = backend.download(url, dest_sub)
    if result.get('ok'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    return result


# ── API: Credentials ─────────────────────────


@misc_router.get('/api/credential_status')
async def api_credential_status(request: Request):
    """Вернуть текущий бэкенд хранения API-ключей."""
    active = web_app._credential_store.name() if web_app._credential_store else 'plain'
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
            return JSONResponse(status_code=400, content={'error': 'KeyringStore not available', 'current': web_app._credential_store.name() if web_app._credential_store else 'plain'})
        s = load_settings()
        for site, keys in _PER_SITE:
            site_cred = s.get('credentials', {}).get(site, {})
            for k in keys:
                v = site_cred.get(k, '')
                if v:
                    ks.set(f'api:{site}:{k}', v)
        web_app._credential_store = ks
        s['credential_backend'] = 'KeyringStore'
        save_settings(s)
        return {'ok': True, 'current': 'KeyringStore'}
    elif name == 'plain':
        s = load_settings()
        if web_app._credential_store:
            cred = s.setdefault('credentials', {})
            for site, keys in _PER_SITE:
                for k in keys:
                    v = web_app._credential_store.get(f'api:{site}:{k}')
                    if v:
                        cred.setdefault(site, {})[k] = v
        web_app._credential_store = None
        s['credential_backend'] = 'plain'
        save_settings(s)
        return {'ok': True, 'current': 'plain'}
    return JSONResponse(status_code=400, content={'error': 'unknown backend'})


# ── API: Theme / Effects ─────────────────────


@misc_router.post('/api/theme')
async def api_theme(request: Request):
    """Переключение темы."""
    data = await request.json()
    if data and 'theme' in data:
        s = load_settings()
        s['theme'] = data['theme']
        save_settings(s)
        web_app.settings = s
    return {'ok': True}


@misc_router.post('/api/effects')
async def api_effects(request: Request):
    """Вкл/выкл визуальных эффектов."""
    data = await request.json()
    if data and 'effects' in data:
        s = load_settings()
        s['effects'] = bool(data['effects'])
        save_settings(s)
        web_app.settings = s
    return {'ok': True}


# ── Files Without Real Tags ──


@misc_router.get('/api/content-mgmt/files-without-tags')
async def api_files_without_tags(request: Request, user: dict = Depends(require_auth)):
    try:
        db = get_db()
        rows = db.execute("SELECT path, name, type, COALESCE(tags,'') as tags, width, height, mtime FROM files ORDER BY name ASC").fetchall()
        result = []
        for path, name, ftype, tags, width, height, mtime in rows:
            if not _has_non_meta_tags(tags):
                result.append({'path': path, 'name': name, 'type': ftype, 'tags': tags, 'width': width, 'height': height, 'mtime': mtime})
        db.close()
        return {'ok': True, 'files': result}
    except Exception as e:
        log_error('files-without-tags error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


# ── Find Originals (sample_XXX → MD5 → booru API) ──


def _find_sample_originals_task(task_id):
    """Background task: query DB for sample_XXX files, look up on booru APIs, store progress."""
    try:
        with web_app._find_originals_lock:
            web_app._find_originals_progress[task_id] = {'status': 'running', 'total': 0, 'found': 0, 'errors': 0, 'done': 0, 'results': {}}
        db = get_db()
        media_dir = web_app.settings.get('media_dir', '')
        rows = db.execute("SELECT path, name, COALESCE(tags,'') as tags FROM files WHERE name LIKE 'sample_%'").fetchall()

        # Stale check: skip + remove sample records whose files no longer exist
        valid_rows = []
        stale_count = 0
        for path, name, tags in rows:
            full = os.path.join(media_dir, path) if media_dir else path
            if os.path.exists(full):
                valid_rows.append((path, name, tags))
            else:
                _remove_stale_record(db, path, 'find-originals: sample file not on disk')
                stale_count += 1
        if stale_count:
            log_debug_yellow('find-originals: removed %d stale sample_ records', stale_count)
            db.commit()
        rows = valid_rows

        db.close()
        md5_map = {}
        for path, name, tags in rows:
            basename = os.path.splitext(name)[0]
            if basename.startswith('sample_'):
                md5 = basename[7:]
                if md5 and len(md5) == 32 and all(c in '0123456789abcdef' for c in md5.lower()):
                    md5_map.setdefault(md5, []).append({'path': path, 'name': name, 'tags': tags})
        with web_app._find_originals_lock:
            web_app._find_originals_progress[task_id]['total'] = len(md5_map)
        creds = web_app.settings.get('credentials', {})
        r34_cred = creds.get('rule34', {})
        dan_cred = creds.get('danbooru', {})
        results = {}
        for i, md5 in enumerate(md5_map):
            if i > 0:
                time.sleep(1)
            with web_app._find_originals_lock:
                if web_app._find_originals_progress[task_id]['status'] == 'cancelled':
                    return
            sample_names = ', '.join(s['name'] for s in md5_map[md5])
            originals = []
            r34 = fetch_rule34(md5, uid=r34_cred.get('uid', ''), key=r34_cred.get('key', ''))
            if r34.get('tags'):
                log_debug('find-originals[%s] r34 FOUND for %s [md5=%s] (%d tags)', task_id, sample_names, md5, len(r34['tags']))
                originals.append({'source': 'rule34', 'file_url': r34.get('file_url', ''), 'tags': r34['tags']})
            else:
                log_debug('find-originals[%s] r34 NOT FOUND for %s [md5=%s]', task_id, sample_names, md5)
            dan = fetch_danbooru(md5, login=dan_cred.get('login', ''), api_key=dan_cred.get('key', ''))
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
            with web_app._find_originals_lock:
                p = web_app._find_originals_progress[task_id]
                p['done'] += 1
                if originals:
                    p['found'] += 1
                p['results'] = results
        with web_app._find_originals_lock:
            web_app._find_originals_progress[task_id]['status'] = 'done'
            web_app._find_originals_progress[task_id]['results'] = results
    except Exception as e:
        log_error('find-originals task error: %s', e)
        with web_app._find_originals_lock:
            web_app._find_originals_progress[task_id]['status'] = 'error'
            web_app._find_originals_progress[task_id]['error'] = str(e)


@misc_router.post('/api/find-originals')
async def api_find_originals(request: Request, user: dict = Depends(require_admin)):
    try:
        with web_app._find_originals_lock:
            web_app._find_originals_task_counter += 1
            task_id = str(web_app._find_originals_task_counter)
        log_info('find-originals: starting background task %s', task_id)
        t = threading.Thread(target=_find_sample_originals_task, args=(task_id,), daemon=True)
        t.start()
        return {'ok': True, 'task_id': task_id}
    except Exception as e:
        log_error('find-originals error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


@misc_router.get('/api/find-originals-progress/{task_id}')
async def api_find_originals_progress(task_id: str, request: Request, user: dict = Depends(require_admin)):
    with web_app._find_originals_lock:
        p = web_app._find_originals_progress.get(task_id)
        if p is None:
            return JSONResponse(status_code=404, content={'error': 'task not found'})
        return {k: p[k] for k in p}


@misc_router.post('/api/find-originals-cancel/{task_id}')
async def api_find_originals_cancel(task_id: str, request: Request, user: dict = Depends(require_admin)):
    with web_app._find_originals_lock:
        p = web_app._find_originals_progress.get(task_id)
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
        media_dir = web_app.settings.get('media_dir', '')
        if not media_dir:
            return JSONResponse(status_code=400, content={'error': 'media_dir not set'})
        r = httpx.get(file_url, headers={'User-Agent': UA}, timeout=60)
        if r.status_code != 200:
            return JSONResponse(status_code=400, content={'error': f'HTTP {r.status_code}'})
        ext = os.path.splitext(file_url.split('?')[0])[1] or '.jpg'
        filename = f'{md5}{ext}'

        # Map source to download directory (same logic as content-search)
        source_map = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
        source_dir = source_map.get(source.lower(), source.lower())
        if not source_dir or source_dir == 'unknown':
            source_dir = 'unknown'

        dl_dir = web_app.settings.get('downloads_dir', 'Downloads')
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
        db = get_db()
        # Remove sample files from disk first
        sample_rows = db.execute("SELECT path FROM files WHERE name LIKE ?", [f'sample_{md5}%']).fetchall()
        for (spath,) in sample_rows:
            sample_full = os.path.join(media_dir, spath) if media_dir else spath
            try:
                if os.path.exists(sample_full):
                    os.remove(sample_full)
            except OSError as e:
                log_warning('download-original: could not delete sample file %s: %s', spath, e)
        # Remove sample entries for this md5
        db.execute("DELETE FROM files WHERE name LIKE ?", [f'sample_{md5}%'])
        # Insert new file
        db.execute("INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)",
                   [rel_path, filename, ftype, len(r.content), mtime, tags_str])
        db.commit()
        db.close()
        log_info_green('download-original: saved %s with %d tags from %s', filename, len(tags) if isinstance(tags, list) else 1, source)
        return {'ok': True, 'path': rel_path, 'tags': tags_str}
    except Exception as e:
        log_error('download-original error: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})
