"""Admin Blueprint: admin_panel, users CRUD, scan, dashboard.

Экспорт: admin_bp
"""

import datetime as _dt
import json
import os
import threading

from flask import Blueprint, jsonify, session, request, redirect, render_template, current_app

from ..auth import _has_users, _invalidate_users_cache, admin_required, api_error_handler
from ..config import _DB_PATH, load_settings, save_settings
from ..database import get_db
from ..i18n import LOCALE

admin_bp = Blueprint('admin_bp', __name__)


def _settings():
    return getattr(current_app, 'settings', load_settings())


@admin_bp.route('/admin')
def admin_panel():
    if _has_users():
        if not session.get('authenticated'):
            return redirect('/login')
        if session.get('role') != 'admin':
            return redirect('/')
    s = load_settings()
    theme = s.get('theme', 'dark')
    db = get_db()
    row = db.execute('SELECT id FROM users WHERE id = ?', [session.get('user_id', 0)]).fetchone()
    db.close()
    return render_template('admin/admin.html', page='admin', theme=theme, s=s,
                           self_id=row[0] if row else 0,
                            LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))


@admin_bp.route('/content-mgmnt')
def content_page_legacy():
    if session.get('role') != 'admin':
        return redirect('/')
    return redirect('/content-mgmt/tags-manage')


