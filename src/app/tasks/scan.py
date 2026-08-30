"""Логика сканирования: авто-теги, прогресс, quick_scan, full_scan.

Скопировано из web_app.py:1462-1756 + scan functions (4166-4524).
"""

import asyncio
import math
import os
import shutil
import subprocess
import time

from PIL import Image
from sqlalchemy import text

from .. import state as _state
from ..config import (
    _AUDIO_EXTS,
    _AUTO_TAG_MAP,
    _DB_PATH,
    _IMAGE_EXTS,
    _MEDIA_EXTS,
    _VIDEO_EXTS,
    load_settings,
    save_settings,
)
from ..database import get_async_session
from ..helpers import (
    log_debug,
    log_debug_green,
    log_debug_red,
    log_debug_yellow,
    log_error,
    log_info,
    log_info_green,
    log_warning,
)
from ..services.content_classifier import classify_content_full

IMAGE_EXTS = _IMAGE_EXTS
VIDEO_EXTS = _VIDEO_EXTS
AUDIO_EXTS = _AUDIO_EXTS
MEDIA_EXTS = _MEDIA_EXTS
AUTO_TAG_MAP = _AUTO_TAG_MAP

_scan_lock = asyncio.Lock()
_scan_in_progress = False

_scan_progress_lock = asyncio.Lock()
_scan_progress = {
    'status': 'idle',
    'current_folder': '',
    'type': '',
    'total_folders': 0,
    'folders_done': 0,
    'error': ''
}


def _walk_media_tree(media_dir):
    """Собирает (root, dirs, files) из os.walk, отфильтровывая dot-директории.

    CPU-bound: выполняется в отдельном потоке через asyncio.to_thread.
    """
    result = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        result.append((root, dirs, files))
    return result


async def ensure_auto_scan_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception:
        pass


async def ensure_scan_results_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)'))
            await session.commit()
    except Exception:
        pass


async def get_auto_tags(filepath):
    ext = os.path.splitext(filepath)[1].lower()
    tags = AUTO_TAG_MAP.get(ext, '')
    if ext in VIDEO_EXTS and tags and await video_has_audio(filepath):
        tags += ',sound'
    return tags


_FFPROBE_AVAILABLE = None


def _video_has_audio_sync(filepath):
    global _FFPROBE_AVAILABLE
    if _FFPROBE_AVAILABLE is None:
        _FFPROBE_AVAILABLE = shutil.which('ffprobe') is not None
    if not _FFPROBE_AVAILABLE:
        return False
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
             '--', filepath],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'audio'
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return False


async def video_has_audio(filepath):
    """CPU-bound (subprocess ffprobe): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_video_has_audio_sync, filepath)


async def get_aspect_ratio_tag(width, height):
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''


def _is_dir_empty_sync(path):
    try:
        for entry in os.scandir(path):
            if entry.is_file(follow_symlinks=False) and not entry.name.startswith('.'):
                return False
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith('.'):
                for sub in os.scandir(entry.path):
                    if sub.is_file(follow_symlinks=False) and not sub.name.startswith('.'):
                        return False
        return True
    except Exception:
        return True


async def is_dir_empty(path):
    """CPU-bound (os.scandir): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_is_dir_empty_sync, path)


def _count_media_files_sync(media_dir):
    count = 0
    for _root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            if os.path.splitext(f)[1].lower() in MEDIA_EXTS:
                count += 1
    return count


