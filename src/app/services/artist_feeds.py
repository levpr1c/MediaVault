"""Artist feeds — ленты «Что нового», по одной на артиста.

«Артист» — не новая сущность и не колонка: это тег, у которого
``tag_category_members.category = 'artist'`` (решение владельца: «артист это
категория тегов артиста»). Поэтому ленту не нужно ни создавать, ни бэкфиллить:
как только у скачанной работы появился тег артиста, у артиста появилась лента.

## Что читается и откуда

Лента — это граница «новизны»: всё, что источники вернут позже, должно быть
НОВЕЕ самого свежего поста, который владелец уже скачал по этому артисту.
Граница — ``MAX(files.post_date)`` по файлам с этим тегом; ``mtime`` для неё не
годится (это время скачивания, всегда позже публикации), поэтому файл без
``post_date`` в границу не вносит ничего.

``post_date`` заполняется путями загрузки, а не здесь: этот модуль только читает
его. Пока строка не несёт даты, ответ честно говорит ``boundary.source='none'``
и ``post_date=None`` — это утверждение о библиотеке, а не сбой, и решение
«подставить период» принимает уже сетевой слой.

## Состав и порядок списка

1. ручные строки ``artist_feeds`` в их ``position`` (``pinned=True``);
2. затем артисты, у которых есть локальные файлы, по убыванию их количества
   (``pinned=False``). Это и есть «5 самых частых» — просто первые пять из
   второго блока; в БД они НЕ записываются, поэтому список не устаревает.

Ручная строка для вычисляемого артиста дубликат не создаёт: тег, уже
показанный как pinned, из второго блока исключается. Артист с нулём локальных
файлов во втором блоке не появляется вовсе (лента без единой работы — не лента),
но pinned-строкой он виден всегда, с нулями в счётчиках.

## Границы

Один проход по ``files`` на весь список: рекурсивный CSV-разбор ``files.tags``,
взятой из ``services/media_helpers._TAG_SURVIVES_SQL`` (второго токенизатора в
репозитории быть не должно), считает по каждому тегу количество файлов, сколько
из них с датой и максимум даты. Теги ограничены подзапросом — категорией
``artist`` плюс ручными строками, — так что в результат не попадает ни один
general-тег.
"""

from __future__ import annotations

import time

from sqlalchemy import text

from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

#: Категория, которая делает тег артистом. Одно место, где это записано.
ARTIST_CATEGORY = 'artist'

#: Категории, которые страница даёт выбирать на стене (owner, 2026-11-14).
WALL_CATEGORIES = frozenset({'artist', 'copyright', 'character'})

#: Значения `artist_feeds.kind` (миграция c3e8a51d7b90). Совпадают с именами
#: категорий намеренно: «чем был тег» и «в какой он категории» — один словарь.
FEED_KINDS = tuple(sorted(WALL_CATEGORIES))
DEFAULT_KIND = 'artist'

#: «5 самых частых» — размер стартового набора страницы. Не пишется в БД:
#: это длина головы вычисляемого блока, которую называет ответ (``default_count``).
DEFAULT_TOP_FEEDS = 5

#: Та же граница длины, что у ``services.search_v2.MAX_TAG_LENGTH``: тег длиннее
#: — не тег, а мусор из запроса.
MAX_TAG_LENGTH = 200

#: Действия мутации. Больше ничего не принимается.
FEED_ACTIONS = frozenset({'add', 'remove', 'up', 'down'})

