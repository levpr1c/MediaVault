"""Blueprint: db_mgmt_bp — 14 роутов управления БД и кэшем.

Экспорт: db_mgmt_bp
"""

import json
import os
import sqlite3
import threading
import time

from flask import Blueprint, Response, jsonify, request, send_file, stream_with_context

from ..auth import admin_required, api_error_handler
from ..config import _DB_PATH, _ensure_db_dir
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_error,
    log_info,
)

db_mgmt_bp = Blueprint('db_mgmt_bp', __name__)


# ── Lazy-импорты из web_app (общее состояние, не вынесено yet) ──

def _web():
    import web_app as _wa
    return _wa


def _db_conn():
    return _web()._db_conn()


def _settings():
    return _web().settings


def _load_settings():
    return _web().load_settings()


def _save_settings(s):
    return _web().save_settings(s)


def _thumb_regen_progress():
    return _web()._thumb_regen_progress


def _thumb_regen_cancel_flag():
    return _web()._thumb_regen_cancel


def _regen_all_thumbnails():
    return _web()._regen_all_thumbnails()


def _get_thumbnail(fp):
    return _web()._get_thumbnail(fp)


def _api_cache_ref():
    return _web()._api_cache


def _md5_cache_ref():
    return _web()._md5_cache


def _quick_scan():
    return _web()._quick_scan()


# ── Скачивание файла БД (mediavault.db). ──

@db_mgmt_bp.route('/api/export_db', methods=['GET'])
@admin_required
@api_error_handler
def api_export_db():
    """Send the DB file as a download."""
    if not os.path.exists(_DB_PATH):
        return jsonify({'error': 'no database'}), 400
    return send_file(_DB_PATH, as_attachment=True, download_name='mediavault.db')


# ── Загрузка и замена БД из файла (с проверкой валидности SQLite). ──

@db_mgmt_bp.route('/api/import_db', methods=['POST'])
@admin_required
@api_error_handler
def api_import_db():
    """Replace the DB with an uploaded file."""
    if 'file' not in request.files:
        return jsonify({'error': 'no file'}), 400
    file = request.files['file']
    if not file.filename:
        return jsonify({'error': 'empty filename'}), 400
    try:
        _ensure_db_dir()
        tmp = _DB_PATH + '.import_tmp'
        file.save(tmp)
        conn = sqlite3.connect(tmp)
        conn.execute('SELECT COUNT(*) FROM files')
        conn.close()
        os.replace(tmp, _DB_PATH)
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


# ── Очистка кэша превью (таблица thumbnail_cache). ──

