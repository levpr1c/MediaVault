"""Dedup routes: dedup, rehash, find-duplicates, remove-duplicates.

Экспорт: dedup_router
"""

import asyncio
import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..auth import require_admin
from ..config import _DB_PATH, _safe_media_path
from ..database import get_async_session, _relocate_or_clean
from ..logging_setup import get_logger
from ..schemas import (DeduplicateResult, FindDuplicatesResult, RehashResult, RemoveDuplicatesResult)
from ..state import settings as _settings, rehash_progress, spawn_task
from ..services.media_helpers import compute_dhash as _compute_dhash
from ..services.trash import trash_file as _trash_file

log = get_logger(__name__)

dedup_router = APIRouter()


# ── Локальные хелперы ──

def _has_sample_prefix(name):
    return name.lower().startswith('sample_')


def _has_real_tags(tags_str):
    if not tags_str:
        return False
    return any(t.strip() for t in tags_str.split(','))


# ── Удаление дубликатов по имени+размеру. Теги дубля объединяются с оригиналом. ──

@dedup_router.post('/api/deduplicate', response_model=DeduplicateResult)
async def api_deduplicate(request: Request, admin_user: dict = Depends(require_admin)):
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=400, content={'error': 'db not found'})
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text("SELECT path, name, COALESCE(tags,'') as tags, COALESCE(size,0) as sz FROM files ORDER BY name, sz")
            )
        ).fetchall()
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
                log.debug('dedup: merging ->', path=path, prev_path=prev_path)
                await session.execute(
                    text('UPDATE files SET tags = :tags WHERE path = :path'),
                    {'tags': merged, 'path': prev_path},
                )
                remove.append(path)
            else:
                seen[key] = (path, tags)
        for p in remove:
            await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': p})
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': p})
        await session.commit()
    log.info('dedup: removed duplicates', count=len(remove))
    return {'ok': True, 'removed': len(remove)}


# ── Perceptual hash rehash (compute missing) ──

@dedup_router.post('/api/rehash', response_model=RehashResult)
async def api_rehash(request: Request, admin_user: dict = Depends(require_admin)):
    if rehash_progress['status'] == 'running':
        return JSONResponse(status_code=400, content={'error': 'rehash already running'})
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text("SELECT path FROM files WHERE type='image' AND (phash IS NULL OR phash = '')")
            )
        ).fetchall()
    if not rows:
        return {'ok': True, 'done': 0, 'total': 0}
    total = len(rows)
    rehash_progress.clear()
    rehash_progress.update({'status': 'running', 'done': 0, 'total': total, 'error': ''})
    media_dir = _settings.get('media_dir', '')

    async def _run():
        from ..services.workers import compute_phash_async
        try:
            async with get_async_session() as session:
                for i, (row,) in enumerate(rows):
                    if rehash_progress['status'] != 'running':
                        break
                    full = os.path.join(media_dir, row) if media_dir else row
                    if os.path.exists(full):
                        ph = await compute_phash_async(full)
                        if ph:
                            await session.execute(
                                text('UPDATE files SET phash = :phash WHERE path = :path'),
                                {'phash': ph, 'path': row},
                            )
                    if i % 50 == 0:
                        await session.commit()
                    rehash_progress['done'] = i + 1
                await session.commit()
                rehash_progress['status'] = 'done'
        except Exception as e:
            log.error('rehash error', error=e)
            rehash_progress['status'] = 'error'
            rehash_progress['error'] = str(e)

    spawn_task('rehash', _run())
    return {'ok': True, 'total': total}


@dedup_router.get('/api/rehash-progress', response_model=dict)
async def api_rehash_progress(request: Request, admin_user: dict = Depends(require_admin)):
    return rehash_progress


# ── Smart duplicate detection (phash + cross-folder + sample_XXX) ──

