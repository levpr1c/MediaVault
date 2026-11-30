"""JoyReactor search helper — extracted from content_search.

Search via the JoyReactor GraphQL API (authenticated or anonymous).

This module also owns the CONTENT half of a JoyReactor post: the remote
``contents`` list is a work queue, so it is bounded here before the task turns it
into downloads. The pool is the manga one (`download_pages` from
``content_search_manga``) rather than a second copy — one semaphore, one measured
peak, one client for the whole post, one failure per item.

Finding (codex-security MEDIUM, 2026-11-30): «The JoyReactor task treats the
remote `contents` list as its work queue and translates every entry into a
simultaneous download. The shared helper creates a client per entry while only
the byte cap bounds each one.»

Measured against the live corpus before choosing the numbers: 34 JoyReactor
posts, 52 files, **max 5 files in one post**, average 1.5, and the largest single
post is 44 MB (one GIF). The API shape adds HTML-extracted media to the GraphQL
attributes, so a post can exceed that, but it is still a post, not a gallery.
"""

import os
from contextlib import suppress

import httpx

from backends.joyreactor.factory import get_joyreactor_client

from ..config import HTTP_TIMEOUT_MEDIUM, pinned_transport
from ..logging_setup import get_logger
from .content_search_manga import _fetch_page, download_pages
from .download_post import DownloadError

log = get_logger(__name__)

#: Сколько файлов ОДНОГО поста качается ОДНОВРЕМЕННО. Ровно бюджет manga-пула
#: (`MANGA_PAGE_CONCURRENCY`): тот же рантайм (один worker, `run.py:91`), та же
#: блокирующая запись тела, тот же пиннинг через `asyncio.to_thread` на каждый
#: запрос. Живой профиль поста — 1–5 файлов, так что шесть — это уже запас.
JOYREACTOR_CONTENT_CONCURRENCY = 6

#: Потолок РАБОТЫ одной задачи: сколько записей `contents` превращается в файлы
#: и строки `files`. Живой максимум — 5 (34 поста, 52 файла), поэтому 200 — это
#: 40× запас; 200 по шесть в полёте — 34 волны, а не 200 сокетов.
MAX_JOYREACTOR_CONTENTS = 200

#: АГРЕГАТНЫЙ бюджет байтов на один пост. `MAX_DOWNLOAD_BYTES` ограничивает
#: каждый файл (1 ГиБ), но не их сумму; без этого потолка пост из 200 файлов
#: мог бы записать 200 ГиБ. 4 ГиБ — это ~90× крупнейшего живого поста (44 МБ) и
#: 4× поста из 200 файлов по 5 МБ, при этом каждый файл по-прежнему ограничен
#: 1 ГиБ. Бюджет проверяется ДО старта каждого тела и списывается после записи.
MAX_JOYREACTOR_TOTAL_BYTES = 4 * 1024**3

#: CDN JoyReactor требует Referer сайта. Это заголовок ПО УМОЛЧАНИЮ клиента, а
#: не аргумент каждого запроса: один клиент на пост несёт его всем телам.
JOYREACTOR_REFERER = 'https://joyreactor.cc/'


class ContentBudget:
    """Shared byte budget for one post's bodies.

    Deliberately a tiny object instead of a module global: two posts downloaded at
    the same time must not spend each other's budget. `consume` is called after a
    body landed; a body that would cross the limit is refused and its file is
    removed by `budgeted_fetch`, so the post never exceeds the budget by more
    than the (already-written) body it rejects.
    """

    def __init__(self, limit: int | None = None):
        self.limit = max(1, int(MAX_JOYREACTOR_TOTAL_BYTES if limit is None else limit))
        self.used = 0

    @property
    def exhausted(self) -> bool:
        return self.used >= self.limit

    def consume(self, written: int) -> bool:
        if self.used + written > self.limit:
            return False
        self.used += written
        return True


def make_content_client(settings: dict) -> httpx.AsyncClient:
    """ONE client for every body of one post, with the site Referer as a default.

    `fetch_original` (the single-file path) builds its own client per call; a post
    has many files, so the task opens this once and hands it to the shared pool.
    """
    return httpx.AsyncClient(
        transport=pinned_transport(settings),
        timeout=HTTP_TIMEOUT_MEDIUM,
        follow_redirects=False,
        headers={'Referer': JOYREACTOR_REFERER},
    )


def budgeted_fetch(client: httpx.AsyncClient, budget: ContentBudget, fetch=None):
    """A `download_pages` fetch callback that spends *budget* and keeps the client.

    *fetch* exists only so a test can drive the pool without a transport; the
    live path leaves it `None` and reuses `content_search_manga._fetch_page`,
    the same streaming body rule the manga batch uses (atomic temp file,
    `MAX_DOWNLOAD_BYTES`, per-item failure).
    """
    async def _fetch(url: str, dest_path: str) -> int:
        if budget.exhausted:
            raise DownloadError('post_budget_exceeded')
        written = await (fetch or _fetch_page)(client, url, dest_path)
        if not budget.consume(written):
            with suppress(OSError):
                os.remove(dest_path)
            raise DownloadError('post_budget_exceeded')
        return written

    return _fetch


async def download_contents(
    jobs,
    *,
    settings: dict,
    client: httpx.AsyncClient,
    concurrency: int = JOYREACTOR_CONTENT_CONCURRENCY,
    budget: ContentBudget | None = None,
    fetch=None,
) -> tuple[list[Exception | None], int]:
    """Download one post's `(url, dest_path)` jobs through the shared pool.

    Returns `(results, peak)`, aligned with *jobs*; `peak` is the concurrency the
    pool MEASURED. The semaphore and per-item exception handling are
    `download_pages`'; this function only adds the aggregate byte budget.
    """
    budget = budget if budget is not None else ContentBudget()
    return await download_pages(
        jobs,
        settings=settings,
        client=client,
        concurrency=concurrency,
        fetch=budgeted_fetch(client, budget, fetch),
    )


async def search_joyreactor(query, page=1, settings=None):
    """Поиск через JoyReactor GraphQL API."""
    log.debug('[ContentSearch] search_joyreactor', query=query, page=page)

    credentials = (settings or {}).get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    log.debug('[ContentSearch] search_joyreactor', auth='credentials' if username else 'anonymous')

    client = await get_joyreactor_client(settings or {})

    result = await client.search(query=query, page=page)

    posts = []
    for p in result.results:
        # Fallback: use file_previews when preview_url/file_url are empty
        # (happens for all-video posts where file_url is None, or posts
        # with no parseable attributes)
        preview_url = p.preview_url or ''
        file_url = p.file_url or ''
        if (not preview_url or not file_url) and p.file_previews:
            first = p.file_previews[0]
            if not preview_url:
                preview_url = first.get('preview_url', '')
            if not file_url:
                file_url = first.get('url', '')

        posts.append({
            'id': str(p.numeric_id),
            'title': p.text or '',
            'tags': [t.name for t in p.tags],
            'preview_url': preview_url,
            'file_url': file_url,
            'source': 'joyreactor',
            'rating': p.rating,
            'nsfw': p.nsfw,
            'file_count': p.file_count,
        })

    log.debug('[ContentSearch] search_joyreactor: results', count=len(posts), total=result.total)
    return {'results': posts, 'total': result.total}
