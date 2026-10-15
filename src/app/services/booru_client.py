"""Unified Booru API clients: Realbooru, Gelbooru, E621.

Используется в content_search.py для поиска по дополнительным сайтам.
Все клиенты возвращают единый формат: list[dict] с ключами
id, source, image_url, preview_url, tags, rating, width, height, created_at.

Rate limiting:
- Realbooru, Gelbooru: 1 req/sec
- E621: 2 req/sec (требует User-Agent)

E621: Basic auth (username:api_key), 30s timeout.
"""

import base64
import threading
import time

import httpx

from ..config import HTTP_TIMEOUT_MEDIUM, UA, resolve_proxy_url

# ── Rate limiter ────────────────────────────────────────────────────────────

class _RateLimiter:
    """Token-bucket rate limiter для HTTP запросов."""

    def __init__(self, requests_per_second: float):
        self._min_interval = 1.0 / max(requests_per_second, 0.1)
        self._lock = threading.Lock()
        self._last_request = 0.0

    def wait(self) -> None:
        with self._lock:
            now = time.monotonic()
            elapsed = now - self._last_request
            if elapsed < self._min_interval:
                time.sleep(self._min_interval - elapsed)
            self._last_request = time.monotonic()


# ── Singleton rate limiters ─────────────────────────────────────────────────

_rate_limiters: dict[str, _RateLimiter] = {}


def _get_rate_limiter(key: str, rps: float) -> _RateLimiter:
    if key not in _rate_limiters:
        _rate_limiters[key] = _RateLimiter(rps)
    return _rate_limiters[key]


# ── Base class ──────────────────────────────────────────────────────────────

class BooruClientBase:
    """Абстрактный базовый класс для Booru API клиентов."""

    SITE_KEY: str = ''
    BASE_URL: str = ''
    RATE_LIMIT_RPS: float = 1.0
    USER_AGENT: str = UA

    def __init__(self, credentials: dict | None = None):
        self._creds = credentials or {}
        self._limiter = _get_rate_limiter(self.SITE_KEY, self.RATE_LIMIT_RPS)

    def _get_headers(self) -> dict[str, str]:
        return {'User-Agent': self.USER_AGENT}

    def _request(self, url: str, params: dict | None = None,
                 headers: dict | None = None, timeout: float = HTTP_TIMEOUT_MEDIUM) -> httpx.Response:
        """Выполнить запрос с rate limiting и retry на 429."""
        merged_headers = {**self._get_headers(), **(headers or {})}
        self._limiter.wait()
        for attempt in range(3):
            try:
                r = httpx.get(url, params=params, headers=merged_headers, timeout=timeout,
                              proxy=resolve_proxy_url() or None, trust_env=True)
                if r.status_code == 429:
                    retry_after = int(r.headers.get('Retry-After', 5))
                    time.sleep(min(retry_after, 15))
                    self._limiter.wait()
                    continue
                if r.status_code in (403, 500, 502, 503, 504):
                    time.sleep(2 ** attempt)
                    self._limiter.wait()
                    continue
                return r
            except httpx.TimeoutException:
                if attempt < 2:
                    time.sleep(2 ** attempt)
                    continue
                raise
        # Should not reach here, but return last response
        return r  # type: ignore[possibly-undefined]

    def search(self, query: str, page: int = 1, limit: int = 100) -> dict:
        """Поиск постов. Возвращает {'results': list[dict], 'total': int}."""
        raise NotImplementedError

    def get_tags(self) -> list[dict]:
        """Получить список тегов. Возвращает list[dict]."""
        return []

    def get_tag_aliases(self) -> list[dict]:
        """Получить алиасы тегов (только E621). Возвращает list[dict]."""
        return []


# ── Realbooru ───────────────────────────────────────────────────────────────