@dedup_router.post('/api/find-duplicates', response_model=FindDuplicatesResult)
async def api_find_duplicates(request: Request, admin_user: dict = Depends(require_admin)):
    async with get_async_session() as session:
        media_dir = _settings.get('media_dir', '')
        rows = (
            await session.execute(
                text("SELECT path, name, type, COALESCE(size,0) as sz, COALESCE(phash,'') as phash, COALESCE(folder_type,'') as folder_type, COALESCE(tags,'') as tags, COALESCE(width,0) as w, COALESCE(height,0) as h FROM files")
            )
        ).fetchall()

        # Stale records: files in DB no longer on disk → try relocate, else delete
        valid_rows = []
        stale_found = 0
        relocated = 0
        for row in rows:
            path = row[0]
            full = _safe_media_path(path, _settings, allow_restricted=True)
            if full is not None:
                valid_rows.append(row)
            else:
                new_path = await _relocate_or_clean(path)
                if new_path:
                    relocated += 1
                    new_row = list(row)
                    new_row[0] = os.path.relpath(new_path, media_dir) if media_dir else new_path
                    valid_rows.append(tuple(new_row))
                else:
                    stale_found += 1
        if relocated:
            log.debug('find-duplicates: relocated files by basename', relocated=relocated)
        if stale_found:
            log.debug(
                'find-duplicates: removed stale DB records (not found anywhere)',
                stale_found=stale_found,
            )
        rows = valid_rows

        # Auto-compute phash for files missing it (images only)
        compute_count = 0
        for i, (path, name, ftype, sz, phash, folder_type, tags, w, h) in enumerate(rows):
            if not phash and ftype == 'image':
                full = _safe_media_path(path, _settings, allow_restricted=True)
                if full is not None:
                    ph = await asyncio.to_thread(_compute_dhash, full)
                    if ph:
                        await session.execute(
                            text('UPDATE files SET phash = :phash WHERE path = :path'),
                            {'phash': ph, 'path': path},
                        )
                        rows[i] = (path, name, ftype, sz, ph, folder_type, tags, w, h)
                        compute_count += 1
                        if compute_count % 50 == 0:
                            await session.commit()
        await session.commit()
    # Group by phash only (cross-folder by design)
    phash_groups = {}
    for path, name, ftype, sz, phash, folder_type, tags, w, h in rows:
        if phash:
            phash_groups.setdefault(phash, []).append({'path': path, 'name': name, 'size': sz, 'type': ftype, 'folder_type': folder_type, 'tags': tags, 'width': w, 'height': h})
    groups = []
    for phash, flist in phash_groups.items():
        if len(flist) > 1:
            for f in flist:
                f['is_sample'] = _has_sample_prefix(f['name'])
            flist.sort(key=lambda x: (x['is_sample'], not _has_real_tags(x.get('tags', '')), -x['size']))
            tag_mask = [_has_real_tags(f.get('tags', '')) for f in flist]
            any_without = any(not t for t in tag_mask)
            for i, f in enumerate(flist):
                if any_without:
                    f['keeper'] = tag_mask[i]
                else:
                    f['keeper'] = (i == 0)
            groups.append({'key': 'phash:' + phash[:8], 'files': flist, 'type': 'phash'})
    return {'ok': True, 'groups': groups, 'total': len(groups), 'computed': compute_count}


@dedup_router.post('/api/remove-duplicates', response_model=RemoveDuplicatesResult)
async def api_remove_duplicates(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'invalid json'})
    paths = data.get('paths', [])
    if not paths:
        return JSONResponse(status_code=400, content={'error': 'no paths'})
    async with get_async_session() as session:
        deleted = 0
        for p in paths:
            full = _safe_media_path(p, _settings, allow_restricted=True)
            if full is None:
                log.warning('remove-duplicates: skip path outside allowed roots', path=p)
                continue
            try:
                st = os.stat(full)
                st2 = os.stat(full)
                if (st.st_ino, st.st_size, st.st_mtime) != (st2.st_ino, st2.st_size, st2.st_mtime):
                    log.warning(
                        'remove-duplicates: file changed between stat and remove, skip',
                        path=p,
                    )
                    continue
            except FileNotFoundError:
                log.warning('remove-duplicates: file vanished before remove, skip', path=p)
                continue
            except OSError as e:
                # The file is still on disk, so the DB row must stay too: dropping
                # it would hide a real file from the gallery with no way back
                # short of a rescan. Only FileNotFoundError above removes a row
                # whose file is gone.
                log.warning(
                    'remove-duplicates: could not delete file, keeping DB row',
                    path=p,
                    error=e,
                )
                continue
            # Never unlink a media file: it moves into <media_dir>/.mv-trash/.
            # A failed move leaves the file where it is, so the row stays too.
            entry = await _trash_file(full, reason='remove_duplicates', settings=_settings)
            if entry is None:
                log.warning('remove-duplicates: could not trash, keeping DB row', path=p)
                continue
            await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': p})
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': p})
            deleted += 1
        await session.commit()
    log.info('remove-duplicates: moved files to trash (DB rows removed)', deleted=deleted)
    return {'ok': True, 'removed': deleted}
