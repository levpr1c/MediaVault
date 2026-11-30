"""TTL-bounded in-memory caches + read-through helper для горячих теговых чтений.

TTLCache — dict-совместимый кэш с инъекцией часов (детерминенные тесты без
sleep), ленивой зачисткой протухших записей при доступе и opportunistic-капом:
при превышении max_entries первыми выселяются записи с ближайшим expires_at
(«oldest-expired first»). Однопоточный event loop → локи не нужны.

Экспорт: TTLCache, tag_read_cache, invalidate_tag_read_caches,
         DEFAULT_TTL_SECONDS, TAG_READ_CACHE_TTL, tagfetch_status_cache,
         TAGFETCH_STATUS_CACHE_TTL, TAGFETCH_STATUS_CACHE_MAX.
"""

import time
from collections.abc import Callable
from typing import Generic, TypeVar, cast

from ..logging_setup import get_logger

log = get_logger(__name__)

K = TypeVar('K')
V = TypeVar('V')

# TTL по умолчанию для api_cache/md5_cache (~5 минут)
DEFAULT_TTL_SECONDS = 300.0
# Opportunistic cap на число записей в кэше
DEFAULT_MAX_ENTRIES = 512

# Горячие чтения тегов: popular_tags / categories / tag-category-map (~1 мин)
TAG_READ_CACHE_TTL = 60.0


class TTLCache(Generic[K, V]):
    """Dict-совместимый TTL-кэш: get / []= / pop / clear / len / in.

    Эвикция ленивая (протухшая запись удаляется при доступе) плюс полная
    зачистка истёкших записей при каждой записи; cap выселяет по ближайшему
    сроку истечения. Инъекция clock позволяет тестам двигать время.
    """

    def __init__(
        self,
        ttl: float = DEFAULT_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        max_entries: int = DEFAULT_MAX_ENTRIES,
    ) -> None:
        self._ttl = ttl
        self._clock = clock
        self._max_entries = max_entries
        # key → (expires_at, value)
        self._data: dict[K, tuple[float, V]] = {}

    def _fresh_entry(self, key: K) -> tuple[bool, V]:
        """(found, value); found=False и для отсутствия, и для протухшей записи."""
        entry = self._data.get(key)
        if entry is None:
            return False, cast(V, None)
        if self._clock() >= entry[0]:
            del self._data[key]
            log.debug('cache expired', cache_key=key)
            return False, cast(V, None)
        return True, entry[1]

    def get(self, key: K, default: V | None = None) -> V | None:
        found, value = self._fresh_entry(key)
        if not found:
            log.debug('cache miss', cache_key=key)
            return default
        return value

    def get_or_load(self, key: K, loader: Callable[[], V]) -> V:
        """Read-through: hit → значение из кэша; miss/expire → loader() + запись."""
        found, value = self._fresh_entry(key)
        if found:
            log.debug('cache hit', cache_key=key)
            return value
        loaded = loader()
        self[key] = loaded
        log.debug('cache miss → loaded', cache_key=key)
        return loaded

    def __setitem__(self, key: K, value: V) -> None:
        now = self._clock()
        self._data[key] = (now + self._ttl, value)
        self._sweep_expired(now)
        self._enforce_cap()

    def __contains__(self, key: object) -> bool:
        found, _ = self._fresh_entry(cast(K, key))
        return found

    def __len__(self) -> int:
        return len(self._data)

    def pop(self, key: K, default: V | None = None) -> V | None:
        entry = self._data.pop(key, None)
        if entry is None:
            return default
        return entry[1]

    def clear(self) -> None:
        if self._data:
            log.debug('cache cleared', n=len(self._data))
        self._data.clear()

    def sweep(self, now: float | None = None) -> int:
        """Удалить протухшие записи СЕЙЧАС; вернуть число удалённых.

        `__setitem__` подметает при каждой записи, но кэш, который читают
        гораздо чаще, чем пишут (статусы файлов), иначе копил бы записи, чьи
        ключи больше никогда не приходят: ключ там выбирает клиент.
        """
        current = self._clock() if now is None else now
        expired = [k for k, (expires_at, _) in self._data.items() if expires_at <= current]
        for k in expired:
            del self._data[k]
            log.debug('cache sweep expired', cache_key=k)
        return len(expired)

    def _sweep_expired(self, now: float) -> None:
        self.sweep(now)

    def _enforce_cap(self) -> None:
        overflow = len(self._data) - self._max_entries
        if overflow <= 0:
            return
        ordered = sorted(self._data.items(), key=lambda item: item[1][0])
        for k, _ in ordered[:overflow]:
            del self._data[k]
            log.debug('cache cap evict', cache_key=k)


# ── Общий кэш горячих теговых чтений ────────────────────────────────────
# Ключи: 'popular_tags', f'categories:{sources_param}', 'tag_category_map'.

tag_read_cache: TTLCache[str, object] = TTLCache(ttl=TAG_READ_CACHE_TTL)


# ── Статусы файлов для списка Tagfetch (`POST /api/check_status`) ────────
# Ключ — ПУТЬ, который выбирает КЛИЕНТ. Прежний `state.browse_status_cache`
# был обычным process-global dict: каждый уникальный путь оставлял в нём
# запись навсегда, то есть любой аутентифицированный аккаунт мог растить
# память процесса, просто присылая новые пути. Здесь тот же TTL, что был у
# прежнего кэша (`state.BROWSE_CACHE_TTL` = 300 с), плюс потолок записей.
TAGFETCH_STATUS_CACHE_TTL = 300.0
TAGFETCH_STATUS_CACHE_MAX = 256

tagfetch_status_cache: TTLCache[str, str] = TTLCache(
    ttl=TAGFETCH_STATUS_CACHE_TTL,
    max_entries=TAGFETCH_STATUS_CACHE_MAX,
)


def invalidate_tag_read_caches(reason: str = '') -> None:
    """Blanket-clear горячих теговых чтений.

    Вызывается из write-путей: routes/tags.py (add/remove/bulk),
    POST /api/categories (routes/tagfetch.py — категории/цвета/rename/delete_all).
    """
    tag_read_cache.clear()
    log.debug('tag read caches invalidated', reason=reason or 'unspecified')
