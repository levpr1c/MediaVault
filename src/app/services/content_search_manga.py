"""Content-search manga helpers — the ONE place a manga target path is built.

`check_manga_dir` (the route's pre-flight check) and
`tasks/content_search_dl_manga.bg_download_manga` (the writer) both resolve their
directory here. That is deliberate: when the two halves built the path
separately, a `gid` containing `/` or `..` reached `os.makedirs` in the task
before anything validated it, so the downloader could create and fill a folder
outside the media library.

Finding (codex-security MEDIUM, 2026-11-29): «The route treats `gid` as an
opaque identifier and only checks that it is nonempty. The manga task turns it
into `folder_name`, joins it into a destination path, and calls `os.makedirs` and
the file downloader before validating that the resolved path is under the media
library.»

Two controls, both here:

1. `is_numeric_id` — an nhentai gallery id is ASCII digits only. The gallery
   fetcher already required that (`content_search_gallery.fetch_nhentai_gallery`);
   this is the same rule, one copy, for the download half. `str.isdigit()` is NOT
   the same test: it accepts `²` and Arabic-Indic digits, which are not ids.
2. `resolve_manga_dir` — `realpath` + `commonpath` containment under
   `<media_dir>/<downloads_dir>`, run BEFORE `os.makedirs` or any write. This
   rejects absolute ids, `..`, and a symlinked parent that points outside.

Finding (codex-security MEDIUM, 2026-11-29): «`num_pages` is treated as a work
count but not as a concurrency budget. The fallback path can manufacture the
maximum number of page URLs, and the task awaits one gather over every URL with
no semaphore or global task cap.» `MAX_MANGA_PAGES` bounds the WORK (files and
rows); it says nothing about how many of those bodies are in flight at once, and
the task's `asyncio.gather` over every URL asked the CDN for 2000 pages in the
same tick. `download_pages` below is the concurrency budget, and it is the only
place in the codebase that opens a client for manga pages.
"""

import asyncio
import os
import re
from collections.abc import Iterable

import httpx
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import (
    HTTP_TIMEOUT_MEDIUM,
    MAX_DOWNLOAD_BYTES,
    UA,
    SSRFBlocked,
    load_settings,
    pinned_transport,
)
from ..database import get_async_session
from .download_post import DownloadError, _discard_partial, _new_partial_path

# The line above imports the atomic-write rule (dot-prefixed temp file next to
# the destination, then `os.replace`) and the failure type from `download_post`
# rather than copying them: that module owns them, and a `.mvdl-*.part` leftover
# is what every walker in this app skips by name. The private helpers are
# reached for deliberately — renaming one must break this import loudly instead
# of silently forking the rule.


#: Идентификатор поста на сайте — ТОЛЬКО ASCII-цифры. Он становится именем
#: каталога, поэтому `..`, `/`, абсолютный путь и `1e5` отвергаются на границе.
_NUMERIC_ID_RE = re.compile(r'[0-9]+')

#: Потолок страниц одной галереи. nhentai-галереи — это сотни страниц, а не
#: десятки тысяч; число приходит из тела запроса, поэтому оно ограничивается
#: здесь, а не надеждой на благоразумие вызывающего (иначе `num_pages` задаёт,
#: сколько строк и файлов создаст задача).
MAX_MANGA_PAGES = 2000

#: Сколько страниц ОДНОЙ галереи качается ОДНОВРЕМЕННО.
#:
#: Число выбрано против трёх ограничений, а не «на глаз»:
#:
#: * **сайт** — свой же ридер nhentai красит ~8 превью разом, так что шесть
#:   одновременных запросов к `i.nhentai.net` — не всплеск, а будничный профиль
#:   одной открытой галереи;
#: * **рантайм** — `run.py:91` жёстко ставит `workers=1`, то есть этот пул живёт
#:   в ТОЙ ЖЕ петле, что API, SSE-прогресс и индексация, а каждая страница ещё и
#:   пишется на диск БЛОКИРУЮЩИМ `handle.write` (ровно как в
#:   `download_post.fetch_original`). Шесть тел по ~150–400 КБ — единицы
#:   мегабайт и шесть коротких блокирующих записей, а не 2000;
#: * **пиннинг** — `PinnedAsyncTransport` резолвит имя в `asyncio.to_thread` на
#:   КАЖДЫЙ запрос, а дефолтный executor — `min(32, cpu+4)`; шесть остаются
#:   далеко от его насыщения.
#:
#: Потолок и бюджет — РАЗНЫЕ вещи: `MAX_MANGA_PAGES` ограничивает работу (файлы и
#: строки), это число ограничивает одновременность. 2000 страниц по шесть в
#: полёте — это ~333 волны, а не 2000 сокетов.
MANGA_PAGE_CONCURRENCY = 6