# Рекурсивный CSV-split `files.tags`, ФОРМА взята из
# `services/media_helpers._TAG_SURVIVES_SQL` (там он используется как предикат
# «есть хоть один не-мета токен»). Здесь он несёт ещё `path` и `post_date`, чтобы
# один и тот же проход отвечал про количество, датированность и максимум даты.
# `COALESCE(...) || ','` даёт каждому тегу завершающую запятую-терминатор, поэтому
# последний токен разбирается так же, как остальные.
_SPLIT_CTE = (
    " WITH RECURSIVE _sp(_tok, _rest, _path, _post_date) AS ("
    "   SELECT '', COALESCE(files.tags, '') || ',', files.path, files.post_date"
    "   FROM files"
    "   WHERE files.tags IS NOT NULL AND files.tags <> ''"
    "   UNION ALL"
    "   SELECT substr(_rest, 1, instr(_rest, ',') - 1),"
    "          substr(_rest, instr(_rest, ',') + 1),"
    "          _path, _post_date"
    "   FROM _sp WHERE _rest <> ''"
    " )"
)

# Один проход по `files` на весь список лент. `post_date > 0` — это и есть
# «дата известна»: колонка nullable, а 0 не дата (см. d4f1a8c93b57: бэкфилла нет,
# поэтому у существующих строк NULL). `COUNT(DISTINCT _path)` — потому что
# `files.path` — PK, а повтор тега внутри одной CSV-строки встречается.
_BOUNDARY_SQL = (
    _SPLIT_CTE
    + " SELECT LOWER(TRIM(_tok)) AS _tag,"  # nosec B608  # static SQL constant; no interpolated value or identifier
    "        COUNT(DISTINCT _path) AS local_count,"
    "        COUNT(DISTINCT CASE WHEN _post_date > 0 THEN _path END) AS dated_count,"
    "        MAX(CASE WHEN _post_date > 0 THEN _post_date END) AS boundary"
    " FROM _sp"
    " WHERE TRIM(_tok) <> ''"
    "   AND LOWER(TRIM(_tok)) IN ("
    "       SELECT LOWER(tag_name) FROM tag_category_members WHERE category = :category"
    "       UNION SELECT LOWER(tag) FROM artist_feeds"
    "   )"
    " GROUP BY _tag"
    " ORDER BY local_count DESC, _tag ASC"
)

# Тот же проход, но по ЗАДАННОМУ списку тегов вместо категории: стене нужна
# граница у каждого выбранного тега, будь он артистом, копирайтом или
# персонажем, и она обязана считаться по тому же правилу, что и у ленты.
# Метки `:tag0..:tagN` подставляет вызывающий; второго токенизатора нет.
_TAG_BOUNDARY_SQL = (
    _SPLIT_CTE
    + " SELECT LOWER(TRIM(_tok)) AS _tag,"  # nosec B608  # static SQL constant; no interpolated value or identifier
    "        COUNT(DISTINCT _path) AS local_count,"
    "        COUNT(DISTINCT CASE WHEN _post_date > 0 THEN _path END) AS dated_count,"
    "        MAX(CASE WHEN _post_date > 0 THEN _post_date END) AS boundary"
    " FROM _sp"
    " WHERE TRIM(_tok) <> ''"
    "   AND LOWER(TRIM(_tok)) IN ({marks})"
    " GROUP BY _tag"
)


# ── Pure helpers (unit-tested without a DB) ────────────────────────────────


def normalize_tag(tag: object) -> str:
    """Каноническая форма тега для таблицы и для сравнения: trim + lower.

    Никакой замены ``_`` на пробел или дефис: она превратила бы имя артиста в
    другой тег, а `files.tags` хранит именно то, что пришло с источника.
    """
    return str(tag or '').strip().lower()


def display_label(tag: str) -> str:
    """Подпись для UI: подчёркивания — разделители слов в booru-тегах.

    ``fern_(sousou_no_frieren)`` → ``fern (sousou no frieren)``. Скобку не
    убираем: уточнение в ней — часть имени, а не служебный хвост.
    """
    return str(tag or '').replace('_', ' ').strip()


