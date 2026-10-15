"""Tag aliases management API: CRUD + Danbooru fetch (B2).

Экспорт: tag_aliases_router

Опирается на СУЩЕСТВУЮЩУЮ схему `tag_aliases` (models.py TagAlias + alembic
baseline 61d7cb7f61ee) — БЕЗ миграций. Реальные колонки таблицы:
`id, source_tag, target_tag, source, created_at` (unique-ограничения на
source_tag НЕТ). API-контракт оперирует именами `{alias, tag, source}`:
`alias` ↔ `source_tag`, `tag` ↔ `target_tag`.

У схемы нет UNIQUE на source_tag, поэтому «INSERT OR REPLACE» плодил бы
дубликаты (PK = autoincrement id). Upsert реализован как delete-then-insert
(одна строка на алиас) — тот же паттерн, что и у fetch для source='danbooru'.

Fetch из B2 — ограниченный синхронный цикл (бюджет страниц), поэтому остаётся
в хендлере; если когда-нибудь станет долгим — перенести в src/app/tasks/
(анти-паттерн `_*_bg` в роутерах).
"""

from datetime import datetime

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import text

from ..auth import require_admin
from ..config import HTTP_TIMEOUT_MEDIUM, proxy_client_kwargs
from ..database import get_async_session
from ..helpers import log_error, log_info
from ..schemas import FetchAliasesResult, OkResult, TagAlias
from ..services.cache import invalidate_tag_read_caches

tag_aliases_router = APIRouter()

# ── Fetch-источники ────────────────────────────────────────────────────
# Тонкая абстракция «клиент на источник» (только Danbooru сегодня): чтобы
# добавить Rule34, нужен новый ключ dict + маппинг полей ответа. Второй
# HTTP-клиент при этом не пишется.

_ALIAS_SOURCES: dict[str, dict] = {
    'danbooru': {
        'url': 'https://danbooru.donmai.us/tag_aliases.json',
        'page_size': 200,
        'status': 'active',
        'alias_field': 'antecedent_name',
        'tag_field': 'consequent_name',
    },
}

_MAX_FETCH_PAGES = 50


def _now_sql() -> str:
    """Строковый timestamp в формате SQLite DATETIME ('YYYY-MM-DD HH:MM:SS')."""
    return datetime.now().isoformat(sep=' ', timespec='seconds')


# ── CRUD ────────────────────────────────────────────────────────────────


@tag_aliases_router.get('/api/tag-aliases', response_model=list[TagAlias])
async def api_tag_aliases_list(request: Request, admin_user: dict = Depends(require_admin)):
    """Список алиасов. ?q= — LIKE-фильтр по alias ИЛИ tag (case-insensitive)."""
    q = (request.query_params.get('q', '') or '').strip()
    async with get_async_session() as session:
        if q:
            rows = (
                await session.execute(
                    text(
                        'SELECT source_tag, target_tag, source FROM tag_aliases '
                        'WHERE source_tag LIKE :q OR target_tag LIKE :q '
                        'ORDER BY source_tag'
                    ),
                    {'q': f'%{q}%'},
                )
            ).fetchall()
        else:
            rows = (
                await session.execute(
                    text(
                        'SELECT source_tag, target_tag, source FROM tag_aliases '
                        'ORDER BY source_tag'
                    )
                )
            ).fetchall()
    return [{'alias': r[0], 'tag': r[1], 'source': r[2]} for r in rows]


@tag_aliases_router.post('/api/tag-aliases', response_model=OkResult)
async def api_tag_aliases_upsert(request: Request, admin_user: dict = Depends(require_admin)):
    """Upsert ручного алиаса: delete-then-insert, source='manual'."""
    try:
        data = await request.json()
    except Exception:
        data = None
    if data is None:
        raise HTTPException(status_code=400, detail='no data')
    alias = (data.get('alias') or '').strip()
    tag = (data.get('tag') or '').strip()
    if not alias or not tag:
        raise HTTPException(status_code=400, detail='invalid_input')

    async with get_async_session() as session:
        # Схема без UNIQUE на source_tag: delete-then-insert = гарантированный
        # upsert (одна строка на алиас, никаких мёртвых дубликатов).
        await session.execute(
            text('DELETE FROM tag_aliases WHERE source_tag = :alias'), {'alias': alias}
        )
        await session.execute(
            text(
                "INSERT INTO tag_aliases (source_tag, target_tag, source, created_at) "
                "VALUES (:alias, :tag, 'manual', :created_at)"
            ),
            {'alias': alias, 'tag': tag, 'created_at': _now_sql()},
        )
        await session.commit()
    invalidate_tag_read_caches(reason=f'tag_alias_upsert:{alias}')
    return {'ok': True}