@db_mgmt_bp.route('/api/clear_thumb_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_thumb_cache():
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            count = db.total_changes
            db.close()
            log_info('clear_thumb_cache removed %d entries + checkpoint', count)
        except Exception as e:
            log_error('clear_thumb_cache error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})


# ── Перегенерация всех миниатюр (фон, асинхронно). ──

@db_mgmt_bp.route('/api/regenerate_thumbnails', methods=['POST'])
@admin_required
@api_error_handler
def api_regenerate_thumbnails():
    """Regenerate all thumbnails in background thread."""
    log_info('regenerate_thumbnails')
    if _thumb_regen_progress()['running']:
        return jsonify({'error': 'already running'}), 409
    threading.Thread(target=_regen_all_thumbnails, daemon=True).start()
    return jsonify({'ok': True})


# ── Статус перегенерации миниатюр. ──

@db_mgmt_bp.route('/api/regenerate_thumbnails_status', methods=['GET'])
@api_error_handler
def api_regenerate_thumbnails_status():
    return jsonify(_thumb_regen_progress())


# ── Генерация недостающих миниатюр (асинхронно, с прогрессом). ──

def _regen_missing_thumbnails():
    _wa = _web()
    global _thumb_regen_progress
    try:
        s = _load_settings()
        media_dir = s.get('media_dir', '')
        db = _db_conn()
        files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        db.close()
        total = len(files)
        generated = 0
        skipped = 0
        _wa._thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'missing'}
        log_debug('_regen_missing_thumbnails: checking %d files', total)
        for i, row in enumerate(files):
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            if os.path.exists(full):
                data = _get_thumbnail(full)
                if data:
                    generated += 1
                else:
                    skipped += 1
            else:
                skipped += 1
            _wa._thumb_regen_progress['current'] = i + 1
            _wa._thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_missing_thumbnails: %d generated, %d skipped / %d total', generated, skipped, total)
    except Exception as e:
        log_error('_regen_missing_thumbnails error: %s', e)
    finally:
        _wa._thumb_regen_progress['running'] = False


@db_mgmt_bp.route('/api/generate_missing_thumbnails', methods=['POST'])
@admin_required
@api_error_handler
def api_generate_missing_thumbnails():
    """Generate thumbnails for files that don't have one yet (async)."""
    log_info('generate_missing_thumbnails')
    if _thumb_regen_progress()['running']:
        return jsonify({'error': 'already running'}), 409
    threading.Thread(target=_regen_missing_thumbnails, daemon=True).start()
    return jsonify({'ok': True})


# ── SSE-поток: очистка + перегенерация всех миниатюр с живым прогрессом. ──

@db_mgmt_bp.route('/api/regenerate_thumbnails/stream', methods=['GET'])
@admin_required
@api_error_handler
def api_regen_thumbnails_stream():
    """SSE stream: clear cache + regenerate all thumbnails with live progress."""
    log_info('regenerate_thumbnails/stream')
    if _thumb_regen_progress()['running']:
        return jsonify({'error': 'already running'}), 409

    _wa = _web()

    def generate():
        try:
            s = _load_settings()
            media_dir = s.get('media_dir', '')
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.commit()
            files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
            db.close()
            total = len(files)
            generated = 0
            skipped = 0
            failed = 0
            _wa._thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'}
            _wa._thumb_regen_cancel = False

            log_debug('regen_thumbnails/stream: regenerating %d thumbnails', total)
            yield f'data: {json.dumps({"type": "start", "total": total})}\n\n'

            for i, row in enumerate(files):
                if _wa._thumb_regen_cancel:
                    yield f'data: {json.dumps({"type": "cancelled", "current": i, "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
                    log_debug('regen_thumbnails/stream: cancelled at %d/%d', i, total)
                    return

                full = os.path.join(media_dir, row[0]) if media_dir else row[0]
                t0 = time.time()
                status = 'skipped'

                if os.path.exists(full):
                    try:
                        data = _get_thumbnail(full)
                        elapsed = time.time() - t0
                        if data:
                            status = 'generated'
                            generated += 1
                            log_debug_green('regen_thumbnails [%d/%d] GENERATED (%.2fs) %s', i + 1, total, elapsed, row[0])
                        else:
                            status = 'failed'
                            failed += 1
                            log_debug_red('regen_thumbnails [%d/%d] FAILED (%.2fs) %s', i + 1, total, elapsed, row[0])
                    except Exception as e:
                        elapsed = time.time() - t0
                        status = 'failed'
                        failed += 1
                        log_debug_red('regen_thumbnails [%d/%d] ERROR (%.2fs) %s: %s', i + 1, total, elapsed, row[0], e)
                else:
                    elapsed = time.time() - t0
                    skipped += 1
                    log_debug('regen_thumbnails [%d/%d] SKIP (not found) (%.2fs) %s', i + 1, total, elapsed, row[0])

                _wa._thumb_regen_progress['current'] = i + 1
                _wa._thumb_regen_progress['skipped'] = skipped

                yield f'data: {json.dumps({"type": "progress", "current": i + 1, "total": total, "status": status, "path": row[0], "generated": generated, "skipped": skipped, "failed": failed})}\n\n'

            yield f'data: {json.dumps({"type": "done", "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
            log_debug('regen_thumbnails/stream: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
        except GeneratorExit:
            pass
        except Exception as e:
            log_error('regen_thumbnails/stream error: %s', e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _wa._thumb_regen_progress['running'] = False
            _wa._thumb_regen_cancel = False

    return Response(stream_with_context(generate()), mimetype='text/event-stream')


# ── Отмена перегенерации миниатюр. ──

@db_mgmt_bp.route('/api/cancel_regen', methods=['POST'])
@admin_required
@api_error_handler
def api_cancel_regen():
    """Cancel ongoing thumbnail regeneration."""
    _wa = _web()
    if not _wa._thumb_regen_progress['running']:
        return jsonify({'error': 'not running'}), 400
    _wa._thumb_regen_cancel = True
    log_info('cancel_regen: cancellation requested')
    return jsonify({'ok': True})


# ── Инкрементирует cache_buster — браузер перезапросит thumbnail/media. ──

@db_mgmt_bp.route('/api/clear_browser_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_browser_cache():
    s = _load_settings()
    s['cache_buster'] = s.get('cache_buster', 0) + 1
    _save_settings(s)
    log_info('clear_browser_cache: busted to %d', s['cache_buster'])
    return jsonify({'ok': True, 'cache_buster': s['cache_buster']})


# ── Очистка in-memory кэша (API + MD5) и таблицы scan_results. ──

@db_mgmt_bp.route('/api/clear_tag_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_tag_cache():
    """Clear API cache, MD5 cache, and scan_results table."""
    log_info('clear_tag_cache')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM scan_results')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tag_cache: cleared scan_results + checkpoint')
        except Exception as e:
            log_error('clear_tag_cache error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})


# ── Очистка таблиц files, scan_results, auto_scan (категории сохраняются). ──

@db_mgmt_bp.route('/api/clear_database', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_database():
    """Clear files, thumb_cache, scan_results, auto_scan. Start fresh scan."""
    log_info('clear_database')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if not os.path.exists(_DB_PATH):
        return jsonify({'ok': True})
    try:
        db = _db_conn()
        db.execute('DELETE FROM files')
        db.execute('DELETE FROM thumbnail_cache')
        db.execute('DELETE FROM scan_results')
        db.execute('DELETE FROM auto_scan')
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        db.commit()
        db.close()
        s = _load_settings()
        s['startup_scan_count'] = 0
        _save_settings(s)
        log_info('clear_database: cleared files, thumb_cache, scan_results, auto_scan + checkpoint')
        return jsonify({'ok': True})
    except Exception as e:
        log_error('clear_database error: %s', e)
        return jsonify({'error': str(e)}), 500


# ── Полная очистка: кэш тегов + превью + БД + фоновое пересканирование. ──

@db_mgmt_bp.route('/api/clear_all', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_all():
    """Clear everything: tag cache, thumb cache, database — then rescan in background."""
    log_info('clear_all: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    api_clear_tag_cache()
    api_clear_thumb_cache()
    api_clear_database()
    if _settings().get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('clear_all: done, background scan started')
    return jsonify({'ok': True})


# ── Очистка таблиц тегов (tags + tag_category_members), кэша и результатов сканирования. ──

@db_mgmt_bp.route('/api/clear_tags', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_tags():
    """Clear tags tables, API cache, MD5 cache, scan_results, auto_scan. Keep categories."""
    log_info('clear_tags: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tags: cleared tag_category_members, scan_results, auto_scan + checkpoint')
        except Exception as e:
            log_error('clear_tags db error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})


# ── Полная очистка БД: всё кроме users, comics, comic_pages. ──

@db_mgmt_bp.route('/api/delete_all', methods=['POST'])
@admin_required
@api_error_handler
def api_delete_all():
    """Delete everything except users, comics, comic_pages. Rescan in background."""
    log_info('delete_all: starting')
    _wa = _web()
    _wa._api_cache = {}
    _wa._md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('PRAGMA busy_timeout=15000')
            db.execute('DELETE FROM files')
            db.execute('DELETE FROM tag_categories')
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('delete_all: cleared files, categories, scan data, thumbs + checkpoint')
        except Exception as e:
            log_error('delete_all db error: %s', e)
            return jsonify({'error': str(e)}), 500
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    if _settings().get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('delete_all: done, background scan started')
    return jsonify({'ok': True})
