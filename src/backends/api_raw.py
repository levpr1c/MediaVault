"""Native API backends for Rule34, Danbooru, NHentai."""
import asyncio
from urllib.parse import quote

import httpx
from lxml import etree as _etree

from app.config import BACKEND_REQUEST_TIMEOUT, HTTP_TIMEOUT_MEDIUM, HTTP_TIMEOUT_SHORT, UA, proxy_client_kwargs
from app.logging_setup import get_logger

log = get_logger(__name__)


def _parse_untrusted_xml(raw: bytes):
    """Parse a booru XML body with DTDs and entity expansion refused.

    The bytes are whatever `rule34.xxx` returned — untrusted. The stdlib parser
    expands internal entities, so an `<!ENTITY>` bomb in a hostile or broken
    response would burn CPU/memory inside the request handler. Here
    `resolve_entities=False` means nothing is ever expanded, `no_network` +
    `load_dtd=False` mean no external DTD is fetched, `huge_tree=False` keeps the
    default size/depth caps, and a document carrying a DTD at all (the only
    place `<!ENTITY>` may live) is rejected after the cheap, unexpanded parse.
    """
    parser = _etree.XMLParser(
        resolve_entities=False, no_network=True, load_dtd=False, huge_tree=False
    )
    root = _etree.fromstring(raw, parser=parser)
    if root.getroottree().docinfo.doctype:
        raise ValueError('xml: DTD is not accepted')
    return root


API_DELAY = 1.0
_RETRY_BACKOFF_SEC = 2.0
"""Delay before retrying a failed request. Every HTTP retry waits this long,
multiplied by the attempt number. Without it a retry is a burst: an HTTP 429 is
a normal response rather than an exception, so it used to skip the exception
branch's 1 s sleep entirely and re-fire instantly, which is what drove a scan
from 5.29 files/s to 0.04 files/s while the rate-limit debt compounded."""

