"""«Что нового»: скачивание ОРИГИНАЛА поста в библиотеку.

Одна кнопка на стене (`POST /api/new/download`) ставит ЭТУ корутину через
``tasks.content_search_manager.start_background_task``, поэтому у неё тот же
жизненный цикл и тот же канал прогресса, что у загрузок поиска:
``GET /api/content-mgmt/search/task/{task_id}`` читает ``download_tasks``.
Второго канала прогресса нет и не заводится.

Сама загрузка — общий путь ``services.download_post.download_post_original``:
он кладёт оригинал (не превью и не сэмпл) в ``<media_dir>/<downloads_dir>/<Site>/``,
пишет ``source_site`` / ``post_id`` / ``post_date`` / реальные ``width``/``height``
и теги поста. После этого тот же пост начинает отвечать ``already_local: true``:
``services.artist_feed_posts.mark_already_local`` ищет пару
``(post_id, source_site)`` — ровно то, что записал этот путь.
"""

import os

from ..config import load_settings
from ..logging_setup import get_logger
from ..services.download_post import download_post_original

log = get_logger(__name__)


async def bg_download_wall_post(*, source: str, file_url: str, tags: str = '',
                                post_id: str = '', post_date=None,
                                page_url: str = '',
                                tags_by_category: dict | None = None) -> dict:
    """Download one wall post's ORIGINAL and index it. Raises on failure.

    Raises (rather than returning ``{'error': ...}``) so the task manager marks
    the task ``failed`` with the reason in ``message`` — that is what the page
    polls. ``page_url`` is carried for the log line only: there is no column for
    it, and inventing one is a schema decision, not this path's.
    """
    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    log.info(
        '[ArtistWall] download start',
        source=source, post_id=post_id, page_url=page_url[:120],
    )
    result = await download_post_original(
        source=source,
        file_url=file_url,
        tags=tags,
        tags_by_category=tags_by_category,
        post_id=post_id,
        post_date=post_date,
        settings=settings,
        include_mtime=True,
        # This URL arrives in a request body, so it goes through the same SSRF
        # gate /api/download-original has always used.
        validate_url=True,
    )
    if 'error' in result:
        raise ValueError(str(result['error']))
    log.info(
        '[ArtistWall] download done',
        source=result.get('source_site'),
        post_id=result.get('post_id'),
        post_date=result.get('post_date'),
        path=result.get('path'),
        exists=result.get('exists'),
    )
    return {**result, 'page_url': page_url}
