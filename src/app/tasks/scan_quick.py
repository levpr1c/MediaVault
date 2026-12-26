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

            # ALWAYS reconcile the index with the tree. The old "same file count
            # as last startup → skip" shortcut missed the case this scan exists
            # for: a deleted photo plus an added one keeps the count identical,
            # while the deleted row stays in the gallery (404 thumbnail, black
            # tile) and the new file is never indexed. A walk over filenames is
            # cheap; metadata is only computed for rows that are NOT in the DB.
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
                    tree = await asyncio.to_thread(_walk_media_tree, media_dir)

                    # One disk walk, two cheap in-memory passes: collect all visible
                    # paths FIRST so we know which DB rows are stale before inserting
                    # new ones. Otherwise a moved file is INSERTed at the new path and
                    # the subsequent relocation UPDATE collides with that fresh row.
                    seen_paths = set()
                    for root, _dirs, files in tree:
                        for f in files:
                            if f.startswith('.') or os.path.splitext(f)[1].lower() not in _MEDIA_EXTS:
                                continue
                            seen_paths.add(os.path.relpath(os.path.join(root, f), media_dir))

                    stale_by_name: dict[str, list[str]] = {}
                    for path in all_db_paths - seen_paths:
                        stale_by_name.setdefault(os.path.basename(path), []).append(path)
                    relocated_from: set[str] = set()
                    relocated = 0

                    _last_top = None
                    for root, _dirs, files in tree:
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
                            if rel in all_db_paths:
                                continue

                            # Moved file: if a stale row has the same basename and the
                            # target is not already in the DB, relocate that row (keeping
                            # its tags and `file_tags`) instead of inserting a blank one.
                            old_path = next(
                                (p for p in stale_by_name.get(f, ()) if p not in relocated_from),
                                None,
                            )
                            if old_path:
                                try:
                                    size = os.path.getsize(full)
                                    mtime = int(os.path.getmtime(full))
                                    # Savepoint: a failed relocation must not poison the
                                    # outer transaction (nor roll back freshly inserted rows).
                                    async with session.begin_nested():
                                        await session.execute(
                                            text('UPDATE files SET path = :new_path, name = :name, '
                                                 'size = :size, mtime = :mtime WHERE path = :path'),
                                            {'new_path': rel, 'name': f, 'size': size,
                                             'mtime': mtime, 'path': old_path},
                                        )
                                        await session.execute(
                                            text('UPDATE file_tags SET path = :new_path WHERE path = :path'),
                                            {'new_path': rel, 'path': old_path},
                                        )
                                    all_db_paths.discard(old_path)
                                    all_db_paths.add(rel)
                                    relocated_from.add(old_path)
                                    relocated += 1
                                    log.debug('[Relocate quick_scan] →', path=old_path, new_rel=rel)
                                    continue
                                except Exception as exc:
                                    log.warning('quick_scan: relocation failed', path=old_path, new_rel=rel, error=exc)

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
                            'quick_scan: stale DB records (files not on disk)',
                            count=len(stale),
                        )
                        for path in stale:
                            await remove_stale_record(session, path, 'quick_scan: file not found on disk')
                    stale_count = len(stale)
                finally:
                    await session.commit()

            s = load_settings()
            s['startup_scan_count'] = current_count
            s['startup_scan_dir'] = media_dir
            save_settings(s)

            log.info(
                'quick_scan done: new, relocated, stale, errors',
                count=count,
                relocated=relocated,
                stale=stale_count,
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
