"""full_scan: полный рескан (delete/update/insert + phash-перемещения).

Состояние скана (_scan_lock, _scan_in_progress, _scan_progress_lock,
_scan_progress) живёт в scan.py (обёртке) — доступ через ленивый
`from .. import scan as _scan_mod` внутри функции.
"""

import asyncio
import os
import time

from sqlalchemy import text

from .. import state as _state
from ..config import _MEDIA_EXTS, load_settings
from ..database import get_async_session
from ..helpers import (
    log_debug,
    log_debug_yellow,
    log_error,
    log_info_green,
    log_warning,
)
from ..services.content_classifier import classify_content_full, infer_site_from_path
from .scan_helpers import (
    _walk_media_tree,
    compute_dhash,
    get_auto_tags,
    get_file_type,
    get_image_dimensions,
    is_dir_empty,
)
from .scan_markers import remove_stale_record


async def full_scan():
    from . import scan as _scan_mod
    _scan_lock = _scan_mod._scan_lock
    _scan_progress_lock = _scan_mod._scan_progress_lock
    _scan_progress = _scan_mod._scan_progress

    if _scan_lock.locked():
        log_debug('full_scan: scan already in progress, skipping')
        return (0, 0, 0, 0)
    async with _scan_lock:
        _scan_mod._scan_in_progress = True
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
                    if ext not in _MEDIA_EXTS:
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
                                w, h = await get_image_dimensions(full) if ftype in ('image', 'video') else (0, 0)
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
                                w, h = await get_image_dimensions(full) if ftype in ('image', 'video') else (0, 0)
                                first_dir = rel.split('/')[0] if '/' in rel else ''
                                gallery_dir = s.get('gallery_dir', 'Gallery')
                                comics_dir = s.get('comics_dir', 'Comics')
                                dl_dir = s.get('downloads_dir', 'Downloads')
                                folder_type = {gallery_dir: 'gallery', comics_dir: 'comics', dl_dir: 'downloads'}.get(first_dir, 'gallery')
                                phash = await compute_dhash(full) if ftype == 'image' else ''
                                # site из пути Downloads/<Site>/... (None вне конвенции); rating сканам неизвестен — не выдумываем (ПОЧЕМУ: rating приходит только от источника при скачивании).
                                # files.content_rating не пишется вовсе: колонка остаётся объявленной и берёт NULL-дефолт.
                                site = infer_site_from_path(rel)
                                cf = classify_content_full(site, None, merged)
                                await session.execute(
                                    # TODO(db_index): unify with services/db_index.index_downloaded_file (different column schema — out of P2 scope)
                                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, content_class, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :content_class, :source_site)'),
                                    {'path': rel, 'name': fname, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash, 'content_class': cf['content_class'], 'source_site': cf['source_site']}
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
            _scan_mod._scan_in_progress = False
            _state.last_scan_duration = time.time() - start
        return (added, updated, deleted, errors)