@admin_bp.route('/api/admin/users', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_users():
    try:
        db = get_db()
        rows = db.execute('SELECT id, username, role, created_at FROM users ORDER BY id').fetchall()
        db.close()
        users = [{'id': r[0], 'username': r[1], 'role': r[2], 'created_at': r[3]} for r in rows]
        return jsonify({'users': users})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@admin_bp.route('/api/admin/users', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_add_user():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    username = data.get('username', '').strip()
    password = data.get('password', '')
    role = data.get('role', 'user')
    if not username or len(password) < 4:
        return jsonify({'error': 'invalid_input'}), 400
    try:
        from werkzeug.security import generate_password_hash
        db = get_db()
        db.execute('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
                   [username, generate_password_hash(password), role])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@admin_bp.route('/api/admin/users/<int:user_id>', methods=['DELETE'])
@admin_required
@api_error_handler
def api_admin_delete_user(user_id):
    try:
        db = get_db()
        db.execute('DELETE FROM users WHERE id = ? AND role != \'admin\'', [user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 400


@admin_bp.route('/api/admin/users/<int:user_id>/role', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_set_role(user_id):
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    role = data.get('role', 'user')
    if role not in ('admin', 'user'):
        return jsonify({'error': 'invalid_role'}), 400
    try:
        db = get_db()
        db.execute('UPDATE users SET role = ? WHERE id = ?', [role, user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@admin_bp.route('/api/admin/users/<int:user_id>/password', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_set_password(user_id):
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    password = data.get('password', '')
    if len(password) < 4:
        return jsonify({'error': 'password_too_short'}), 400
    try:
        from werkzeug.security import generate_password_hash
        db = get_db()
        db.execute('UPDATE users SET password_hash = ? WHERE id = ?',
                   [generate_password_hash(password), user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@admin_bp.route('/api/rescan/full', methods=['POST'])
@admin_required
@api_error_handler
def api_rescan_full():
    from ..helpers import log_debug
    from ..tasks import scan as scan_module
    log_debug('rescan_full: full rescan requested')
    s = _settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        log_debug('rescan_full: no media_dir set')
        return jsonify({'ok': False, 'error': 'no media_dir'}), 400
    if scan_module._scan_in_progress:
        log_debug('rescan_full: scan already in progress')
        return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
    threading.Thread(target=scan_module.full_scan, daemon=True).start()
    return jsonify({'ok': True, 'async': True})


@admin_bp.route('/api/scan_folder', methods=['POST'])
@admin_required
@api_error_handler
def api_scan_folder():
    from ..helpers import log_debug
    from ..tasks import scan as scan_module
    log_debug('scan_folder: manual scan requested')
    s = _settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        log_debug('scan_folder: no media_dir set')
        return jsonify({'ok': False, 'error': 'no media_dir'}), 400
    log_debug('scan_folder: media_dir=%s', media_dir)
    if scan_module._scan_in_progress:
        log_debug('scan_folder: scan already in progress')
        return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
    threading.Thread(target=scan_module.quick_scan, args=(True,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})


@admin_bp.route('/api/scan_status', methods=['GET'])
@admin_required
@api_error_handler
def api_scan_status():
    from ..tasks import scan as scan_module
    return jsonify({'scan_in_progress': scan_module._scan_in_progress})


@admin_bp.route('/api/admin/scan-progress', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_scan_progress():
    from ..tasks import scan as scan_module
    with scan_module._scan_progress_lock:
        return jsonify({k: scan_module._scan_progress[k] for k in scan_module._scan_progress})


@admin_bp.route('/api/admin/dashboard', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_dashboard():
    db = get_db()
    try:
        total = db.execute('SELECT COUNT(*) FROM files').fetchone()[0]

        comics_total = db.execute(
            'SELECT COUNT(*) FROM comics'
        ).fetchone()[0]

        db_size = os.path.getsize(_DB_PATH) if os.path.exists(_DB_PATH) else 0
        db_size_str = f'{db_size / 1024 / 1024:.1f} MB' if db_size > 0 else '0 MB'

        _AUTO_TAGS = {'photo', 'video', 'gif', 'animated', 'sound'}
        all_tags_rows = db.execute(
            "SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ''"
        ).fetchall()
        tagged = 0
        auto_tagged = 0
        for row in all_tags_rows:
            file_tags = set(t.strip().lower() for t in row[0].split(',') if t.strip())
            if file_tags - _AUTO_TAGS:
                tagged += 1
            else:
                auto_tagged += 1
        untagged = total - len(all_tags_rows)

        rows = db.execute("SELECT type, COUNT(*) as cnt FROM files GROUP BY type").fetchall()
        img_cnt = video_cnt = other_cnt = 0
        for t, cnt in rows:
            t_lower = t.lower() if t else ''
            if t_lower == 'image':
                img_cnt += cnt
            elif t_lower == 'video':
                video_cnt += cnt
            else:
                other_cnt += cnt

        nhentai_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%nHentai%'").fetchone()[0]
        danbooru_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%Danbooru%'").fetchone()[0]
        rule34_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%Rule34%'").fetchone()[0]
        known = nhentai_cnt + danbooru_cnt + rule34_cnt
        local_cnt = total - known

        by_date = db.execute(
            'SELECT DATE(created_at, \'unixepoch\') as day, COUNT(*) as cnt FROM files WHERE created_at > 0 GROUP BY day ORDER BY day'
        ).fetchall()
        by_date_list = [{'date': r[0], 'count': r[1]} for r in by_date]

        recent = db.execute(
            'SELECT path, name, type, created_at FROM files WHERE name IS NOT NULL ORDER BY created_at DESC LIMIT 10'
        ).fetchall()
        recent_list = [{
            'id': i + 1,
            'filename': r[1] or '',
            'path': r[0] or '',
            'filetype': (r[2] or '').lstrip('.'),
            'created_at': _dt.datetime.fromtimestamp(r[3]).strftime('%Y-%m-%d %H:%M') if r[3] and r[3] > 0 else '',
        } for i, r in enumerate(recent)]

        return jsonify({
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
        })
    finally:
        db.close()


@admin_bp.route('/api/admin/backends/status', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_backends_status():
    from backends import BACKENDS
    result = {}
    for name, backend in BACKENDS.items():
        if hasattr(backend, 'is_available'):
            try:
                result[name] = backend.is_available()
            except Exception:
                result[name] = False
        else:
            result[name] = True
    return jsonify(result)
