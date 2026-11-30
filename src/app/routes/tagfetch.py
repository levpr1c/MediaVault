"""Routes for tagfetch — auto/manual tag fetching.

Thin router: business logic lives in services/tagfetch_helpers.py and
services/tagfetch_ops.py; background coroutines in tasks/tagfetch_*.py.

Export: tagfetch_router
"""

import asyncio
import os
import secrets
from typing import cast

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text

from ..auth import _admin_required, require_admin, require_auth
from ..config import _DB_PATH
from ..database import (
    _has_non_meta_tags,
    find_file_in_db,
    get_async_session,
)
from ..logging_setup import get_logger
from ..schemas import (AutoScannedPathsResponse, AutoStatusEntry, CategoriesResponse,
                       OkResult, PopularTagsResponse, SaveAllResult, SaveFileResult)
from ..services.cache import tag_read_cache, tagfetch_status_cache
from ..services.media_helpers import fetch_comic_page_paths
from ..services.tagfetch_helpers import (
    UNTAGGED_NO_MATCH,
    UNTAGGED_STATES,
    _check_internet,
    _filter_paths_by_folders,
    _walk_tree,
)
from ..services.tagfetch_ops import (
    MAX_STATUS_PATHS,
    categories_post,
    check_status,
    list_untagged,
    negative_verdict_active,
)
from ..services.tagfetch_save import save_all_fetched, save_file
from ..services.tagfetch_scan import auto_scan_generator
from ..state import (
    api_cache,
    md5_cache,
    settings,
    spawn_task,
)
from ..tasks.scan import (
    ensure_auto_scan_table,
    ensure_scan_results_table,
    has_tags_found,
    is_auto_scanned,
    list_auto_scanned,
    was_tags_not_found,
)
from ..tasks.tagfetch_retry import (
    active_retry_job,
    register_retry_job,
    retry_jobs,
    retry_untagged_job,
)
from .admin import require_any_permission
from .media import require_library_enumerate

log = get_logger(__name__)

tagfetch_router = APIRouter()
# _db_lock: защищает блок записи прогресса/тегов в api_auto_scan. Единственный
# потребитель — async-генератор SSE, работающий в event loop → asyncio.Lock
# (Todo 14). Threading-версия была бы блокирующей для loop при контенции.
_db_lock = asyncio.Lock()


# Статус проверки для списка файлов (авто-режим Tagfetch).
@tagfetch_router.post('/api/auto_status', response_model=dict[str, AutoStatusEntry])
async def api_auto_status(request: Request, user: dict = Depends(require_auth)):
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    log.debug('auto_status: checking', count=len(paths))
    await ensure_scan_results_table()
    result = {}
    for p in paths:
        md5 = md5_cache.get(p, '')
        status = 'no_tags'
        found_src = []
        has_db_tags = False
        row = None
        if os.path.exists(_DB_PATH):
            row = await find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif await has_tags_found(p):
            status = 'found'
        elif await negative_verdict_active(p):
            # READ-ONLY: `should_skip_scan` отвечал на этот же вопрос, но
            # попутно УДАЛЯЛ протухший вердикт из `scan_results`/`auto_scan`.
            # Статусное чтение открыто любому аутентифицированному аккаунту,
            # поэтому удаление вердиктов живёт в админских `auto_scan`/`retry`,
            # а здесь остаётся только ответ.
            status = 'not_found'
        elif md5:
            r34 = api_cache.get(f'{md5}_r34', {})
            dan = api_cache.get(f'{md5}_dan', {})
            if isinstance(r34, dict) and r34.get('tags'):
                found_src.append('r34')
            if isinstance(dan, dict) and dan.get('tags'):
                found_src.append('dan')
            if found_src:
                status = 'found'
        # File in DB with auto-tags only (or no MD5 yet) → needs checking
        elif row:
            status = 'no_tags'
        result[p] = {'status': status}
    return result


