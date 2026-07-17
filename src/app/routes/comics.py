"""Blueprint: comics_bp — 9 роутов CRUD комиксов + metadata export/import.

Экспорт: comics_bp
"""

import json
import os
import time

from flask import Blueprint, jsonify, request

from ..auth import admin_required, api_error_handler
from ..database import _categorize_r34_tag
from ..helpers import log_debug, log_error, log_info_green

comics_bp = Blueprint('comics_bp', __name__)


# ── Lazy-импорты из web_app (общее состояние, не вынесено yet) ──

def _web():
    import web_app as _wa
    return _wa


def _db_conn():
    return _web()._db_conn()


def _settings():
    return _web().settings


def _safe_media_path(requested_path, allow_restricted=False):
    return _web()._safe_media_path(requested_path, allow_restricted=allow_restricted)


def _get_file_type(ext):
    return _web()._get_file_type(ext)


def _get_image_dimensions(filepath):
    return _web()._get_image_dimensions(filepath)


def _ensure_scan_results_table():
    return _web()._ensure_scan_results_table()


def _mark_tags_found(rel_path):
    return _web()._mark_tags_found(rel_path)


# ── Поиск комиксов по названию. ──

@comics_bp.route('/api/comics/search')
@api_error_handler
def api_comics_search():
    q = request.args.get('q', '').strip().lower()
    if not q:
        return jsonify([])
    try:
        db = _db_conn()
        rows = db.execute('''
            SELECT c.id, c.title, c.cover_path, c.created_at,
              (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page
            FROM comics c
            WHERE LOWER(c.title) LIKE ?
            ORDER BY c.created_at DESC
        ''', ['%' + q + '%']).fetchall()
        db.close()
        return jsonify([{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[4],
            'created_at': r[3]
        } for r in rows])
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Список всех комиксов. ──

@comics_bp.route('/api/comics/list')
@api_error_handler
def api_comics_list():
    db = None
    try:
        db = _db_conn()
        rows = db.execute('''
            SELECT c.id, c.title, c.cover_path, c.created_at, c.source,
              (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page,
              (SELECT COUNT(*) FROM comic_pages WHERE comic_id = c.id) as page_count
            FROM comics c ORDER BY c.created_at DESC
        ''').fetchall()
        return jsonify([{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[5],
            'created_at': r[3],
            'source': r[4] or '',
            'page_count': r[6]
        } for r in rows])
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        if db: db.close()


# ── Создание нового комикса из списка файлов. ──

@comics_bp.route('/api/comics/add', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_add():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    title = data.get('title', '').strip()
    paths = data.get('paths', [])
    if not title:
        return jsonify({'error': 'title required'}), 400
    if not paths:
        return jsonify({'error': 'at least one file required'}), 400
    try:
        db = _db_conn()
        media_dir = _settings().get('media_dir', '')
        cover = data.get('cover_path') or (paths[0] if paths else None)
        source = data.get('source', '')
        source_id = data.get('source_id', '')
        c = db.execute('INSERT INTO comics (title, cover_path, source, source_id) VALUES (?, ?, ?, ?)',
                       [title, cover, source, source_id])
        comic_id = c.lastrowid
        for i, p in enumerate(paths):
            db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)', [comic_id, i+1, p])
        db.commit()
        db.close()
        return jsonify({'id': comic_id, 'title': title})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Удаление комикса и всех его страниц. ──

