"""bg_download_file: загрузка одного файла по URL с индексацией в БД.

Тонкая обёртка над ОДНИМ общим путём загрузки — ``services.download_post``.
Здесь остаётся только то, что принадлежит именно живому пути поиска:

* проверка имени источника (оно попадает в путь на диске);
* ``_ensure_r34_download_categories`` для r34 — она и категоризует теги, и
  приносит личность поста тем же запросом, поэтому передаётся в общий путь
  резолвером штампа, а не вызывается «рядом»;
* сохранение ``tags_by_category`` (danbooru/e621 native buckets);
* классификация сразу после записи (sfw / art-real), чтобы скачанное за сессию
  не висело без ``content_rating``/``content_kind`` до перезапуска.
"""

import re

from ..config import load_settings
from ..logging_setup import get_logger
from ..services.content_search_download import _ensure_r34_download_categories
from ..services.download_post import download_post_original, require_storage

log = get_logger(__name__)


async def bg_download_file(url: str, source: str, tags_str: str, tags_by_category: dict, post_id: str = '',
                           post_date=None):
    """Download helper that returns dict or raises on error."""
    s = load_settings()
    require_storage(s)
    if not re.match(r'^[a-zA-Z0-9]+$', source):
        raise ValueError('Invalid source name')

    raw_source = source
    stamp_resolver = None
    if tags_str and raw_source.strip().lower() in ('r34', 'rule34'):
        # `_ensure_r34_download_categories` is the r34 post lookup and the r34
        # category step in ONE request; the shared path calls this after the
        # bytes land (its md5 fallback needs the file on disk) and before the
        # row is written, so `files.post_date`/`post_id` are known at insert.
        async def stamp_resolver(path: str, _source=raw_source, _tags=tags_str, _post_id=post_id):
            return await _ensure_r34_download_categories(
                source=_source, tags=_tags, post_id=_post_id,
                settings=s, target_path=path,
            )

    result = await download_post_original(
        source=raw_source,
        file_url=url,
        tags=tags_str,
        tags_by_category=tags_by_category,
        post_id=post_id,
        post_date=post_date,
        settings=s,
        include_mtime=True,
        # The search page hands us a URL from a search payload and this path has
        # never asked the SSRF guard about it (unlike /api/download-original).
        validate_url=False,
        stamp_resolver=stamp_resolver,
    )
    if 'error' in result:
        # The route's contract: a failed fetch raises, so the task reports
        # `failed` with the reason instead of a zero-byte "success".
        raise ValueError(str(result['error']))

    if tags_str:
        await _classify_new_rows()

    return {
        'path': result['abs_path'],
        'exists': result['exists'],
        'tags_saved': bool(tags_str),
        'post_id': result['post_id'],
        'post_date': result['post_date'],
    }


async def _classify_new_rows() -> None:
    """Classify the rows this download just inserted, in-session.

    Владелец: «если бы кнопка работала, у всех фото была бы метка». Загрузка уже
    закоммичена выше, поэтому ни один шаг ниже не имеет права её ронять:
    ``maybe_autostart`` сам пересчитывает очередь (после этой загрузки — ровно
    новые строки), ничего не делает, если прогон уже идёт, и не тянет модель,
    когда классифицировать нечего. Импорт внутри функции — ``tasks`` не должен
    образовывать ребро на уровне модуля.
    """
    from .content_kind_job import maybe_autostart as _kind_maybe_autostart
    from .sfw_classify import maybe_autostart as _sfw_maybe_autostart

    try:
        decision = await _sfw_maybe_autostart()
        log.debug('download: sfw classify after download', decision=decision)
    except Exception as e:
        log.warning('download: sfw classify after download failed', error=e)
    try:
        decision = await _kind_maybe_autostart()
        log.debug('download: content kind after download', decision=decision)
    except Exception as e:
        log.warning('download: content kind after download failed', error=e)