# Статус проверки для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/check_status', response_model=dict)
async def api_check_status(request: Request, user: dict = Depends(require_auth)):
    """Return per-file status (db/found/not_found/no_tags) for a list of file paths."""
    data = await request.json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return {}
    if not isinstance(paths, list) or any(not isinstance(p, str) or not p for p in paths):
        return JSONResponse(status_code=400, content={'error': 'bad paths'})
    # Потолок на запрос: ключ кэша выбирает клиент, а параметров в одном
    # `SELECT … IN (…)` конечное число.
    if len(set(paths)) > MAX_STATUS_PATHS:
        return JSONResponse(status_code=400, content={'error': 'too_many_paths'})
    return await check_status(paths)


# Очистка кэша API/MD5 для одного файла.
@tagfetch_router.post('/api/clear_cache', response_model=OkResult)
async def api_clear_cache(request: Request):
    """Clear API/MD5 cache for a single file (Tagfetch manual view)."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    rel_path = data.get('path', '') if data else ''
    if not rel_path:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    log.debug('clear_cache', path=rel_path)
    tagfetch_status_cache.clear()
    md5 = md5_cache.get(rel_path, '')
    if md5:
        api_cache.pop(f'{md5}_r34', None)
        api_cache.pop(f'{md5}_dan', None)
        log.debug('clear_cache: removed cache', md5=md5)
    return {'ok': True}


# Популярные теги: GET — глобальная статистика.
@tagfetch_router.get('/api/popular_tags', response_model=PopularTagsResponse)
async def api_popular_tags_get(request: Request, user: dict = Depends(require_auth)):
    """Return aggregated list of popular tags (global counts from all files)."""
    if not os.path.exists(_DB_PATH):
        return {'tags': []}
    cached = tag_read_cache.get('popular_tags')
    if cached is not None:
        return cached
    async with get_async_session() as session:
        rows = (await session.execute(text('SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ""'))).fetchall()
    counter = {}
    for r in rows:
        tag_str = r[0]
        for t in tag_str.split(','):
            t = t.strip()
            if t:
                counter[t] = counter.get(t, 0) + 1
    sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
    payload = {'tags': [{'name': t, 'count': c} for t, c in sorted_tags]}
    tag_read_cache['popular_tags'] = payload
    return payload


# ── Единый эндпоинт категорий (GET — чтение) ──
@tagfetch_router.get('/api/categories', response_model=CategoriesResponse)
async def api_categories_get(request: Request, user: dict = Depends(require_auth)):
    """GET: return categories with tags/colors."""
    if not os.path.exists(_DB_PATH):
        return {'categories': [], 'members': {}, 'cat_colors': {}, 'cat_map': {}}
    sources_param = request.query_params.get('sources', '')
    cache_key = f'categories:{sources_param}'
    cached = tag_read_cache.get(cache_key)
    if cached is not None:
        return cached
    async with get_async_session() as session:
        if sources_param:
            sources_list = [s.strip().lower() for s in sources_param.split(',') if s.strip()]
            placeholders = ', '.join(f':s{i}' for i in range(len(sources_list)))
            params = {f's{i}': s for i, s in enumerate(sources_list)}
            rows = (await session.execute(text(f'''
                SELECT c.name, c.color, m.tag_name
                FROM tag_categories c
                LEFT JOIN tag_category_members m ON c.name = m.category AND LOWER(m.source) IN ({placeholders})
                ORDER BY c.name, m.tag_name
            '''), params)).fetchall()  # nosec B608  # {placeholders} is :s0..:sN from enumerate(); every source is bound
        else:
            rows = (await session.execute(text('''
                SELECT c.name, c.color, m.tag_name
                FROM tag_categories c
                LEFT JOIN tag_category_members m ON c.name = m.category
                ORDER BY c.name, m.tag_name
            '''))).fetchall()
    cat_names = []
    cat_colors = {}
    members_full = {}
    cat_map = {}
    for cat_name, color, tag_name in rows:
        if cat_name not in cat_colors:
            cat_names.append(cat_name)
            cat_colors[cat_name] = color
            members_full[cat_name] = []
        if tag_name:
            members_full[cat_name].append(tag_name)
            cat_map[tag_name] = cat_name
    categories = [{'name': n, 'color': cat_colors[n]} for n in cat_names]
    payload = {
        'categories': categories,
        'members': members_full,
        'cat_colors': cat_colors,
        'cat_map': cat_map,
    }
    tag_read_cache[cache_key] = payload
    return payload


# ── Единый эндпоинт категорий (POST — мутации, admin only) ──
@tagfetch_router.post('/api/categories', response_model=dict)
async def api_categories_post(request: Request):
    """POST: mutate categories (admin only)."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    return await categories_post(data)


