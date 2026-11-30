"""The JoyReactor gallery prefetch cache must be bounded.

Third control scan (MEDIUM): ``content_search_gallery._jr_prefetch_cache`` was a
process-global plain dict keyed by a caller-supplied post id. Nothing capped the
entry count and nothing evicted, so the TTL was only a filter on READ: every
distinct post id ever fetched stayed in memory for the life of the process (one
worker, no restart relief).

The cache is now ``services/cache.TTLCache`` (entry cap, expired-entry sweep on
every write) plus a per-value serialized-size cap that TTLCache does not have:

* ``_JR_PREFETCH_MAX_ENTRIES = 64`` entries;
* ``_JR_PREFETCH_MAX_BYTES = 262 144`` bytes of serialized JSON for ONE gallery —
  an oversized post is not cached at all instead of pinning half a megabyte for
  five minutes.

Mutations: remove the cap (make the caches plain dicts) → the cap test goes red;
drop the sweep → the expiry test goes red; drop ``_JRResultCache.__setitem__`` →
the oversized test goes red.
"""

from types import SimpleNamespace

import pytest

from app.services import content_search_gallery as g


def _gallery(pages: int, pad: int = 0) -> dict:
    return {
        'pages': [
            {'image_url': f'https://example.invalid/{i}.jpg', 'pad': 'p' * pad}
            for i in range(pages)
        ],
    }


def _reset_caches() -> None:
    g._jr_prefetch_cache.clear()
    g._jr_prefetch_cache_ts.clear()


@pytest.fixture(autouse=True)
def _clean_jr_cache():
    _reset_caches()
    yield
    _reset_caches()


def test_the_cap_never_grows_past_max_entries(monkeypatch):
    """Inserting more than the cap keeps the count at the cap, oldest evicted."""
    monkeypatch.setattr(g._jr_prefetch_cache, '_max_entries', 2)
    monkeypatch.setattr(g._jr_prefetch_cache_ts, '_max_entries', 2)

    for i in range(5):
        g._jr_prefetch_cache[str(i)] = _gallery(1)
        g._jr_prefetch_cache_ts[str(i)] = float(i)

    assert len(g._jr_prefetch_cache) == 2
    assert len(g._jr_prefetch_cache_ts) == 2
    assert '0' not in g._jr_prefetch_cache, 'oldest entry must be the one evicted'
    assert '4' in g._jr_prefetch_cache


def test_an_expired_entry_is_gone_after_the_next_write(monkeypatch):
    clock = {'now': 1000.0}
    monkeypatch.setattr(g._jr_prefetch_cache, '_clock', lambda: clock['now'])

    g._jr_prefetch_cache['old'] = _gallery(1)
    assert 'old' in g._jr_prefetch_cache

    clock['now'] += g._JR_PREFETCH_TTL + 1.0
    g._jr_prefetch_cache['new'] = _gallery(1)

    assert 'old' not in g._jr_prefetch_cache
    assert len(g._jr_prefetch_cache) == 1


def test_one_oversized_gallery_is_not_cached(monkeypatch):
    monkeypatch.setattr(g._jr_prefetch_cache, '_max_bytes', 512)

    assert g._jr_payload_bytes(_gallery(4, pad=200)) > 512
    g._jr_prefetch_cache['big'] = _gallery(4, pad=200)
    assert 'big' not in g._jr_prefetch_cache

    g._jr_prefetch_cache['small'] = {'pages': []}
    assert 'small' in g._jr_prefetch_cache


async def test_a_real_prefetch_is_still_served_from_the_cache(monkeypatch):
    """A second fetch within the TTL never touches the client again."""
    calls = {'n': 0}
    post = SimpleNamespace(text='title', tags=[], author=None, nsfw=False)

    class _FakeClient:
        async def get_post(self, post_id):
            calls['n'] += 1
            return SimpleNamespace(post=post, contents=[])

    async def _factory(_settings):
        return _FakeClient()

    monkeypatch.setattr(g, 'get_joyreactor_client', _factory)
    monkeypatch.setattr(g, 'load_settings', lambda: {'prefetch_jr_gallery': True})

    first = await g.fetch_joyreactor_gallery('42')
    assert first['total'] == 0
    assert '42' in g._jr_prefetch_cache
    assert '42' in g._jr_prefetch_cache_ts

    second = await g.fetch_joyreactor_gallery('42')
    assert second is first
    assert calls['n'] == 1
