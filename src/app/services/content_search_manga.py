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
"""

import os
import re

from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import load_settings
from ..database import get_async_session

#: Идентификатор поста на сайте — ТОЛЬКО ASCII-цифры. Он становится именем
#: каталога, поэтому `..`, `/`, абсолютный путь и `1e5` отвергаются на границе.
_NUMERIC_ID_RE = re.compile(r'[0-9]+')

#: Потолок страниц одной галереи. nhentai-галереи — это сотни страниц, а не
#: десятки тысяч; число приходит из тела запроса, поэтому оно ограничивается
#: здесь, а не надеждой на благоразумие вызывающего (иначе `num_pages` задаёт,
#: сколько строк и файлов создаст задача).
MAX_MANGA_PAGES = 2000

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