# Сохранение тегов для одного файла (r34/dan/both/tag_editor).
@tagfetch_router.post('/api/save_file', response_model=SaveFileResult)
async def api_save_file(request: Request):
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    rel_path = data.get('path', '')
    tags_str = data.get('tags', '')
    source = data.get('source', '')
    if not source and data.get('tags'):
        source = data['tags']
    return await save_file(rel_path, tags_str, source)


# Массовое сохранение тегов для списка файлов (ручной режим Tagfetch).
@tagfetch_router.post('/api/save_all_fetched', response_model=SaveAllResult)
async def api_save_all_fetched(request: Request):
    """Save all fetched tags (Tagfetch auto view). Returns per-file results."""
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    paths = data.get('paths', []) if data else []
    dry_run = data.get('dry_run', False)
    return await save_all_fetched(paths, dry_run)


# Пути, отмеченные автосканом (таблица auto_scan) — scope для «сохранить все из кэша».
@tagfetch_router.get('/api/auto_scanned_paths', response_model=AutoScannedPathsResponse)
async def api_auto_scanned_paths(request: Request):
    """Return every auto-scanned path, across all sessions.

    Read-only twin of is_auto_scanned(), which answers per-path only. The
    frontend feeds these into /api/save_all_fetched as the auto-mode
    "save all from cache" scope — covering files scanned in EARLIER sessions,
    not just the current run's streamed results.

    Caveat: save_all_fetched persists from the in-process api_cache
    (src/app/state.py), so after a backend restart these paths resolve but
    carry no tags and are skipped. Cache durability is out of scope; the
    frontend says so next to the button.
    """
    auth = _admin_required(request)
    if auth:
        return auth
    paths = await list_auto_scanned()
    log.info('auto_scanned_paths', count=len(paths))
    return {'paths': paths}


