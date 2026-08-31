"""Media gallery queries: paginated gallery + similar-by-tags.

Экспорт: query_gallery, find_similar
"""

import os

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import _DB_PATH
from ..database import _has_non_meta_tags, get_async_session
from ..helpers import log_debug, log_error
from .media_helpers import (
    _GALLERY_PER_PAGE_CAP,
    _GALLERY_SORT_ORDERS,
    _UNTAGGED_SQL,
    _folder_sql_clause,
    _get_tag_categories,
)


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
        sort: 'name' (COLLATE NOCASE ASC), 'newest' (mtime DESC),
            'oldest' (mtime ASC); неизвестное/пустое → fallback 'name'.

    Ответ сохраняет все прежние ключи и добавляет ``pages`` =
    ceil(total/per_page) (1 в legacy fetch-all режиме).
    """
    if not os.path.exists(_DB_PATH):
        return {'files': [], 'categories': {}, 'total': 0, 'media_dir_set': False, 'folder_counts': {}}
    try:
        try:
            page = int(request.query_params.get('page') or '1')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'page must be an integer'})
        if page < 1:
            return JSONResponse(status_code=400, content={'error': 'page must be >= 1'})
        try:
            per_page = int(request.query_params.get('per_page') or '0')
        except ValueError:
            return JSONResponse(status_code=400, content={'error': 'per_page must be an integer'})
        # >200 — clamp (задокументировано в докстринге); <0 ведёт себя как 0 (legacy fetch-all)
        per_page = min(per_page, _GALLERY_PER_PAGE_CAP)
        from_date_str = request.query_params.get('from_date')
        to_date_str = request.query_params.get('to_date')
        from_date = int(from_date_str) if from_date_str else None
        to_date = int(to_date_str) if to_date_str else None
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
            _VALID_FOLDERS = ('gallery', 'comics', 'downloads')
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
            q_raw = (request.query_params.get('q') or '').strip().lower()
            if q_raw:
                escaped = q_raw.replace('\\', '\\\\').replace('%', r'\%').replace('_', r'\_')
                where_clauses.append(
                    "(LOWER(name) LIKE :q_like ESCAPE '\\' OR LOWER(COALESCE(tags, '')) LIKE :q_like ESCAPE '\\')"
                )
                params['q_like'] = f'%{escaped}%'
            if (request.query_params.get('untagged') or '').strip().lower() in ('1', 'true', 'yes'):
                where_clauses.append(_UNTAGGED_SQL)
            sort_raw = (request.query_params.get('sort') or 'name').strip().lower()
            order_by = _GALLERY_SORT_ORDERS.get(sort_raw, _GALLERY_SORT_ORDERS['name'])
            where_sql = ' WHERE ' + ' AND '.join(where_clauses) if where_clauses else ''
            if per_page > 0:
                offset = (page - 1) * per_page
                result = await session.execute(
                    text(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY {order_by} LIMIT :limit OFFSET :offset'),
                    {**params, 'limit': per_page, 'offset': offset},
                )
                rows = result.fetchall()
            else:
                result = await session.execute(
                    text(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY {order_by}'),
                    params,
                )
                rows = result.fetchall()
            tag_colors, _ = await _get_tag_categories()
            categories = tag_colors
            seen = set()
            files = []
            for r in rows:
                if r[0] in seen:
                    continue
                seen.add(r[0])
                files.append({'path': r[0], 'name': r[1], 'tags': r[2] or '', 'type': r[3], 'width': r[4], 'height': r[5], 'mtime': r[6], 'fetched': _has_non_meta_tags(r[2] or '')})
            total = len(files) if per_page <= 0 else (await session.execute(text('SELECT COUNT(DISTINCT path) FROM files' + where_sql), params)).scalar_one()
            pages = max(1, -(-total // per_page)) if per_page > 0 else 1
            comics_dir = settings.get('comics_dir', 'Comics')
            downloads_dir = settings.get('downloads_dir', 'Downloads')
            combined_query = text(
                "SELECT"
                "  SUM(CASE WHEN folder_type = 'gallery' THEN 1 ELSE 0 END) AS gallery,"
                "  SUM(CASE WHEN path LIKE :comics_like1 OR path LIKE :comics_like2 THEN 1 ELSE 0 END) AS comics,"
                "  SUM(CASE WHEN folder_type = 'downloads' AND (path LIKE :dl_like1 OR path LIKE :dl_like2) THEN 1 ELSE 0 END) AS downloads"
                " FROM files"
            )
            combined_row = (await session.execute(
                combined_query,
                {
                    'comics_like1': comics_dir + '/%',
                    'comics_like2': downloads_dir + '/nhentai/%',
                    'dl_like1': f'{downloads_dir}/Rule34/%',
                    'dl_like2': f'{downloads_dir}/Danbooru/%',
                },
            )).one()
            folder_counts = {}
            if combined_row[0]:
                folder_counts['gallery'] = combined_row[0]
            if combined_row[1]:
                folder_counts['comics'] = combined_row[1]
            if combined_row[2]:
                folder_counts['downloads'] = combined_row[2]
            log_debug('api_gallery: folder=%s page=%d per_page=%d → %d files, %d total',
                      folder or 'all', page, per_page, len(files), total)
            return {
                'files': files,
                'categories': categories,
                'total': total,
                'pages': pages,
                'page': page,
                'per_page': per_page,
                'media_dir_set': bool(settings.get('media_dir', '')),
                'folder_counts': folder_counts,
                'current_folder': folder or 'all'
            }
    except Exception as e:
        log_error('api_gallery: %s', e)
        return JSONResponse(status_code=500, content={'error': str(e)})


async def find_similar(path: str) -> dict | JSONResponse:
    """Find similar images by tag intersection (api_similar helper)."""
    if not os.path.exists(_DB_PATH):
        return {'results': []}
    # text() с явными колонками, НЕ select(File): живая БД files имеет 11 колонок
    # без content_rating/content_class/source_site → ORM-запрос упал бы
    # "no such column". Решение зафиксировано (см. api_gallery).
    async with get_async_session() as session:
        row = (await session.execute(text("SELECT tags FROM files WHERE path = :path"), {'path': path})).fetchone()
        if not row or not row[0]:
            return {'results': []}
        tags = [t.strip() for t in row[0].split(',') if t.strip()]
        if not tags:
            return {'results': []}
        similar = {}
        for tag in tags:
            result = await session.execute(text("""
                SELECT path, tags FROM files
                WHERE (',' || tags || ',') LIKE ('%,' || :tag || ',%')
                AND path != :path
            """), {'tag': tag, 'path': path})
            rows = result.fetchall()
            for fpath, ftags in rows:
                if fpath not in similar:
                    similar[fpath] = {'path': fpath, 'overlap': 0, 'total_tags': len(ftags.split(',')) if ftags else 0}
                similar[fpath]['overlap'] += 1
    results = sorted(similar.values(), key=lambda x: x['overlap'], reverse=True)[:50]
    return {'results': results}