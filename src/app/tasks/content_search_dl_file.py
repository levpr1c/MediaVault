"""bg_download_file: загрузка одного файла по URL с индексацией в БД."""

import os
import re
from urllib.parse import urlparse

import httpx

from ..config import HTTP_TIMEOUT_LONG, UA, load_settings, proxy_client_kwargs
from ..database import _ensure_categories, find_file_in_db, get_async_session
from ..logging_setup import get_logger
from ..services.content_search_download import _ensure_r34_download_categories, safe_download_extension
from ..services.db_index import index_downloaded_file
from ..services.media_helpers import get_file_type
from backends.hentaichan.transport import DEFAULT_BASE_URL as _HENTAICHAN_BASE_URL

log = get_logger(__name__)

#: The HentaiChan CDN rejects hotlinks; it wants the site itself as Referer.
#: The base URL is owned by the client (backends/hentaichan/transport.py).
_SOURCE_REFERER = {'hentaichan': f'{_HENTAICHAN_BASE_URL}/'}


async def bg_download_file(url: str, source: str, tags_str: str, tags_by_category: dict, post_id: str = '',
                           post_date=None):
    """Download helper that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')
    if not re.match(r'^[a-zA-Z0-9]+$', source):
        raise ValueError('Invalid source name')

    _SOURCE_FOLDER = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai',
                      'hentaichan': 'HentaiChan'}
    raw_source = source
    source = _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = s.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    os.makedirs(target_dir, exist_ok=True)

    # The remote URL decides the NAME, so its extension must be clamped here too:
    # a source that serves `evil.html` would otherwise plant a document inside the
    # library, and `/api/media` serves the library tree. `safe_download_extension`
    # is the same rule the synchronous path uses — one policy, two call sites.
    filename = os.path.basename(urlparse(url).path) or 'download'
    filename = os.path.basename(filename)
    stem, _raw_ext = os.path.splitext(filename)
    filename = (stem or 'download') + safe_download_extension(url)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_LONG, **proxy_client_kwargs(s)) as client:
            _headers: dict[str, str] = {'User-Agent': UA}
            if 'donmai.us' in urlparse(url).netloc:
                _headers['Referer'] = 'https://danbooru.donmai.us/'
            elif raw_source.strip().lower() in _SOURCE_REFERER:
                _headers['Referer'] = _SOURCE_REFERER[raw_source.strip().lower()]
            async with client.stream('GET', url, headers=_headers) as r:
                r.raise_for_status()
                with open(target_path, 'wb') as f:
                    async for chunk in r.aiter_bytes(chunk_size=8192):
                        f.write(chunk)
        was_downloaded = True

    if tags_str:
        # ── Post identity, resolved BEFORE the row is written ───────────────────
        # rule34's date comes from the same keyed lookup the category step below
        # already makes (`_ensure_r34_download_categories`), so it is resolved
        # once, here, and used for both. Every other source's date comes in with
        # the search payload the caller already has (`post_date` argument) —
        # never from `mtime`, which is the download time and always later than
        # the post.
        stamp = {'post_id': None, 'post_date': None}
        if raw_source.strip().lower() in ('r34', 'rule34'):
            stamp = await _ensure_r34_download_categories(
                source=raw_source, tags=tags_str, post_id=post_id,
                settings=s, target_path=target_path)
        rel_path = os.path.relpath(target_path, media_dir)
        existing = await find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = get_file_type(ext)
        gd = s.get('gallery_dir', 'Gallery')
        cd = s.get('comics_dir', 'Comics')
        dd = s.get('downloads_dir', 'Downloads')
        async with get_async_session() as session:
            await index_downloaded_file(
                session, rel_path=rel_path, target_path=target_path, ftype=ftype,
                existing=existing, extra_tags=tags_str,
                folder_map={gd: 'gallery', cd: 'comics', dd: 'downloads'},
                include_mtime=True, source=raw_source,
                post_id=post_id or stamp.get('post_id'),
                post_date=post_date if post_date is not None else stamp.get('post_date'))
            await session.commit()

        # ── Классифицировать СРАЗУ, а не на следующем старте ──────────────────
        # Владелец: «если бы кнопка работала, у всех фото была бы метка». Она
        # работает, но триггер был только стартовый, поэтому всё скачанное за
        # сессию висело без `content_rating` до перезапуска — измерено на его
        # собственном файле (скачан 04:12, рейтинг пуст, а в базе 7 из 7 новых
        # загрузок уже с `post_date`).
        #
        # `maybe_autostart`, а не отдельный прогон по одному пути: он сам
        # пересчитывает очередь (после этой загрузки — ровно новые строки),
        # ничего не делает, если прогон уже идёт, и не тянет модель, когда
        # классифицировать нечего. Импорт внутри функции — `tasks` не должен
        # образовывать ребро на уровне модуля.
        from .sfw_classify import maybe_autostart as _sfw_maybe_autostart

        try:
            decision = await _sfw_maybe_autostart()
            log.debug('download: sfw classify after download', decision=decision)
        except Exception as e:
            # Загрузка уже состоялась и закоммичена — классификация не имеет
            # права её ронять.
            log.warning('download: sfw classify after download failed', error=e)

        # Art/real — та же причина и та же форма: только что вставленная строка
        # имеет `content_kind = NULL`, поэтому `maybe_autostart` подхватит ровно
        # новые строки и не тронет уже размеченные.
        from .content_kind_job import maybe_autostart as _kind_maybe_autostart

        try:
            decision = await _kind_maybe_autostart()
            log.debug('download: content kind after download', decision=decision)
        except Exception as e:
            log.warning('download: content kind after download failed', error=e)
    # E621 ships the same native buckets (tag_artist/tag_character/...) as
    # Danbooru, so the same dict shape persists with its own source value.
    # Realbooru/Gelbooru have NO typed source anywhere — they intentionally
    # keep the untyped heuristic path (no fake category types invented).
    if tags_by_category and source.lower() in ('danbooru', 'dan', 'e621'):
        dr = {}
        for sc, tl in tags_by_category.items():
            if isinstance(tl, list):
                dr['tag_' + sc] = tl
        cat_source = 'e621' if source.lower() == 'e621' else 'danbooru'
        await _ensure_categories(dr, source=cat_source)

    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str),
            'post_id': post_id or stamp.get('post_id'), 'post_date': post_date if post_date is not None else stamp.get('post_date')}