class RealbooruClient(BooruClientBase):
    """Realbooru API клиент.

    API: GET /index.php?page=dapi&s=post&q=index&tags=...&pid=...&limit=...
    Ответ: JSON (с &json=1).
    """

    SITE_KEY = 'realbooru'
    BASE_URL = 'https://realbooru.com'
    RATE_LIMIT_RPS = 1.0

    def _parse_post(self, p: dict) -> dict:
        """Парсинг поста Realbooru в единый формат."""
        tags_raw = p.get('tags', '')
        tags = [t.strip() for t in tags_raw.split(',') if t.strip()]
        image_url = p.get('file_url', '') or p.get('directory', '') + '/' + p.get('image', '')
        preview_url = p.get('preview_url', '')
        rating_raw = (p.get('rating', '') or '').lower()
        rating_map = {'general': 'general', 'sensitive': 'sensitive',
                      'questionable': 'questionable', 'explicit': 'explicit'}
        rating = rating_map.get(rating_raw, rating_raw or 'general')
        return {
            'id': str(p.get('id', '')),
            'source': 'realbooru',
            'image_url': image_url,
            'preview_url': preview_url,
            'tags': tags,
            'rating': rating,
            'width': int(p.get('width', 0) or 0),
            'height': int(p.get('height', 0) or 0),
            'created_at': p.get('created_at', ''),
        }

    def search(self, query: str, page: int = 1, limit: int = 100) -> dict:
        params = {
            'page': 'dapi',
            's': 'post',
            'q': 'index',
            'tags': query,
            'pid': str(page),
            'limit': str(min(limit, 200)),
            'json': '1',
        }
        try:
            r = self._request(f'{self.BASE_URL}/index.php', params=params)
            if r.status_code != 200:
                return {'results': [], 'total': 0}
            data = r.json()
            posts = data if isinstance(data, list) else data.get('post', [])
            results = [self._parse_post(p) for p in posts]
            # Realbooru не возвращает total в JSON, используем count постов
            total = len(results)
            return {'results': results, 'total': total}
        except Exception:
            return {'results': [], 'total': 0}


# ── Gelbooru ────────────────────────────────────────────────────────────────

class GelbooruClient(BooruClientBase):
    """Gelbooru API клиент.

    API: GET /index.php?page=dapi&s=post&q=index&tags=...&pid=...&limit=...
    Ответ: JSON.
    """

    SITE_KEY = 'gelbooru'
    BASE_URL = 'https://gelbooru.com'
    RATE_LIMIT_RPS = 1.0

    def _parse_post(self, p: dict) -> dict:
        """Парсинг поста Gelbooru в единый формат."""
        tags_raw = p.get('tags', '')
        tags = [t.strip() for t in tags_raw.split() if t.strip()]
        image_url = p.get('file_url', '')
        preview_url = p.get('preview_url', '') or p.get('sample_url', '')
        rating_raw = (p.get('rating', '') or '').lower()
        rating_map = {'general': 'general', 'sensitive': 'sensitive',
                      'questionable': 'questionable', 'explicit': 'explicit'}
        rating = rating_map.get(rating_raw, rating_raw or 'general')
        return {
            'id': str(p.get('id', '')),
            'source': 'gelbooru',
            'image_url': image_url,
            'preview_url': preview_url,
            'tags': tags,
            'rating': rating,
            'width': int(p.get('width', 0) or 0),
            'height': int(p.get('height', 0) or 0),
            'created_at': p.get('created_at', ''),
            'has_children': bool(p.get('has_children', False)),
        }

    def search(self, query: str, page: int = 1, limit: int = 100) -> dict:
        params = {
            'page': 'dapi',
            's': 'post',
            'q': 'index',
            'tags': query,
            'pid': str(page),
            'limit': str(min(limit, 200)),
            'json': '1',
        }
        try:
            r = self._request(f'{self.BASE_URL}/index.php', params=params)
            if r.status_code != 200:
                return {'results': [], 'total': 0}
            data = r.json()
            posts = data.get('post', [])
            results = [self._parse_post(p) for p in posts]
            # Gelbooru возвращает @attributes.count
            attrs = data.get('@attributes', {})
            total = int(attrs.get('limit', 0) or 0)
            if total == 0:
                total = len(results)
            return {'results': results, 'total': total}
        except Exception:
            return {'results': [], 'total': 0}


# ── E621 ────────────────────────────────────────────────────────────────────