@tag_aliases_router.delete('/api/tag-aliases/{alias}', response_model=OkResult)
async def api_tag_aliases_delete(
    alias: str, request: Request, admin_user: dict = Depends(require_admin)
):
    """Удалить один алиас (no-op, если его нет)."""
    async with get_async_session() as session:
        await session.execute(
            text('DELETE FROM tag_aliases WHERE source_tag = :alias'), {'alias': alias}
        )
        await session.commit()
    invalidate_tag_read_caches(reason=f'tag_alias_delete:{alias}')
    return {'ok': True}


# ── Fetch ───────────────────────────────────────────────────────────────


@tag_aliases_router.post('/api/tag-aliases/fetch', response_model=FetchAliasesResult)
async def api_tag_aliases_fetch(request: Request, admin_user: dict = Depends(require_admin)):
    """Тянет алиасы из Danbooru: delete-then-insert для source='danbooru'.

    Body: {"limit_pages": int = 5}. Останавливается на пустой странице.
    Non-200 ответ или сетевой сбой (timeout и т.п.) → 502, ничего не пишем.
    Возвращает {"inserted": int, "pages": int}.
    """
    try:
        data = await request.json()
    except Exception:
        data = {}
    try:
        limit_pages = int(data.get('limit_pages', 5) or 5)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail='invalid_input') from None
    limit_pages = max(1, min(limit_pages, _MAX_FETCH_PAGES))

    source = 'danbooru'
    cfg = _ALIAS_SOURCES[source]
    log_info('[TagAliases] fetch %s: start (limit_pages=%d)', source, limit_pages)

    fetched: list[tuple[str, str]] = []
    pages = 0
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_MEDIUM, **proxy_client_kwargs()) as client:
        for page in range(1, limit_pages + 1):
            try:
                resp = await client.get(
                    cfg['url'],
                    params={'limit': cfg['page_size'], 'page': page},
                )
            except httpx.HTTPError as e:
                log_error('[TagAliases] fetch %s page %d failed: %s', source, page, e)
                raise HTTPException(status_code=502, detail='fetch_failed') from e
            if resp.status_code != 200:
                log_error(
                    '[TagAliases] fetch %s page %d: unexpected status %d',
                    source, page, resp.status_code,
                )
                raise HTTPException(status_code=502, detail='fetch_failed')
            entries = resp.json()
            if not isinstance(entries, list):
                log_error('[TagAliases] fetch %s page %d: non-list payload', source, page)
                raise HTTPException(status_code=502, detail='fetch_failed')
            pages += 1
            for entry in entries:
                if entry.get('status') != cfg['status']:
                    continue
                alias = (entry.get(cfg['alias_field']) or '').strip()
                tag = (entry.get(cfg['tag_field']) or '').strip()
                if alias and tag:
                    fetched.append((alias, tag))
            if not entries:
                break

    async with get_async_session() as session:
        await session.execute(text("DELETE FROM tag_aliases WHERE source = 'danbooru'"))
        for alias, tag in fetched:
            await session.execute(
                text(
                    "INSERT INTO tag_aliases (source_tag, target_tag, source, created_at) "
                    "VALUES (:alias, :tag, 'danbooru', :created_at)"
                ),
                {'alias': alias, 'tag': tag, 'created_at': _now_sql()},
            )
        await session.commit()

    invalidate_tag_read_caches(reason=f'tag_alias_fetch:{source}')
    log_info(
        '[TagAliases] fetch %s: done, %d inserted over %d pages', source, len(fetched), pages
    )
    return {'inserted': len(fetched), 'pages': pages}