def boundary_payload(post_date: object) -> dict:
    """Граница новизны в том виде, в каком её увидит страница.

    ``source='library'`` означает «дата взята из моей библиотеки», ``'none'`` —
    «ни один скачанный файл этого артиста не несёт даты», и тогда сетевой слой
    обязан взять самый свежий найденный пост как точку отсчёта. Ноль и NULL
    датой не считаются: ``source='library'`` с ``post_date=0`` был бы датой,
    которой не существует.
    """
    try:
        date = int(post_date) if post_date else 0
    except (TypeError, ValueError):
        date = 0
    if date <= 0:
        return {'post_date': None, 'source': 'none'}
    return {'post_date': date, 'source': 'library'}


def normalize_kind(kind: object) -> str:
    """Каноническая форма ``kind``: одно из ``FEED_KINDS``, иначе ``artist``.

    Неизвестное значение — не повод для 500: строка, сохранённая до миграции
    ``c3e8a51d7b90`` или руками, по определению была артистом.
    """
    value = str(kind or '').strip().lower()
    return value if value in WALL_CATEGORIES else DEFAULT_KIND


def _feed(tag: str, *, pinned: bool, position: int, stats: dict, kind: str = DEFAULT_KIND) -> dict:
    return {
        'tag': tag,
        'label': display_label(tag),
        'kind': normalize_kind(kind),
        'pinned': pinned,
        'position': int(position),
        'local_count': int(stats.get('local_count') or 0),
        'dated_count': int(stats.get('dated_count') or 0),
        'boundary': boundary_payload(stats.get('post_date')),
    }


def assemble_feeds(pinned: list[dict], counted: list[dict]) -> list[dict]:
    """Собрать список лент: ручные первыми, затем артисты по количеству файлов.

    ``pinned`` — строки таблицы ``artist_feeds`` (``tag``/``position``),
    ``counted`` — результат одного прохода по ``files`` (``tag``/``local_count``/
    ``dated_count``/``post_date``). Оба могут приходить в любом порядке — функция
    сортирует сама, поэтому её можно проверять без БД.

    Дедуп односторонний и по тегу: pinned-строка выигрывает у вычисляемой. Второй
    блок сохраняет `position` = индекс внутри себя, чтобы у каждого элемента было
    число, но это ДРУГОЕ пространство позиций, чем у ручных строк: `up`/`down`
    двигают только ручные.
    """
    stats_by_tag: dict[str, dict] = {}
    for row in counted:
        tag = normalize_tag(row.get('tag'))
        if tag and tag not in stats_by_tag:
            stats_by_tag[tag] = row

    feeds: list[dict] = []
    seen: set[str] = set()

    for row in sorted(pinned, key=lambda item: (int(item.get('position') or 0), normalize_tag(item.get('tag')))):
        tag = normalize_tag(row.get('tag'))
        if not tag or tag in seen:
            continue
        seen.add(tag)
        feeds.append(_feed(tag, pinned=True, position=int(row.get('position') or 0),
                           stats=stats_by_tag.get(tag, {}), kind=row.get('kind')))

    computed = sorted(
        ((normalize_tag(row.get('tag')), row) for row in counted if normalize_tag(row.get('tag'))),
        key=lambda item: (-int(item[1].get('local_count') or 0), item[0]),
    )
    index = 0
    for tag, row in computed:
        if tag in seen:
            continue
        seen.add(tag)
        feeds.append(_feed(tag, pinned=False, position=index, stats=row))
        index += 1
    return feeds


# ── DB ────────────────────────────────────────────────────────────────────


async def _pinned_rows() -> list[dict]:
    """Ручные строки в их порядке.

    ``enabled`` намеренно НЕ фильтруется: выключенная строка обязана продолжать
    подавлять вычисляемый дубль того же тега (см. миграцию f1a7c3d90e42).
    """
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT tag, position, kind FROM artist_feeds ORDER BY position ASC, tag ASC')
        )).fetchall()
    return [{'tag': tag, 'position': position, 'kind': kind} for tag, position, kind in rows]


