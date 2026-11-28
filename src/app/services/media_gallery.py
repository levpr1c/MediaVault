"""Media gallery queries: paginated gallery.

Экспорт: query_gallery
"""

import os
import traceback
import uuid

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import _DB_PATH
from ..database import _has_non_meta_tags, get_async_session
from ..logging_setup import get_logger
from .content_kind import effective_kind
from .media_helpers import (
    _GALLERY_PAGE_CAP,
    _GALLERY_PER_PAGE_CAP,
    _GALLERY_SORT_ORDERS,
    _TAGGED_SQL,
    _UNTAGGED_SQL,
    _comics_source_sql_clause,
    _comics_sql_clause,
    _folder_sql_clause,
    _get_tag_categories,
    _not_comics_sql_clause,
)

log = get_logger(__name__)

# Десять колонок: восемь прежних (path,name,tags,type,width,height,mtime,source_site)
# плюс `content_rating` — его пишет только SFW/NSFW-прогон
# (`tasks/sfw_classify.py`), отдаётся построчно как `rating` (None = не считали),
# и `content_kind` — его пишет art/real-прогон (`tasks/content_kind_job.py`),
# отдаётся как `content_kind` (None = не считали; `unknown` = смотрели и не смогли).
# Порядок колонок заморожен: индексы в маппинге строк ниже — часть контракта.
_GALLERY_SELECT = (
    'SELECT path, name, tags, type, width, height, mtime, source_site, content_rating,'
    ' content_kind FROM files'
)


def _parse_epoch(raw: str | None, name: str) -> tuple[int | None, str | None]:
    """`from_date`/`to_date` → unix-секунды. ``(value, error)``.

    Не-целое и отрицательное — ошибка ЗАПРОСА (400), а не исключение внутри
    запроса: раньше `int('abc')` ронял всю выборку в 500 с текстом исключения,
    а отрицательная дата молча давала пустую страницу.
    """
    if raw is None or raw == '':
        return None, None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None, f'{name} must be an integer'
    if value < 0:
        return None, f'{name} must be >= 0'
    return value, None


