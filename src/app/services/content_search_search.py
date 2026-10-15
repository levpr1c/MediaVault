"""Content-search search operations — extracted from routes/content_search.py.

Parallel search across selected sites (Rule34/Danbooru/NHentai/E-Hentai/
JoyReactor/plugins/booru clients) plus the JoyReactor GraphQL search helper.
No route handlers here — only callable operations.
"""

import asyncio
import contextlib
import time

from fastapi.responses import JSONResponse
from sqlalchemy import text

from ..config import load_settings
from ..database import _R34_CAT_PREFIXES, _R34_TAG_INFO_MAP, _normalize_r34_tag_info, get_async_session
from ..helpers import log_debug, log_debug_red
from ..services.booru_client import BooruClientFactory
from ..services.content_search_joyreactor import search_joyreactor
from ..state import spawn_task
from ..tasks.content_search_jr import _prefetch_jr_pages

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
    log_debug_red('[ContentSearch] api_content_search: query="%s" page=%d sites=%s filter_ai=%d',
                  q, page, sites_param, filter_ai)
    if not q:
        log_debug_red('[ContentSearch] api_content_search: empty query, returning 400')
        return JSONResponse(status_code=400, content={'error': 'no query'})

    # Аналитика: тип поиска — детерминированное правило. Один тег без
    # пробелов (или запрос с namespace ':') считается tag-поиском,
    # многословный запрос — text-поиском.
    from ..services import metrics
    search_type = 'tag' if (':' in q or ' ' not in q.strip()) else 'text'
    metrics.searches_total.labels(source=sites_param, type=search_type).inc()

    from backends import search_tags
    site_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'eh': 'ehentai', 'jr': 'joyreactor'}
    booru_site_map = {'realbooru': 'realbooru', 'gelbooru': 'gelbooru', 'e621': 'e621'}

    plugin_site_map = {}
    pm = getattr(request.app.state, 'plugin_manager', None)
    loaded_plugins = getattr(request.app.state, 'plugins_loaded', {})
    if pm:
        _loaded = pm.list_loaded()
        for info in _loaded:
            if 'search' not in info.get('methods', []):
                continue
            instance = loaded_plugins.get(info['name'])
            instance_meta = {}
            if instance and hasattr(instance, 'get_metadata'):
                with contextlib.suppress(Exception):
                    instance_meta = instance.get_metadata()
            meta = {**info['metadata'], **instance_meta}
            search_sites = meta.get('search_sites', []) or [info['name']]
            if instance and hasattr(instance, 'search'):
                for sid in search_sites:
                    plugin_site_map[sid] = instance

    requested_sites = sites_param.split(',') if sites_param else []
    standard_sites = [site_map[s] for s in requested_sites if s in site_map]
    booru_sites = [s for s in requested_sites if s in booru_site_map]
    plugin_sites = [s for s in requested_sites if s in plugin_site_map]

    results = {}
    total = 0
    log_debug_red('[ContentSearch] api_content_search: query="%s" page=%d filter_ai=%d', q, page, filter_ai)
    log_debug_red('[ContentSearch] api_content_search: standard=%s booru=%s plugin=%s', standard_sites, booru_sites, plugin_sites)
    settings = load_settings()
    nh_has_key = bool(settings.get('credentials', {}).get('nhentai', {}).get('key', ''))
    nh_key_warning = False
    if 'nhentai' in standard_sites:
        fb = settings.get('fetch_backend', {})
        nh_backend = fb.get('nhentai') or 'api_raw'
        if nh_backend == 'api_raw':
            log_debug('[NHentai] using api_raw backend (public API v2)')
        log_debug('[NHentai] key_exists=%s backend=%s', nh_has_key, nh_backend)
        log_debug_red('[ContentSearch] nhentai: key=%s backend=%s', nh_has_key, nh_backend)

    # Исключаем joyreactor из пула — обрабатывается отдельно (GraphQL)
    standard_for_pool = [s for s in standard_sites if s != 'joyreactor']
    if standard_for_pool:
        log_debug_red('[ContentSearch] pool search: sites=%s query="%s" page=%d', standard_for_pool, q, page)
        def _make_timed_search(src, query, page, settings):
            async def _search():
                t0 = time.monotonic()
                try:
                    result = await search_tags(src, query, page, settings)
                    dt = time.monotonic() - t0
                    log_debug('[ContentSearch] timing source=%s dt=%.2fs', src, dt)
                    return result
                except Exception as e:
                    dt = time.monotonic() - t0
                    log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', src, dt, e)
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
                log_debug('[NHentai] searching: query="%s" page=%d key_exists=%s', site_q, page, nh_has_key)
            log_debug_red('[ContentSearch] pool: launching search_tags(%s, "%s", page=%d)', s, site_q, page)
            coros[s] = _make_timed_search(s, site_q, page, settings)()
        results_list = await asyncio.gather(*coros.values(), return_exceptions=True)
        for s, result in zip(coros.keys(), results_list):
            if isinstance(result, Exception):
                results[s] = {'results': [], 'total': 0}
                log_debug_red('[ContentSearch] pool %s ERROR: %s', s, result)
                if s == 'nhentai':
                    log_debug_red('[NHentai] search ERROR: %s', result)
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
                log_debug_red('[ContentSearch] pool %s: %d results total=%d', s, n, results[s].get('total', n))
                if s == 'nhentai':
                    log_debug('[NHentai] response: %d results total=%d', n, results[s].get('total', n))
                log_debug('[ContentSearch API] %s: %d results', s, n)

    # Booru clients: Realbooru, Gelbooru, E621
    if booru_sites:
        log_debug_red('[ContentSearch] booru search: sites=%s query="%s" page=%d', booru_sites, q, page)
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
                log_debug_red('[ContentSearch] booru %s: no client available, skipping', site_key)
                continue
            t0 = time.monotonic()
            try:
                log_debug_red('[ContentSearch] booru %s: searching query="%s" page=%d', site_key, site_q, page)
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
                log_debug('[ContentSearch] timing source=%s dt=%.2fs', site_key, dt)
                log_debug_red('[ContentSearch] booru %s: %d results total=%d', site_key, len(mapped), results[site_key]['total'])
            except Exception as e:
                dt = time.monotonic() - t0
                log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', site_key, dt, e)
                results[site_key] = {'results': [], 'total': 0}
                log_debug_red('[ContentSearch] booru %s ERROR: %s', site_key, e)

    if 'joyreactor' in standard_sites:
        log_debug_red('[ContentSearch] joyreactor: searching query="%s" page=%d', q, page)
        t0 = time.monotonic()
        try:
            results['joyreactor'] = await search_joyreactor(q, page, settings)
            total += results['joyreactor'].get('total', 0)
            jr_count = len(results['joyreactor'].get('results', []))
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=joyreactor dt=%.2fs', dt)
            log_debug_red('[ContentSearch] joyreactor: %d results total=%d', jr_count, results['joyreactor'].get('total', 0))
        except Exception as e:
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=joyreactor dt=%.2fs ERROR=%s', dt, e)
            results['joyreactor'] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch] joyreactor ERROR: %s', e)

    # ── Background prefetch of JoyReactor gallery pages ──
    jr_data = results.get('joyreactor', {})
    jr_results_list = jr_data.get('results', [])
    if jr_results_list and settings.get('prefetch_jr_gallery', True):
        jr_post_ids = [r.get('id', '') for r in jr_results_list if r.get('id', '')]
        if jr_post_ids:
            log_debug_red('[ContentSearch] launching JR prefetch for %d posts', len(jr_post_ids))
            spawn_task('content-search-jr-prefetch', _prefetch_jr_pages(jr_post_ids, settings))

    for s in plugin_sites:
        instance = plugin_site_map[s]
        log_debug_red('[ContentSearch] plugin %s: searching query="%s" page=%d', s, q, page)
        t0 = time.monotonic()
        try:
            plugin_results = instance.search(q, page=page)
            raw = plugin_results.get('results', [])
            results[s] = {
                'results': [
                    {
                        **r,
                        '_source': s,
                        '_sourceUrl': r.get('url', ''),
                        'file_url': r.get('file_url', r.get('url', '')),
                        'preview_url': r.get('preview_url', r.get('thumbnail', '')),
                    }
                    for r in raw
                ],
                'total': plugin_results.get('total', 0),
            }
            total += results[s]['total']
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=%s dt=%.2fs', s, dt)
            log_debug_red('[ContentSearch] plugin %s: %d results total=%d', s, results[s]['total'], results[s]['total'])
        except Exception as e:
            dt = time.monotonic() - t0
            log_debug('[ContentSearch] timing source=%s dt=%.2fs ERROR=%s', s, dt, e)
            results[s] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch] plugin %s ERROR: %s', s, e)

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
    log_debug_red('[ContentSearch] done: query="%s" total=%d sites=%s', q, total, list(results.keys()))
    for site_key, site_data in results.items():
        log_debug_red('[ContentSearch] response %s: %d items total=%d', site_key, len(site_data.get('results', [])), site_data.get('total', 0))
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