async def _artist_stats() -> list[dict]:
    """Один проход по ``files``: счётчики и граница по каждому нужному тегу."""
    async with get_async_session() as session:
        rows = (await session.execute(
            text(_BOUNDARY_SQL), {'category': ARTIST_CATEGORY}
        )).fetchall()
    return [
        {
            'tag': tag,
            'local_count': local_count or 0,
            'dated_count': dated_count or 0,
            'post_date': boundary,
        }
        for tag, local_count, dated_count, boundary in rows
    ]


def _tag_marks(tags: list[str]) -> tuple[str, dict[str, str]]:
    """``:tag0, :tag1, …`` плюс параметры для ``_TAG_BOUNDARY_SQL``."""
    params = {f'tag{index}': tag for index, tag in enumerate(tags)}
    marks = ', '.join(f':tag{index}' for index in range(len(tags)))
    return marks, params


async def tag_stats(tags: list[str]) -> dict[str, dict]:
    """Граница и счётчики по КАЖДОМУ из переданных тегов за один проход.

    Это тот же рекурсивный CSV-split, что и у списка лент, но ограниченный
    списком тегов, а не категорией ``artist``: стене «Что нового» нужны
    артист, копирайт и персонаж в одном запросе, и у каждого своя граница
    (решение владельца: «each selected tag keeps its OWN newness boundary»).

    Возвращает запись для КАЖДОГО запрошенного тега, в том числе для тега, у
    которого нет ни одного файла: нули и ``post_date=None`` — это утверждение
    о библиотеке, а не сбой, и вызывающий по нему отличит «нет даты» от
    «не спросили».
    """
    wanted = [normalize_tag(tag) for tag in tags if normalize_tag(tag)]
    if not wanted:
        return {}
    marks, params = _tag_marks(wanted)
    async with get_async_session() as session:
        rows = (await session.execute(
            text(_TAG_BOUNDARY_SQL.format(marks=marks)), params
        )).fetchall()
    found = {
        tag: {
            'tag': tag,
            'local_count': local_count or 0,
            'dated_count': dated_count or 0,
            'post_date': boundary,
        }
        for tag, local_count, dated_count, boundary in rows
    }
    for tag in wanted:
        found.setdefault(tag, {
            'tag': tag, 'local_count': 0, 'dated_count': 0, 'post_date': None,
        })
    return found


async def tag_kinds(tags: list[str]) -> dict[str, str]:
    """``kind`` каждого тега: категория ``tag_category_members``, иначе строка
    ``artist_feeds``, иначе ``artist``.

    Категория выигрывает, потому что она отвечает на вопрос «что это за тег
    сейчас»; сохранённая закладка нужна только для тега, о котором категории
    ничего не известно. Значение вне трёх выбираемых категорий не выдумывается:
    ``normalize_kind`` сводит его к ``artist``.
    """
    wanted = [normalize_tag(tag) for tag in tags if normalize_tag(tag)]
    if not wanted:
        return {}
    marks, params = _tag_marks(wanted)
    async with get_async_session() as session:
        category_rows = (await session.execute(
            text(
                'SELECT LOWER(tag_name), LOWER(category) FROM tag_category_members '  # nosec B608  # the only interpolation is {marks}, i.e. :tag0..:tagN placeholders; tags are bound
                f'WHERE LOWER(tag_name) IN ({marks})'
            ),
            params,
        )).fetchall()
        saved_rows = (await session.execute(
            text(
                'SELECT tag, kind FROM artist_feeds '  # nosec B608  # the only interpolation is {marks}, i.e. :tag0..:tagN placeholders; tags are bound
                f'WHERE tag IN ({marks})'
            ),
            params,
        )).fetchall()

    kinds: dict[str, str] = {}
    for tag, kind in saved_rows:
        kinds[normalize_tag(tag)] = normalize_kind(kind)
    for tag, category in category_rows:
        value = str(category or '').strip().lower()
        if value in WALL_CATEGORIES:
            kinds[normalize_tag(tag)] = value
    return {tag: kinds.get(tag, DEFAULT_KIND) for tag in wanted}



