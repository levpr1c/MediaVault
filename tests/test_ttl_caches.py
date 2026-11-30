"""TTL caches (task 4): bounded api/md5 caches + hot tag-read caching.

Covers:
- TTLCache hit path does NOT re-invoke the loader
- expiry after advancing the injected clock re-invokes the loader (no real sleeps)
- write-path invalidation forces reload
- bounded dict lazily evicts expired entries and enforces cap oldest-expiry-first
- state.api_cache/md5_cache keep their backward-compatible dict surface
- write endpoints actually invalidate the shared tag-read cache

Все тесты используют инъекцию часов (FakeClock) — никаких sleep.
"""

import os
import sqlite3

from app import state as app_state
from app.config import _DB_PATH
from app.routes import tags as tags_routes
from app.services.cache import (
    TTLCache,
    invalidate_tag_read_caches,
    tag_read_cache,
)

# ── Fixtures / helpers ──────────────────────────────────────────────────


class FakeClock:
    """Deterministic injectable clock."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def make_loader(calls: list[int], value: object):
    """Loader that records every invocation."""

    def load() -> object:
        calls.append(1)
        return value

    return load


# ── Unit: TTLCache semantics ────────────────────────────────────────────


def test_hit_path_does_not_reinvoke_loader():
    """Given a cached key, When get_or_load twice, Then loader ran once."""
    clock = FakeClock()
    cache: TTLCache[str, object] = TTLCache(ttl=60.0, clock=clock)
    calls: list[int] = []
    loader = make_loader(calls, {'tags': ['a', 'b']})

    first = cache.get_or_load('popular', loader)
    second = cache.get_or_load('popular', loader)

    assert first == {'tags': ['a', 'b']}
    assert second == {'tags': ['a', 'b']}
    assert len(calls) == 1


def test_expiry_after_clock_advance_reinvokes_loader():
    """Given ttl elapsed on the injected clock, When read, Then loader re-runs."""
    clock = FakeClock()
    cache: TTLCache[str, object] = TTLCache(ttl=60.0, clock=clock)
    calls: list[int] = []
    loader = make_loader(calls, ['v1'])

    assert cache.get_or_load('k', loader) == ['v1']
    clock.advance(59)
    assert cache.get_or_load('k', loader) == ['v1']  # still fresh
    assert len(calls) == 1
    clock.advance(2)  # now past ttl
    assert cache.get_or_load('k', loader) == ['v1']
    assert len(calls) == 2


def test_write_path_invalidation_forces_reload():
    """Given a warm shared tag-read cache, When invalidated, Then loader re-runs."""
    calls: list[int] = []
    try:
        loader = make_loader(calls, {'probe': True})
        assert tag_read_cache.get_or_load('invalidation-probe', loader) == {'probe': True}
        assert tag_read_cache.get_or_load('invalidation-probe', loader) == {'probe': True}
        assert len(calls) == 1

        invalidate_tag_read_caches(reason='test')

        assert tag_read_cache.get_or_load('invalidation-probe', loader) == {'probe': True}
        assert len(calls) == 2
    finally:
        # не травим общую для сюиты кэш-память
        tag_read_cache.pop('invalidation-probe', None)


def test_bounded_cache_lazily_evicts_expired_entries():
    """Given expired entries, When a new value is set, Then sweep drops them."""
    clock = FakeClock()
    cache: TTLCache[str, int] = TTLCache(ttl=10.0, clock=clock, max_entries=8)

    cache['a'] = 1
    cache['b'] = 2
    clock.advance(11)  # a и b протухли
    cache['c'] = 3     # set запускает ленивую зачистку

    assert len(cache) == 1
    assert cache.get('a') is None
    assert cache.get('b') is None
    assert cache.get('c') == 3


def test_cap_evicts_oldest_expiry_first():
    """Given cap exceeded, When inserting, Then earliest-expiring entry is evicted."""
    clock = FakeClock()
    cache: TTLCache[str, int] = TTLCache(ttl=100.0, clock=clock, max_entries=2)

    cache['old'] = 1          # истечёт раньше всех
    clock.advance(50)
    cache['mid'] = 2
    clock.advance(10)
    cache['new'] = 3          # cap=2 превышен → 'old' выселяется первым

    assert len(cache) == 2
    assert cache.get('old') is None
    assert cache.get('mid') == 2
    assert cache.get('new') == 3


def test_state_caches_keep_dict_surface():
    """Given existing call-sites use dict protocol, When used, Then all ops work."""
    for cache in (app_state.api_cache, app_state.md5_cache):
        assert isinstance(cache, TTLCache)
        cache['x'] = 1
        assert cache.get('x') == 1
        assert cache.get('missing') is None
        assert cache.get('missing', 'dflt') == 'dflt'
        assert 'x' in cache
        assert len(cache) >= 1
        assert cache.pop('x', None) == 1
        assert cache.pop('never-there', None) is None
        cache.clear()
        assert len(cache) == 0


def test_browse_status_cache_is_gone():
    """Прежний глобальный `browse_status_cache` удалён, а не оставлен пустышкой.

    Он был ключёван ПУТЁМ, который выбирает клиент, поэтому уникальные пути растили
    память процесса навсегда. Замена — `tagfetch_status_cache` (ниже по файлу), и
    атрибут в `state` нельзя оставлять: иначе следующий код снова начнёт в него писать.
    """
    assert not hasattr(app_state, 'browse_status_cache')
    assert not hasattr(app_state, 'BROWSE_CACHE_TTL')


def test_tagfetch_status_cache_is_bounded_and_sweepable():
    """Живой кэш статусов — TTLCache с потолком, и `sweep()` умеет чистить вслух."""
    from app.services.cache import TAGFETCH_STATUS_CACHE_MAX, tagfetch_status_cache

    clock = FakeClock()
    cache: TTLCache[str, str] = TTLCache(ttl=10.0, clock=clock, max_entries=4)
    cache['a'] = 'db'
    cache['b'] = 'found'
    assert cache.sweep() == 0
    clock.advance(11)
    assert cache.sweep() == 2
    assert len(cache) == 0
    assert isinstance(tagfetch_status_cache, TTLCache)
    assert TAGFETCH_STATUS_CACHE_MAX < 500, 'the real cap must stop 500 distinct paths'


# ── Integration: write endpoints invalidate shared cache ───────────────


def test_category_write_invalidates_cached_categories_read(auth_client):
    """Given GET /api/categories cached, When POST adds a category, Then next GET sees it."""
    r1 = auth_client.get('/api/categories').json()
    assert 'categories' in r1

    resp = auth_client.post(
        '/api/categories',
        json={'action': 'add_category', 'name': 'ttl-cache-probe', 'color': '#123456'},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True

    r2 = auth_client.get('/api/categories').json()
    names = [c['name'] for c in r2['categories']]
    assert 'ttl-cache-probe' in names, f'cache not invalidated: {names}'

    # cleanup: удалить категорию и сбросить кэш для остальных тестов
    auth_client.post('/api/categories', json={'action': 'delete_category', 'name': 'ttl-cache-probe'})
    invalidate_tag_read_caches(reason='cleanup')


def test_tags_add_invalidates_tag_read_cache(auth_client, monkeypatch, tmp_path):
    """POST /api/tags (add) должен дергать инвалидацию теговых кэшей."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute("INSERT OR IGNORE INTO files (path, tags) VALUES ('ttl_probe.jpg', '')")
        conn.commit()
    finally:
        conn.close()

    called: list[str] = []
    monkeypatch.setattr(
        'app.routes.tags.invalidate_tag_read_caches',
        lambda reason='': called.append(reason),
    )
    # media_dir мутируется/перебиндивается другими тестами сюиты (misc.py
    # делает _state.settings = load_settings(), роутер держит свой dict) —
    # патчим именно глобал роутера; monkeypatch восстановит исходное.
    monkeypatch.setattr(
        'app.routes.tags.settings', {**tags_routes.settings, 'media_dir': str(tmp_path)}
    )

    abs_path = os.path.join(str(tmp_path), 'ttl_probe.jpg')
    try:
        resp = auth_client.post(
            '/api/tags',
            json={'path': abs_path, 'tags': ['probe_tag'], 'action': 'add'},
        )
        assert resp.status_code == 200, resp.text
        assert called, 'invalidate_tag_read_caches was not invoked by POST /api/tags'
    finally:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute("DELETE FROM files WHERE path = 'ttl_probe.jpg'")
            conn.commit()
        finally:
            conn.close()
