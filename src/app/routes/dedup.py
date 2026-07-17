"""Blueprint: dedup_bp — 5 роутов дедупликации и перехеширования.

Экспорт: dedup_bp
"""

import os
import threading

from flask import Blueprint, jsonify, request

from ..auth import admin_required, api_error_handler
from ..config import _DB_PATH
from ..helpers import (
    log_debug,
    log_debug_yellow,
    log_error,
    log_info,
    log_warning,
)

dedup_bp = Blueprint('dedup_bp', __name__)


# ── Lazy-импорты из web_app (общее состояние, не вынесено yet) ──

def _web():
    import web_app as _wa
    return _wa


def _db_conn():
    return _web()._db_conn()


def _settings():
    return _web().settings


def _rehash_progress_ref():
    return _web()._rehash_progress


def _compute_dhash(filepath):
    return _web()._compute_dhash(filepath)


def _relocate_or_clean(old_rel_path):
    return _web()._relocate_or_clean(old_rel_path)


# ── Локальные хелперы (из web_app.py) ──

def _has_sample_prefix(name):
    return name.lower().startswith('sample_')


def _has_real_tags(tags_str):
    if not tags_str:
        return False
    return any(t.strip() for t in tags_str.split(','))


# ── Удаление дубликатов по имени+размеру. Теги дубля объединяются с оригиналом. ──

@dedup_bp.route('/api/deduplicate', methods=['POST'])
@admin_required
@api_error_handler
def api_deduplicate():
    if not os.path.exists(_DB_PATH):
        return jsonify({'error': 'db not found'}), 400
    try:
        db = _db_conn()
        rows = db.execute('SELECT path, name, COALESCE(tags,\'\') as tags, COALESCE(size,0) as sz FROM files ORDER BY name, sz').fetchall()
        seen = {}
        remove = []
        for path, name, tags, sz in rows:
            parent = os.path.dirname(path)
            key = (name, sz, parent)
            if key in seen:
                prev_path, prev_tags = seen[key]
                merged = prev_tags
                dup_tags = tags
                if dup_tags:
                    if merged:
                        merged = ','.join(sorted(set(merged.split(',') + dup_tags.split(','))))
                    else:
                        merged = dup_tags
                log_debug('dedup: merging %s -> %s', path, prev_path)
                db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, prev_path])
                remove.append(path)
            else:
                seen[key] = (path, tags)
        for p in remove:
            db.execute('DELETE FROM file_tags WHERE path = ?', [p])
            db.execute('DELETE FROM files WHERE path = ?', [p])
        db.commit()
        db.close()
        log_info('dedup: removed %d duplicates', len(remove))
        return jsonify({'ok': True, 'removed': len(remove)})
    except Exception as e:
        log_error('deduplicate error: %s', e)
        return jsonify({'error': str(e)}), 500


# ── Perceptual hash rehash (compute missing) ──

@dedup_bp.route('/api/rehash', methods=['POST'])
@admin_required
@api_error_handler
def api_rehash():
    _wa = _web()
    if _wa._rehash_progress['status'] == 'running':
        return jsonify({'error': 'rehash already running'}), 400
    try:
        db = _db_conn()
        rows = db.execute("SELECT path FROM files WHERE type='image' AND (phash IS NULL OR phash = '')").fetchall()
        db.close()
        if not rows:
            return jsonify({'ok': True, 'done': 0, 'total': 0})
        total = len(rows)
        _wa._rehash_progress = {'status': 'running', 'done': 0, 'total': total, 'error': ''}
        media_dir = _settings().get('media_dir', '')

        def _run():
            db2 = _db_conn()
            try:
                for i, (row,) in enumerate(rows):
                    if _wa._rehash_progress['status'] != 'running':
                        break
                    full = os.path.join(media_dir, row) if media_dir else row
                    if os.path.exists(full):
                        ph = _compute_dhash(full)
                        if ph:
                            db2.execute('UPDATE files SET phash = ? WHERE path = ?', [ph, row])
                    if i % 50 == 0:
                        db2.commit()
                    _wa._rehash_progress['done'] = i + 1
                db2.commit()
                _wa._rehash_progress['status'] = 'done'
            except Exception as e:
                log_error('rehash error: %s', e)
                _wa._rehash_progress['status'] = 'error'
                _wa._rehash_progress['error'] = str(e)
            finally:
                db2.close()

        threading.Thread(target=_run, daemon=True).start()
        return jsonify({'ok': True, 'total': total})
    except Exception as e:
        log_error('rehash error: %s', e)
        return jsonify({'error': str(e)}), 500


@dedup_bp.route('/api/rehash-progress')
@admin_required
@api_error_handler
def api_rehash_progress():
    return jsonify(_rehash_progress_ref())


