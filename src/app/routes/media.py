"""Blueprint media — маршруты галереи, медиа, превью, тегов.

8 роутов: api_gallery, api_pick_folder, api_browse, api_media,
          api_thumbnail, api_fileinfo, api_similar, api_fetch_file
"""

import hashlib
import io
import os
import re
import sqlite3
import threading
import time

from flask import Blueprint, abort, current_app, jsonify, request, send_file
from PIL import Image

from ..auth import admin_required, api_error_handler, auth_required
from ..config import _DB_PATH, _IMAGE_EXTS, _VIDEO_EXTS, API_DELAY
from ..database import (
    _ensure_categories,
    _ensure_db_schema,
    _has_non_meta_tags,
    get_db,
)
from ..helpers import (
    _RESTRICTED_FOLDERS,
    is_restricted_path,
    log_debug,
    log_debug_green,
    log_debug_yellow,
    log_error,
    log_info_green,
    log_info_red,
    log_warning,
)
from ..plugins import get_plugin_site_folders
from ..services.thumbnail import get_thumbnail

from backends import fetch_tags

media_bp = Blueprint('media_bp', __name__)

# ── Module-level state (for api_fetch_file) ──

_lock = threading.Lock()
_api_cache: dict = {}
_md5_cache: dict = {}


# ── Локальные хелперы (не вынесены в src/app/ модули) ──

def _get_settings() -> dict:
    """Возвращает settings из current_app."""
    return getattr(current_app, 'settings', {})


def _norm_path(path: str) -> str:
    """Resolve symlinks and normalize path components."""
    return os.path.abspath(os.path.realpath(path))


def _cache_control_header() -> str:
    settings = _get_settings()
    mode = settings.get('browser_cache', 'default')
    if mode == 'nocache':
        return 'no-cache'
    if mode == 'reduced':
        return 'public, max-age=3600'
    return 'public, max-age=86400, immutable'


def _safe_media_path(requested_path: str, allow_restricted: bool = False) -> str | None:
    """Resolve a path (relative or absolute) to an existing file.
    When media_dir is set, resolve relative paths against it.
    Tries progressively shorter prefixes of requested_path (in case media_dir
    already overlaps with path components stored in the DB)."""
    settings = _get_settings()
    result = None
    if os.path.isabs(requested_path):
        c = os.path.realpath(requested_path)
        if os.path.exists(c):
            result = c
    if not result:
        md = settings.get('media_dir', '')
        if md:
            md_real = _norm_path(md)
            parts = requested_path.replace('\\', '/').split('/')
            for i in range(len(parts) + 1):
                suffix = '/'.join(parts[i:])
                if not suffix:
                    continue
                candidate = _norm_path(os.path.join(md_real, suffix))
                if os.path.exists(candidate) and candidate.startswith(md_real.rstrip('/') + '/'):
                    result = candidate
                    break
        else:
            c = _norm_path(requested_path)
            if os.path.exists(c):
                result = c
    if result and not allow_restricted and is_restricted_path(result):
        return None
    return result


def _relocate_or_clean(old_rel_path: str) -> str | None:
    """Search for a file by basename in media_dir. If found, update DB path.
    If not found, delete the stale DB record. Returns new safe path or None."""
    settings = _get_settings()
    md = settings.get('media_dir', '')
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    found = None
    for root, _, files in os.walk(md):
        for f in files:
            if f == basename:
                found = os.path.join(root, f)
                break
        if found:
            break
    if found:
        new_rel = os.path.relpath(found, md)
        if os.path.exists(_DB_PATH):
            try:
                db = get_db()
                db.execute('UPDATE files SET path = ? WHERE path = ?', [new_rel, old_rel_path])
                db.commit()
                db.close()
                log_info_green('[Relocate] %s → %s', old_rel_path, new_rel)
            except Exception as e:
                log_error('[Relocate] DB update failed: %s', e)
        return found
    # Guard: if media_dir appears unmounted (empty), do NOT delete records
    try:
        entries = [e for e in os.listdir(md) if not e.startswith('.')]
        if not entries:
            log_warning('[Relocate] media_dir empty/unmounted, skip delete for %s', old_rel_path)
            return None
    except Exception:
        return None
    # Not found → delete stale record
    if os.path.exists(_DB_PATH):
        try:
            db = get_db()
            db.execute('DELETE FROM file_tags WHERE path = ?', [old_rel_path])
            db.execute('DELETE FROM files WHERE path = ?', [old_rel_path])
            db.commit()
            db.close()
            log_info_green('[Relocate] Deleted stale DB record: %s', old_rel_path)
        except Exception as e:
            log_error('[Relocate] DB delete failed: %s', e)
    return None


