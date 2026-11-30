"""Tagfetch operations — business-logic bodies extracted from routes/tagfetch.py.

Holds the heavy DB/SSE logic behind the tagfetch router handlers so the router
stays thin. No route handlers here — only callable operations.
"""

import asyncio
import os
import time

from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from typing import cast

from ..config import (
    _DB_PATH,
    _safe_media_path,
)
from ..database import (
    _ensure_categories,
    _ensure_r34_categories,
    _has_non_meta_tags,
    find_file_in_db,
    get_async_session,
)
from ..logging_setup import get_logger
from ..services.cache import invalidate_tag_read_caches, tag_read_cache, tagfetch_status_cache
from ..services.media_helpers import fetch_comic_page_paths, is_comic_row
from ..services.tagfetch_helpers import (
    UNTAGGED_NEVER_FETCHED,
    UNTAGGED_NO_MATCH,
    merge_tags,
    untagged_folder,
    untagged_state,
)
from ..state import (
    api_cache,
    md5_cache,
    settings,
)
from ..tasks.scan import (
    ensure_scan_results_table,
    get_aspect_ratio_tag,
    get_auto_tags,
    mark_tags_found,
    mark_tags_not_found,
)
from ..tasks.scan_markers import NEGATIVE_VERDICT_TTL_SECONDS

log = get_logger(__name__)

#: Сколько путей принимает ОДИН запрос `POST /api/check_status`.
#
# Кэш статусов ограничен (`TAGFETCH_STATUS_CACHE_MAX`), но без потолка на
# запрос вызывающий всё равно мог бы заставить нас сделать один `SELECT … IN
# (:p0…:pN)` на десятки тысяч параметров — отказ в обслуживании без единой
# записи в кэш. 500 — это больше, чем отдаёт любая страница теггера
# (`UNTAGGED_PER_PAGE_CAP` = 200), и меньше SQLite-лимита переменных.
MAX_STATUS_PATHS = 500


async def negative_verdict_active(rel_path: str) -> bool:
    """True, когда в `scan_results` лежит СВЕЖИЙ отрицательный вердикт.

    Отвечает на ТОТ ЖЕ вопрос, что `should_skip_scan` → `no_tags_found`, но
    НИЧЕГО НЕ ПИШЕТ: протухшая строка остаётся на месте, а не удаляется.
    Разница принципиальная. `should_skip_scan` — это ДОПУСК к пересканированию,
    и его побочный эффект (DELETE из `scan_results` и `auto_scan`) — мутация.
    Статусное чтение (`POST /api/auto_status`) открыто любому аутентифицированному
    аккаунту, поэтому оно не имеет права удалять вердикты: иначе «посмотреть
    статусы» превращается в «сбросить все истёкшие вердикты», и следующий скан
    заново ходит в сеть по файлам, о которых уже всё известно. Чистка живёт в
    админских действиях (`auto_scan`, `retry`), которые и так гейтятся `admin`.
    """
    if not os.path.exists(_DB_PATH):
        return False
    try:
        async with get_async_session() as session:
            row = (await session.execute(
                text('SELECT tags_found, found_at FROM scan_results WHERE path = :path'),
                {'path': rel_path},
            )).fetchone()
    except Exception as _exc:
        log.error('negative_verdict_active suppressed Exception', error=_exc)
        return False
    if row is None or int(row[0] or 0) == 1:
        return False
    return (time.time() - int(row[1] or 0)) < NEGATIVE_VERDICT_TTL_SECONDS


