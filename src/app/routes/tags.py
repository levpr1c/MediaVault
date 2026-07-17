"""Blueprint tags_bp — роуты для тегов (autocomplete, add/remove, bulk).

Экспорт: tags_bp
"""

import os

from flask import Blueprint, jsonify, request

from ..auth import admin_required, api_error_handler

tags_bp = Blueprint('tags_bp', __name__)


def _web_app():
    """Lazy import web_app to avoid circular imports at module load time."""
    import web_app
    return web_app


# ── Routes ──────────────────────────────────────────────────────────────


@tags_bp.route('/api/tags/autocomplete')
@admin_required
@api_error_handler
def api_tags_autocomplete():
    """Autocomplete: search tags in local DB."""
    q = request.args.get('q', '').strip()
    if not q or len(q) < 2:
        return jsonify([])
    wa = _web_app()
    db = wa._db_conn()
    try:
        rows = db.execute(
            'SELECT DISTINCT tags FROM files WHERE tags IS NOT NULL AND tags != ""'
        ).fetchall()
        all_tags = set()
        for (tags_str,) in rows:
            for t in tags_str.split(','):
                t = t.strip()
                if t and q.lower() in t.lower():
                    all_tags.add(t)
        sorted_tags = sorted(all_tags)[:20]
        return jsonify(sorted_tags)
    finally:
        db.close()


# Добавление/удаление тегов у файла.
@tags_bp.route('/api/tags', methods=['POST'])
@admin_required
@api_error_handler
def api_tags():
    wa = _web_app()
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    path = data.get('path', '')
    tags = data.get('tags', [])
    action = data.get('action', 'add')
    if not path or not tags:
        return jsonify({'error': 'invalid_input'}), 400
    rel = os.path.relpath(path, wa.settings.get('media_dir', '/'))
    if rel.startswith('..'):
        return jsonify({'error': 'invalid_path'}), 400
    db = wa._db_conn()
    row = db.execute('SELECT id, tags FROM files WHERE path = ?', [rel]).fetchone()
    if not row:
        db.close()
        return jsonify({'error': 'file_not_found'}), 404
    fid, existing_tags = row
    tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
    if action == 'add':
        tag_set.update(tags)
    else:
        tag_set.difference_update(tags)
    db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
    db.commit()
    db.close()
    return jsonify({'ok': True, 'tags': ','.join(sorted(tag_set))})


# Массовое добавление/удаление тега для всех файлов.
@tags_bp.route('/api/tags/bulk', methods=['POST'])
@admin_required
@api_error_handler
def api_tags_bulk():
    wa = _web_app()
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    tag = data.get('tag', '').strip()
    action = data.get('action', 'add')
    if not tag:
        return jsonify({'error': 'invalid_input'}), 400
    db = wa._db_conn()
    try:
        rows = db.execute('SELECT id, tags FROM files').fetchall()
        for fid, existing_tags in rows:
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            if action == 'add':
                tag_set.add(tag)
            else:
                tag_set.discard(tag)
            db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
        db.commit()
    finally:
        db.close()
    return jsonify({'ok': True})