async def count_media_files(media_dir):
    """CPU-bound (os.walk): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_count_media_files_sync, media_dir)


async def mark_tags_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 1, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await session.commit()
        log_debug_green('tags_found marked for %s', rel_path)
    except Exception:
        pass


async def has_tags_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM scan_results WHERE path = :path AND tags_found = 1'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def mark_tags_not_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 0, :found_at)'),
                                  {'path': rel_path, 'found_at': int(time.time())})
            await session.commit()
        log_debug_red('tags_not_found marked for %s', rel_path)
    except Exception:
        pass


async def was_tags_not_found(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM scan_results WHERE path = :path AND tags_found = 0'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def is_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(text('SELECT 1 FROM auto_scan WHERE path = :path'),
                                         {'path': rel_path})).fetchone()
        return row is not None
    except Exception:
        return False


async def mark_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(text('INSERT OR IGNORE INTO auto_scan (path, scanned_at) VALUES (:path, :scanned_at)'),
                                  {'path': rel_path, 'scanned_at': int(time.time())})
            await session.commit()
    except Exception:
        pass


async def get_tag_categories():
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text('SELECT m.tag_name, m.category, c.color FROM tag_category_members m JOIN tag_categories c ON m.category = c.name')
            )).fetchall()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


async def get_file_type(ext):
    if ext in IMAGE_EXTS:
        return 'image'
    if ext in VIDEO_EXTS:
        return 'video'
    if ext in AUDIO_EXTS:
        return 'audio'
    return 'other'


def _get_image_dimensions_sync(filepath):
    try:
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


async def get_image_dimensions(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_get_image_dimensions_sync, filepath)


def _compute_dhash_sync(filepath):
    try:
        Image.MAX_IMAGE_PIXELS = None
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.Resampling.LANCZOS)
            data = small.tobytes()
            bits = []
            for y in range(8):
                row = y * 9
                for x in range(8):
                    bits.append('1' if data[row + x] > data[row + x + 1] else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''


async def compute_dhash(filepath):
    """CPU-bound (PIL): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_compute_dhash_sync, filepath)


async def remove_stale_record(session, rel_path, reason=''):
    log_warning('stale record: path=%s reason=%s — removing from DB', rel_path, reason)
    try:
        await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': rel_path})
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': rel_path})
        return True
    except Exception as e:
        log_debug('stale record: failed to remove path=%s: %s', rel_path, e)
        return False