#: Подкаталог, в который пишет manga-загрузчик (историческое имя сайта).
_MANGA_SUBDIR = 'nHentai'


def is_numeric_id(value) -> bool:
    """True ровно для непустой ASCII-цифровой строки.

    Единственная проверка «это идентификатор поста» на стороне загрузки:
    маршрут (`routes/content_search.py`) и обе половины manga-пути зовут её.
    """
    return isinstance(value, str) and _NUMERIC_ID_RE.fullmatch(value.strip()) is not None


def clamp_page_count(value) -> int:
    """Запрошенное число страниц, сжатое в `[1, MAX_MANGA_PAGES]`; `0` — невалидно."""
    try:
        pages = int(value)
    except (TypeError, ValueError):
        return 0
    if pages < 1:
        return 0
    return min(pages, MAX_MANGA_PAGES)


def manga_folder_name(gid, title: str) -> str:
    """Имя каталога поста: `<очищенный title>_<gid>` либо просто `<gid>`.

    `re.sub` вырезает из title всё, кроме `\\w`, пробелов и `-`, поэтому точки и
    слэши туда не попадают. Это НЕ граница безопасности — граница ниже, в
    `resolve_manga_dir`, — а читаемое имя.
    """
    folder = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder = safe_title + '_' + str(gid)
    return folder


def manga_downloads_root(settings: dict) -> str | None:
    """`realpath` от `<media_dir>/<downloads_dir>` — граница загрузки, или None."""
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return None
    return os.path.realpath(os.path.join(media_dir, settings.get('downloads_dir', 'Downloads')))


def resolve_manga_dir(gid, title: str, settings: dict) -> str | None:
    """Абсолютный каталог этой галереи или `None`, если он вне библиотеки.

    Проверка — containment по `realpath`: `os.path.commonpath([root, candidate])
    == root`, где `root` — `realpath` каталога загрузок. `realpath` разворачивает
    существующие симлинки, поэтому родитель-симлинк, указывающий наружу,
    даёт кандидата вне корня и отказ; `..` схлопывается там же, а абсолютный
    `folder_name` (join отбросил бы корень) даёт кандидата вне корня. `candidate
    == root` тоже отказ: сам каталог загрузок — не каталог поста.

    Отказ возвращается как `None`, и вызывающий ОБЯЗАН отказать до
    `os.makedirs` и до первой записи.
    """
    if not is_numeric_id(gid):
        return None
    root = manga_downloads_root(settings)
    if root is None:
        return None
    candidate = os.path.realpath(os.path.join(root, _MANGA_SUBDIR, manga_folder_name(gid, title)))
    try:
        if os.path.commonpath([root, candidate]) != root or candidate == root:
            return None
    except ValueError:
        # Разные диски/типы путей: общего предка нет, значит и containment нет.
        return None
    return candidate


async def check_manga_dir(gid: str, title: str) -> dict | JSONResponse:
    """Check if a manga folder already exists for this gid.

    Отказывает тем же `{'error': ...}`, что и загрузка: вопрос «есть ли каталог
    для этого id» имеет смысл только для id, который загрузка приняла бы.
    """
    if not gid:
        return JSONResponse(status_code=400, content={'error': 'Missing gid'})

    s = load_settings()
    if not s.get('media_dir'):
        # Каталог библиотеки ещё не настроен: это не враждебный id, поэтому
        # ответ остаётся прежним «папки нет» вместо 400.
        target_dir = ''
        dir_exists = False
    else:
        target_dir = resolve_manga_dir(gid, title, s)
        if target_dir is None:
            return JSONResponse(status_code=400, content={'error': 'invalid_id'})
        dir_exists = bool(os.path.isdir(target_dir) and os.listdir(target_dir))

    existing_comics = None
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text('SELECT id, title FROM comics WHERE source=:source AND source_id=:source_id'),
                    {'source': 'nhentai', 'source_id': str(gid)},
                )
            ).fetchone()
        if row:
            existing_comics = {'id': row[0], 'title': row[1]}
    except Exception:
        pass

    return {
        'exists': dir_exists,
        'dir': target_dir,
        'comics': existing_comics
    }