def _get_tag_categories() -> tuple[dict, dict]:
    """Returns ({tag: color}, {tag: (category, color)}) dicts."""
    try:
        db = get_db()
        rows = db.execute(
            'SELECT m.tag_name, m.category, c.color FROM tag_category_members m JOIN tag_categories c ON m.category = c.name'
        ).fetchall()
        db.close()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


def _folder_sql_clause(ft: str, settings: dict) -> tuple[str, list]:
    """Return (sql_fragment, params) for a folder type filter in api_gallery."""
    if ft == 'gallery':
        return ("folder_type = 'gallery'", [])
    if ft == 'comics':
        fdir = settings.get('comics_dir', 'Comics')
        dl_dir = settings.get('downloads_dir', 'Downloads')
        return ('(path LIKE ? OR path LIKE ?)', [fdir + '/%', dl_dir + '/nhentai/%'])
    if ft == 'downloads':
        dl_dir = settings.get('downloads_dir', 'Downloads')
        seen_folders = set()
        like_patterns = []
        for builtin in ('Rule34', 'Danbooru'):
            like_patterns.append(f'{dl_dir}/{builtin}/%')
            seen_folders.add(builtin)
        plugin_site_folders = get_plugin_site_folders()
        for site_name, dl_folder in plugin_site_folders.items():
            if dl_folder and dl_folder not in seen_folders:
                like_patterns.append(f'{dl_dir}/{dl_folder}/%')
                seen_folders.add(dl_folder)
        placeholders = ' OR '.join(['path LIKE ?'] * len(like_patterns))
        return (f"(folder_type = 'downloads' AND ({placeholders}))", like_patterns)
    return ('1=0', [])


def find_file_in_db(file_rel_path: str) -> dict | None:
    """Ищет файл в БД по относительному пути (несколько вариантов совпадения)."""
    if not os.path.exists(_DB_PATH):
        return None
    settings = _get_settings()
    try:
        db = get_db()
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if settings.get('media_dir'):
            md = settings['media_dir'].rstrip('/')
            child = os.path.basename(md)
            if child:
                attempts.append(child + '/' + file_rel_path.lstrip('/'))
        attempts.append(os.path.basename(file_rel_path))
        row = None
        for a in attempts:
            row = db.execute('SELECT path, name, tags, type FROM files WHERE path = ?', [a]).fetchone()
            if row:
                break
        db.close()
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception:
        pass
    return None


def compute_md5(filepath: str) -> str:
    h = hashlib.md5()
    with open(filepath, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def _md5_from_filename(filename: str) -> str | None:
    """Extract MD5 hash from filename if it starts with a 32-char hex string."""
    m = re.match(r'^([0-9a-fA-F]{32})', filename)
    return m.group(1).lower() if m else None


def _ensure_scan_results_table() -> None:
    """Create the scan_results table for persistent found status."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = get_db()
        db.execute('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)')
        db.commit()
        db.close()
    except Exception:
        pass


def _mark_tags_found(rel_path: str) -> None:
    """Mark a file as having tags found (persistent 'found' status)."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = get_db()
        db.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 1, ?)', [rel_path, int(time.time())])
        db.commit()
        db.close()
        log_debug_green('tags_found marked for %s', rel_path)
    except Exception:
        pass