class ApiRawBackend:

    @staticmethod
    def _parse_r34_tag_info(tag_info):
        """Normalize Rule34 `tag_info` payload to {tag_name: type_string}.

        Wire shape: [{"tag": str, "type": str, "count": int}]. The `type`
        vocabulary is strings only: {tag, artist, character, copyright,
        metadata}. Non-dict entries and non-string name/type pairs are
        skipped — never invent int ids, never use rule34Py's internal enum.
        """
        result = {}
        if not isinstance(tag_info, list):
            return result
        for entry in tag_info:
            if not isinstance(entry, dict):
                continue
            name = entry.get('tag')
            typ = entry.get('type')
            if isinstance(name, str) and isinstance(typ, str) and name and typ:
                result[name] = typ
        return result

    @staticmethod
    def _creds(site, settings):
        return settings.get('credentials', {}).get(site, {})

    def is_available(self, settings=None):
        """Cheap, non-blocking availability probe (F-33).

        True if at least one credential-requiring site (rule34/danbooru) has its
        API credentials configured. Network-free — never blocks the status
        endpoint. nhentai/ehentai need no credentials, so their reachability is
        not part of this signal.
        """
        creds = (settings or {}).get('credentials', {})
        r34 = creds.get('rule34', {})
        if r34.get('uid') and r34.get('key'):
            return True
        db = creds.get('danbooru', {})
        if db.get('login') and db.get('key'):
            return True
        return False

    async def fetch(self, site, md5, settings):
        if site == 'rule34':
            c = self._creds('rule34', settings)
            return await self._fetch_rule34(md5, c.get('uid', ''), c.get('key', ''))
        elif site == 'danbooru':
            c = self._creds('danbooru', settings)
            return await self._fetch_danbooru(md5, c.get('login', ''), c.get('key', ''))
        elif site == 'nhentai':
            return await self._fetch_nhentai(md5, settings)
        elif site == 'ehentai':
            return await self._fetch_ehentai(md5, settings)
        return {'tags': [], 'file_url': '', 'preview_url': ''}

    async def _fetch_rule34(self, md5, uid, key):
        if not uid or not key:
            log.debug('[Rule34] fetch', md5=md5, uid='MISSING', key_state='MISSING')
            return {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}
        log.debug('[Rule34] fetch', md5=md5, uid='SET', key_state='SET')
        url = f'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&limit=1&tags=md5:{md5}&user_id={uid}&api_key={key}&fields=tag_info'
        last_error = None  # None = the last attempt was a clean "no such post"
        async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
            for attempt in range(3):
                try:
                    r = await client.get(url, headers={'User-Agent': UA}, timeout=BACKEND_REQUEST_TIMEOUT)
                    log.debug(
                        '[Rule34] fetch',
                        attempt=attempt,
                        status=r.status_code,
                        response_len=len(r.text),
                    )
                    if r.status_code == 200:
                        # Rule34 answers a miss with a BLANK 200, not with [].
                        # Measured byte-identical to an all-zero md5 probe. Treating
                        # it as a failure withheld the verdict forever, so ~30% of a
                        # scan run's "unreachable" files could never resolve.
                        if r.text.strip():
                            data = r.json()
                            if data:
                                tags = data[0].get('tags', '').split()
                                file_url = data[0].get('file_url', '')
                                log.debug(
                                    '[Rule34] fetch: success',
                                    count=len(tags),
                                    file_url='YES' if file_url else 'NO',
                                )
                                return {'tags': tags,
                                        'file_url': file_url,
                                        'preview_url': data[0].get('preview_url', ''),
                                        'tag_info': self._parse_r34_tag_info(data[0].get('tag_info', [])),
                                        'post_id': str(data[0].get('id', '') or ''),
                                        # rule34's DAPI has NO created_at field at all
                                        # (measured against the live API: the JSON and
                                        # XML payloads both omit it). `change` is the only
                                        # date it serves — last-modified, which for a post
                                        # that was never edited IS its upload time.
                                        'changed_at': data[0].get('change'),
                                        'created_at': data[0].get('created_at', '')}
                        last_error = None
                    else:
                        last_error = f'http_{r.status_code}'
                        log.error(
                            '[Rule34] fetch FAILED',
                            md5=md5,
                            attempt=attempt,
                            last_error=last_error,
                            body_preview=r.text[:200],
                        )
                        if r.status_code == 429:
                            break  # the server said stop; re-asking now is what built the debt
                        if attempt < 2:
                            await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
                except Exception as e:
                    last_error = 'exception'
                    log.error('[Rule34] fetch FAILED: exception', md5=md5, attempt=attempt, error=e)
                    log.debug('[Rule34] fetch: exception', attempt=attempt, error=e)
                    if attempt < 2:
                        await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
        log.debug('[Rule34] fetch: FAILED after 3 attempts')
        log.error('[Rule34] fetch FAILED after 3 attempts', md5=md5, last=last_error or 'no_post')
        return {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}, 'error': last_error}

    async def _fetch_rule34_by_id(self, post_id, uid, key):
        if not uid or not key or not post_id or not str(post_id).isdigit():
            log.debug(
                '[Rule34] fetch-by-id',
                post_id=post_id,
                uid='MISSING' if not uid else 'SET',
                key_state='MISSING' if not key else 'SET',
            )
            return {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}}
        log.debug('[Rule34] fetch-by-id', post_id=post_id, uid='SET', key_state='SET')
        url = f'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&limit=1&id={post_id}&user_id={uid}&api_key={key}&fields=tag_info'
        last_error = None  # None = the last attempt was a clean "no such post"
        async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
            for attempt in range(3):
                try:
                    r = await client.get(url, headers={'User-Agent': UA}, timeout=BACKEND_REQUEST_TIMEOUT)
                    log.debug(
                        '[Rule34] fetch-by-id',
                        attempt=attempt,
                        status=r.status_code,
                        response_len=len(r.text),
                    )
                    if r.status_code == 200 and r.text.strip():
                        data = r.json()
                        if data:
                            tags = data[0].get('tags', '').split()
                            file_url = data[0].get('file_url', '')
                            log.debug(
                                '[Rule34] fetch-by-id: success',
                                count=len(tags),
                                file_url='YES' if file_url else 'NO',
                            )
                            return {'tags': tags,
                                    'file_url': file_url,
                                    'preview_url': data[0].get('preview_url', ''),
                                    'tag_info': self._parse_r34_tag_info(data[0].get('tag_info', [])),
                                    'post_id': str(data[0].get('id', '') or ''),
                                    # Same measurement as `_fetch_rule34`: no
                                    # `created_at` on rule34, `change` is the only date.
                                    'changed_at': data[0].get('change'),
                                    'created_at': data[0].get('created_at', '')}
                        last_error = None
                    else:
                        last_error = 'empty_body' if r.status_code == 200 else f'http_{r.status_code}'
                        log.error(
                            '[Rule34] fetch-by-id FAILED',
                            post_id=post_id,
                            attempt=attempt,
                            last_error=last_error,
                            body_preview=r.text[:200],
                        )
                        if r.status_code == 429:
                            break  # the server said stop; re-asking now is what built the debt
                        if attempt < 2:
                            await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
                except Exception as e:
                    last_error = 'exception'
                    log.error(
                        '[Rule34] fetch-by-id FAILED: exception',
                        post_id=post_id,
                        attempt=attempt,
                        error=e,
                    )
                    log.debug('[Rule34] fetch-by-id: exception', attempt=attempt, error=e)
                    if attempt < 2:
                        await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
        log.debug('[Rule34] fetch-by-id: FAILED after 3 attempts')
        log.error(
            '[Rule34] fetch-by-id FAILED after 3 attempts',
            post_id=post_id,
            last=last_error or 'no_post',
        )
        return {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}, 'error': last_error}

    async def _fetch_danbooru(self, md5, login, api_key):
        url = f'https://danbooru.donmai.us/posts.json?limit=1&tags=md5:{md5}'
        if login and api_key:
            url += f'&login={quote(login)}&api_key={quote(api_key)}'
        headers = {'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': 'en-US,en;q=0.9'}
        log.debug(
            '[Danbooru] fetch',
            md5=md5,
            login='SET' if login else 'MISSING',
            api_key_state='SET' if api_key else 'MISSING',
            auth='YES' if login and api_key else 'NO',
        )
        last_error = None  # None = the last attempt was a clean "no such post"
        async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
            for attempt in range(3):
                try:
                    r = await client.get(url, headers=headers, timeout=BACKEND_REQUEST_TIMEOUT)
                    log.debug(
                        '[Danbooru] fetch',
                        attempt=attempt,
                        status=r.status_code,
                        response_len=len(r.text),
                    )
                    if r.status_code == 200 and r.text.strip():
                        data = r.json()
                        if data:
                            p = data[0]
                            fu = p.get('file_url', '')
                            tags = p.get('tag_string', '').split()
                            log.debug(
                                '[Danbooru] fetch: success',
                                count=len(tags),
                                file_url='YES' if fu else 'NO',
                            )
                            return {'tags': tags,
                                    'tag_general': (p.get('tag_string_general') or '').split(),
                                    'tag_artist': (p.get('tag_string_artist') or '').split(),
                                    'tag_character': (p.get('tag_string_character') or '').split(),
                                    'tag_copyright': (p.get('tag_string_copyright') or '').split(),
                                    'tag_meta': (p.get('tag_string_meta') or '').split(),
                                    'file_url': fu,
                                    'large_file_url': p.get('large_file_url', '') or fu,
                                    'preview_file_url': p.get('preview_file_url', '') or fu.replace('/original/', '/preview/'),
                                    'post_id': str(p.get('id', '') or ''),
                                    'created_at': p.get('created_at', ''),
                                    'source': 'danbooru'}
                        last_error = None
                    elif r.status_code == 401:
                        log.debug('[Danbooru] fetch: HTTP 401 with auth, retrying without')
                        retry_url = f'https://danbooru.donmai.us/posts.json?limit=1&tags=md5:{md5}'
                        r = await client.get(retry_url, headers=headers, timeout=BACKEND_REQUEST_TIMEOUT)
                        log.debug(
                            '[Danbooru] fetch: retry',
                            status=r.status_code,
                            response_len=len(r.text),
                        )
                        if r.status_code == 200 and r.text.strip():
                            data = r.json()
                            if data:
                                p = data[0]
                                fu = p.get('file_url', '')
                                tags = p.get('tag_string', '').split()
                                log.debug(
                                    '[Danbooru] fetch: retry success',
                                    count=len(tags),
                                    file_url='YES' if fu else 'NO',
                                )
                                return {'tags': tags,
                                        'tag_general': (p.get('tag_string_general') or '').split(),
                                        'tag_artist': (p.get('tag_string_artist') or '').split(),
                                        'tag_character': (p.get('tag_string_character') or '').split(),
                                        'tag_copyright': (p.get('tag_string_copyright') or '').split(),
                                        'tag_meta': (p.get('tag_string_meta') or '').split(),
                                        'file_url': fu,
                                        'large_file_url': p.get('large_file_url', '') or fu,
                                        'preview_file_url': p.get('preview_file_url', '') or fu.replace('/original/', '/preview/'),
                                        'post_id': str(p.get('id', '') or ''),
                                        'created_at': p.get('created_at', ''),
                                        'source': 'danbooru'}
                            last_error = None
                        else:
                            last_error = 'empty_body' if r.status_code == 200 else f'http_{r.status_code}'
                            log.debug(
                                '[Danbooru] fetch: retry HTTP',
                                status_code=r.status_code,
                                body_preview=r.text[:200],
                            )
                            log.error(
                                '[Danbooru] fetch FAILED: auth rejected, retry got',
                                md5=md5,
                                attempt=attempt,
                                last_error=last_error,
                                body_preview=r.text[:200],
                            )
                            if r.status_code == 429:
                                break  # the server said stop; re-asking now is what built the debt
                            if attempt < 2:
                                await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
                    else:
                        last_error = 'empty_body' if r.status_code == 200 else f'http_{r.status_code}'
                        log.debug(
                            '[Danbooru] fetch: HTTP',
                            status_code=r.status_code,
                            body_preview=r.text[:200],
                        )
                        log.error(
                            '[Danbooru] fetch FAILED',
                            md5=md5,
                            attempt=attempt,
                            last_error=last_error,
                            body_preview=r.text[:200],
                        )
                        if r.status_code == 429:
                            break  # the server said stop; re-asking now is what built the debt
                        if attempt < 2:
                            await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
                except Exception as e:
                    last_error = 'exception'
                    log.error(
                        '[Danbooru] fetch FAILED: exception',
                        md5=md5,
                        attempt=attempt,
                        error=e,
                    )
                    log.debug('[Danbooru] fetch: exception', attempt=attempt, error=e)
                    if attempt < 2:
                        await asyncio.sleep(_RETRY_BACKOFF_SEC * (attempt + 1))
        log.debug('[Danbooru] fetch: FAILED after 3 attempts')
        log.error('[Danbooru] fetch FAILED after 3 attempts', md5=md5, last=last_error or 'no_post')
        return {'tags': [], 'tag_general': [], 'tag_artist': [], 'tag_character': [],
                'tag_copyright': [], 'tag_meta': [], 'file_url': '', 'large_file_url': '', 'preview_file_url': '',
                'source': 'danbooru', 'error': last_error}

    async def _fetch_ehentai(self, gid_token, settings):
        """E-Hentai gallery metadata via official API (gdata method).
        Input format: 'gallery_id:gallery_token' or just 'gallery_id'.
        """
        if not gid_token or ':' not in gid_token:
            return {'tags': [], 'file_url': '', 'preview_url': ''}
        parts = gid_token.split(':', 1)
        gid = parts[0].strip()
        token = parts[1].strip()
        if not gid.isdigit() or not token:
            return {'tags': [], 'file_url': '', 'preview_url': ''}
        log.debug('[EHentai] fetch', gid_token=gid_token)
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.post(
                    'https://api.e-hentai.org/api.php',
                    json={'method': 'gdata', 'gidlist': [[int(gid), token]], 'namespace': 1},
                    headers={'User-Agent': UA},
                    timeout=BACKEND_REQUEST_TIMEOUT
                )
            if r.status_code != 200:
                log.debug('[EHentai] fetch: HTTP', status_code=r.status_code)
                return {'tags': [], 'file_url': '', 'preview_url': ''}
            d = r.json()
            glist = d.get('gmetadata', [])
            if not glist:
                log.debug('[EHentai] fetch: HTTP, no gmetadata', status_code=r.status_code)
                return {'tags': [], 'file_url': '', 'preview_url': ''}
            g = glist[0]
            tags_raw = g.get('tags', [])
            tags = []
            for t in tags_raw:
                if ':' in t:
                    tags.append(t.split(':', 1)[1])
                else:
                    tags.append(t)
            title = g.get('title', '')
            log.debug('[EHentai] fetch: success', count=len(tags), title=title)
            return {
                'tags': tags,
                'tags_raw': tags_raw,
                'title': title,
                'title_jpn': g.get('title_jpn', ''),
                'category': g.get('category', ''),
                'thumb': g.get('thumb', ''),
                'file_count': int(g.get('filecount', 0) or 0),
                'file_url': g.get('thumb', ''),
                'preview_url': g.get('thumb', ''),
                'rating': g.get('rating', ''),
                'uploader': g.get('uploader', ''),
            }
        except Exception as e:
            log.debug('[EHentai] fetch exception', error=e)
        log.debug('[EHentai] fetch: FAILED')
        return {'tags': [], 'file_url': '', 'preview_url': ''}

    async def search_ehentai_gdata(self, queries, settings=None):
        """Batch gallery metadata lookup via gdata API.
        queries: list of (gid, token) tuples.
        Returns list of gallery dicts (max 25 per call).
        """
        if not queries:
            return []
        log.debug('[EHentai] gdata: queries', count=len(queries))
        batches = [queries[i:i+25] for i in range(0, len(queries), 25)]
        results = []
        async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
            for batch in batches:
                try:
                    r = await client.post(
                        'https://api.e-hentai.org/api.php',
                        json={'method': 'gdata', 'gidlist': batch, 'namespace': 1},
                        headers={'User-Agent': UA},
                        timeout=BACKEND_REQUEST_TIMEOUT
                    )
                    if r.status_code == 200:
                        results.extend(r.json().get('gmetadata', []))
                except Exception as e:
                    log.debug('[EHentai] gdata batch exception', error=e)
        log.debug('[EHentai] gdata: results', count=len(results))
        return results

    async def _fetch_nhentai(self, gid, settings):
        """NHentai gallery lookup by ID (v2 API). Returns full metadata with categorized tags + page URLs."""
        log.debug('[NHentai] fetch', gid=gid)
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.get(
                    f'https://nhentai.net/api/v2/galleries/{gid}',
                    headers={'User-Agent': UA},
                    timeout=BACKEND_REQUEST_TIMEOUT
                )
            log.debug('[NHentai] fetch: HTTP', status_code=r.status_code, response_len=len(r.text))
            if r.status_code == 200:
                d = r.json()
                media_id = d.get('media_id')
                # Tags with categories
                tags = d.get('tags', [])
                tag_artist = []
                tag_character = []
                tag_copyright = []
                tag_general = []
                tag_language = []
                tag_category = []
                flat_tags = []
                for t in tags:
                    name = t.get('name', '')
                    if not name:
                        continue
                    flat_tags.append(name)
                    ttype = t.get('type', '')
                    if ttype == 'artist':
                        tag_artist.append(name)
                    elif ttype == 'character':
                        tag_character.append(name)
                    elif ttype == 'parody':
                        tag_copyright.append(name)
                    elif ttype == 'language':
                        tag_language.append(name)
                    elif ttype == 'category':
                        tag_category.append(name)
                    else:
                        tag_general.append(name)
                # Page URLs + dimensions from pages array (v2 API: pages carry width/height)
                pages = d.get('pages', [])
                images = d.get('images', [])
                page_urls = []
                page_sizes = []
                for p in pages:
                    path = p.get('path', '')
                    if not path:
                        continue
                    page_urls.append(f"https://i.nhentai.net/{path}")
                    w = p.get('width')
                    h = p.get('height')
                    if w is None or h is None:
                        # Fallback: images[] entries carry dimensions as {t: {w, h}}
                        img_sizes = {}
                        for img in images:
                            if img.get('path') == path:
                                img_sizes = img.get('t', {}) or {}
                                break
                        if w is None:
                            w = img_sizes.get('w')
                        if h is None:
                            h = img_sizes.get('h')
                    page_sizes.append({'w': w, 'h': h})
                # Cover/thumbnail from relative paths
                cover_path = d.get('cover', {}).get('path', '')
                thumb_path = d.get('thumbnail', {}).get('path', '')
                title = d.get('title', {}).get('english', '') or d.get('title', {}).get('pretty', '')
                log.debug('[NHentai] fetch: success', count=len(flat_tags), title=title)
                return {
                    'id': d.get('id'),
                    'title': title,
                    'media_id': str(media_id) if media_id else '',
                    'tags': flat_tags,
                    'tag_artist': tag_artist,
                    'tag_character': tag_character,
                    'tag_copyright': tag_copyright,
                    'tag_general': tag_general,
                    'tag_language': tag_language,
                    'tag_category': tag_category,
                    'num_pages': d.get('num_pages', 0),
                    'file_url': f"https://i.nhentai.net/{cover_path}" if cover_path else '',
                    'preview_url': f"https://t.nhentai.net/{thumb_path}" if thumb_path else '',
                    'page_urls': page_urls,
                    'page_sizes': page_sizes,
                }
        except Exception as e:
            log.debug('[NHentai] fetch exception', error=e)
        return {'tags': [], 'file_url': '', 'preview_url': ''}

    async def _search_nhentai(self, query, page, settings):
        """NHentai search via v2 JSON API (public, no key needed).

        Search API returns simplified results with relative thumbnail paths.
        Tags are resolved from tag_ids via a batch /api/v2/tags/ids call;
        full page metadata still requires fetch_gallery per item.

        If query is purely numeric, treat it as a gallery ID lookup
        via _fetch_nhentai() instead of a search.
        """
        q = query.strip()
        if q.isdigit():
            meta = await self._fetch_nhentai(q, settings)
            if meta and meta.get('media_id'):
                return {
                    'results': [{
                        'id': meta.get('id'),
                        'title': meta.get('title', ''),
                        'mid': meta.get('media_id', ''),
                        'thumbnail': meta.get('preview_url', ''),
                        'preview_url': meta.get('preview_url', ''),
                        'tags': meta.get('tags', []),
                        'tag_artist': meta.get('tag_artist', []),
                        'tag_character': meta.get('tag_character', []),
                        'tag_copyright': meta.get('tag_copyright', []),
                        'tag_general': meta.get('tag_general', []),
                        'tag_language': meta.get('tag_language', []),
                        'tag_category': meta.get('tag_category', []),
                        'pages': meta.get('num_pages', 0),
                    }],
                    'total': 1,
                }
            return {'results': [], 'total': 0}

        log.debug('[NHentai] search', query=query, page=page)
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.get(
                    'https://nhentai.net/api/v2/search',
                    params={'query': query, 'page': page, 'sort': 'popular'},
                    headers={'User-Agent': UA},
                    timeout=HTTP_TIMEOUT_MEDIUM
                )
            log.debug('[NHentai] search', status=r.status_code, response_len=len(r.text))
            if r.status_code != 200:
                return {'results': [], 'total': 0}
            d = r.json()
            galleries = d.get('result', [])
            # v2 search returns tag_ids (int[]) — batch-resolve via /api/v2/tags/ids, max 100/request (no N+1: search rate limit ~20/min)
            unique_ids = set()
            for g in galleries:
                unique_ids.update(g.get('tag_ids') or [])
            tag_map = {}
            if unique_ids:
                tag_map = await self._resolve_nhentai_tag_ids(sorted(unique_ids))
            results = []
            for g in galleries:
                tag_names = []
                tag_artist = []
                tag_character = []
                tag_copyright = []
                tag_general = []
                tag_language = []
                tag_category = []
                for tid in (g.get('tag_ids') or []):
                    entry = tag_map.get(tid)
                    if not entry:
                        continue
                    name = entry.get('name', '')
                    if not name:
                        continue
                    tag_names.append(name)
                    ttype = entry.get('type', '')
                    if ttype == 'artist':
                        tag_artist.append(name)
                    elif ttype == 'character':
                        tag_character.append(name)
                    elif ttype == 'parody':
                        tag_copyright.append(name)
                    elif ttype == 'language':
                        tag_language.append(name)
                    elif ttype == 'category':
                        tag_category.append(name)
                    else:
                        tag_general.append(name)
                mid = str(g.get('media_id', '') or '')
                thumb_rel = g.get('thumbnail', '')
                results.append({
                    'id': g.get('id'),
                    'title': g.get('english_title', '') or g.get('japanese_title', ''),
                    'mid': mid,
                    'thumbnail': f"https://t.nhentai.net/{thumb_rel}" if thumb_rel else '',
                    'preview_url': f"https://t.nhentai.net/{thumb_rel}" if thumb_rel else '',
                    'tags': tag_names,
                    'tag_artist': tag_artist,
                    'tag_character': tag_character,
                    'tag_copyright': tag_copyright,
                    'tag_general': tag_general,
                    'tag_language': tag_language,
                    'tag_category': tag_category,
                    'pages': g.get('num_pages', 0),
                })
            total = d.get('total', len(results))
            log.debug('[NHentai] search', status=r.status_code, results=len(results), total=total)
            return {'results': results, 'total': total}
        except Exception as e:
            log.debug('[NHentai] search exception', error=e)
        return {'results': [], 'total': 0}

    async def _resolve_nhentai_tag_ids(self, tag_ids):
        """Batch-resolve nhentai tag IDs to {id: {type, name}} via /api/v2/tags/ids.

        Chunked at 100 ids per request. On failure logs and returns an empty map —
        the caller falls back to results without tags (search must never crash).
        """
        tag_map = {}
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                for i in range(0, len(tag_ids), 100):
                    chunk = tag_ids[i:i + 100]
                    r = await client.get(
                        'https://nhentai.net/api/v2/tags/ids',
                        params={'ids': ','.join(str(t) for t in chunk)},
                        headers={'User-Agent': UA},
                        timeout=HTTP_TIMEOUT_MEDIUM
                    )
                    log.debug('[NHentai] tags/ids', status=r.status_code, ids=len(chunk))
                    if r.status_code == 200:
                        for entry in r.json():
                            if isinstance(entry, dict) and entry.get('id') is not None:
                                tag_map[entry['id']] = entry
        except Exception as e:
            log.debug('[NHentai] tags/ids exception', error=e)
        return tag_map

    async def search(self, site, query, page=1, settings=None):
        """Search for posts by tag/category/author query."""
        if site == 'rule34':
            return await self._search_rule34(query, page, settings)
        elif site == 'danbooru':
            return await self._search_danbooru(query, page, settings)
        elif site == 'nhentai':
            return await self._search_nhentai(query, page, settings)
        elif site == 'ehentai':
            # No search API — returns empty
            return {'results': [], 'total': 0}
        return {'results': [], 'total': 0}

    @staticmethod
    def _r34_search_int(value):
        try:
            return int(value or 0)
        except (TypeError, ValueError):
            return 0

    async def _rule34_count(self, query, uid, key):
        """Real result count for a query, via a 1-post XML probe.

        The XML index response carries `count`; the JSON one does not. Returns
        0 on any failure so callers keep whatever they already had.
        """
        url = (f'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index'
               f'&tags={quote(query)}&limit=1&pid=0'
               f'&user_id={uid}&api_key={key}')
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.get(url, headers={'User-Agent': UA}, timeout=HTTP_TIMEOUT_MEDIUM)
            if r.status_code != 200 or not r.text.strip():
                log.debug('[Rule34] count probe: HTTP', status_code=r.status_code)
                return 0
            if not r.text.lstrip().startswith('<'):
                # A JSON-ish body means the probe did not reach the XML endpoint.
                return 0
            return int(_parse_untrusted_xml(r.content).get('count', '0') or 0)
        except Exception as e:
            log.debug('[Rule34] count probe exception', error=e)
            return 0

    async def _search_rule34_json(self, query, pid, uid, key):
        """Keyed JSON search with per-post `tag_info` (mirrors `_fetch_rule34`).

        Returns {'results': [...], 'total': N} on success, None when the JSON
        path fails so the caller falls back to the legacy XML behavior
        byte-identically. `type` values stay verbatim wire strings — grouping
        is the card builder's job, never this method's.

        The JSON endpoint has NO count field, so `total` here is the size of
        this page (≤100). That made the frontend's page counter flip between
        the real count (XML path) and 100/limit (JSON path); `_search_rule34`
        now overrides it with `_rule34_count` on the first page.
        """
        url = (f'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1'
               f'&tags={quote(query)}&limit=100&pid={pid}'
               f'&user_id={uid}&api_key={key}&fields=tag_info')
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.get(url, headers={'User-Agent': UA}, timeout=HTTP_TIMEOUT_MEDIUM)
            if r.status_code != 200 or not r.text.strip():
                log.debug(
                    '[Rule34] search-json: HTTP, falling back to XML',
                    status_code=r.status_code,
                )
                return None
            data = r.json()
            if not isinstance(data, list) or not data:
                log.debug('[Rule34] search-json: empty/non-list payload, falling back to XML')
                return None
            results = []
            for p in data:
                if not isinstance(p, dict):
                    continue
                results.append({
                    'id': str(p.get('id', '')),
                    'tags': (p.get('tags', '') or '').split(),
                    'tag_info': self._parse_r34_tag_info(p.get('tag_info', [])),
                    'file_url': p.get('file_url', ''),
                    'preview_url': p.get('preview_url', ''),
                    'sample_url': p.get('sample_url', ''),
                    'width': self._r34_search_int(p.get('width', 0)),
                    'height': self._r34_search_int(p.get('height', 0)),
                    'score': self._r34_search_int(p.get('score', 0)),
                    'created_at': p.get('created_at', ''),
                    # Rule34's DAPI JSON sends NO `created_at` — its date field
                    # is `change` (last modified, epoch seconds; verified against
                    # the live API 2026-11-10). Consumers that need a date at all
                    # (the artist-feed walk, which must stop at a boundary) read
                    # it from here; dropping it made a whole page look undated.
                    'change': p.get('change', ''),
                    'owner': p.get('owner', ''),
                    'source': 'rule34',
                })
            total = len(results)
            log.debug('[Rule34] search-json', total=total, results=len(results))
            return {'results': results, 'total': total}
        except Exception as e:
            log.debug('[Rule34] search-json exception: falling back to XML', error=e)
            return None

    async def _search_rule34(self, query, page, settings):
        c = self._creds('rule34', settings or {})
        uid = c.get('uid', '')
        key = c.get('key', '')
        pid = page - 1
        log.debug(
            '[Rule34] search',
            query=query,
            page=page,
            uid='SET' if uid else 'MISSING',
            key_state='SET' if key else 'MISSING',
        )
        if uid and key:
            # Run the 1-post count probe ALONGSIDE the search so the real total
            # (which the JSON endpoint omits) costs no extra latency. Only the
            # first page's total is ever read by the UI.
            if pid == 0:
                json_result, count = await asyncio.gather(
                    self._search_rule34_json(query, pid, uid, key),
                    self._rule34_count(query, uid, key),
                )
            else:
                json_result, count = await self._search_rule34_json(query, pid, uid, key), 0
            if json_result is not None:
                json_result['total'] = max(json_result.get('total', 0), count)
                return json_result
        url = (f'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index'
               f'&tags={quote(query)}&limit=100&pid={pid}')
        if uid and key:
            url += f'&user_id={uid}&api_key={key}'
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                r = await client.get(url, headers={'User-Agent': UA}, timeout=HTTP_TIMEOUT_MEDIUM)
            if r.status_code == 200 and r.text.strip():
                root = _parse_untrusted_xml(r.content)
                total = int(root.get('count', '0'))
                posts = root.findall('post')
                results = []
                for p in posts:
                    results.append({
                        'id': p.get('id', ''),
                        'tags': (p.get('tags', '') or '').split(),
                        'file_url': p.get('file_url', ''),
                        'preview_url': p.get('preview_url', ''),
                        'sample_url': p.get('sample_url', ''),
                        'width': int(p.get('width', 0) or 0),
                        'height': int(p.get('height', 0) or 0),
                        'score': int(p.get('score', 0) or 0),
                        'created_at': p.get('created_at', ''),
                        'owner': p.get('owner', ''),
                        'source': 'rule34',
                    })
                log.debug(
                    '[Rule34] search',
                    status=r.status_code,
                    total=total,
                    results=len(results),
                )
                return {'results': results, 'total': total}
        except Exception as e:
            log.debug('[Rule34] search exception', error=e)
        return {'results': [], 'total': 0}

    async def _search_danbooru(self, query, page, settings):
        c = self._creds('danbooru', settings or {})
        login = c.get('login', '')
        api_key = c.get('key', '')
        log.debug(
            '[Danbooru] search',
            query=query,
            page=page,
            login='SET' if login else 'MISSING',
            api_key_state='SET' if api_key else 'MISSING',
        )
        url = f'https://danbooru.donmai.us/posts.json?tags={quote(query)}&limit=100&page={page}'
        if login and api_key:
            url += f'&login={quote(login)}&api_key={quote(api_key)}'
        for attempt in range(2):
            try:
                async with httpx.AsyncClient(**proxy_client_kwargs()) as client:
                    r = await client.get(url, headers={'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': 'en-US,en;q=0.9'}, timeout=HTTP_TIMEOUT_MEDIUM)
                    if r.status_code == 200 and r.text.strip():
                        posts = r.json()
                        if not posts:
                            return {'results': [], 'total': 0}
                        # Try x-total-count header; if missing or implausible, use /counts endpoint
                        total = len(posts)
                        hdr = r.headers.get('x-total-count')
                        if hdr and hdr.isdigit() and int(hdr) > total:
                            total = int(hdr)
                        else:
                            try:
                                counts_url = f'https://danbooru.donmai.us/counts/posts.json?tags={quote(query)}'
                                if login and api_key:
                                    counts_url += f'&login={quote(login)}&api_key={quote(api_key)}'
                                cr = await client.get(
                                    counts_url,
                                    headers={'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': 'en-US,en;q=0.9'}, timeout=HTTP_TIMEOUT_SHORT
                                )
                                if cr.status_code == 200:
                                    cd = cr.json()
                                    if isinstance(cd, dict) and 'counts' in cd:
                                        total = int(cd['counts'].get('posts', total))
                                    elif isinstance(cd, (int, float)):
                                        total = int(cd)
                            except Exception:
                                log.debug('[Danbooru] search: counts endpoint failed')
                                pass
                        results = []
                        for p in posts:
                            fu = p.get('file_url', '')
                            preview_url = p.get('preview_file_url', '')
                            if not preview_url and fu:
                                preview_url = fu.replace('/original/', '/preview/')
                                dot = preview_url.rfind('.')
                                if dot >= 0:
                                    preview_url = preview_url[:dot] + '.jpg'
                            results.append({
                                'id': str(p.get('id', '')),
                                'tags': p.get('tag_string', '').split(),
                                'tag_artist': (p.get('tag_string_artist') or '').split(),
                                'tag_character': (p.get('tag_string_character') or '').split(),
                                'tag_copyright': (p.get('tag_string_copyright') or '').split(),
                                'tag_general': (p.get('tag_string_general') or '').split(),
                                'tag_meta': (p.get('tag_string_meta') or '').split(),
                                'file_url': fu,
                                'preview_url': preview_url,
                                'large_file_url': p.get('large_file_url', '') or fu,
                                'width': p.get('image_width', 0),
                                'height': p.get('image_height', 0),
                                'score': int(p.get('score', 0) or 0),
                                'created_at': p.get('created_at', ''),
                                'source': 'danbooru',
                            })
                        log.debug(
                            '[Danbooru] search',
                            status=r.status_code,
                            posts=len(posts),
                            total=total,
                        )
                        return {'results': results, 'total': total}
                    else:
                        log.debug(
                            '[Danbooru] search: HTTP',
                            status_code=r.status_code,
                            body=r.text[:200],
                        )
            except Exception as e:
                log.debug('[Danbooru] search: exception', attempt=attempt, error=e)
                if attempt < 1:
                    await asyncio.sleep(1)
        return {'results': [], 'total': 0}
