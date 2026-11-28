"""Content-search search operations — extracted from routes/content_search.py.

Parallel search across selected sites (Rule34/Danbooru/NHentai/E-Hentai/
JoyReactor/yande.re/booru clients) plus the JoyReactor GraphQL search helper.
No route handlers here — only callable operations.
"""

import asyncio
import time

from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import load_settings
from ..database import _R34_CAT_PREFIXES, _R34_TAG_INFO_MAP, _normalize_r34_tag_info, get_async_session
from ..logging_setup import get_logger
from ..services.booru_client import BooruClientFactory
from ..services.content_search_hentaichan import search_hentaichan
from ..services.content_search_joyreactor import search_joyreactor
from ..services.content_search_yandere import search_yandere
from ..services.search_v2 import LOCAL_LIBRARY_SOURCE, search_local_library
from ..state import spawn_task
from ..tasks.content_search_jr import _prefetch_jr_pages

log = get_logger(__name__)

# AI filter tags per site (meta tags only, not model-specific)
AI_FILTER_TAGS = {
    'rule34': '-ai_generated -AI_Generated -ai-assisted -deepfake',
    'danbooru': '-ai-generated -ai-assisted',
    'gelbooru': '-ai-generated -ai-assisted -ai_art',
    'realbooru': '-ai_generated -deepfake',
}

# AI tag patterns for post-fetch detection (lowercased)
_AI_TAG_PATTERNS = [
    'ai_generated', 'ai-generated', 'ai_assisted', 'ai-assisted',
    'ai_art', 'deepfake', 'ai generated',
]