def _mark_tags_not_found(rel_path: str) -> None:
    """Mark a file as checked but no API tags found (persistent 'not_found' status)."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = get_db()
        db.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
                   [rel_path, int(time.time())])
        db.commit()
        db.close()
        log_error('tags_not_found marked for %s', rel_path)
    except Exception:
        pass


# ══════════════════════════════════════════════════════════════
# Routes
# ══════════════════════════════════════════════════════════════

# Загрузка галереи с пагинацией. Параметры: page, per_page. Возвращает список файлов с тегами.
@media_bp.route('/api/gallery')
@api_error_handler
def api_gallery():
    """Return files from DB with pagination for MediaVault gallery.
    Supports ?folders=gallery,comics,nhentai (comma-separated) or ?folder=gallery|comics|downloads|nhentai to filter by folder_type."""
    settings = _get_settings()
    if not os.path.exists(_DB_PATH):
        return jsonify({'files': [], 'categories': {}, 'total': 0, 'media_dir_set': False, 'folder_counts': {}})
    try:
        _ensure_db_schema()
        page = request.args.get('page', 1, type=int)
        per_page = request.args.get('per_page', 0, type=int)
        from_date = request.args.get('from_date', None, type=int)
        to_date = request.args.get('to_date', None, type=int)
        folder = request.args.get('folder', None, type=str)
        folders_str = request.args.get('folders', None, type=str)
        db = get_db()
        where_clauses = []
        params = []
        if from_date is not None:
            where_clauses.append('mtime >= ?')
            params.append(from_date)
        if to_date is not None:
            where_clauses.append('mtime <= ?')
            params.append(to_date)
        _VALID_FOLDERS = ('gallery', 'comics', 'downloads')
        if folders_str:
            ftypes = [f.strip() for f in folders_str.split(',') if f.strip() in _VALID_FOLDERS]
            if ftypes:
                or_parts = []
                for ft in ftypes:
                    cl, p = _folder_sql_clause(ft, settings)
                    or_parts.append(cl)
                    params.extend(p)
                where_clauses.append('(' + ' OR '.join(or_parts) + ')')
            folder = ','.join(ftypes)
        elif folder and folder in _VALID_FOLDERS:
            cl, p = _folder_sql_clause(folder, settings)
            where_clauses.append(cl)
            params.extend(p)
        where_sql = ' WHERE ' + ' AND '.join(where_clauses) if where_clauses else ''
        if per_page > 0:
            offset = (page - 1) * per_page
            rows = db.execute(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY name ASC LIMIT ? OFFSET ?', params + [per_page, offset]).fetchall()
        else:
            rows = db.execute(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY name ASC', params).fetchall()
        tag_colors, _ = _get_tag_categories()
        categories = tag_colors
        seen = set()
        files = []
        for r in rows:
            if r[0] in seen:
                continue
            seen.add(r[0])
            files.append({'path': r[0], 'name': r[1], 'tags': r[2] or '', 'type': r[3], 'width': r[4], 'height': r[5], 'mtime': r[6], 'fetched': _has_non_meta_tags(r[2] or '')})
        total = len(files) if per_page <= 0 else db.execute('SELECT COUNT(DISTINCT path) FROM files' + where_sql, params).fetchone()[0]
        folder_counts = {}
        comics_dir = settings.get('comics_dir', 'Comics')
        downloads_dir = settings.get('downloads_dir', 'Downloads')
        for ft in ('gallery', 'comics', 'downloads'):
            if ft == 'gallery':
                c = db.execute("SELECT COUNT(*) FROM files WHERE folder_type = 'gallery'").fetchone()[0]
            elif ft == 'comics':
                c = db.execute('SELECT COUNT(*) FROM files WHERE path LIKE ? OR path LIKE ?', [comics_dir + '/%', downloads_dir + '/nhentai/%']).fetchone()[0]
            else:
                c = db.execute("SELECT COUNT(*) FROM files WHERE folder_type = 'downloads' AND (path LIKE ? OR path LIKE ?)", [f'{downloads_dir}/Rule34/%', f'{downloads_dir}/Danbooru/%']).fetchone()[0]
            if c > 0:
                folder_counts[ft] = c
        log_debug('api_gallery: folder=%s page=%d per_page=%d → %d files, %d total',
                  folder or 'all', page, per_page, len(files), total)
        return jsonify({
            'files': files,
            'categories': categories,
            'total': total,
            'page': page,
            'per_page': per_page,
            'media_dir_set': bool(settings.get('media_dir', '')),
            'folder_counts': folder_counts,
            'current_folder': folder or 'all'
        })
    except Exception as e:
        log_error('api_gallery: %s', e)
        return jsonify({'error': str(e)}), 500


# Автоопределение media_dir по путям из БД. Перебирает стандартные директории.
# Открытие системного диалога выбора папки (через zenity/kdialog).
@media_bp.route('/api/pick_folder', methods=['POST'])
@admin_required
@api_error_handler
def api_pick_folder():
    import subprocess
    data = request.get_json(silent=True) or {}
    pick_type = data.get('type', 'folder')
    if pick_type == 'folder':
        zenity_cmd = ['zenity', '--file-selection', '--directory', '--title=Select folder']
        kdialog_cmd = ['kdialog', '--getexistingdirectory', '--title=Select folder']
        for cmd in [zenity_cmd, kdialog_cmd]:
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                if r.returncode == 0 and r.stdout.strip():
                    return jsonify({'path': r.stdout.strip()})
            except FileNotFoundError:
                continue
            except subprocess.TimeoutExpired:
                continue
    return jsonify({'error': 'no file picker available (install zenity or kdialog)'}), 400


# Просмотр файловой системы. Параметр: path — путь к директории.
@media_bp.route('/api/browse')
@admin_required
@api_error_handler
def api_browse():
    settings = _get_settings()
    path = request.args.get('path', '/')
    safe_path = _norm_path(path)
    if not os.path.exists(safe_path):
        safe_path = '/'
    media_dir = settings.get('media_dir', '')
    try:
        entries = []
        for name in sorted(os.listdir(safe_path), key=lambda n: (not os.path.isdir(os.path.join(safe_path, n)), n.lower())):
            full = os.path.join(safe_path, name)
            if name.lower() in _RESTRICTED_FOLDERS:
                continue
            try:
                rel_path = ''
                if media_dir:
                    rp = os.path.relpath(full, media_dir)
                    if not rp.startswith('..'):
                        rel_path = rp
                entries.append({'name': name, 'path': full, 'rel_path': rel_path, 'is_dir': os.path.isdir(full), 'mtime': int(os.path.getmtime(full)) if not os.path.isdir(full) else 0})
            except OSError:
                pass
        parent = os.path.dirname(safe_path) if safe_path != '/' else None
        return jsonify({'path': safe_path, 'parent': parent, 'entries': entries})
    except OSError as e:
        return jsonify({'error': str(e)}), 400


# Отдача медиафайла с поддержкой Range-запросов для видео. Параметр: path.
@media_bp.route('/api/media')
@auth_required
@api_error_handler
def api_media():
    filepath = request.args.get('path', '')
    if not filepath:
        log_debug_yellow('api_media: missing path')
        abort(404)
    safe = _safe_media_path(filepath, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        safe = _relocate_or_clean(filepath)
        if not safe:
            log_debug_yellow('api_media: not found path=%s', filepath)
            abort(404)
        log_debug_green('api_media: relocated path=%s → %s', filepath, safe)
    ext = os.path.splitext(safe)[1].lower()
    resp = send_file(safe, conditional=True)
    resp.headers['Cache-Control'] = _cache_control_header()
    mtime = os.path.getmtime(safe)
    fsize = os.path.getsize(safe)
    resp.headers['ETag'] = f'"{int(mtime)}-{fsize}"'
    if ext in _VIDEO_EXTS:
        resp.mimetype = 'video/' + ext[1:]
    log_debug('api_media: path=%s → %s (%d bytes)', filepath, safe, fsize)
    return resp


# Отдача превью изображения/видео. Если нет превью — отдаёт оригинал. Параметр: path.
@media_bp.route('/api/thumbnail')
@auth_required
@api_error_handler
def api_thumbnail():
    filepath = request.args.get('path', '')
    if not filepath:
        log_debug_yellow('api_thumbnail: missing path')
        abort(404)
    safe = _safe_media_path(filepath, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        safe = _relocate_or_clean(filepath)
        if not safe:
            log_debug_yellow('api_thumbnail: not found path=%s', filepath)
            abort(404)
    data = get_thumbnail(safe)
    if data:
        resp = send_file(io.BytesIO(data), mimetype='image/avif')
        resp.headers['Cache-Control'] = _cache_control_header()
        resp.headers['ETag'] = f'"{int(os.path.getmtime(safe))}-{len(data)}"'
        return resp
    ext = os.path.splitext(safe)[1].lower()
    if ext in _VIDEO_EXTS:
        abort(404)
    resp = send_file(safe, conditional=True)
    resp.headers['Cache-Control'] = _cache_control_header()
    mtime = os.path.getmtime(safe)
    fsize = os.path.getsize(safe)
    resp.headers['ETag'] = f'"{int(mtime)}-{fsize}"'
    return resp


# Информация о файле: размер, размеры изображения, теги из БД. Параметр: path.
@media_bp.route('/api/fileinfo')
@auth_required
@api_error_handler
def api_fileinfo():
    settings = _get_settings()
    raw_path = request.args.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not media_dir or not raw_path:
        return jsonify({'error': 'bad params'}), 400

    safe = _safe_media_path(raw_path, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        return jsonify({'error': 'file not found'}), 404

    info = {}
    stat = os.stat(safe)
    size = stat.st_size
    if size < 1024:
        info['size'] = f'{size} B'
    elif size < 1024 * 1024:
        info['size'] = f'{size / 1024:.1f} KB'
    else:
        info['size'] = f'{size / 1024 / 1024:.1f} MB'

    ext = os.path.splitext(raw_path)[1].lower()
    if ext in _IMAGE_EXTS:
        try:
            with Image.open(safe) as img:
                info['dimensions'] = f'{img.width}×{img.height}'
        except Exception:
            pass

    if os.path.exists(_DB_PATH):
        rel_for_db = raw_path
        if media_dir and raw_path.startswith(media_dir):
            rel_for_db = os.path.relpath(raw_path, media_dir)
        row = find_file_in_db(rel_for_db)
        if row:
            info['db_tags'] = row['tags']
            try:
                tag_colors, _ = _get_tag_categories()
                info['tag_categories'] = tag_colors
            except Exception:
                info['tag_categories'] = {}
        else:
            info['db_tags'] = ''
            info['tag_categories'] = {}

    return jsonify(info)


# Похожие изображения по пересечению тегов. Параметр: path.
@media_bp.route('/api/similar')
@api_error_handler
def api_similar():
    path = request.args.get('path', '')
    if not path:
        return jsonify({'error': 'no path'}), 400
    if not os.path.exists(_DB_PATH):
        return jsonify({'results': []})
    db = get_db()
    row = db.execute("SELECT tags FROM files WHERE path = ?", [path]).fetchone()
    if not row or not row[0]:
        db.close()
        return jsonify({'results': []})
    tags = [t.strip() for t in row[0].split(',') if t.strip()]
    if not tags:
        db.close()
        return jsonify({'results': []})
    similar = {}
    for tag in tags:
        rows = db.execute("""
            SELECT path, tags FROM files
            WHERE (',' || tags || ',') LIKE ('%,' || ? || ',%')
            AND path != ?
        """, [tag, path]).fetchall()
        for fpath, ftags in rows:
            if fpath not in similar:
                similar[fpath] = {'path': fpath, 'overlap': 0, 'total_tags': len(ftags.split(',')) if ftags else 0}
            similar[fpath]['overlap'] += 1
    db.close()
    results = sorted(similar.values(), key=lambda x: x['overlap'], reverse=True)[:50]
    return jsonify({'results': results})


# Получение тегов по MD5 с Rule34 и Danbooru. Параметр: path (относительный путь).
@media_bp.route('/api/fetch_file')
@admin_required
@api_error_handler
def api_fetch_file():
    settings = _get_settings()
    rel_path = request.args.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not rel_path or not media_dir:
        return jsonify({'error': 'bad params'}), 400

    filepath = _safe_media_path(rel_path, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return jsonify({'error': 'file not found'}), 404

    api_cache, md5_cache = _api_cache, _md5_cache
    with _lock:
        fname_md5 = _md5_from_filename(os.path.basename(rel_path))
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = fname_md5 or compute_md5(filepath)
            md5_cache[rel_path] = md5

        creds = settings.get('credentials', {})
        log_debug('api_fetch_file API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
                  'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
                  'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

        r34_result = api_cache.get(f'{md5}_r34')
        if r34_result is None:
            r34_result = fetch_tags('rule34', md5, settings)
            api_cache[f'{md5}_r34'] = r34_result
            time.sleep(API_DELAY)

        dan_result = api_cache.get(f'{md5}_dan')
        if dan_result is None:
            dan_result = fetch_tags('danbooru', md5, settings)
            api_cache[f'{md5}_dan'] = dan_result
            time.sleep(API_DELAY)

        # If MD5 came from filename and only one site found tags → try content MD5 for the other
        r34_tags0 = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags0 = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        if fname_md5 and md5 == fname_md5 and (bool(r34_tags0) != bool(dan_tags0)):
            content_md5 = compute_md5(filepath)
            if content_md5 != fname_md5:
                missing_r34 = not r34_tags0
                log_debug('api_fetch_file filename MD5 only found %s, trying content MD5 %s for %s',
                          'dan' if dan_tags0 else 'r34', content_md5, rel_path)
                if missing_r34:
                    r34_result = api_cache.get(f'{content_md5}_r34')
                    if r34_result is None:
                        r34_result = fetch_tags('rule34', content_md5, settings)
                        api_cache[f'{content_md5}_r34'] = r34_result
                        time.sleep(API_DELAY)
                else:
                    dan_result = api_cache.get(f'{content_md5}_dan')
                    if dan_result is None:
                        dan_result = fetch_tags('danbooru', content_md5, settings)
                        api_cache[f'{content_md5}_dan'] = dan_result
                        time.sleep(API_DELAY)

    # Save Danbooru categories to DB on fetch (for color-coded display)
    if isinstance(dan_result, dict) and dan_result.get('tags'):
        try:
            _ensure_categories(dan_result)
        except Exception:
            pass
    tag_categories = {}
    db_tags = ''
    if os.path.exists(_DB_PATH):
        row = find_file_in_db(rel_path)
        if row:
            db_tags = row['tags']
        try:
            tag_colors, _ = _get_tag_categories()
            tag_categories = tag_colors
        except Exception:
            pass

    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
    if r34_tags or dan_tags:
        _ensure_scan_results_table()
        _mark_tags_found(rel_path)
    else:
        _ensure_scan_results_table()
        _mark_tags_not_found(rel_path)

    if r34_tags or dan_tags:
        log_info_green('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    else:
        log_info_red('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    return jsonify({
        'r34': r34_result.get('tags', []),
        'r34_image': r34_result.get('file_url', ''),
        'r34_preview': r34_result.get('preview_url', ''),
        'dan': dan_result.get('tags', []),
        'dan_general': dan_result.get('tag_general', []),
        'dan_artist': dan_result.get('tag_artist', []),
        'dan_character': dan_result.get('tag_character', []),
        'dan_copyright': dan_result.get('tag_copyright', []),
        'dan_meta': dan_result.get('tag_meta', []),
        'dan_image': dan_result.get('large_file_url', '') or dan_result.get('file_url', ''),
        'dan_preview': dan_result.get('large_file_url', '') or dan_result.get('preview_url', ''),
        'db_tags': db_tags,
        'tag_categories': tag_categories,
        'md5': md5
    })
