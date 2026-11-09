"""bg_download_manga: загрузка nhentai-галереи с индексацией в БД."""

import asyncio
import os
import re
import time
from typing import cast

import httpx
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import HTTP_TIMEOUT_MEDIUM, UA, load_settings, proxy_client_kwargs
from ..database import _NHENTAI_TYPE_MAP, find_file_in_db, get_async_session
from ..logging_setup import get_logger
from ..services.db_index import index_downloaded_file
from ..services.trash import trash_file

log = get_logger(__name__)


async def bg_download_manga(gid, media_id, num_pages, title, tags_str, overwrite=False):
    """Download helper for manga that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)

    # If overwrite requested, move existing files to trash (never delete outright)
    if overwrite and os.path.isdir(target_dir):
        for f in os.listdir(target_dir):
            fp = os.path.join(target_dir, f)
            if not os.path.isfile(fp):
                continue
            entry = await trash_file(fp, reason='overwrite_redownload', settings=s)
            if entry is None:
                log.warning('[BgTask] manga: could not trash', gid=gid, fp=fp)
        log.info('[BgTask] manga: cleared existing files for re-download', gid=gid)

    os.makedirs(target_dir, exist_ok=True)

    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    page_urls = []
    api_tags = []
    api_tag_types = {}
    # nhentai's own upload date for this gallery (v2 `upload_date` is a unix
    # second count — measured against the live API). Stays None when the
    # metadata call fails, so `files.post_date` stays NULL rather than being
    # faked from the download time.
    gallery_post_date = None
    try:
        async with httpx.AsyncClient(**proxy_client_kwargs(s)) as client:
            r = await client.get(f'https://nhentai.net/api/v2/galleries/{gid}', timeout=HTTP_TIMEOUT_MEDIUM,
                                headers={'User-Agent': UA})
            if r.status_code == 200:
                d = r.json()
                gallery_post_date = d.get('upload_date')
                for t in d.get('tags', []):
                    name = t.get('name', '')
                    ttype = t.get('type', 'tag')
                    if name:
                        api_tags.append(name)
                        api_tag_types[name] = ttype
                pages = d.get('pages', [])
                for _i, pg in enumerate(pages, 1):
                    path = pg.get('path', '')
                    if path:
                        page_urls.append(f"https://i.nhentai.net/{path}")
    except Exception:
        pass
    # Merge frontend tags with API tags
    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))
        log.debug(
            '[BgTask] manga: merged API tags with frontend tags -> total',
            gid=gid,
            api_tags=len(api_tags),
            all_tags=len(all_tags),
        )
    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    async def _dl(url, path):
        async with httpx.AsyncClient(**proxy_client_kwargs(s)) as client:
            r = await client.get(url, headers={'User-Agent': UA}, timeout=HTTP_TIMEOUT_MEDIUM)
            r.raise_for_status()
            with open(path, 'wb') as f:
                f.write(r.content)

    downloaded = {}
    errors = 0
    dl_tasks = []
    dl_meta = []
    for n, url in enumerate(page_urls, 1):
        ext = url.rsplit('.', 1)[-1]
        filename = str(n) + '.' + ext
        target_path = os.path.join(target_dir, filename)
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(_dl(url, target_path))
        dl_meta.append((n, filename, ext))
    total_pages = len(page_urls)
    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log.error('[BgTask] manga: page FAILED', gid=gid, page=n, error=result)
            errors += 1
        else:
            downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
            done = len(downloaded)
            log.debug(
                '[BgTask] manga: page downloaded',
                gid=gid,
                page=n,
                total_pages=total_pages,
                done=done,
                total_pages_1=total_pages,
            )

    count = 0
    log.debug('[BgTask] manga: saving pages to DB', gid=gid, count=len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        existing = await find_file_in_db(rel_path)
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=target_path, ftype=ftype,
                existing=existing, extra_tags=tags_str,
                file_tags=[(tag, 'nhentai') for tag in api_tags] if api_tags else None,
                folder_map={gd: 'gallery', cd: 'comics', dd: 'downloads'},
                include_mtime=False, dims_always=True, source='nhentai',
                post_id=str(gid), post_date=gallery_post_date)
            await session.commit()
        count += 1

    comics_id = None
    if count > 0:
        try:
            async with get_async_session() as session:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': 'nhentai', 'source_id': str(gid)}
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    if tags_str:
                        await session.execute(
                            text('UPDATE comics SET tags=:tags WHERE id=:id'),
                            {'tags': tags_str, 'id': comics_id}
                        )
                    await session.commit()
                    log.info(
                        '[BgTask] manga: comics already exists, updated tags',
                        gid=gid,
                        id=comics_id,
                    )
                else:
                    comics_title = title or 'NHentai #' + str(gid)
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f))
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': comics_title, 'cover': cover, 'source': 'nhentai',
                         'source_id': str(gid), 'tags': tags_str or None}
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p}
                        )
                    await session.commit()
                    log.info(
                        '[BgTask] manga: comics created',
                        gid=gid,
                        id=comics_id,
                        title=comics_title,
                        pages=len(pages_rel),
                        tags=len(api_tags),
                    )
        except Exception as e:
            log.error('[BgTask] Comics auto-create failed for', gid=gid, error=e)

    # Insert NHentai tags into tag_category_members for left panel
    if api_tags and api_tag_types:
        try:
            async with get_async_session() as session:
                for _ntype, cat in _NHENTAI_TYPE_MAP.items():
                    await session.execute(
                        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                        {'name': cat, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')}
                    )
                for tag_name in api_tags:
                    ntype = api_tag_types.get(tag_name, 'tag')
                    cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                    await session.execute(
                        text("""
                            INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (:tag, :cat, 'nhentai', :ts, '')
                            ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = 'nhentai',
                                last_updated = excluded.last_updated,
                                site_id = excluded.site_id
                        """),
                        {'tag': tag_name, 'cat': cat, 'ts': int(time.time())}
                    )
                await session.commit()
                log.info(
                    '[BgTask] manga: inserted tags into tag_category_members',
                    gid=gid,
                    count=len(api_tags),
                )
        except Exception as e:
            log.error('[BgTask] Failed to insert NHentai categories for', gid=gid, error=e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}