async def search_content(q: str, page: int, sites_param: str, filter_ai: bool, request) -> dict | JSONResponse:
    """API: parallel search across selected sites."""
    log.debug(
        '[ContentSearch] api_content_search',
        query=q,
        page=page,
        sites=sites_param,
        filter_ai=filter_ai,
    )
    if not q:
        log.debug('[ContentSearch] api_content_search: empty query, returning 400')
        return JSONResponse(status_code=400, content={'error': 'no query'})

    # Аналитика: тип поиска — детерминированное правило. Один тег без
    # пробелов (или запрос с namespace ':') считается tag-поиском,
    # многословный запрос — text-поиском.
    from ..services import metrics
    search_type = 'tag' if (':' in q or ' ' not in q.strip()) else 'text'
    metrics.searches_total.labels(source=sites_param, type=search_type).inc()

    from backends import search_tags
    site_map = {
        'r34': 'rule34',
        'dan': 'danbooru',
        'nhentai': 'nhentai',
        'eh': 'ehentai',
        'jr': 'joyreactor',
        # The plugin era called this source 'hentailive'; accept the old token
        # so a client that predates the registry is not silently answered with
        # an empty result set.
        'hentaichan': 'hentaichan',
        'hentailive': 'hentaichan',
        # yande.re. Not an alias on either side: the site id, the SPA token and
        # the result bucket are all spelled the same, so no mapping is needed
        # and `_source` keeps the id the registry knows.
        'yandere': 'yandere',
    }
    booru_site_map = {'realbooru': 'realbooru', 'gelbooru': 'gelbooru', 'e621': 'e621'}

    requested_sites = sites_param.split(',') if sites_param else []
    standard_sites = [site_map[s] for s in requested_sites if s in site_map]
    booru_sites = [s for s in requested_sites if s in booru_site_map]

    # ── The LOCAL library, in the same fan-out ──────────────────────────────
    # «library» is not a site: it is the owner's own files, and it is the only
    # bucket that can answer «video» / «photo», because those two words are
    # META tags here (see `search_v2.LOCAL_META_QUERIES`). It runs beside the
    # remote clients and never fails the request — a dead DB reports itself in
    # this bucket's own `error`, the channel the page already renders per
    # source. Permission: the endpoint's `search` gate, the same one every
    # other bucket here answers to.
    local_requested = LOCAL_LIBRARY_SOURCE in requested_sites

    results = {}
    total = 0
    log.debug('[ContentSearch] api_content_search', query=q, page=page, filter_ai=filter_ai)
    log.debug('[ContentSearch] api_content_search', standard=standard_sites, booru=booru_sites)
    settings = load_settings()
    nh_has_key = bool(settings.get('credentials', {}).get('nhentai', {}).get('key', ''))
    nh_key_warning = False
    if 'nhentai' in standard_sites:
        fb = settings.get('fetch_backend', {})
        nh_backend = fb.get('nhentai') or 'api_raw'
        if nh_backend == 'api_raw':
            log.debug('[NHentai] using api_raw backend (public API v2)')
        log.debug('[NHentai]', has_key=nh_has_key, backend=nh_backend)
        log.debug('[ContentSearch] nhentai', has_key=nh_has_key, backend=nh_backend)

    # Исключаем joyreactor, hentaichan и yandere из пула — все три идут
    # отдельными клиентами (у каждого свой транспорт, а не api_raw).
    standard_for_pool = [s for s in standard_sites if s not in ('joyreactor', 'hentaichan', 'yandere')]
    if standard_for_pool:
        log.debug('[ContentSearch] pool search', sites=standard_for_pool, query=q, page=page)
        def _make_timed_search(src, query, page, settings):
            async def _search():
                t0 = time.monotonic()
                try:
                    result = await search_tags(src, query, page, settings)
                    dt = time.monotonic() - t0
                    log.debug('[ContentSearch] timing', source=src, dt=dt)
                    return result
                except Exception as e:
                    dt = time.monotonic() - t0
                    log.debug('[ContentSearch] timing', source=src, dt=dt, error=e)
                    raise
            return _search

        coros = {}
        for s in standard_for_pool:
            site_q = q
            if filter_ai:
                ai_suffix = AI_FILTER_TAGS.get(s)
                if ai_suffix:
                    site_q = q + ' ' + ai_suffix
            if s == 'nhentai':
                log.debug('[NHentai] searching', query=site_q, page=page, key_exists=nh_has_key)
            log.debug('[ContentSearch] pool: launching search_tags', s=s, site_q=site_q, page=page)
            coros[s] = _make_timed_search(s, site_q, page, settings)()
        results_list = await asyncio.gather(*coros.values(), return_exceptions=True)
        for s, result in zip(coros.keys(), results_list):
            if isinstance(result, Exception):
                results[s] = {'results': [], 'total': 0}
                log.debug('[ContentSearch] pool ERROR', s=s, error=result)
                if s == 'nhentai':
                    log.debug('[NHentai] search ERROR', error=result)
            else:
                results[s] = result
                if filter_ai and s in ('nhentai', 'ehentai'):
                    items = results[s].get('results', [])
                    results[s]['results'] = [
                        item for item in items
                        if not any(
                            p in ' '.join(
                                str(t) for t in item.get('tags', [])
                            ).lower()
                            for p in _AI_TAG_PATTERNS
                        )
                    ]
                n = len(results[s].get('results', []))
                total += results[s].get('total', n)
                log.debug(
                    '[ContentSearch] pool: results',
                    s=s,
                    n=n,
                    total=results[s].get('total', n),
                )
                if s == 'nhentai':
                    log.debug('[NHentai] response: results', n=n, total=results[s].get('total', n))
                log.debug('[ContentSearch API]: results', s=s, n=n)

    # Booru clients: Realbooru, Gelbooru, E621
    if booru_sites:
        log.debug('[ContentSearch] booru search', sites=booru_sites, query=q, page=page)
        _booru_creds = settings.get('credentials', {})
        for site_key in booru_sites:
            site_q = q
            if filter_ai:
                ai_suffix = AI_FILTER_TAGS.get(site_key)
                if ai_suffix:
                    site_q = q + ' ' + ai_suffix
            creds = _booru_creds.get(site_key, {})
            client = BooruClientFactory.get_client(site_key, credentials=creds)
            if not client:
                log.debug('[ContentSearch] booru: no client available, skipping', site_key=site_key)
                continue
            t0 = time.monotonic()
            try:
                log.debug(
                    '[ContentSearch] booru: searching',
                    site_key=site_key,
                    query=site_q,
                    page=page,
                )
                raw = await asyncio.to_thread(client.search, site_q, page=page, limit=100)
                items = raw.get('results', [])
                # Map unified format → expected format for frontend
                mapped = []
                for r in items:
                    mapped.append({
                        'id': r.get('id', ''),
                        'tags': r.get('tags', []),
                        'tag_artist': r.get('tag_artist', []),
                        'tag_character': r.get('tag_character', []),
                        'tag_copyright': r.get('tag_copyright', []),
                        'tag_general': r.get('tag_general', []),
                        'tag_meta': r.get('tag_meta', []),
                        'file_url': r.get('image_url', ''),
                        'preview_url': r.get('preview_url', '') or r.get('image_url', ''),
                        'sample_url': r.get('image_url', ''),
                        'width': r.get('width', 0),
                        'height': r.get('height', 0),
                        'created_at': r.get('created_at', ''),
                        'rating': r.get('rating', 'general'),
                    })
                results[site_key] = {
                    'results': mapped,
                    'total': raw.get('total', len(mapped)),
                }
                total += results[site_key]['total']
                dt = time.monotonic() - t0
                log.debug('[ContentSearch] timing', source=site_key, dt=dt)
                log.debug(
                    '[ContentSearch] booru: results',
                    site_key=site_key,
                    count=len(mapped),
                    total=results[site_key]['total'],
                )
            except Exception as e:
                dt = time.monotonic() - t0
                log.debug('[ContentSearch] timing', source=site_key, dt=dt, error=e)
                results[site_key] = {'results': [], 'total': 0}
                log.debug('[ContentSearch] booru ERROR', site_key=site_key, error=e)

    if 'joyreactor' in standard_sites:
        log.debug('[ContentSearch] joyreactor: searching', query=q, page=page)
        t0 = time.monotonic()
        try:
            results['joyreactor'] = await search_joyreactor(q, page, settings)
            total += results['joyreactor'].get('total', 0)
            jr_count = len(results['joyreactor'].get('results', []))
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing source=joyreactor', dt=dt)
            log.debug(
                '[ContentSearch] joyreactor: results',
                jr_count=jr_count,
                total=results['joyreactor'].get('total', 0),
            )
        except Exception as e:
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing source=joyreactor', dt=dt, ERROR=e)
            results['joyreactor'] = {'results': [], 'total': 0}
            log.debug('[ContentSearch] joyreactor ERROR', error=e)

    if 'hentaichan' in standard_sites:
        log.debug('[ContentSearch] hentaichan: searching', query=q, page=page)
        t0 = time.monotonic()
        try:
            results['hentaichan'] = await search_hentaichan(q, page, settings)
            total += results['hentaichan'].get('total', 0)
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing', source='hentaichan', dt=dt)
            log.debug(
                '[ContentSearch] hentaichan: results',
                count=len(results['hentaichan'].get('results', [])),
                total=results['hentaichan'].get('total', 0),
            )
        except Exception as e:
            # search_hentaichan already reports a typed site failure; this is the
            # same net the other sources use for an unexpected bug.
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing', source='hentaichan', dt=dt, error=e)
            results['hentaichan'] = {'results': [], 'total': 0}
            log.debug('[ContentSearch] hentaichan ERROR', error=e)

    if 'yandere' in standard_sites:
        log.debug('[ContentSearch] yandere: searching', query=q, page=page)
        t0 = time.monotonic()
        try:
            results['yandere'] = await search_yandere(q, page, settings)
            total += results['yandere'].get('total', 0)
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing', source='yandere', dt=dt)
            log.debug(
                '[ContentSearch] yandere: results',
                count=len(results['yandere'].get('results', [])),
                total=results['yandere'].get('total', 0),
                has_more=results['yandere'].get('has_more', False),
            )
        except Exception as e:
            # search_yandere already reports a typed site failure as an `error`
            # field; this is the same net the other sources use for a bug.
            dt = time.monotonic() - t0
            log.debug('[ContentSearch] timing', source='yandere', dt=dt, error=e)
            results['yandere'] = {'results': [], 'total': 0, 'has_more': False}
            log.debug('[ContentSearch] yandere ERROR', error=e)

    # ── The local library bucket ──
    if local_requested:
        results[LOCAL_LIBRARY_SOURCE] = await search_local_library(q, page)
        total += results[LOCAL_LIBRARY_SOURCE].get('total', 0)
        log.debug(
            '[ContentSearch] library: results',
            kind=results[LOCAL_LIBRARY_SOURCE].get('kind', ''),
            count=len(results[LOCAL_LIBRARY_SOURCE].get('results', [])),
            total=results[LOCAL_LIBRARY_SOURCE].get('total', 0),
        )

    # ── Background prefetch of JoyReactor gallery pages ──
    jr_data = results.get('joyreactor', {})
    jr_results_list = jr_data.get('results', [])
    if jr_results_list and settings.get('prefetch_jr_gallery', True):
        jr_post_ids = [r.get('id', '') for r in jr_results_list if r.get('id', '')]
        if jr_post_ids:
            log.debug('[ContentSearch] launching JR prefetch for posts', count=len(jr_post_ids))
            spawn_task('content-search-jr-prefetch', _prefetch_jr_pages(jr_post_ids, settings))

    cat_fields = {
        'tag_artist': 'artist',
        'tag_character': 'character',
        'tag_copyright': 'copyright',
        'tag_translator': 'translator',
        'tag_general': 'general',
        'tag_meta': 'meta',
        'tag_language': 'language',
        'tag_category': 'category',
    }
    cat_colors = {
        'artist': '#ff4444',
        'character': '#44cc44',
        'copyright': '#4488ff',
        'translator': '#ff8800',
        'general': '#cccccc',
        'meta': '#999999',
        'language': '#ffaa00',
        'category': '#aa66ff',
        'uncategorized': '#666666',
    }
    db_cat_map = {}
    try:
        async with get_async_session() as session:
            db_rows = (
                await session.execute(text('SELECT tag_name, category FROM tag_category_members'))
            ).fetchall()
            color_rows = (
                await session.execute(text('SELECT name, color FROM tag_categories'))
            ).fetchall()
        for tag_name, cat_name in db_rows:
            db_cat_map[tag_name] = cat_name
        for cat_name, color in color_rows:
            cat_colors[cat_name] = color
    except Exception:
        pass
    for site_key, site_data in results.items():
        items = site_data.get('results', [])
        for r in items:
            all_categorized = set()
            tags_by_cat = {}
            for field, cat_name in cat_fields.items():
                tags = r.get(field, [])
                if tags:
                    tags_by_cat[cat_name] = tags
                    for t in tags:
                        all_categorized.add(t)
            remaining = [t for t in r.get('tags', []) if t not in all_categorized]
            uncategorized = []
            # R34 grouping priority: response tag_info → DB cross-ref → prefix heuristic → uncategorized.
            r34_type_lookup = (
                _normalize_r34_tag_info(r.get('tag_info'))
                if site_key == 'rule34' else {}
            )
            for t in remaining:
                if t in r34_type_lookup:
                    raw = r34_type_lookup[t]
                    cat = _R34_TAG_INFO_MAP.get(raw.strip().lower(), 'uncategorized') if isinstance(raw, str) else 'uncategorized'
                    if cat == 'uncategorized':
                        uncategorized.append(t)
                    else:
                        tags_by_cat.setdefault(cat, []).append(t)
                    continue
                db_cat = db_cat_map.get(t)
                # Rule34 namespace prefix heuristic (mirrors database._categorize_r34_tag):
                # 'artist:x' → artist, 'character:y' → character, 'series:z' → copyright,
                # even without a DB record. Unknown prefixes stay uncategorized.
                if not db_cat and isinstance(t, str) and ':' in t:
                    db_cat = _R34_CAT_PREFIXES.get(t.split(':', 1)[0].lower())
                if db_cat:
                    tags_by_cat.setdefault(db_cat, []).append(t)
                else:
                    uncategorized.append(t)
            if uncategorized:
                tags_by_cat['uncategorized'] = uncategorized
            r['tags_by_category'] = tags_by_cat
            all_tags_text = ' '.join(
                str(t) for t in (r.get('tags', []) if isinstance(r.get('tags', []), list) else [r.get('tags', '')])
            ).lower()
            r['is_ai_generated'] = any(p in all_tags_text for p in _AI_TAG_PATTERNS)
            if site_key == 'danbooru':
                artists = r.get('tag_artist') or []
                r['author'] = artists[0] if artists else ''
                r.setdefault('created_at', '')
            elif site_key == 'rule34':
                owner = r.get('owner', '')
                if owner:
                    r['author'] = owner
                else:
                    tags = r.get('tags', [])
                    author = ''
                    for tag in tags:
                        if isinstance(tag, str) and tag.startswith('author:'):
                            author = tag[len('author:'):].strip()
                            break
                    r['author'] = author
                r.setdefault('created_at', '')
            elif site_key == 'nhentai':
                artist_tags = r.get('tag_artist') or []
                if artist_tags:
                    r['author'] = artist_tags[0] if isinstance(artist_tags, list) else str(artist_tags)
                else:
                    tags = r.get('tags', [])
                    author = ''
                    for tag in tags:
                        if isinstance(tag, str) and tag.startswith('artist:'):
                            author = tag.split(':', 1)[1].strip()
                            break
                    r['author'] = author
                r.setdefault('created_at', '')
            else:
                r.setdefault('author', '')
                r.setdefault('created_at', '')
    log.debug('[ContentSearch] done', query=q, total=total, sites=list(results.keys()))
    for site_key, site_data in results.items():
        log.debug(
            '[ContentSearch] response: items',
            site_key=site_key,
            count=len(site_data.get('results', [])),
            total=site_data.get('total', 0),
        )
    # ── Own files first ──
    # The buckets arrive in fan-out order (every remote site, then the library),
    # and the client renders the one merged page by bucket order. For the two
    # answers the library is the POINT of — `video`, `photo` — that put 100 R34
    # posts above the owner's own 85 videos, which is the complaint the library
    # bucket was added to fix. The pill order already says "library first", so the
    # payload says the same.
    if LOCAL_LIBRARY_SOURCE in results:
        results = {LOCAL_LIBRARY_SOURCE: results[LOCAL_LIBRARY_SOURCE], **results}

    resp = {'results': results, 'total': total, 'cat_colors': cat_colors}
    if nh_key_warning:
        resp['nhentai_warning'] = True
    return JSONResponse(
        content=resp,
        headers={
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
        },
    )