async def query_gallery(request: Request, settings: dict) -> dict | JSONResponse:
    """Return files from DB with pagination for MediaVault gallery (api_gallery helper).

    Query params:
        page: 1-based page number (default 1); <1 или не-integer → 400.
        per_page: элементов на страницу; >200 клампится до 200 (документированный
            выбор вместо 400). ``per_page=0`` (и отрицательные) сохраняют LEGACY
            fetch-all поведение — DEPRECATED, поддерживается до переезда фронта
            на серверную пагинацию (plan task 7).
        q: case-insensitive подстрока по name ИЛИ tags (паритет со старым
            клиентским предикатом TagManagerView.applyFilters()).
        untagged: 'true'/'1'/'yes' → только строки без реальных тегов, т.е.
            NOT _has_non_meta_tags(tags) (мета-теги и N:N аспекты не считаются).
        tagged: 'true'/'1'/'yes' → только строки с реальными тегами, т.е.
            _has_non_meta_tags(tags) — «показывать только с тегами». Тот же
            предикат и та же нормализация (strip + lower), что у untagged, так
            что наборы строго дополняют друг друга, а пересечение пусто.
            Фильтр СЕРВЕРНЫЙ: total/pages (:154-155) считают ту же where_sql,
            поэтому пагинация соответствует выборке (клиентский fetched этого
            не даёт — он пишет fetched=1 в URL, а сервер его не читает).
        sort: 'name' (COLLATE NOCASE ASC), 'newest' (mtime DESC),
            'oldest' (mtime ASC); неизвестное/пустое → fallback 'name'.

    Ответ сохраняет все прежние ключи и добавляет ``pages`` =
    ceil(total/per_page) (1 в legacy fetch-all режиме).

    Фильтр site (W4-T17): ``site`` (single) / ``sites`` (comma multi) —
    зеркалит идиому ``folder``/``folders``. Значения нормализуются
    (strip + lower) и сравниваются с ``files.source_site`` регистронезависимо;
    неизвестный site → 200 + пустой список (никогда 4xx/5xx). Каждый файл
    несёт ``source_site: str | None``; ответ всегда содержит
    ``site_counts: Record<string, number>`` (NULL-группы пропускаются) и
    ``current_site`` (нормализованный фильтр или 'all').

    Комикс-ось (owner, 2026-11-04): у ``folder`` появилось значение ``all``
    (и оно же — первый аргумент исключения): комикс-строки не показываются, пока
    не выбран ``folder=comics``. Комикс-строка ЗДЕСЬ — та, у которой
    ``source_site`` входит в ``sources.registry.comics_source_ids()``; NULL
    ``source_site`` комиксом НЕ считается (1810 из 2832 живых строк) и ведёт себя
    как раньше. Ось реализована ВНУТРИ существующего предиката ``folder``
    (``media_helpers._folder_sql_clause``), а не вторым параметром: id-шники
    источников уходят связанными параметрами, ``COUNT(DISTINCT path)`` и
    контракт пейджинга не тронуты.

    ВТОРАЯ ось — ``comics_scope`` (owner, 2026-11-08): ``all`` (дефолт, ровно
    прежнее поведение) | ``exclude`` | ``only``. Она отвечает не «с какого сайта
    строка», а «страница ли это комикса вообще», поэтому включает членство в
    ``comic_pages`` (``media_helpers._comics_sql_clause``): 1251 живая страница
    комиксов лежит под ``Downloads/HentaiChan/…`` (1200 строк с NULL
    ``source_site``) и ``Downloads/JoyReactor/…`` (51 строка с ``joyreactor``) и
    по оси источника комиксом не считается — она течёт в «файловые» выдачи.
    Две оси сосуществуют осознанно: чипы — идентичность сайта (прибиты тестами
    на 488 строк), ``comics_scope`` — содержание файла. Неизвестное значение →
    ``all`` (никогда 4xx): параметр фильтрует, а не валидирует.
    """
    if not os.path.exists(_DB_PATH):
        return {'files': [], 'categories': {}, 'total': 0, 'media_dir_set': False, 'folder_counts': {}, 'site_counts': {}}
    try:
        try:
            page = int(request.query_params.get('page') or '1')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'page must be an integer'})
        if page < 1:
            return JSONResponse(status_code=400, content={'error': 'page must be >= 1'})
        if page > _GALLERY_PAGE_CAP:
            # Страница дальше капа не существует: смещение ушло бы за пределы
            # разумного (и раньше — вOverflowError от sqlite3, то есть в 500).
            return JSONResponse(status_code=400, content={'error': 'page out of range'})
        try:
            per_page = int(request.query_params.get('per_page') or '0')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'per_page must be an integer'})
        # >200 — clamp (задокументировано в докстринге); <0 ведёт себя как 0 (legacy fetch-all)
        per_page = min(per_page, _GALLERY_PER_PAGE_CAP)
        from_date, err = _parse_epoch(request.query_params.get('from_date'), 'from_date')
        if err:
            return JSONResponse(status_code=400, content={'error': err})
        to_date, err = _parse_epoch(request.query_params.get('to_date'), 'to_date')
        if err:
            return JSONResponse(status_code=400, content={'error': err})
        if from_date is not None and to_date is not None and from_date > to_date:
            # Раньше такой запрос молча отдавал пустую страницу — выглядело как
            # «в базе нет файлов за период», а на самом деле период пустой.
            return JSONResponse(status_code=400, content={'error': 'from_date must be <= to_date'})
        folder = request.query_params.get('folder')
        folders_str = request.query_params.get('folders')
        # Асинхронный доступ через Core text() с ЯВНЫМ списком колонок — НЕ
        # через select(File): живая БД имеет files с 11 колонками (без
        # content_rating/content_class/source_site), baseline-миграция идемпотентна
        # и НЕ делает ALTER существующих таблиц → ORM-запрос упал бы
        # "no such column: content_rating". Решение зафиксировано: text() + named params.
        async with get_async_session() as session:
            where_clauses = []
            params = {}
            if from_date is not None:
                where_clauses.append('mtime >= :from_date')
                params['from_date'] = from_date
            if to_date is not None:
                where_clauses.append('mtime <= :to_date')
                params['to_date'] = to_date
            _VALID_FOLDERS = ('all', 'gallery', 'comics', 'downloads')
            if folders_str:
                ftypes = [f.strip() for f in folders_str.split(',') if f.strip() in _VALID_FOLDERS]
                if ftypes:
                    or_parts = []
                    for ft_idx, ft in enumerate(ftypes):
                        cl, p = _folder_sql_clause(ft, settings, prefix=f'folder{ft_idx}')
                        or_parts.append(cl)
                        params.update(p)
                    where_clauses.append('(' + ' OR '.join(or_parts) + ')')
                folder = ','.join(ftypes)
            elif folder and folder in _VALID_FOLDERS:
                cl, p = _folder_sql_clause(folder, settings, prefix='folder')
                where_clauses.append(cl)
                params.update(p)
            # comics_scope — ВТОРАЯ ось, отдельная от folder/folders.
            #
            # Ось чипов выше — идентичность сайта (`source_site`), 488 живых
            # строк. Она отвечает «с какого сайта строка» и менять её нельзя.
            # `comics_scope` отвечает на другой вопрос — «страница ли это
            # комикса вообще» — и потому ВКЛЮЧАЕТ членство в `comic_pages`:
            # 1251 живая страница лежит под `Downloads/HentaiChan/…` (NULL
            # `source_site`) и `Downloads/JoyReactor/…` (joyreactor), то есть по
            # оси источника комиксом не считается, хотя это страницы комиксов.
            # Дефолт `all` — прежнее поведение, поэтому ни один существующий
            # клиент не меняется; `exclude`/`only` — явный выбор content-mgmt.
            comics_scope = (request.query_params.get('comics_scope') or 'all').strip().lower()
            if comics_scope not in ('all', 'exclude', 'only'):
                comics_scope = 'all'
            if comics_scope == 'only':
                cl, p = _comics_sql_clause('cscope')
                where_clauses.append(cl)
                params.update(p)
            elif comics_scope == 'exclude':
                cl, p = _not_comics_sql_clause('cscope')
                where_clauses.append(cl)
                params.update(p)
            # site/sites — зеркало folder/folders: plural приоритетен, singular
            # fallback; оба принимают comma multi. В отличие от folders здесь НЕТ
            # allowlist: неизвестный site — валидный фильтр, дающий пустой список.
            sites_str = request.query_params.get('sites')
            site = request.query_params.get('site')
            if sites_str:
                stypes = [s.strip().lower() for s in sites_str.split(',') if s.strip()]
                if stypes:
                    placeholders = ', '.join(f':site{i}' for i in range(len(stypes)))
                    where_clauses.append(f'LOWER(source_site) IN ({placeholders})')
                    params.update({f'site{i}': s for i, s in enumerate(stypes)})
                site = ','.join(stypes)
            elif site and site.strip():
                stypes = [s.strip().lower() for s in site.split(',') if s.strip()]
                if stypes:
                    placeholders = ', '.join(f':site{i}' for i in range(len(stypes)))
                    where_clauses.append(f'LOWER(source_site) IN ({placeholders})')
                    params.update({f'site{i}': s for i, s in enumerate(stypes)})
                site = ','.join(stypes)
            q_raw = (request.query_params.get('q') or '').strip().lower()
            if q_raw:
                escaped = q_raw.replace('\\', '\\\\').replace('%', r'\%').replace('_', r'\_')
                where_clauses.append(
                    "(LOWER(name) LIKE :q_like ESCAPE '\\' OR LOWER(COALESCE(tags, '')) LIKE :q_like ESCAPE '\\')"
                )
                params['q_like'] = f'%{escaped}%'
            if (request.query_params.get('untagged') or '').strip().lower() in ('1', 'true', 'yes'):
                where_clauses.append(_UNTAGGED_SQL)
            # tagged — инверсия untagged на том же предикате _has_non_meta_tags,
            # что и payload-флаг fetched (:153). Кладём в where_clauses, а не
            # фильтруем строки после выборки: total (:154) и pages (:155) читают
            # ту же where_sql, поэтому пагинация считает ОТФИЛЬТРОВАННЫЙ набор.
            if (request.query_params.get('tagged') or '').strip().lower() in ('1', 'true', 'yes'):
                where_clauses.append(_TAGGED_SQL)
            sort_raw = (request.query_params.get('sort') or 'name').strip().lower()
            order_by = _GALLERY_SORT_ORDERS.get(sort_raw, _GALLERY_SORT_ORDERS['name'])
            where_sql = ' WHERE ' + ' AND '.join(where_clauses) if where_clauses else ''
            if per_page > 0:
                offset = (page - 1) * per_page
                result = await session.execute(
                    text(f'{_GALLERY_SELECT}{where_sql} ORDER BY {order_by} LIMIT :limit OFFSET :offset'),
                    {**params, 'limit': per_page, 'offset': offset},
                )
                rows = result.fetchall()
            else:
                result = await session.execute(
                    text(f'{_GALLERY_SELECT}{where_sql} ORDER BY {order_by}'),
                    params,
                )
                rows = result.fetchall()
            tag_colors, _ = await _get_tag_categories()
            categories = tag_colors
            # Теги категорий `artist` / `character` / `copyright` — сигнал «это
            # рисунок», который перебивает вердикт модели (владелец, 2026-11-11:
            # «сначала meta-tags, потом real/art»). Один запрос на страницу,
            # индекс по `category` есть с `c7e3a9f1b2d4`.
            drawing_tags = {
                (row[0] or '').strip().lower()
                for row in (await session.execute(
                    text("SELECT tag_name FROM tag_category_members "
                         "WHERE category IN ('artist', 'character', 'copyright')")
                )).fetchall()
                if row[0]
            }
            seen = set()
            files = []
            for r in rows:
                if r[0] in seen:
                    continue
                seen.add(r[0])
                files.append({'path': r[0], 'name': r[1], 'tags': r[2] or '', 'type': r[3], 'width': r[4], 'height': r[5], 'mtime': r[6], 'source_site': r[7], 'rating': r[8] or None, 'content_kind': effective_kind(r[2], r[9] or None, drawing_tags, r[7]), 'fetched': _has_non_meta_tags(r[2] or '')})
            total = len(files) if per_page <= 0 else (await session.execute(text('SELECT COUNT(DISTINCT path) FROM files' + where_sql), params)).scalar_one()  # nosec B608  # where_sql is assembled from literal predicates only (media_gallery.py:124-202); every value is bound
            pages = max(1, -(-total // per_page)) if per_page > 0 else 1
            downloads_dir = settings.get('downloads_dir', 'Downloads')
            # `folder_counts['comics']` считается ПО ОСИ ИСТОЧНИКА, той же, что и
            # фильтр чипов (`_comics_source_sql_clause`: источник ∈ реестр), а не
            # по путям. Чип описывает идентичность сайта и прибит тестами на 488
            # живых строк; DB-ось «страница ли это комикса» живёт отдельно, в
            # `comics_scope`, и бейдж о ней не говорит.
            comics_count_sql, comics_count_params = _comics_source_sql_clause('comics_count')
            combined_query = text(
                "SELECT"  # nosec B608  # {comics_count_sql} comes from _comics_source_sql_clause(): :comics_count0.. placeholders, values bound
                "  SUM(CASE WHEN folder_type = 'gallery' THEN 1 ELSE 0 END) AS gallery,"
                f'  SUM(CASE WHEN {comics_count_sql} THEN 1 ELSE 0 END) AS comics,'
                "  SUM(CASE WHEN folder_type = 'downloads' AND (path LIKE :dl_like1 OR path LIKE :dl_like2) THEN 1 ELSE 0 END) AS downloads"
                " FROM files"
            )
            combined_row = (await session.execute(
                combined_query,
                {
                    'dl_like1': f'{downloads_dir}/Rule34/%',
                    'dl_like2': f'{downloads_dir}/Danbooru/%',
                    **comics_count_params,
                },
            )).one()
            folder_counts = {}
            if combined_row[0]:
                folder_counts['gallery'] = combined_row[0]
            if combined_row[1]:
                folder_counts['comics'] = combined_row[1]
            if combined_row[2]:
                folder_counts['downloads'] = combined_row[2]
            # site_counts считается по ТОЙ ЖЕ отфильтрованной базе, что и листинг
            # (where_sql включает и сам site-фильтр): при site=X ответ несёт
            # {'X': N}. NULL-строки в подсчёт не входят — ключ обязан быть str.
            site_rows = (await session.execute(
                text('SELECT source_site, COUNT(*) FROM files' + where_sql + ' GROUP BY source_site'),  # nosec B608  # where_sql is assembled from literal predicates only (media_gallery.py:124-202); every value is bound
                params,
            )).fetchall()
            site_counts = {}
            for srow in site_rows:
                if srow[0]:
                    site_counts[srow[0]] = srow[1]
            log.debug(
                'api_gallery: → files, total',
                folder=folder or 'all',
                site=site or 'all',
                page=page,
                per_page=per_page,
                count=len(files),
                total=total,
            )
            return {
                'files': files,
                'categories': categories,
                'total': total,
                'pages': pages,
                'page': page,
                'per_page': per_page,
                'media_dir_set': bool(settings.get('media_dir', '')),
                'folder_counts': folder_counts,
                'current_folder': folder or 'all',
                'site_counts': site_counts,
                'current_site': site or 'all'
            }
    except Exception as exc:
        # Внутренняя ошибка НЕ уезжает к клиенту текстом: текст исключения
        # SQLAlchemy — это SQL-запрос с параметрами (пути файлов, теги, имена
        # колонок), то есть внутренняя карта установки. Клиент получает
        # фиксированное тело, а полная ошибка — в лог с correlation id, по
        # которому её можно найти в логах.
        error_id = uuid.uuid4().hex[:12]
        log.error(
            'api_gallery: internal error',
            error_id=error_id,
            exc=exc,
            format_exc=traceback.format_exc(),
        )
        return JSONResponse(
            status_code=500,
            content={'error': 'internal_error'},
            headers={'X-Error-Id': error_id},
        )