async def quick_scan(force=False):
    global _scan_in_progress
    if _scan_lock.locked():
        log_debug('quick_scan: scan already in progress, skipping')
        return (0, 0)
    async with _scan_lock:
        _scan_in_progress = True
        start = time.time()

        async with _scan_progress_lock:
            _scan_progress['status'] = 'scanning'
            _scan_progress['type'] = 'quick'
            _scan_progress['current_folder'] = ''
            _scan_progress['total_folders'] = 0
            _scan_progress['folders_done'] = 0
            _scan_progress['error'] = ''

        count = 0
        errors = 0
        try:
            s = load_settings()
            media_dir = s.get('media_dir', '')
            if not media_dir:
                log_debug('quick_scan: no media_dir set')
                async with _scan_progress_lock:
                    _scan_progress['status'] = 'idle'
                return (0, 0)

            current_count = await count_media_files(media_dir)
            prev_count = s.get('startup_scan_count', 0)
            prev_dir = s.get('startup_scan_dir', '')

            if not force and prev_dir == media_dir and current_count == prev_count:
                log_debug('quick_scan: file count unchanged (%d), skipping', current_count)
                async with _scan_progress_lock:
                    _scan_progress['status'] = 'idle'
                return (0, 0)

            log_info('quick_scan: scanning %s (force=%s, count=%d)', media_dir, force, current_count)

            try:
                first_level = [
                    d for d in await asyncio.to_thread(os.listdir, media_dir)
                    if os.path.isdir(os.path.join(media_dir, d)) and not d.startswith('.')
                ]
                async with _scan_progress_lock:
                    _scan_progress['total_folders'] = len(first_level)
            except Exception:
                pass

            count = 0
            errors = 0
            stale_count = 0
            async with get_async_session() as session:
                try:
                    all_db_paths = set(row[0] for row in (await session.execute(text('SELECT path FROM files'))).fetchall())
                    seen_paths = set()
                    name_to_rel = {}

                    _last_top = None
                    for root, dirs, files in await asyncio.to_thread(_walk_media_tree, media_dir):
                        rel_path = os.path.relpath(root, media_dir)
                        top_dir = rel_path.split('/')[0] if '/' in rel_path else '.'
                        if top_dir != _last_top:
                            _last_top = top_dir
                            async with _scan_progress_lock:
                                _scan_progress['folders_done'] = min(_scan_progress['folders_done'] + 1, _scan_progress['total_folders'] or 1)
                                _scan_progress['current_folder'] = top_dir

                        for f in files:
                            if f.startswith('.'):
                                continue
                            ext = os.path.splitext(f)[1].lower()
                            if ext not in MEDIA_EXTS:
                                continue
                            full = os.path.join(root, f)
                            rel = os.path.relpath(full, media_dir)
                            seen_paths.add(rel)
                            name_to_rel[f] = rel
                            if rel in all_db_paths:
                                continue
                            try:
                                auto_tags = await get_auto_tags(full)
                                auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                                merged = ','.join(sorted(auto_set)) if auto_set else ''
                                ftype = await get_file_type(ext)
                                size = os.path.getsize(full)
                                mtime = int(os.path.getmtime(full))
                                w, h = await get_image_dimensions(full) if ftype == 'image' else (0, 0)
                                first_dir = rel.split('/')[0] if '/' in rel else ''
                                gallery_dir = s.get('gallery_dir', 'Gallery')
                                comics_dir = s.get('comics_dir', 'Comics')
                                dl_dir = s.get('downloads_dir', 'Downloads')
                                folder_type = {gallery_dir: 'gallery', comics_dir: 'comics', dl_dir: 'downloads'}.get(first_dir, 'gallery')
                                phash = await compute_dhash(full) if ftype == 'image' else ''
                                cf = classify_content_full(None, None, merged)
                                await session.execute(
                                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, content_rating, content_class, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :content_rating, :content_class, :source_site)'),
                                    {'path': rel, 'name': f, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash, 'content_rating': cf['content_rating'], 'content_class': cf['content_class'], 'source_site': cf['source_site']}
                                )
                                count += 1
                            except Exception as e:
                                log_error('_quick_scan error path=%s: %s', rel, e)
                                errors += 1

                    stale = all_db_paths - seen_paths
                    if stale and await is_dir_empty(media_dir):
                        log_warning('quick_scan: media_dir "%s" appears empty/unmounted — skip stale record deletion (preserving %d DB records)', media_dir, len(stale))
                        stale = set()
                    if stale:
                        log_debug_yellow('quick_scan: %d stale DB records (files not on disk); trying relocate first', len(stale))
                        for path in stale:
                            basename = os.path.basename(path)
                            new_rel = name_to_rel.get(basename)
                            if new_rel:
                                try:
                                    await session.execute(text('UPDATE files SET path = :new_path WHERE path = :path'),
                                                          {'new_path': new_rel, 'path': path})
                                    log_debug('[Relocate quick_scan] %s → %s', path, new_rel)
                                except Exception:
                                    await remove_stale_record(session, path, 'quick_scan: relocation target already in DB')
                            else:
                                await remove_stale_record(session, path, 'quick_scan: file not found on disk')
                            stale_count += 1
                finally:
                    await session.commit()

            s = load_settings()
            s['startup_scan_count'] = current_count
            s['startup_scan_dir'] = media_dir
            save_settings(s)

            log_info('quick_scan done: %d new, %d errors (total %d files in dir)', count, errors, current_count)
            async with _scan_progress_lock:
                _scan_progress['status'] = 'done'
        except Exception as e:
            log_error('quick_scan error: %s', e)
            async with _scan_progress_lock:
                _scan_progress['status'] = 'error'
                _scan_progress['error'] = str(e)
        finally:
            _scan_in_progress = False
            _state.last_scan_duration = time.time() - start
        return (count, errors)


