"""bg_download_plugin: загрузка манги через плагин-скрапер."""

import asyncio
import json
import os
import re
import time
from typing import cast

from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import load_settings
from ..database import get_async_session
from ..helpers import log_debug, log_error, log_info
from .content_search_helpers import (
    _compute_dhash,
    _get_aspect_ratio_tag,
    _get_auto_tags,
    _get_image_dimensions,
)


async def bg_download_plugin(site, manga_url, title, tags_str, scraper, request_comic=False, comic_title=''):
    """Background task: download all pages of a plugin manga.

    site — plugin search_site name (e.g. 'hentailive'), used for folder/source resolution.
    request_comic — if True and all downloaded files are images, create a comics entry.
    comic_title — optional custom title for the comics entry.
    """
    from ..plugins import get_plugin_download_folder

    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    if not scraper:
        raise ValueError(f'scraper for site "{site}" not available')

    dl_dir = s.get('downloads_dir', 'Downloads')
    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    # Resolve download folder from plugin metadata (generic, no hardcoded names)
    download_folder = get_plugin_download_folder(site) or site.capitalize()

    # Get pages via scraper
    pages = scraper.get_pages(manga_url)
    if not pages:
        raise ValueError('no pages returned from scraper')

    # Extract manga ID from URL
    manga_id = scraper._extract_manga_id(manga_url) or manga_url.rstrip('/').rsplit('/', 1)[-1]
    if manga_id and manga_id.endswith('.html'):
        manga_id = manga_id.rsplit('.', 1)[0]
    manga_id_str = str(manga_id)

    # Get tags for indexing (need early for folder naming)
    all_tags = set()
    if tags_str:
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                all_tags.add(t)

    # Try to get details for richer tags
    api_tags = []
    details = None
    details = scraper.get_details(manga_url)
    if details:
        inner = details.get('details') if isinstance(details, dict) else details
        if inner and inner.get('tags'):
            api_tags = []
            for t in (inner.get('tags', []) or []):
                tag_name = t.get('name', '') if isinstance(t, dict) else t
                if tag_name:
                    all_tags.add(tag_name)
                    api_tags.append(tag_name)
        if inner and inner.get('author'):
            author_val = inner['author']
            if isinstance(author_val, dict):
                author_name = author_val.get('username', '') or author_val.get('name', '')
            else:
                author_name = author_val
            if author_name:
                author_tag = 'author:' + author_name.replace(' ', '_')
                all_tags.add(author_tag)
                api_tags.append(author_tag)
        if inner and inner.get('series'):
            series_val = inner['series']
            if isinstance(series_val, dict):
                series_name = series_val.get('name', '') or series_val.get('title', '')
            else:
                series_name = series_val
            if series_name:
                series_tag = 'series:' + series_name.replace(' ', '_')
                all_tags.add(series_tag)
                api_tags.append(series_tag)
        if inner and inner.get('translator'):
            translator_val = inner['translator']
            if isinstance(translator_val, dict):
                translator_name = translator_val.get('name', '') or translator_val.get('username', '')
            else:
                translator_name = translator_val
            if translator_name:
                translator_tag = 'translator:' + translator_name.replace(' ', '_')
                all_tags.add(translator_tag)
                api_tags.append(translator_tag)

    def _slugify_tag(tag):
        return re.sub(r'[^\w\s-]', '', tag).strip().replace(' ', '-')[:50]

    sorted_tags = sorted(all_tags)
    tag_slugs = [_slugify_tag(t) for t in sorted_tags[:3] if _slugify_tag(t)]
    if tag_slugs:
        folder_name = '-'.join(tag_slugs) + '-' + manga_id_str
    else:
        folder_name = manga_id_str
    target_dir = os.path.join(media_dir, dl_dir, download_folder, folder_name)
    os.makedirs(target_dir, exist_ok=True)

    log_info('[BgTask] plugin site=%s manga=%s: target dir=%s, pages=%d', site, manga_id_str, target_dir, len(pages))

    merged_tags_str = ','.join(sorted(all_tags))

    # Download pages concurrently
    downloaded = {}
    errors = 0
    page_types = {}

    dl_tasks = []
    dl_meta = []
    for p in pages:
        n = p['page_number'] if isinstance(p, dict) else p.page_number
        page_content_type = ''
        if isinstance(p, dict):
            page_content_type = (p.get('type') or p.get('content_type') or '').lower()
        img_url = p.get('cdn_url') if isinstance(p, dict) else getattr(p, 'cdn_url', None) or ''
        if not img_url:
            img_url = p['image_url'] if isinstance(p, dict) else p.image_url
        if site == 'joyreactor' and '/manganew_thumbs/' in img_url:
            img_url = re.sub(r'img(\d)\.imgschan\.xyz/manganew_thumbs/', r'mimg\1.imgschan.xyz/manganew/', img_url)
        ext = img_url.rsplit('.', 1)[-1].split('?')[0] if '.' in img_url else 'jpg'
        filename = f"{n}.{ext}"
        target_path = os.path.join(target_dir, filename)
        page_types[n] = page_content_type
        if os.path.exists(target_path):
            downloaded[n] = (target_path, filename, ext)
            continue
        dl_tasks.append(dl_plugin_page(scraper, img_url, site))
        dl_meta.append((n, filename, ext, target_path))

    dl_results = await asyncio.gather(*dl_tasks, return_exceptions=True)
    for (n, filename, ext, target_path), result in zip(dl_meta, dl_results):
        if isinstance(result, Exception):
            log_error('[BgTask] plugin site=%s manga=%s: page %d FAILED: %s', site, manga_id_str, n, result)
            errors += 1
        elif result and isinstance(result, bytes):
            with open(target_path, 'wb') as fout:
                fout.write(result)
            downloaded[n] = (target_path, filename, ext)
            log_debug('[BgTask] plugin site=%s manga=%s: page %d OK', site, manga_id_str, n)
        else:
            log_error('[BgTask] plugin site=%s manga=%s: page %d EMPTY', site, manga_id_str, n)
            errors += 1

    count = 0
    log_debug('[BgTask] plugin site=%s manga=%s: saving %d pages to DB...', site, manga_id_str, len(downloaded))

    any(t in ('video',) for t in page_types.values())
    all_images = all(t in ('image', 'gif', '') for t in page_types.values())
    should_create_comic = request_comic and len(downloaded) > 1 and all_images

    # Single session for all DB ops to avoid "database is locked" from thread contention
    async with get_async_session() as session:
        for n in sorted(downloaded):
            target_path, filename, ext = downloaded[n]
            rel_path = os.path.relpath(target_path, media_dir)
            ftype = 'image'
            auto_tags = _get_auto_tags(target_path)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in merged_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(target_path)
            w, h = _get_image_dimensions(target_path)
            ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
            folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')

            existing_row = (
                await session.execute(text('SELECT tags FROM files WHERE path=:path'), {'path': rel_path})
            ).fetchone()
            if existing_row:
                existing_tags = existing_row[0] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                await session.execute(
                    text('UPDATE files SET tags=:tags, width=:width, height=:height WHERE path=:path'),
                    {'tags': merged, 'width': w or 0, 'height': h or 0, 'path': rel_path}
                )
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                await session.execute(
                    text('INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) '
                         'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height, :created_at, :folder_type, :phash)'),
                    {'path': rel_path, 'name': filename, 'type': ftype, 'size': stat.st_size,
                     'mtime': int(stat.st_mtime), 'tags': merged, 'width': w, 'height': h,
                     'created_at': int(time.time()), 'folder_type': folder_type, 'phash': phash}
                )
            if api_tags:
                for tag in api_tags:
                    await session.execute(
                        text('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (:path, :tag, :source)'),
                        {'path': rel_path, 'tag': tag, 'source': site}
                    )
            count += 1

            # Commit every 10 pages to keep WAL manageable
            if count % 10 == 0:
                await session.commit()

        await session.commit()

        # Insert tags into tag_category_members for category-aware display in lightbox
        if api_tags:
            try:
                for ttag in api_tags:
                    cat_name = 'general'
                    if ttag.startswith('author:'):
                        cat_name = 'artist'
                    elif ttag.startswith('series:'):
                        cat_name = 'copyright'
                    elif ttag.startswith('translator:'):
                        cat_name = 'translator'
                    await session.execute(
                        text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                        {'name': cat_name, 'color': {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')}
                    )
                    await session.execute(
                        text("""INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                            VALUES (:tag, :cat, :site, :ts, '')
                            ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category, last_updated = excluded.last_updated,
                                site_id = excluded.site_id"""),
                        {'tag': ttag, 'cat': cat_name, 'site': site, 'ts': int(time.time())}
                    )
            except Exception:
                pass

        if request_comic:
            try:
                sorted_pages = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'))
                )
                sorted_pages.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                meta_author = ''
                meta_series = ''
                meta_translator = ''
                if inner:
                    author_val = inner.get('author', '')
                    if isinstance(author_val, dict):
                        meta_author = author_val.get('username', '') or author_val.get('name', '')
                    else:
                        meta_author = author_val or ''
                    series_val = inner.get('series', '')
                    if isinstance(series_val, dict):
                        meta_series = series_val.get('name', '') or series_val.get('title', '')
                    else:
                        meta_series = series_val or ''
                    translator_val = inner.get('translator', '')
                    if isinstance(translator_val, dict):
                        meta_translator = translator_val.get('name', '') or translator_val.get('username', '')
                    else:
                        meta_translator = translator_val or ''
                metadata = {
                    'version': 1,
                    'title': title or f'{download_folder} #{manga_id_str}',
                    'source': site,
                    'source_id': manga_id_str,
                    'source_url': manga_url,
                    'author': meta_author,
                    'series': meta_series,
                    'translator': meta_translator,
                    'tags': sorted(all_tags),
                    'cover': sorted_pages[0] if sorted_pages else None,
                    'pages': sorted_pages,
                    'download_date': int(time.time()),
                }
                with open(os.path.join(target_dir, 'metadata.json'), 'w', encoding='utf-8') as mf:
                    json.dump(metadata, mf, ensure_ascii=False, indent=2)
                log_info('[BgTask] plugin site=%s manga=%s: metadata.json created', site, manga_id_str)
            except Exception as e:
                log_error('[BgTask] metadata.json creation failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)

        comics_id = None
        if should_create_comic and count > 0:
            try:
                existing = (
                    await session.execute(
                        text('SELECT id FROM comics WHERE source=:source AND source_id=:source_id'),
                        {'source': site, 'source_id': manga_id_str}
                    )
                ).fetchone()
                if existing:
                    comics_id = existing[0]
                    if merged_tags_str:
                        await session.execute(
                            text('UPDATE comics SET tags=:tags WHERE id=:id'),
                            {'tags': merged_tags_str, 'id': comics_id}
                        )
                    await session.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics already exists id=%d, updated tags', site, manga_id_str, comics_id)
                else:
                    resolved_comic_title = comic_title or title or f'{download_folder} #{manga_id_str}'
                    _img_exts = ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif')
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(_img_exts)
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = await session.execute(
                        text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                             'VALUES (:title, :cover, :source, :source_id, :tags)'),
                        {'title': resolved_comic_title, 'cover': cover, 'source': site,
                         'source_id': manga_id_str, 'tags': merged_tags_str or None}
                    )
                    comics_id = cast(CursorResult, c).lastrowid
                    for i, p in enumerate(pages_rel):
                        await session.execute(
                            text('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (:comic_id, :page_number, :file_path)'),
                            {'comic_id': comics_id, 'page_number': i + 1, 'file_path': p}
                        )
                    await session.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics created id=%d title="%s" pages=%d tags=%d',
                             site, manga_id_str, comics_id, resolved_comic_title, len(pages_rel), len(all_tags))
            except Exception as e:
                log_error('[BgTask] Comics auto-create failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


async def dl_plugin_page(scraper, img_url, site='plugin') -> bytes | None:
    """Download one page image via plugin scraper. Returns bytes or None."""
    try:
        return await asyncio.to_thread(scraper.download_image, img_url)
    except Exception as e:
        log_error('[plugin] site=%s download failed: %s: %s', site, img_url, e)
        return None