async def check_status(paths: list[str]) -> dict:
    """Return per-file status (db/found/not_found/no_tags) for a list of file paths."""
    await ensure_scan_results_table()

    # Дедуп: повтор пути в теле не должен ни повторять запрос, ни занимать
    # вторую запись в кэше. Срез — вторая линия защиты после гейта роутера:
    # прямой вызывающий сервиса тоже обязан остаться в потолке.
    paths = list(dict.fromkeys(paths))[:MAX_STATUS_PATHS]
    # Подметаем протухшее ДО чтения: ключи выбирает клиент, поэтому записи,
    # к которым больше никто не вернётся, не должны ждать следующей записи.
    tagfetch_status_cache.sweep()

    result: dict[str, str] = {}
    uncached: list[str] = []
    for p in paths:
        cached = tagfetch_status_cache.get(p)
        if cached is None:
            uncached.append(p)
        else:
            result[p] = cached

    if not uncached:
        return result

    all_variants: list[str] = []
    variant_map: dict[str, list[str]] = {}
    for p in uncached:
        variants = [p, '/' + p, p.lstrip('/')]
        if settings.get('media_dir'):
            md = str(settings['media_dir']).rstrip('/')
            child = os.path.basename(md)
            if child:
                variants.append(child + '/' + p.lstrip('/'))
        variants.append(os.path.basename(p))
        variant_map[p] = variants
        all_variants.extend(variants)

    unique_variants = list(set(all_variants))
    found_map: dict[str, dict] = {}
    if unique_variants:
        try:
            async with get_async_session() as session:
                placeholders = ', '.join(f':v{i}' for i in range(len(unique_variants)))
                params = {f'v{i}': v for i, v in enumerate(unique_variants)}
                result_q = await session.execute(
                    text(f'SELECT path, name, tags, type FROM files WHERE path IN ({placeholders})'),  # nosec B608  # placeholders are :v0..:vN from enumerate(); every path is bound
                    params,
                )
                for row in result_q.fetchall():
                    found_map[row[0]] = {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
        except Exception as _exc:
            log.error('check_status suppressed Exception', error=_exc)

    scan_found: set[str] = set()
    scan_not_found: set[str] = set()
    if uncached:
        try:
            async with get_async_session() as session:
                placeholders = ', '.join(f':p{i}' for i in range(len(uncached)))
                params = {f'p{i}': p for i, p in enumerate(uncached)}
                sr = await session.execute(
                    text(f'SELECT path, tags_found FROM scan_results WHERE path IN ({placeholders})'),  # nosec B608  # placeholders are :p0..:pN from enumerate(); every path is bound
                    params,
                )
                for row in sr.fetchall():
                    if row[1]:
                        scan_found.add(row[0])
                    else:
                        scan_not_found.add(row[0])
        except Exception as _exc:
            log.error('check_status suppressed Exception', error=_exc)

    for p in uncached:
        status = 'no_tags'
        has_db_tags = False
        for v in variant_map[p]:
            if v in found_map and _has_non_meta_tags(found_map[v]['tags']):
                has_db_tags = True
                break
        if has_db_tags:
            status = 'db'
        elif p in scan_found or any(v in scan_found for v in variant_map[p]):
            status = 'found'
        elif p in scan_not_found or any(v in scan_not_found for v in variant_map[p]):
            status = 'not_found'
        else:
            md5 = md5_cache.get(p, '')
            if md5:
                r34 = api_cache.get(f'{md5}_r34', {})
                dan = api_cache.get(f'{md5}_dan', {})
                if (isinstance(r34, dict) and r34.get('tags')) or (isinstance(dan, dict) and dan.get('tags')):
                    status = 'found'
        result[p] = status
        # Кэшируем ТОЛЬКО разрешённый статус. `no_tags` — это «ничего не
        # известно»: пути нет в `files`, вердикта нет, MD5 не считается.
        # Заморозить незнание на TTL значило бы ответить `no_tags` ещё 5 минут
        # после того, как файл появился в базе или вердикт записался.
        if status != 'no_tags':
            tagfetch_status_cache[p] = status

    return result


async def _rename_tag_everywhere(session, old: str, new: str) -> int:
    """Rename one tag in BOTH places it lives; returns rows touched in `files`.

    `files.tags` is a CSV, so renaming has to be token-wise. `REPLACE(tags, :old,
    :new) WHERE tags LIKE :like` is TEXTUAL, so renaming `ass` → `big_ass` turned
    `bass` into `bbig_ass` and `glass` into `gbig_asss`, and the LIKE matched
    every row merely CONTAINING the substring. Silent, unreported corruption of
    files that never had the tag.

    Like matching is not enough either — it cannot tell `ass` from `bass`. So the
    CSV is split on commas and compared whole-token in Python.

    (2) `tag_category_members.tag_name` is the SOLE PK, hence a global rename:
    one canonical row per tag name, no per-file duplication. `file_tags` is NOT
    touched — it is written only by `services/db_index.py:137-142` and never read
    back, so a write there would be invisible everywhere.
    """
    rows = (
        await session.execute(
            text("SELECT path, tags FROM files WHERE tags IS NOT NULL AND tags != ''")
        )
    ).fetchall()
    touched = 0
    for file_path, tags in rows:
        parts = [t.strip() for t in (tags or '').split(',') if t.strip()]
        if old not in parts:
            continue
        await session.execute(
            text('UPDATE files SET tags = :tags WHERE path = :path'),
            {'tags': ','.join(sorted({new if t == old else t for t in parts})), 'path': file_path},
        )
        touched += 1
    await session.execute(
        text('UPDATE tag_category_members SET tag_name = :new WHERE tag_name = :old'),
        {'new': new, 'old': old},
    )
    return touched


async def categories_post(data: dict) -> dict | JSONResponse:
    """POST: mutate categories (admin only). Returns dict or JSONResponse."""
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=500, content={'error': 'no database'})
    try:
        if data is None:
            return JSONResponse(status_code=400, content={'error': 'no data'})
        action = data.get('action', '')
        async with get_async_session() as session:
            if action == 'add_category':
                await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"), {'name': data['name'], 'color': data.get('color', '#888888')})
            elif action == 'assign_tag':
                existing = (await session.execute(text("SELECT source FROM tag_category_members WHERE tag_name = :tag"), {'tag': data['tag']})).fetchone()
                source = existing[0] if existing else data.get('source', 'manual')
                await session.execute(text("INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated, site_id) VALUES (:tag, :cat, :source, :ts, '')"), {'tag': data['tag'], 'cat': data['category'], 'source': source, 'ts': int(time.time())})
            elif action == 'add_tag':
                tag_name = data.get('tag_name') or data.get('tag')
                cat_name = data.get('cat_name') or data.get('category')
                log.debug('[Tagfetch] add_tag', tag=tag_name, category=cat_name, source=data.get('source', 'manual'))
                existing = (await session.execute(text("SELECT category, source FROM tag_category_members WHERE tag_name = :tag"), {'tag': tag_name})).fetchone()
                if existing:
                    existing_category = existing[0]
                    source = existing[1]
                    if existing_category != cat_name:
                        log.debug('[Tagfetch] add_tag: conflict', tag=tag_name, existing_category=existing_category, requested=cat_name)
                        return {'ok': True, 'conflict': True, 'existing_category': existing_category}
                    else:
                        log.debug('[Tagfetch] add_tag: already exists', tag=tag_name, category=existing_category, source=source, unchanged=True)
                        return {'ok': True, 'already_exists': True}
                source = data.get('source', 'manual')
                # Parent row must exist, else the member row is an orphan invisible
                # on the Categories page (it reads strictly FROM tag_categories).
                await session.execute(text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"), {'name': cat_name, 'color': '#999999'})
                cur = await session.execute(text("INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id) VALUES (:tag, :cat, :source, :ts, '')"), {'tag': tag_name, 'cat': cat_name, 'source': source, 'ts': int(time.time())})
                if cast(CursorResult, cur).rowcount > 0:
                    log.debug('[Tagfetch] add_tag: inserted', tag=tag_name, source=source)
            elif action == 'remove_tag':
                await session.execute(text("DELETE FROM tag_category_members WHERE tag_name = :tag"), {'tag': data['tag']})
            elif action == 'rename':
                # Членство едет ВМЕСТЕ: GET /api/categories LEFT JOINит по
                # `c.name = m.category`, поэтому оставленное членство на старом
                # имени делает категорию пустой в UI, а её теги — невидимыми.
                await session.execute(text("UPDATE tag_category_members SET category = :new_name WHERE category = :old_name"), {'new_name': data['new_name'], 'old_name': data['old_name']})
                await session.execute(text("UPDATE tag_categories SET name = :new_name WHERE name = :old_name"), {'new_name': data['new_name'], 'old_name': data['old_name']})
            elif action == 'rename_tag':
                await _rename_tag_everywhere(session, str(data['old_tag']), str(data['new_tag']))
            elif action == 'delete_category':
                name = data['name']
                await session.execute(text("DELETE FROM tag_category_members WHERE category = :cat"), {'cat': name})
                await session.execute(text("DELETE FROM tag_categories WHERE name = :name"), {'name': name})
            elif action == 'update_color':
                await session.execute(text("UPDATE tag_categories SET color = :color WHERE name = :name"), {'color': data['color'], 'name': data['name']})
            elif action == 'delete_all':
                await session.execute(text("DELETE FROM tag_category_members"))
                await session.execute(text("DELETE FROM tag_categories"))
            elif action == 'check_exists':
                exists = (await session.execute(text("SELECT 1 FROM tag_categories WHERE name = :name"), {'name': data['name']})).fetchone() is not None
                return {'exists': exists}
            else:
                # Без этой ветки опечатка во фронте доходила до commit + `{'ok': True}`:
                # успешная мутация категорий, которая ничего не сделала.
                log.error('[Tagfetch] categories_post: unknown action', action=action)
                return JSONResponse(status_code=400, content={'error': 'unknown_action', 'action': str(action)})
            await session.commit()
        invalidate_tag_read_caches(reason=f'categories:{action}')
        return {'ok': True}
    except Exception as e:
        return JSONResponse(status_code=500, content={'error': str(e)})



# ── «Без тегов» — the untagged section ────────────────────────────────────
#
# Listing, not a mutation: every page is derived from ONE pass over `files`
# LEFT JOIN `scan_results`, and `counts` / `folders` / `total` are computed from
# that same in-memory list. They therefore cannot disagree with the rows the
# caller is about to see — the failure the gallery store fought when `total` was
# counted over an unfiltered set. The corpus is ~3k rows, so the pass is cheap;
# slicing in Python is what lets `state` be the canonical Python predicate
# (`_has_non_meta_tags`) instead of a second SQL twin that could drift from it.

UNTAGGED_PER_PAGE_DEFAULT = 50
UNTAGGED_PER_PAGE_CAP = 200


def _empty_untagged_payload(state: str, folder: str, per_page: int) -> dict:
    return {
        'items': [],
        'page': 1,
        'per_page': per_page,
        'pages': 1,
        'total': 0,
        'state': state,
        'folder': folder,
        'counts': {'all': 0, UNTAGGED_NEVER_FETCHED: 0, UNTAGGED_NO_MATCH: 0},
        'folders': [],
    }


async def list_untagged(
    *,
    state: str = 'all',
    folder: str | None = None,
    page: int = 1,
    per_page: int = UNTAGGED_PER_PAGE_DEFAULT,
    include_comics: bool = False,
) -> dict:
    """Paginated list of files with no REAL tag, split by why they have none.

    `state`: 'all' | 'never_fetched' | 'no_match' (UNTAGGED_STATES).
    `folder`: top-level directory filter; None = every folder. '' means the
        media root (see untagged_folder).
    `per_page`: 0 (or negative) = fetch-all, used by the retry dispatcher to
        resolve «перезапустить все N» without a second derivation.
    `include_comics`: False (default) hides comic rows by the CANONICAL
        membership — `source_site ∈ comics_source_ids()` OR the path is in
        `comic_pages` (`media_helpers.is_comic_row`). The second half matters:
        1251 live comic pages sit under `Downloads/HentaiChan/…` (1200 rows with
        NULL `source_site`) and `Downloads/JoyReactor/…` (joyreactor) and were
        listed here as ordinary untagged files. True restores the old,
        unfiltered corpus.

    `counts` / `folders` describe the WHOLE untagged set **at the current
    comics scope**, not the filtered page: the headline numbers say how many
    rows still wait, so they must follow a toggle (otherwise the UI would lie)
    but must not follow `state`/`folder` (otherwise a filtered view would claim
    zero remain).

    Sort is `files.path ASC` — unique, so a page boundary can never repeat or
    skip a row. The gallery's three sort keys have no such tiebreaker; this
    endpoint does not inherit that.
    """
    if per_page and per_page > 0:
        per_page = min(int(per_page), UNTAGGED_PER_PAGE_CAP)
    else:
        per_page = 0
    page = max(1, int(page))
    folder = '' if folder is None else folder

    if not os.path.exists(_DB_PATH):
        return _empty_untagged_payload(state, folder, per_page or UNTAGGED_PER_PAGE_DEFAULT)
    await ensure_scan_results_table()

    # Read once per request, never per row. Empty set when the scope is 'all'.
    comic_page_paths = set() if include_comics else await fetch_comic_page_paths()

    async with get_async_session() as session:
        rows = (await session.execute(text('''
            SELECT files.path, files.name, files.type, files.width, files.height,
                   files.mtime, COALESCE(files.tags, ''),
                   sr.tags_found, sr.found_at, files.source_site
            FROM files
            LEFT JOIN scan_results sr ON sr.path = files.path
            ORDER BY files.path ASC
        '''))).fetchall()

    items: list[dict] = []
    for p, name, ftype, width, height, mtime, row_tags, tags_found, found_at, source_site in rows:
        # The SAME predicate the gallery's `fetched` flag and its tagged/untagged
        # filters use. `tags = 'photo'` would miss the 67 live rows that carry
        # only `animated`/`video`/`gif`, and would count `photo,cat` as untagged.
        if _has_non_meta_tags(row_tags):
            continue
        if not include_comics and is_comic_row(p, source_site, comic_page_paths):
            continue
        items.append({
            'path': p,
            'name': name,
            'type': ftype,
            'width': width or 0,
            'height': height or 0,
            'mtime': mtime,
            'tags': row_tags,
            'state': untagged_state(tags_found),
            'found_at': found_at,
            'folder': untagged_folder(p),
        })

    counts = {
        'all': len(items),
        UNTAGGED_NEVER_FETCHED: sum(1 for i in items if i['state'] == UNTAGGED_NEVER_FETCHED),
        UNTAGGED_NO_MATCH: sum(1 for i in items if i['state'] == UNTAGGED_NO_MATCH),
    }

    folder_totals: dict[str, dict] = {}
    for item in items:
        bucket = folder_totals.setdefault(
            item['folder'],
            {'folder': item['folder'], 'count': 0, UNTAGGED_NEVER_FETCHED: 0, UNTAGGED_NO_MATCH: 0},
        )
        bucket['count'] += 1
        bucket[item['state']] += 1
    folders = sorted(folder_totals.values(), key=lambda b: (-b['count'], b['folder']))

    selected = [i for i in items if state == 'all' or i['state'] == state]
    if folder:
        selected = [i for i in selected if i['folder'] == folder]

    total = len(selected)
    if per_page:
        pages = max(1, -(-total // per_page))
        start = (page - 1) * per_page
        page_items = selected[start:start + per_page]
    else:
        pages = 1
        page_items = selected

    return {
        'items': page_items,
        'page': page,
        'per_page': per_page,
        'pages': pages,
        'total': total,
        'state': state,
        'folder': folder,
        'counts': counts,
        'folders': folders,
    }