async def full_scan():
    global _scan_in_progress
    if _scan_lock.locked():
        log_debug('full_scan: scan already in progress, skipping')
        return (0, 0, 0, 0)
    async with _scan_lock:
        _scan_in_progress = True
        start = time.time()
        async with _scan_progress_lock:
            _scan_progress['status'] = 'full_scan'
            _scan_progress['type'] = 'full'
            _scan_progress['current_folder'] = ''
            _scan_progress['total_folders'] = 0
            _scan_progress['folders_done'] = 0
            _scan_progress['error'] = ''

        added = 0
        updated = 0
        moved = 0
        deleted = 0
        errors = 0
        try:
            s = load_settings()
            media_dir = s.get('media_dir', '')
            if not media_dir:
                log_debug('full_scan: no media_dir set')
                async with _scan_progress_lock:
                    _scan_progress['status'] = 'idle'
                return (0, 0, 0, 0)

            log_info_green('full_scan: starting full rescan of %s', media_dir)

            async with _scan_progress_lock:
                _scan_progress['current_folder'] = 'Collecting files from disk...'

            disk_paths = set()
            for root, dirs, files in await asyncio.to_thread(_walk_media_tree, media_dir):
                for f in files:
                    if f.startswith('.'):
                        continue
                    ext = os.path.splitext(f)[1].lower()
                    if ext not in MEDIA_EXTS:
                        continue
                    full = os.path.join(root, f)
                    rel = os.path.relpath(full, media_dir)
                    disk_paths.add(rel)

            total_files = len(disk_paths)
            async with _scan_progress_lock:
                _scan_progress['folders_done'] = 0
                _scan_progress['current_folder'] = 'Comparing with database...'

            log_debug('full_scan: found %d files on disk', total_files)

            async with get_async_session() as session:
                try:
                    db_paths = set(row[0] for row in (await session.execute(text('SELECT path FROM files'))).fetchall())
                    paths_to_delete = db_paths - disk_paths
                    paths_to_update = disk_paths & db_paths
                    paths_to_insert = disk_paths - db_paths

                    total_ops = len(paths_to_delete) + len(paths_to_update) + len(paths_to_insert)
                    async with _scan_progress_lock:
                        _scan_progress['total_folders'] = total_ops

                    if paths_to_delete and await is_dir_empty(media_dir):
                        log_warning('full_scan: media_dir "%s" appears empty/unmounted — skip deletion of %d stale records', media_dir, len(paths_to_delete))
                        paths_to_delete = set()
                    if paths_to_delete:
                        log_debug_yellow('full_scan: %d stale DB records (files not found on disk)',
                                         len(paths_to_delete))
                    log_debug('full_scan: %d to delete (stale), %d to update, %d to insert (total ops: %d)',
                             len(paths_to_delete), len(paths_to_update), len(paths_to_insert), total_ops)

                    if paths_to_delete and paths_to_insert:
                        phash_to_old = {}
                        phash_params = {f'p{i}': p for i, p in enumerate(paths_to_delete)}
                        phash_placeholders = ', '.join(f':p{i}' for i in range(len(paths_to_delete)))
                        for row in (await session.execute(
                            text(f'SELECT path, phash FROM files WHERE path IN ({phash_placeholders})'),
                            phash_params)).fetchall():
                            if row[1]:
                                phash_to_old[row[1]] = row[0]

                        for rel in list(paths_to_insert):
                            full = os.path.join(media_dir, rel)
                            ext = os.path.splitext(rel)[1].lower()
                            ftype = await get_file_type(ext)
                            if ftype != 'image':
                                continue
                            phash = await compute_dhash(full)
                            if phash and phash in phash_to_old:
                                old_path = phash_to_old[phash]
                                try:
                                    await session.execute(text('UPDATE files SET path=:path WHERE path=:old_path'), {'path': rel, 'old_path': old_path})
                                    await session.execute(text('UPDATE file_tags SET path=:path WHERE path=:old_path'), {'path': rel, 'old_path': old_path})
                                    paths_to_delete.discard(old_path)
                                    paths_to_insert.discard(rel)
                                    moved += 1
                                except Exception as e:
                                    log_error('full_scan move error %s -> %s: %s', old_path, rel, e)
                                    errors += 1

                    if paths_to_delete:
                        async with _scan_progress_lock:
                            _scan_progress['current_folder'] = 'Removing deleted files...'
                        for path in paths_to_delete:
                            if await remove_stale_record(session, path, 'full_scan: file not on disk'):
                                deleted += 1
                            else:
                                errors += 1
                            async with _scan_progress_lock:
                                _scan_progress['folders_done'] += 1

                    if paths_to_update:
                        async with _scan_progress_lock:
                            _scan_progress['current_folder'] = 'Updating existing files...'
                        for rel in paths_to_update:
                            try:
                                full = os.path.join(media_dir, rel)
                                ext = os.path.splitext(rel)[1].lower()
                                auto_tags = await get_auto_tags(full)
                                auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                                existing_row = (await session.execute(text('SELECT tags FROM files WHERE path = :path'), {'path': rel})).fetchone()
                                if existing_row and existing_row[0]:
                                    existing_tags = existing_row[0]
                                    existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                                    existing_set.update(auto_set)
                                    merged = ','.join(sorted(existing_set)) if existing_set else ''
                                else:
                                    merged = ','.join(sorted(auto_set)) if auto_set else ''
                                ftype = await get_file_type(ext)
                                size = os.path.getsize(full)
                                mtime = int(os.path.getmtime(full))
                                w, h = await get_image_dimensions(full) if ftype == 'image' else (0, 0)
                                phash = await compute_dhash(full) if ftype == 'image' else ''
                                await session.execute(
                                    text('UPDATE files SET size=:size, mtime=:mtime, width=:width, height=:height, tags=:tags, phash=:phash WHERE path=:path'),
                                    {'size': size, 'mtime': mtime, 'width': w, 'height': h, 'tags': merged, 'phash': phash, 'path': rel}
                                )
                                updated += 1
                            except Exception as e:
                                log_error('full_scan update error path=%s: %s', rel, e)
                                errors += 1
                            async with _scan_progress_lock:
                                _scan_progress['folders_done'] += 1

                    if paths_to_insert:
                        async with _scan_progress_lock:
                            _scan_progress['current_folder'] = 'Adding new files...'
                        for rel in paths_to_insert:
                            try:
                                full = os.path.join(media_dir, rel)
                                fname = os.path.basename(full)
                                ext = os.path.splitext(fname)[1].lower()
                                auto_tags = await get_auto_tags(full)
                                auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                                merged = ','.join(sorted(auto_set)) if auto_set else ''
                                ftype = await get_file_type(ext)
                                size = os.path.getsize(full)
                                mtime = int(os.path.getmtime(full))
                                w, h = await get_image_dimensions(full) if ftype == 'image' else (0, 0)
                                first_dir = rel.split('/')[0] if '/' in rel else ''
                                gallery_dir = s.get('gallery_dir', 'Gallery')
                                comics_dir = s.get('comics_dir', 'Comics')
                                dl_dir = s.get('downloads_dir', 'Downloads')
                                folder_type = {gallery_dir: 'gallery', comics_dir: 'comics', dl_dir: 'downloads'}.get(first_dir, 'gallery')
                                phash = await compute_dhash(full) if ftype == 'image' else ''
                                cf = classify_content_full(None, None, merged)
                                await session.execute(
                                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, content_rating, content_class, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :content_rating, :content_class, :source_site)'),
                                    {'path': rel, 'name': fname, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash, 'content_rating': cf['content_rating'], 'content_class': cf['content_class'], 'source_site': cf['source_site']}
                                )
                                added += 1
                            except Exception as e:
                                log_error('full_scan insert error path=%s: %s', rel, e)
                                errors += 1
                            async with _scan_progress_lock:
                                _scan_progress['folders_done'] += 1
                finally:
                    await session.commit()

            log_info_green('full_scan done: +%d added, %d updated, %d moved, %d deleted, %d errors (total %d on disk)',
                           added, updated, moved, deleted, errors, total_files)
            async with _scan_progress_lock:
                _scan_progress['status'] = 'done'
        except Exception as e:
            log_error('full_scan error: %s', e)
            async with _scan_progress_lock:
                _scan_progress['status'] = 'error'
                _scan_progress['error'] = str(e)
        finally:
            _scan_in_progress = False
            _state.last_scan_duration = time.time() - start
        return (added, updated, deleted, errors)
