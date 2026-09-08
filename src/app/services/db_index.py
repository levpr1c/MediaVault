"""DB indexing for downloaded files — canonical home (P2 merge).

Extracted from 6 near-identical blocks: services/content_search_download.py
(single-file + manga) and tasks/content_search_dl_{file,manga,joyreactor,plugin}.py.
Behavior preserved exactly per call site via flags.

Contract:
- Computes auto tags + stat + dimensions + aspect-ratio tag + merged tags.
- UPDATE path merges with existing tags; INSERT path adds phash for images.
- file_tags rows written ONLY when file_tags list is passed
  (dl_file and the single-file block never wrote them).
- Never commits — the caller owns the session.
- Returns {'merged', 'added', 'width', 'height', 'size'} for call-site logging.
"""

import os
import time

from sqlalchemy import text

from ..tasks.content_search_helpers import _get_auto_tags
from .media_helpers import compute_dhash, get_aspect_ratio_tag, get_image_dimensions


async def index_downloaded_file(session, *, rel_path, target_path, ftype, existing,
                                extra_tags='', file_tags=None, folder_map=None,
                                include_mtime=True, dims_always=False):
    """Index one downloaded file into files (+ optionally file_tags).

    existing: row-mapping with ['tags']/.get('width'/'height'), or None
        (caller's lookup: find_file_in_db for the 5 twins, SELECT tags
        wrapped as {'tags','width':0,'height':0} for the plugin twin).
    extra_tags: CSV string or iterable of tags merged over auto tags.
    file_tags: None (skip) or iterable of (tag, source) rows.
    folder_map: {first_dir: folder_type}; defaults to gallery fallback.
    include_mtime: persist mtime on UPDATE (single-file twins only).
    dims_always: measure dimensions even for non-images
        (manga twins hardcode ftype='image').
    """
    if isinstance(extra_tags, str):
        extra_iter = (t.strip() for t in extra_tags.split(','))
    else:
        extra_iter = extra_tags
    auto_tags = _get_auto_tags(target_path)
    auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
    for t in extra_iter:
        t = t.strip() if isinstance(t, str) else t
        if t:
            auto_set.add(t)
    added = len(auto_set)
    stat = os.stat(target_path)
    if dims_always or ftype == 'image':
        w, h = get_image_dimensions(target_path)
    else:
        w, h = 0, 0
    ar_tag = get_aspect_ratio_tag(w, h) if w and h else ''
    if ar_tag:
        auto_set.add(ar_tag)
    merged = ','.join(sorted(auto_set))
    first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
    folder_type = (folder_map or {}).get(first_dir, 'gallery')
    if existing is not None:
        existing_tags = existing['tags'] or ''
        existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
        existing_set.update(auto_set)
        merged = ','.join(sorted(existing_set))
        params = {'tags': merged, 'width': w or existing.get('width', 0),
                  'height': h or existing.get('height', 0), 'path': rel_path}
        sql = 'UPDATE files SET tags=:tags, width=:width, height=:height'
        if include_mtime:
            sql += ', mtime=:mtime'
            params['mtime'] = int(os.path.getmtime(target_path))
        sql += ' WHERE path=:path'
        await session.execute(text(sql), params)
    else:
        phash = compute_dhash(target_path) if ftype == 'image' else ''
        await session.execute(
            text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                 'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
            {'path': rel_path, 'name': os.path.basename(rel_path), 'type': ftype, 'size': stat.st_size,
             'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
             'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
        )
    if file_tags:
        for tag, source in file_tags:
            await session.execute(
                text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                {'path': rel_path, 'tag': tag, 'source': source}
            )
    return {'merged': merged, 'added': added, 'width': w, 'height': h, 'size': stat.st_size}
