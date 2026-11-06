"""quick_scan: быстрый инкрементальный скан (новые файлы + stale-чистка).

Состояние скана (_scan_lock, _scan_in_progress, _scan_progress_lock,
_scan_progress) живёт в scan.py (обёртке) — доступ через ленивый
`from .. import scan as _scan_mod` внутри функции.
"""

import asyncio
import os
import time

from sqlalchemy import text

from .. import state as _state
from ..config import _MEDIA_EXTS, load_settings, save_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from ..services.content_classifier import classify_content_full, infer_site_from_path
from .scan_helpers import (
    _walk_media_tree,
    compute_dhash,
    count_media_files,
    get_auto_tags,
    get_file_type,
    get_image_dimensions,
    is_dir_empty,
)
from .scan_markers import remove_stale_record

log = get_logger(__name__)


async def quick_scan(force=False):
    from . import scan as _scan_mod
    _scan_lock = _scan_mod._scan_lock
    _scan_progress_lock = _scan_mod._scan_progress_lock
    _scan_progress = _scan_mod._scan_progress

    if _scan_lock.locked():
        log.debug('quick_scan: scan already in progress, skipping')
        return (0, 0)
    async with _scan_lock:
        _scan_mod._scan_in_progress = True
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
                log.debug('quick_scan: no media_dir set')
                async with _scan_progress_lock:
                    _scan_progress['status'] = 'idle'
                return (0, 0)

            current_count = await count_media_files(media_dir)
            prev_count = s.get('startup_scan_count', 0)
            prev_dir = s.get('startup_scan_dir', '')

            if not force and prev_dir == media_dir and current_count == prev_count:
                log.debug('quick_scan: file count unchanged, skipping', current_count=current_count)
                async with _scan_progress_lock:
                    _scan_progress['status'] = 'idle'
                return (0, 0)

            log.info(
                'quick_scan: scanning',
                media_dir=media_dir,
                force=force,
                current_count=current_count,
            )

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
                            if ext not in _MEDIA_EXTS:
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
                                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash, source_site) VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash, :source_site)'),
                                    {'path': rel, 'name': f, 'type': ftype, 'size': size, 'mtime': mtime, 'tags': merged, 'width': w, 'height': h, 'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash, 'source_site': cf['source_site']}
                                )
                                count += 1
                            except Exception as e:
                                log.error('_quick_scan error', path=rel, error=e)
                                errors += 1

                    stale = all_db_paths - seen_paths
                    if stale and await is_dir_empty(media_dir):
                        log.warning(
                            'quick_scan: media_dir appears empty/unmounted — skip stale record deletion',
                            media_dir=media_dir,
                            count=len(stale),
                        )
                        stale = set()
                    if stale:
                        log.debug(
                            'quick_scan: stale DB records (files not on disk); trying relocate first',
                            count=len(stale),
                        )
                        for path in stale:
                            basename = os.path.basename(path)
                            new_rel = name_to_rel.get(basename)
                            if new_rel:
                                try:
                                    await session.execute(text('UPDATE files SET path = :new_path WHERE path = :path'),
                                                          {'new_path': new_rel, 'path': path})
                                    log.debug('[Relocate quick_scan] →', path=path, new_rel=new_rel)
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

            log.info(
                'quick_scan done: new, errors',
                count=count,
                errors=errors,
                current_count=current_count,
            )
            async with _scan_progress_lock:
                _scan_progress['status'] = 'done'
        except Exception as e:
            log.error('quick_scan error', error=e)
            async with _scan_progress_lock:
                _scan_progress['status'] = 'error'
                _scan_progress['error'] = str(e)
        finally:
            _scan_mod._scan_in_progress = False
            _state.last_scan_duration = time.time() - start
        return (count, errors)