class E621Client(BooruClientBase):
    """E621 API клиент.

    API: GET /posts.json?tags=...&page=...&limit=...
    Требует Basic auth (username:api_key).
    Rate limit: 1 req/sec (с кастомным User-Agent).
    """

    SITE_KEY = 'e621'
    BASE_URL = 'https://e621.net'
    RATE_LIMIT_RPS = 0.5  # E621: 1 req/sec → 0.5 RPS для безопасности

    def __init__(self, credentials: dict | None = None):
        super().__init__(credentials)
        self._username = self._creds.get('username', '')
        self._api_key = self._creds.get('api_key', '')

    def _get_headers(self) -> dict[str, str]:
        headers = {'User-Agent': self.USER_AGENT}
        if self._username and self._api_key:
            token = base64.b64encode(
                f'{self._username}:{self._api_key}'.encode()
            ).decode()
            headers['Authorization'] = f'Basic {token}'
        return headers

    def _parse_post(self, p: dict) -> dict:
        """Парсинг поста E621 в единый формат."""
        tag_string = p.get('tag_string', '')
        tags = [t.strip() for t in tag_string.split() if t.strip()]
        # E621 rating: g/generic, s/sensitive, q/questionable, e/explicit
        rating_code = (p.get('rating', '') or '').lower()
        rating_map = {'g': 'general', 's': 'sensitive',
                      'q': 'questionable', 'e': 'explicit'}
        rating = rating_map.get(rating_code, rating_code or 'general')
        file_info = p.get('file', {})
        sample_info = p.get('sample', {})
        preview_info = p.get('preview', {})
        image_url = file_info.get('url', '')
        preview_url = sample_info.get('url', '') or preview_info.get('url', '')
        return {
            'id': str(p.get('id', '')),
            'source': 'e621',
            'image_url': image_url,
            'preview_url': preview_url,
            'tags': tags,
            'tag_artist': (p.get('tag_string_artist') or '').split(),
            'tag_character': (p.get('tag_string_character') or '').split(),
            'tag_copyright': (p.get('tag_string_copyright') or '').split(),
            'tag_general': (p.get('tag_string_general') or '').split(),
            'tag_meta': (p.get('tag_string_meta') or '').split(),
            'rating': rating,
            'width': file_info.get('width', 0) or 0,
            'height': file_info.get('height', 0) or 0,
            'created_at': p.get('created_at', ''),
            'score': p.get('score', 0),
            'fav_count': p.get('fav_count', 0),
            'comment_count': p.get('comment_count', 0),
        }

    def search(self, query: str, page: int = 1, limit: int = 100) -> dict:
        params = {
            'tags': query,
            'page': str(page),
            'limit': str(min(limit, 75)),  # E621 max 75 per request
        }
        try:
            r = self._request(f'{self.BASE_URL}/posts.json', params=params)
            if r.status_code != 200:
                return {'results': [], 'total': 0}
            data = r.json()
            posts = data.get('posts', [])
            results = [self._parse_post(p) for p in posts]
            return {'results': results, 'total': len(results)}
        except Exception:
            return {'results': [], 'total': 0}

    def get_tags(self) -> list[dict]:
        """Получить список тегов E621."""
        all_tags = []
        page = 1
        while page <= 50:  # limit pages
            try:
                r = self._request(
                    f'{self.BASE_URL}/tags.json',
                    params={'page': str(page), 'limit': '75', 'order': 'name'}
                )
                if r.status_code != 200:
                    break
                data = r.json()
                tags = data if isinstance(data, list) else data.get('tags', [])
                if not tags:
                    break
                for t in tags:
                    all_tags.append({
                        'id': t.get('id', 0),
                        'name': t.get('name', ''),
                        'category': t.get('category', 0),
                        'count': t.get('post_count', 0),
                    })
                page += 1
            except Exception:
                break
        return all_tags

    def get_tag_aliases(self) -> list[dict]:
        """Получить алиасы тегов E621."""
        all_aliases = []
        page = 1
        while page <= 50:
            try:
                r = self._request(
                    f'{self.BASE_URL}/tag_aliases.json',
                    params={'page': str(page), 'limit': '75', 'status': 'active'}
                )
                if r.status_code != 200:
                    break
                data = r.json()
                aliases = data if isinstance(data, list) else data.get('tag_aliases', [])
                if not aliases:
                    break
                for a in aliases:
                    all_aliases.append({
                        'id': a.get('id', 0),
                        'antecedent_name': a.get('antecedent_name', ''),
                        'consequent_name': a.get('consequent_name', ''),
                        'status': a.get('status', ''),
                    })
                page += 1
            except Exception:
                break
        return all_aliases


# ── Factory ─────────────────────────────────────────────────────────────────

class BooruClientFactory:
    """Фабрика для создания Booru клиентов."""

    _CLIENTS: dict[str, type[BooruClientBase]] = {
        'realbooru': RealbooruClient,
        'gelbooru': GelbooruClient,
        'e621': E621Client,
    }

    @classmethod
    def get_client(cls, site: str, credentials: dict | None = None) -> BooruClientBase | None:
        """Создать клиент для указанного сайта."""
        client_cls = cls._CLIENTS.get(site.lower())
        if not client_cls:
            return None
        return client_cls(credentials=credentials)

    @classmethod
    def supported_sites(cls) -> list[str]:
        """Список поддерживаемых сайтов."""
        return list(cls._CLIENTS.keys())


# ── Convenience ─────────────────────────────────────────────────────────────

def search_booru(site: str, query: str, page: int = 1,
                 credentials: dict | None = None) -> dict:
    """Поиск по указанному Booru сайту. Возвращает {'results': list, 'total': int}."""
    client = BooruClientFactory.get_client(site, credentials)
    if not client:
        return {'results': [], 'total': 0}
    return client.search(query, page)