# ── Smart duplicate detection (phash + cross-folder + sample_XXX) ──

@dedup_bp.route('/api/find-duplicates', methods=['POST'])
@admin_required
@api_error_handler
def api_find_duplicates():
    try:
        db = _db_conn()
        media_dir = _settings().get('media_dir', '')
        rows = db.execute("SELECT path, name, type, COALESCE(size,0) as sz, COALESCE(phash,'') as phash, COALESCE(folder_type,'') as folder_type, COALESCE(tags,'') as tags FROM files").fetchall()

        # Stale records: files in DB no longer on disk → try relocate, else delete
        valid_rows = []
        stale_found = 0
        relocated = 0
        for row in rows:
            path = row[0]
            full = os.path.join(media_dir, path) if media_dir else path
            if os.path.exists(full):
                valid_rows.append(row)
            else:
                # Try to find file by basename in media_dir first
                new_path = _relocate_or_clean(path)
                if new_path:
                    relocated += 1
                    # Re-create row with updated path for duplicate detection
                    new_row = list(row)
                    new_row[0] = os.path.relpath(new_path, media_dir) if media_dir else new_path
                    valid_rows.append(tuple(new_row))
                else:
                    stale_found += 1
        if relocated:
            log_debug_yellow('find-duplicates: relocated %d files by basename', relocated)
        if stale_found:
            log_debug_yellow('find-duplicates: removed %d stale DB records (not found anywhere)', stale_found)
        rows = valid_rows

        # Auto-compute phash for files missing it (images only)
        compute_count = 0
        for i, (path, name, ftype, sz, phash, folder_type, tags) in enumerate(rows):
            if not phash and ftype == 'image':
                full = os.path.join(media_dir, path) if media_dir else path
                if os.path.exists(full):
                    ph = _compute_dhash(full)
                    if ph:
                        db.execute('UPDATE files SET phash = ? WHERE path = ?', [ph, path])
                        rows[i] = (path, name, ftype, sz, ph, folder_type, tags)
                        compute_count += 1
                        if compute_count % 50 == 0:
                            db.commit()
        db.commit()
        db.close()
        # Group by phash only (cross-folder by design)
        phash_groups = {}
        for path, name, ftype, sz, phash, folder_type, tags in rows:
            if phash:
                phash_groups.setdefault(phash, []).append({'path': path, 'name': name, 'size': sz, 'type': ftype, 'folder_type': folder_type, 'tags': tags})
        groups = []
        for phash, flist in phash_groups.items():
            if len(flist) > 1:
                for f in flist:
                    f['is_sample'] = _has_sample_prefix(f['name'])
                # Sort: non-sample first, then files WITH tags first, then by size desc
                flist.sort(key=lambda x: (x['is_sample'], not _has_real_tags(x.get('tags', '')), -x['size']))
                # Mark keeper:
                # - If any file lacks real tags → files WITHOUT tags are suggested (checked), files WITH tags are keepers
                # - If ALL files have tags (or none do) → first is keeper, rest checked
                tag_mask = [_has_real_tags(f.get('tags', '')) for f in flist]
                any_without = any(not t for t in tag_mask)
                for i, f in enumerate(flist):
                    if any_without:
                        f['keeper'] = tag_mask[i]
                    else:
                        f['keeper'] = (i == 0)
                groups.append({'key': 'phash:' + phash[:8], 'files': flist, 'type': 'phash'})
        return jsonify({'ok': True, 'groups': groups, 'total': len(groups), 'computed': compute_count})
    except Exception as e:
        log_error('find-duplicates error: %s', e)
        return jsonify({'error': str(e)}), 500


@dedup_bp.route('/api/remove-duplicates', methods=['POST'])
@admin_required
@api_error_handler
def api_remove_duplicates():
    data = request.get_json(force=True, silent=True)
    if data is None:
        return jsonify({'error': 'invalid json'}), 400
    paths = data.get('paths', [])
    if not paths:
        return jsonify({'error': 'no paths'}), 400
    try:
        db = _db_conn()
        media_dir = _settings().get('media_dir', '')
        deleted = 0
        for p in paths:
            full = os.path.join(media_dir, p) if media_dir else p
            try:
                if os.path.exists(full):
                    os.remove(full)
            except OSError as e:
                log_warning('remove-duplicates: could not delete file %s: %s', p, e)
            db.execute('DELETE FROM file_tags WHERE path = ?', [p])
            db.execute('DELETE FROM files WHERE path = ?', [p])
            deleted += 1
        db.commit()
        db.close()
        log_info('remove-duplicates: removed %d files from DB + disk', deleted)
        return jsonify({'ok': True, 'removed': deleted})
    except Exception as e:
        log_error('remove-duplicates error: %s', e)
        return jsonify({'error': str(e)}), 500