async def list_feeds() -> dict:
    """Весь список лент: ручные, затем артисты по количеству локальных файлов.

    Ничего не создаёт и не пишет — «первый вызов» ничего не сеет (§seed rule):
    пять самых частых приходят из вычисления, ручные строки — из таблицы.
    """
    pinned = await _pinned_rows()
    counted = await _artist_stats()
    feeds = assemble_feeds(pinned, counted)
    log.debug(
        '[ArtistFeeds] list',
        pinned=len(pinned),
        computed=len(counted),
        total=len(feeds),
    )
    return {
        'feeds': feeds,
        'count': len(feeds),
        'default_count': DEFAULT_TOP_FEEDS,
    }


async def add_feed(tag: str, kind: str = DEFAULT_KIND) -> None:
    """Добавить ручную строку в конец ручного блока. Идемпотентно.

    ``INSERT OR IGNORE`` — потому что единственный конфликт здесь и есть
    повторное добавление (UNIQUE ``tag``), а оно должно быть no-op, а не 500.
    Поэтому повторное добавление НЕ перезаписывает ``kind`` существующей
    закладки: тип выбирают один раз, вместе с тегом.
    """
    async with get_async_session() as session:
        position = (await session.execute(
            text('SELECT COALESCE(MAX(position), -1) + 1 FROM artist_feeds')
        )).scalar_one()
        await session.execute(
            text(
                'INSERT OR IGNORE INTO artist_feeds (tag, position, enabled, created_at, kind) '
                'VALUES (:tag, :position, 1, :created_at, :kind)'
            ),
            {
                'tag': tag,
                'position': position,
                'created_at': int(time.time()),
                'kind': normalize_kind(kind),
            },
        )
        await session.commit()


async def remove_feed(tag: str) -> bool:
    """Убрать ручную строку. ``False`` — такой строки не было."""
    async with get_async_session() as session:
        result = await session.execute(
            text('DELETE FROM artist_feeds WHERE tag = :tag'), {'tag': tag}
        )
        await session.commit()
    return bool(result.rowcount)


async def move_feed(tag: str, delta: int) -> bool:
    """Сдвинуть ручную строку на ``delta`` внутри ручного блока.

    Порядок восстанавливается перенумерацией 0..n-1 после обмена, а не обменом
    двух ``position``: так две строки никогда не остаются с одинаковым числом
    (иначе `up` на паре с равными позициями был бы вечным no-op). Строка на краю
    блока не двигается, но остаётся валидной операцией.
    """
    async with get_async_session() as session:
        rows = (await session.execute(
            text('SELECT tag FROM artist_feeds ORDER BY position ASC, tag ASC')
        )).scalars().all()
        tags = [str(row) for row in rows]
        if tag not in tags:
            return False
        index = tags.index(tag)
        target = index + delta
        if 0 <= target < len(tags):
            tags[index], tags[target] = tags[target], tags[index]
            for position, name in enumerate(tags):
                await session.execute(
                    text('UPDATE artist_feeds SET position = :position WHERE tag = :tag'),
                    {'position': position, 'tag': name},
                )
            await session.commit()
    return True


async def mutate_feed(tag: str, action: str, kind: str = DEFAULT_KIND) -> bool:
    """Единая точка мутации: ``add`` / ``remove`` / ``up`` / ``down``.

    ``False`` означает «ручной строки с таким тегом нет» — так ``remove`` и
    перестановки отвечают на артиста, который показан только вычислением.
    ``add`` всегда ``True`` (в том числе когда строка уже была). ``kind``
    читается только у ``add``; остальные действия его не трогают.
    """
    if action == 'add':
        await add_feed(tag, kind)
        return True
    if action == 'remove':
        return await remove_feed(tag)
    if action == 'up':
        return await move_feed(tag, -1)
    if action == 'down':
        return await move_feed(tag, 1)
    raise ValueError(f'unknown feed action: {action}')
