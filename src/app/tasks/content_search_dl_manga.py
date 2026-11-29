"""bg_download_manga: загрузка nhentai-галереи с индексацией в БД.

Мульти-файловый случай, как и JoyReactor: страницы качаются параллельно, а
строки пишутся последовательно — обе половины берутся из общего пути
``services.download_post`` (``index_download`` для записи). Сами тела страниц
идут через ``services.content_search_manga.download_pages``: ОДИН клиент на всю
галерею и не больше ``MANGA_PAGE_CONCURRENCY`` запросов в полёте (находка
codex-security MEDIUM: ``num_pages`` ограничивал работу, но не одновременность,
и ``asyncio.gather`` по всем URL поднимал до 2000 клиентов разом). Здесь
остаётся только manga-специфика: метаданные галереи (дата поста и типизированные
теги), каталог поста, строка ``comics`` и её страницы.
"""

import os
import time
from typing import cast

import httpx
from sqlalchemy import text
from sqlalchemy.engine import CursorResult

from ..config import HTTP_TIMEOUT_MEDIUM, UA, load_settings, pinned_transport
from ..database import _NHENTAI_TYPE_MAP, get_async_session
from ..logging_setup import get_logger
from ..services.content_search_manga import (
    MANGA_PAGE_CONCURRENCY,
    MAX_MANGA_PAGES,
    clamp_page_count,
    download_pages,
    is_numeric_id,
    resolve_manga_dir,
)
from ..services.download_post import index_download, require_storage
from ..services.trash import trash_file

log = get_logger(__name__)


async def bg_download_manga(gid, media_id, num_pages, title, tags_str, overwrite=False):
    """Download helper for manga that returns dict or raises on error."""
    s = load_settings()
    media_dir = require_storage(s)

    # The ONE containment point: `resolve_manga_dir` builds and validates the
    # same path `check_manga_dir` reports, by `realpath` + `commonpath` under
    # `<media_dir>/<downloads_dir>`. It runs BEFORE `os.makedirs` and before any
    # byte is fetched, and `None` means "this id or this symlinked parent would
    # write outside the library" — a refusal, not a fallback.
    target_dir = resolve_manga_dir(gid, title, s)
    if target_dir is None:
        log.error(
            '[BgTask] manga: refusing target outside the downloads root',
            gid=gid,
            title=title[:80],
        )
        raise ValueError('invalid_manga_target')

    # Bounded before it decides how many files this task will create.
    num_pages = clamp_page_count(num_pages) or 1

    # `media_id` never becomes a path here, but it is interpolated into the
    # fallback page URL — the identifier rule is applied at both ends so a
    # direct caller cannot smuggle `../` or a host into that template either.
    if not is_numeric_id(media_id):
        log.error('[BgTask] manga: refusing non-numeric media_id', gid=gid)
        raise ValueError('invalid_media_id')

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

    page_urls = []
    api_tags = []
    api_tag_types = {}
    # nhentai's own upload date for this gallery (v2 `upload_date` is a unix
    # second count — measured against the live API). Stays None when the
    # metadata call fails, so `files.post_date` stays NULL rather than being
    # faked from the download time.
    gallery_post_date = None
    downloaded = {}
    errors = 0
    peak_in_flight = 0
    fetched_pages = 0
    total_pages = 0
    # ONE client for the WHOLE task: the gallery metadata and every page body.
    # `download_post.fetch_original` (the single-file path) builds its own client
    # per call, so using it here opened one client — and one TCP/TLS handshake —
    # per page. `download_pages` takes this client and bounds the fan-out instead.
    client = httpx.AsyncClient(
        transport=pinned_transport(s),
        timeout=HTTP_TIMEOUT_MEDIUM,
        follow_redirects=False,
    )
    try:
        try:
            r = await client.get(
                f'https://nhentai.net/api/v2/galleries/{gid}',
                headers={'User-Agent': UA},
            )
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
        # The page list can also arrive from the site's own metadata, so the bound
        # applies to the RESULT, not to `num_pages` alone: this task creates one
        # file and one DB row per entry. This bounds the WORK; `download_pages`
        # below bounds the CONCURRENCY — the two are not substitutes.
        page_urls = page_urls[:MAX_MANGA_PAGES]

        jobs = []
        for n, url in enumerate(page_urls, 1):
            ext = url.rsplit('.', 1)[-1]
            filename = str(n) + '.' + ext
            target_path = os.path.join(target_dir, filename)
            if os.path.exists(target_path):
                downloaded[n] = (target_path, filename, ext)
                continue
            jobs.append((n, url, target_path, filename, ext))
        total_pages = len(page_urls)

        results, peak_in_flight = await download_pages(
            [(url, target_path) for _n, url, target_path, _f, _e in jobs],
            settings=s,
            client=client,
            concurrency=MANGA_PAGE_CONCURRENCY,
        )
        fetched_pages = len(jobs)
        for (n, _url, target_path, filename, ext), result in zip(jobs, results, strict=True):
            if result is not None:
                log.error('[BgTask] manga: page FAILED', gid=gid, page=n, error=result)
                errors += 1
            else:
                downloaded[n] = (target_path, filename, ext)
                done = len(downloaded)
                log.debug(
                    '[BgTask] manga: page downloaded',
                    gid=gid,
                    page=n,
                    total_pages=total_pages,
                    done=done,
                    total_pages_1=total_pages,
                )
    finally:
        await client.aclose()

    # The measured concurrency, not the configured one: this is the line the
    # live check reads back.
    log.info(
        '[BgTask] manga: page batch done',
        gid=gid,
        total_pages=total_pages,
        fetched=fetched_pages,
        concurrency=MANGA_PAGE_CONCURRENCY,
        peak_in_flight=peak_in_flight,
        errors=errors,
    )

    count = 0
    log.debug('[BgTask] manga: saving pages to DB', gid=gid, count=len(downloaded))
    for n in sorted(downloaded):
        target_path, _filename, _ext = downloaded[n]
        await index_download(
            target_path=target_path,
            settings=s,
            source='nhentai',
            tags=tags_str,
            # Pages are images whatever the remote extension says, and their
            # dimensions are always measured (dims_always).
            ftype='image',
            include_mtime=False,
            dims_always=True,
            post_id=str(gid),
            post_date=gallery_post_date,
        )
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