# ── Page bodies: ONE client, bounded fan-out ─────────────────────────────
#
# `download_post.fetch_original` is the single-file path and it opens its OWN
# `httpx.AsyncClient` per call. That is correct for one file and wrong for a
# gallery: 2000 pages meant 2000 clients and 2000 TCP/TLS handshakes against
# one CDN. The batch below therefore takes a client the caller already opened
# (the task's metadata client) or opens exactly one, and bounds the fan-out
# with a semaphore. The body rules — pinned transport, `MAX_DOWNLOAD_BYTES`,
# dot-prefixed temp file + `os.replace` — are the SAME objects, imported from
# `download_post`/`config`, so this is a second caller of the rule, not a fork
# of it.


async def _fetch_page(client: httpx.AsyncClient, url: str, dest_path: str) -> int:
    """Stream one page body into *dest_path* through the shared *client*.

    Byte-for-byte the same contract as `download_post.fetch_original`, with the
    client supplied instead of constructed: non-200 and every transport failure
    become `DownloadError`, the body is capped at `MAX_DOWNLOAD_BYTES`, and the
    destination appears only by an atomic `os.replace` of a complete body.
    """
    headers = {'User-Agent': UA}
    written = 0
    partial_path: str | None = None
    try:
        async with client.stream('GET', url, headers=headers) as response:
            if response.status_code != 200:
                raise DownloadError(f'HTTP {response.status_code}')
            headers_map = getattr(response, 'headers', None) or {}
            declared = headers_map.get('content-length', '')
            if declared.isdigit() and int(declared) > MAX_DOWNLOAD_BYTES:
                raise DownloadError('too_large')
            partial_path = _new_partial_path(dest_path)
            with open(partial_path, 'wb') as handle:
                async for chunk in response.aiter_bytes(chunk_size=8192):
                    written += len(chunk)
                    if written > MAX_DOWNLOAD_BYTES:
                        raise DownloadError('too_large')
                    handle.write(chunk)
        # Response fully consumed AND closed: only now may the complete body
        # take the destination's name (same filesystem, hence atomic).
        os.replace(partial_path, dest_path)
        partial_path = None
    except DownloadError:
        _discard_partial(partial_path)
        raise
    except SSRFBlocked as exc:
        _discard_partial(partial_path)
        raise DownloadError('blocked_url') from exc
    except Exception as exc:  # noqa: BLE001 — transport/OS errors share one outcome
        _discard_partial(partial_path)
        raise DownloadError(f'download_failed: {type(exc).__name__}') from exc
    except BaseException:
        # Cancellation is not an Exception: the temp file must go anyway and the
        # cancellation itself must still propagate.
        _discard_partial(partial_path)
        raise
    return written


async def download_pages(
    jobs: Iterable[tuple[str, str]],
    *,
    settings: dict,
    client: httpx.AsyncClient | None = None,
    concurrency: int = MANGA_PAGE_CONCURRENCY,
    fetch=None,
) -> tuple[list[Exception | None], int]:
    """Fetch every `(url, dest_path)` job with at most *concurrency* in flight.

    Returns `(results, peak)`: `results[i]` is `None` when that page landed and
    the exception when it did not, aligned with *jobs*; `peak` is the highest
    number of requests that were open at the same time — the number a test
    asserts, because the bound is a claim about concurrency and otherwise it is
    only a claim about the source.

    One page failing is one entry, never an abort: the coroutine catches, so a
    `DownloadError` cannot cancel its siblings. `CancelledError` is not an
    `Exception` and still cancels the whole batch.

    *client* is the caller's opened client — the task passes the one it used for
    the gallery metadata, which is how a whole gallery stays at ONE client. When
    it is absent exactly one is opened and closed for the batch. *fetch* exists
    so a test can drive the pool without a transport; the live path leaves it
    `None` and goes through `_fetch_page`.
    """
    job_list = list(jobs)
    if not job_list:
        return [], 0

    peak = 0
    in_flight = 0
    semaphore = asyncio.Semaphore(concurrency)

    async def _one(url: str, dest_path: str) -> Exception | None:
        nonlocal peak, in_flight
        async with semaphore:
            in_flight += 1
            peak = max(peak, in_flight)
            try:
                if fetch is None:
                    await _fetch_page(shared_client, url, dest_path)
                else:
                    await fetch(url, dest_path)
                return None
            except Exception as exc:  # noqa: BLE001 — reported per page, below
                return exc
            finally:
                in_flight -= 1

    if client is not None:
        shared_client = client
        results = await asyncio.gather(*(_one(url, dest) for url, dest in job_list))
    else:
        async with httpx.AsyncClient(
            transport=pinned_transport(settings),
            timeout=HTTP_TIMEOUT_MEDIUM,
            follow_redirects=False,
        ) as opened:
            shared_client = opened
            results = await asyncio.gather(*(_one(url, dest) for url, dest in job_list))
    return list(results), peak