# SSE-поток: получает пути, ищет теги на Rule34+Danbooru, отдаёт прогресс.
@tagfetch_router.post('/api/auto_scan')
async def api_auto_scan(request: Request):
    """Receive a list of paths, scan each — mark seen + save all results.

    JSON params:
      - paths: optional list of specific paths to scan
      - scan_type: 'gallery' (default, skips Comics/nHentai) or 'comics' (only Comics/nHentai)
    """
    auth = _admin_required(request)
    if auth:
        return auth
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})
    media_dir = str(settings.get('media_dir', ''))
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'no media dir'})

    if not await _check_internet():
        return JSONResponse(status_code=503, content={'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'})

    scan_type = (data.get('scan_type') or 'gallery').strip()
    paths = data.get('paths', [])
    total_all = len(paths)
    log.debug('[Tagfetch] auto_scan: start', scan_type=scan_type, paths_count=len(paths), total_all=total_all)
    if not paths:
        log.debug('auto_scan: no paths provided, walking media_dir')
        all_files = []
        # nhentai/hentaichan/comics galleries are recognised by content, not by
        # folder name: their folder carries metadata.json. Prefix checks alone miss
        # them, so gallery scans used to burn thousands of HTTP calls on numbered
        # page files (1.jpg, 2.webm, ...) that can never match an MD5.
        managed_files: set[str] = set()
        for root, dirs, files in await asyncio.to_thread(_walk_tree, media_dir):
            is_managed = 'metadata.json' in files
            for f in files:
                if f.startswith('.'):
                    continue
                rel = os.path.relpath(os.path.join(root, f), media_dir)
                all_files.append(rel)
                if is_managed:
                    managed_files.add(rel)
        total_all = len(all_files)
        selected_folders = [f for f in (data.get('folders') or []) if isinstance(f, str)]
        if selected_folders and all(selected_folders):
            scoped = _filter_paths_by_folders(all_files, selected_folders)
            log.info('auto_scan: folder scope active',
                     folders=len(selected_folders), scoped=len(scoped), total=len(all_files))
            all_files = scoped
        # The comic scope is a MEMBERSHIP SET, not a path prefix: the walk hands
        # us bare relative paths with no `source_site`, so the DB-backed set is
        # the only source that knows `Downloads/HentaiChan/…` and the joyreactor
        # comic archives are comic pages. Read once per scan, never per file.
        # `Comics/` and `Downloads/nHentai/` stay as belt-and-braces: they cover
        # folders no row has indexed yet.
        comic_paths = managed_files | await fetch_comic_page_paths()
        if scan_type == 'comics':
            paths = [p for p in all_files
                     if p in comic_paths or p.startswith('Comics/') or p.startswith('Downloads/nHentai/')]
            log.debug('auto_scan[comics]: found files', found=len(paths), total=total_all)
        else:
            paths = [p for p in all_files
                     if p not in comic_paths
                     and not p.startswith('Comics/') and not p.startswith('Downloads/nHentai/')]
            log.info('auto_scan[gallery]: files after exclusion',
                     kept=len(paths), excluded=total_all - len(paths),
                     comic_membership=len(comic_paths))
    await ensure_auto_scan_table()
    await ensure_scan_results_table()
    log.info('auto_scan: starting', paths=len(paths))

    creds = cast(dict, settings.get('credentials', {}))
    log.debug('auto_scan: API keys',
              rule34_uid='SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
              rule34_key='SET' if creds.get('rule34', {}).get('key') else 'MISSING',
              danbooru_login='SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
              danbooru_key='SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

    return StreamingResponse(
        auto_scan_generator(paths, scan_type, total_all, _db_lock),
        media_type='text/event-stream',
    )



# ── «Без тегов»: files with no real tag, split by WHY ─────────────────────
#
# Two states, and the difference is already on disk: `scan_results` records
# whether the lookup ran. Read-only, so `require_auth`; the retry below writes.

def _untagged_server_state(raw: str | None) -> str | None:
    """Normalise the `state` filter; None when the value is not a known state."""
    state = (raw or 'all').strip().lower()
    return state if state == 'all' or state in UNTAGGED_STATES else None


def _positive_int(raw: str | None, default: int) -> int | None:
    """Parse an int query param; None when it is present but not an integer."""
    if raw is None or raw == '':
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return max(1, value)


_TRUEISH = ('1', 'true', 'yes', 'on')


def _bool_param(raw) -> bool:
    """Parse a boolean query/body value; absent, empty or unparsable → False.

    The default is False on purpose for `include_comics`: comics are the
    exceptional scope, so a body that does not mention the flag keeps them out.
    """
    if isinstance(raw, bool):
        return raw
    return str(raw or '').strip().lower() in _TRUEISH


async def _dependency_allows(request: Request, dependency) -> bool:
    """True when a Depends-фабрика passes for THIS request; 401/403 → False.

    The gate itself is asked, never copied: `require_library_enumerate()` owns the
    permission set (`view|tag|comics-edit|admin`) and the flat
    `{'error': 'forbidden'}` body. A local copy of the set would drift the moment
    the gallery's gate changed, and the copy that drifted would be the one
    guarding a LIST OF EVERY PATH.
    """
    try:
        await dependency(request)
    except HTTPException as exc:
        if exc.status_code in (401, 403):
            return False
        raise
    return True


@tagfetch_router.get('/api/tagfetch/untagged', response_model=dict)
async def api_tagfetch_untagged(request: Request, user: dict = Depends(require_auth)):
    """Paginated list of untagged files with `state`, counts and folder totals.

    Query params:
      state: 'all' (default) | 'never_fetched' | 'no_match'.
      folder: top-level directory of the media-relative path; omit for all.
      page: 1-based (default 1); per_page: default 50, clamped to 200.
      include_comics: '1'/'true'/'yes'/'on' → include comic pages; default
          FALSE. Comic rows are recognised by the CANONICAL membership —
          `source_site ∈ comics_source_ids()` OR the path is in `comic_pages` —
          not by path prefix, because 1251 live comic pages live under
          `Downloads/HentaiChan/…` and `Downloads/JoyReactor/…`.

    `counts` and `folders` describe the WHOLE untagged set AT THE CURRENT COMICS
    SCOPE, not the filtered page — they are the two numbers the section headline
    shows, and a filtered total would make «never fetched 0» appear while 1900
    rows still wait. They DO follow `include_comics`, so the toggle cannot lie.

    AUTHORISATION — two readers, one route:

      * ПЕРЕЧИСЛЕНИЕ (`state` = all/never_fetched, `folder`, `page` > 1,
        `folders` totals, `include_comics`) — это список строк `files`, ровно
        тот, что отдаёт `/api/gallery`, поэтому он стоит на
        `require_library_enumerate()` (тот же набор прав и тот же плоский
        `{'error': 'forbidden'}`). Без него аккаунт только с `search`
        перечислял бы всю библиотеку постранично.
      * УЗКИЙ ЧИТАТЕЛЬ — панель образцов в поиске
        (`SearchSamplesOverlay.vue:20`) спрашивает РОВНО
        `state=no_match`, страницу 1, без комиксов и без папки. Это
        разрешено любому аутентифицированному: страница поиска — не список
        библиотеки, и она показывает только те строки, для которых лукап уже
        состоялся и не нашёл ничего.
      * `include_comics` дополнительно требует права на комиксы (`comics` или
        `comics-edit`): `view` открывает галерею, но не страницы архивов.
    """
    state = _untagged_server_state(request.query_params.get('state'))
    if state is None:
        return JSONResponse(status_code=400, content={'error': 'bad state'})
    page = _positive_int(request.query_params.get('page'), 1)
    if page is None:
        return JSONResponse(status_code=400, content={'error': 'bad page'})
    per_page = _positive_int(request.query_params.get('per_page'), 50)
    if per_page is None:
        return JSONResponse(status_code=400, content={'error': 'bad per_page'})
    folder = request.query_params.get('folder')
    include_comics = _bool_param(request.query_params.get('include_comics'))

    can_enumerate = await _dependency_allows(request, require_library_enumerate())
    if include_comics:
        can_comics = can_enumerate and await _dependency_allows(
            request, require_any_permission('comics', 'comics-edit'))
        if not can_comics:
            return JSONResponse(status_code=403, content={'error': 'forbidden'})
    elif not can_enumerate:
        # Узкий читатель: ровно один запрос панели образцов. Всё, что
        # расширяет множество (другой state, папки, страницы), — перечисление.
        if state != UNTAGGED_NO_MATCH or folder or page != 1:
            return JSONResponse(status_code=403, content={'error': 'forbidden'})

    payload = await list_untagged(state=state, folder=folder, page=page, per_page=per_page,
                                  include_comics=include_comics)
    if not can_enumerate:
        # Панель читает `items` и два счётчика. `folders` — перечень каталогов
        # корпуса со счётчиками по каждому, то есть перечисление, а не строка
        # экрана; `counts` остаются: это агрегаты, а не пути.
        payload['folders'] = []
    return payload


@tagfetch_router.post('/api/tagfetch/retry', response_model=dict)
async def api_tagfetch_retry(request: Request, user: dict = Depends(require_admin)):
    """Re-run the tagfetch pipeline for paths, a state, or every untagged file.

    JSON body (any ONE of):
      - {"paths": ["a/b.jpg", ...]}     explicit list, taken as given
      - {"state": "no_match"}           every file in that state
      - {"state": "all"}                every untagged file
    `folder` from the section's folder filter may accompany `state`, so
    «перезапустить все N» retries the N rows on screen and not the corpus.
    `include_comics` (default FALSE) mirrors the list endpoint's flag: the
    derived scope must be the SAME set the owner is looking at, so a retry
    cannot silently target 1251 comic pages the listing hides. An explicit
    `paths` list is taken as given and ignores the flag.

    Always async: the work is a network lookup with a 1s pacing delay per source,
    so thousands of rows cannot fit in a request. The response carries the task
    id; progress is `GET /api/tagfetch/retry/status`.
    """
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'no data'})

    paths = data.get('paths') or []
    if not isinstance(paths, list) or any(not isinstance(p, str) or not p for p in paths):
        return JSONResponse(status_code=400, content={'error': 'bad paths'})
    include_comics = _bool_param(data.get('include_comics'))

    state = ''
    folder = ''
    if not paths:
        # An explicit scope is REQUIRED here: defaulting a missing `state` to
        # 'all' would make an empty body retry the entire untagged corpus, which
        # is not a thing a typo should be able to do.
        raw_state = data.get('state')
        if not isinstance(raw_state, str) or not raw_state.strip():
            return JSONResponse(status_code=400, content={'error': 'nothing to retry'})
        state = _untagged_server_state(raw_state) or ''
        if not state:
            return JSONResponse(status_code=400, content={'error': 'nothing to retry'})
        raw_folder = data.get('folder')
        folder = raw_folder if isinstance(raw_folder, str) else ''

    if not await _check_internet():
        return JSONResponse(status_code=503, content={
            'error': 'No internet connection. Tagfetch retry requires access to Rule34 and Danbooru APIs.'})

    running = active_retry_job()
    if running is not None:
        return JSONResponse(status_code=409, content={
            'error': 'already running', 'task_id': running['task_id']})

    if not paths:
        # per_page=0 is fetch-all: the SAME derivation the list endpoint serves,
        # so «перезапустить все N» cannot target a different set than the one
        # the owner is looking at.
        listing = await list_untagged(state=state, folder=folder, per_page=0,
                                      include_comics=include_comics)
        paths = [item['path'] for item in listing['items']]

    if not paths:
        return JSONResponse(status_code=400, content={'error': 'nothing to retry'})

    task_id = secrets.token_hex(8)
    register_retry_job(task_id, len(paths), scope=('paths' if data.get('paths') else state))
    spawn_task(f'tagfetch_retry:{task_id}', retry_untagged_job(task_id, paths))
    log.info('tagfetch/retry: dispatched', task_id=task_id, paths=len(paths),
             scope=retry_jobs[task_id]['scope'], folder=folder, include_comics=include_comics)
    return {'ok': True, 'task_id': task_id, 'total': len(paths)}


@tagfetch_router.get('/api/tagfetch/retry/status', response_model=dict)
async def api_tagfetch_retry_status(request: Request, user: dict = Depends(require_admin)):
    """The running retry job (or null) plus the ring of finished ones.

    `active` lets a freshly loaded page pick up a run that started before the
    reload; `jobs` is newest last.

    ADMIN-ONLY, the SAME gate as the launch (`POST /api/tagfetch/retry`). Each
    job record carries the path it is working on (`current`), so a session that
    may read this endpoint can watch another user's media paths go by. There is
    exactly ONE reader that needs the answer — the tagfetch portal's job dock —
    and only an admin can start the job it reports; giving the record an owner
    field instead would guard a window nobody else is allowed to open. The
    polling composable already treats a non-OK answer as "no answer"
    (`useUntagged.ts` `pollOnce`), so a non-admin's dock simply stays idle.
    """
    return {'active': active_retry_job(), 'jobs': list(retry_jobs.values())}