@comics_bp.route('/api/comics/delete', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_delete():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    if not comic_id:
        return jsonify({'error': 'id required'}), 400
    try:
        db = _db_conn()
        db.execute('DELETE FROM comic_pages WHERE comic_id = ?', [comic_id])
        db.execute('DELETE FROM comics WHERE id = ?', [comic_id])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Данные комикса со страницами. ──

@comics_bp.route('/api/comics/get', methods=['POST'])
@api_error_handler
def api_comics_get():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    if not comic_id:
        return jsonify({'error': 'id required'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id, title, cover_path FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        pages = db.execute('SELECT page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number', [comic_id]).fetchall()
        db.close()
        return jsonify({
            'id': row[0],
            'title': row[1],
            'cover': row[2],
            'pages': [{'page_number': p[0], 'path': p[1]} for p in pages]
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Обновление комикса (название, страницы, обложка). ──

@comics_bp.route('/api/comics/update', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_update():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    title = data.get('title', '').strip()
    if not comic_id or not title:
        return jsonify({'error': 'id and title required'}), 400
    paths = data.get('paths', [])
    if not paths:
        return jsonify({'error': 'at least one file required'}), 400
    try:
        db = _db_conn()
        cover = data.get('cover_path') or paths[0]
        db.execute('UPDATE comics SET title = ?, cover_path = ? WHERE id = ?', [title, cover, comic_id])
        db.execute('DELETE FROM comic_pages WHERE comic_id = ?', [comic_id])
        for i, p in enumerate(paths):
            db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)', [comic_id, i+1, p])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Добавление тега к странице комикса с указанием source (r34/dan/nhentai). ──

@comics_bp.route('/api/comics/pages/tag', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_pages_tag():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    path = data.get('path', '')
    tag = data.get('tag', '').strip()
    source = data.get('source', '') or ''
    if not path or not tag:
        return jsonify({'error': 'bad params'}), 400
    if source and source not in ('r34', 'dan', 'nhentai', 'manual'):
        return jsonify({'error': 'invalid source'}), 400

    source_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'manual': 'manual'}
    cat_source = source_map.get(source, 'manual') if source else ''
    # Относительный или абсолютный путь → нормализуем до rel от media_dir
    media_dir = _settings().get('media_dir', '/')
    if os.path.isabs(path):
        rel = os.path.relpath(path, media_dir)
    else:
        rel = path
    if rel.startswith('..'):
        return jsonify({'error': 'invalid_path'}), 400

    db = _db_conn()
    try:
        # 1. Add tag to file's tags
        row = db.execute('SELECT id, tags FROM files WHERE path = ?', [rel]).fetchone()
        if row:
            fid, existing_tags = row
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            tag_set.add(tag)
            db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
        else:
            filepath = _safe_media_path(rel, allow_restricted=True)
            if not filepath or not os.path.exists(filepath):
                return jsonify({'error': 'file not found'}), 404
            ext = os.path.splitext(filepath)[1].lower()
            ftype = _get_file_type(ext)
            stat = os.stat(filepath)
            width, height = 0, 0
            if ftype == 'image':
                width, height = _get_image_dimensions(filepath)
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                [rel, os.path.basename(rel), ftype, stat.st_size, int(stat.st_mtime), tag, width, height, int(time.time())]
            )

        # 2. Add tag to category system if source is known
        if source:
            cat = 'general'
            if source == 'r34':
                cat = _categorize_r34_tag(tag)
            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                       [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = excluded.source,
                    last_updated = excluded.last_updated
            """, [tag, cat, cat_source, int(time.time())])

        # 3. Mark found in scan_results
        _ensure_scan_results_table()
        _mark_tags_found(rel)

        db.commit()
        return jsonify({'ok': True, 'tag': tag})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        db.close()


# ── Metadata export ──

@comics_bp.route('/api/comics/metadata-export')
@admin_required
@api_error_handler
def api_comics_metadata_export():
    comic_id = request.args.get('comic_id', type=int)
    if not comic_id:
        return jsonify({'error': 'Missing comic_id'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id, title, cover_path, created_at, source, source_id, tags FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        pages = db.execute('SELECT page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number', [comic_id]).fetchall()
        db.close()

        tags_list = [t.strip() for t in (row[6] or '').split(',') if t.strip()] if row[6] else []

        metadata = {
            'version': 1,
            'title': row[1],
            'source': row[4] or '',
            'source_id': row[5] or '',
            'tags': tags_list,
            'cover': os.path.basename(row[2]) if row[2] else '',
            'pages': [os.path.basename(p[1]) for p in pages]
        }

        if row[4] == 'nhentai' and row[5]:
            metadata['source_url'] = f'https://nhentai.net/g/{row[5]}/'

        if tags_list:
            db2 = _db_conn()
            placeholders = ','.join('?' * len(tags_list))
            cat_rows = db2.execute(f'SELECT tag_name, category FROM tag_category_members WHERE tag_name IN ({placeholders})', tags_list).fetchall()
            db2.close()
            tbc = {}
            for cr in cat_rows:
                tbc.setdefault(cr[1], []).append(cr[0])
            metadata['tags_by_category'] = tbc

        media_dir = _settings().get('media_dir', '/')
        if pages:
            folder = os.path.dirname(os.path.join(media_dir, pages[0][1]))
            meta_path = os.path.join(folder, 'metadata.json')
            with open(meta_path, 'w', encoding='utf-8') as f:
                json.dump(metadata, f, ensure_ascii=False, indent=2)
            return jsonify({'ok': True, 'path': meta_path})
        return jsonify({'ok': True, 'metadata': metadata})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Metadata import ──

@comics_bp.route('/api/comics/metadata-import', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_metadata_import():
    comic_id = request.args.get('comic_id', type=int)
    if not comic_id:
        return jsonify({'error': 'Missing comic_id'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        page = db.execute('SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number LIMIT 1', [comic_id]).fetchone()
        if not page:
            db.close()
            return jsonify({'error': 'no_pages'}), 404

        media_dir = _settings().get('media_dir', '/')
        folder = os.path.dirname(os.path.join(media_dir, page[0]))
        meta_path = os.path.join(folder, 'metadata.json')

        if not os.path.exists(meta_path):
            db.close()
            return jsonify({'error': 'metadata.json not found in ' + folder}), 404

        with open(meta_path, 'r', encoding='utf-8') as f:
            meta = json.load(f)

        title = meta.get('title', '').strip() or row[1]
        source = meta.get('source', '')
        source_id = meta.get('source_id', '')
        new_tags = ','.join(meta.get('tags', []))
        db.execute('UPDATE comics SET title=?, source=?, source_id=?, tags=? WHERE id=?',
                   [title, source, source_id, new_tags, comic_id])

        tbc = meta.get('tags_by_category', {}) or {}
        for cat_name, tag_list in tbc.items():
            for tag in tag_list:
                db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                           [cat_name, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                db.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                    VALUES (?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                        category = excluded.category, last_updated = excluded.last_updated""",
                           [tag, cat_name, 'auto', int(time.time())])

        db.commit()
        db.close()
        return jsonify({'ok': True, 'message': 'Metadata imported', 'title': title})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
