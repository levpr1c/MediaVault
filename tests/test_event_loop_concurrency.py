"""Event-loop concurrency regression tests.

Ensures that sync I/O in async handlers (booru search, os.walk, PIL Image.open)
does not block the event loop and prevent concurrent request processing.

TDD: This test MUST FAIL before fixes, PASS after.
"""

import asyncio
import contextlib
import time

import httpx
import pytest
from httpx import ASGITransport

# ── Fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture
async def async_client(app):
    """Async HTTP client wired directly to the ASGI app (no real network).

    Logged in as admin via session cookie extracted from TestClient.
    """
    from fastapi.testclient import TestClient

    with TestClient(app) as sync:
        login_resp = sync.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
        assert login_resp.status_code == 200
        cookies = dict(sync.cookies)

    transport = ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url='http://test', cookies=cookies) as client:
        yield client


# ── Helpers ──────────────────────────────────────────────────────────────


class _SlowBooruSearch:
    """Fake booru client whose search() sleeps to simulate sync blocking I/O."""

    def search(self, query, page=1, limit=100):  # noqa: ARG002
        time.sleep(1.5)
        return {'results': [], 'total': 0}


# ── Tests ────────────────────────────────────────────────────────────────


async def test_booru_search_does_not_block_event_loop(
    async_client, monkeypatch
):
    """Booru search in content_search route must not block the event loop.

    Given: a booru client whose search() takes 1.5s (sync sleep)
    When:  content-search hits the route (which blocks with sync client.search)
    Then:  a concurrent gallery request completes fast

    Before fix: FAIL — client.search() blocks event loop, gallery takes 1.5s.
    After fix: PASS — client.search() wrapped in asyncio.to_thread.
    """
    from app.services.booru_client import BooruClientFactory

    original_get_client = BooruClientFactory.get_client
    slow_client = _SlowBooruSearch()

    def _patched_get_client(site, credentials=None):  # noqa: ARG001
        if site in ('realbooru', 'gelbooru', 'e621'):
            return slow_client
        return original_get_client(site, credentials=None)

    monkeypatch.setattr(BooruClientFactory, 'get_client', _patched_get_client)

    gallery_done = asyncio.Event()
    gallery_elapsed = [0.0]

    async def _run_gallery():
        t0 = time.monotonic()
        resp = await async_client.get('/api/gallery')
        gallery_elapsed[0] = time.monotonic() - t0
        gallery_done.set()
        return resp

    async def _run_content_search():
        return await async_client.get('/api/content-search?q=test&sites=realbooru&page=1')

    cs_task = asyncio.create_task(_run_content_search())
    gallery_task = asyncio.create_task(_run_gallery())

    await asyncio.wait_for(gallery_done.wait(), timeout=3.0)
    total_gallery = gallery_elapsed[0]

    with contextlib.suppress(Exception):
        await asyncio.wait_for(cs_task, timeout=5.0)
    with contextlib.suppress(Exception):
        await gallery_task

    assert total_gallery < 1.0, (
        f'Gallery took {total_gallery:.2f}s — event loop blocked by booru search'
    )


async def test_relocate_or_clean_does_not_block_event_loop(
    async_client, monkeypatch, tmp_path
):
    """_relocate_or_clean os.walk must not block the event loop.

    Given: monkeypatched slow os.walk (1.5s sleep)
    When:  api_media is called with a missing path (triggers _relocate_or_clean)
    Then:  a concurrent gallery request completes fast

    Before fix: FAIL — os.walk in _relocate_or_clean blocks the loop.
    After fix: PASS — os.walk wrapped in asyncio.to_thread.
    """
    import os as _os

    media_dir = str(tmp_path / 'media')
    _os.makedirs(_os.path.join(media_dir, 'thumbs'), exist_ok=True)

    from app.config import load_settings as _load

    def _patched_settings():
        s = _load()
        s['media_dir'] = media_dir
        return s

    monkeypatch.setattr('app.routes.media._get_settings', _patched_settings)


    def _slow_walk(path, *args, **kwargs):  # noqa: ARG001
        time.sleep(1.5)
        return []

    monkeypatch.setattr(_os, 'walk', _slow_walk)

    gallery_done = asyncio.Event()
    gallery_elapsed = [0.0]

    async def _run_gallery():
        t0 = time.monotonic()
        resp = await async_client.get('/api/gallery')
        gallery_elapsed[0] = time.monotonic() - t0
        gallery_done.set()
        return resp

    async def _run_media():
        return await async_client.get('/api/media?path=nonexistent.jpg')

    media_task = asyncio.create_task(_run_media())
    gallery_task = asyncio.create_task(_run_gallery())

    await asyncio.wait_for(gallery_done.wait(), timeout=3.0)
    total_gallery = gallery_elapsed[0]

    with contextlib.suppress(Exception):
        await asyncio.wait_for(media_task, timeout=5.0)
    with contextlib.suppress(Exception):
        await gallery_task

    assert total_gallery < 1.0, (
        f'Gallery took {total_gallery:.2f}s — event loop blocked by os.walk'
    )


async def test_relocate_negative_cache_skips_repeated_walk(
    async_client, monkeypatch, tmp_path
):
    """_relocate_or_clean must memoize a missed os.walk per (media_dir, basename).

    Given: monkeypatched os.walk counting calls
    When:  api_media is called twice with the same missing path
    Then:  the second call must not walk the tree again
    """
    import os as _os

    media_dir = str(tmp_path / 'media')
    _os.makedirs(_os.path.join(media_dir, 'thumbs'), exist_ok=True)

    from app.config import load_settings as _load

    def _patched_settings():
        s = _load()
        s['media_dir'] = media_dir
        return s

    monkeypatch.setattr('app.routes.media._get_settings', _patched_settings)

    calls = {'n': 0}

    def _counting_walk(path, *args, **kwargs):  # noqa: ARG001
        calls['n'] += 1
        return []

    monkeypatch.setattr(_os, 'walk', _counting_walk)

    for _ in range(2):
        with contextlib.suppress(Exception):
            await async_client.get('/api/media?path=ghost-negative-cache.jpg')

    assert calls['n'] == 1, f'os.walk called {calls["n"]} times, expected 1 (negative cache)'


async def test_relocate_negative_cache_keyed_by_media_dir(
    async_client, monkeypatch, tmp_path
):
    """Negative-cache keys must include media_dir, not just basename.

    Given: two different media dirs, same missing basename
    When:  api_media is called with that basename in both dirs
    Then:  both requests walk the tree (cache is not shared across dirs)
    """
    import os as _os

    from app.config import load_settings as _load

    calls = {'n': 0, 'dirs': []}

    def _counting_walk(path, *args, **kwargs):  # noqa: ARG001
        calls['n'] += 1
        calls['dirs'].append(path)
        return []

    monkeypatch.setattr(_os, 'walk', _counting_walk)

    for i in range(2):
        media_dir = str(tmp_path / f'media{i}')
        _os.makedirs(_os.path.join(media_dir, 'thumbs'), exist_ok=True)

        def _patched_settings(_md=media_dir):
            s = _load()
            s['media_dir'] = _md
            return s

        monkeypatch.setattr('app.routes.media._get_settings', _patched_settings)

        with contextlib.suppress(Exception):
            await async_client.get('/api/media?path=same-name-missing.jpg')

    assert calls['n'] == 2, f'os.walk called {calls["n"]} times, expected 2 (distinct media dirs)'


async def test_fileinfo_image_dimensions_do_not_block_event_loop(
    async_client, monkeypatch, tmp_path
):
    """PIL Image.open in api_fileinfo must not block the event loop.

    Given: monkeypatched slow Image.open (1.5s sleep)
    When:  api_fileinfo is called for an image
    Then:  a concurrent gallery request completes fast

    Before fix: FAIL — PIL Image.open blocks the loop.
    After fix: PASS — Image.open wrapped in asyncio.to_thread.
    """
    import os as _os

    from PIL import Image

    img_dir = tmp_path / 'media_test'
    img_dir.mkdir()
    img_path = img_dir / 'test.png'
    Image.new('RGB', (100, 100), color='red').save(str(img_path))

    from app.config import _safe_media_path as _orig_safe
    from app.config import load_settings as _load

    def _patched_settings():
        s = _load()
        s['media_dir'] = str(tmp_path)
        return s

    monkeypatch.setattr('app.routes.media._get_settings', _patched_settings)

    def _patched_safe(requested_path, settings=None, **kwargs):  # noqa: ARG001
        candidate = img_dir / _os.path.basename(requested_path)
        if candidate.exists():
            return str(candidate)
        return _orig_safe(requested_path, settings=_patched_settings())

    monkeypatch.setattr('app.routes.media._safe_media_path', _patched_safe)

    import PIL.Image as _pil_mod

    original_pil_open = _pil_mod.open

    def _slow_image_open(*args, **kwargs):
        time.sleep(1.5)
        return original_pil_open(*args, **kwargs)

    monkeypatch.setattr(_pil_mod, 'open', _slow_image_open)

    gallery_done = asyncio.Event()
    gallery_elapsed = [0.0]

    async def _run_gallery():
        t0 = time.monotonic()
        resp = await async_client.get('/api/gallery')
        gallery_elapsed[0] = time.monotonic() - t0
        gallery_done.set()
        return resp

    async def _run_fileinfo():
        return await async_client.get(f'/api/fileinfo?path={img_path.name}')

    fi_task = asyncio.create_task(_run_fileinfo())
    gallery_task = asyncio.create_task(_run_gallery())

    await asyncio.wait_for(gallery_done.wait(), timeout=3.0)
    total_gallery = gallery_elapsed[0]

    with contextlib.suppress(Exception):
        await asyncio.wait_for(fi_task, timeout=5.0)
    with contextlib.suppress(Exception):
        await gallery_task

    assert total_gallery < 1.0, (
        f'Gallery took {total_gallery:.2f}s — event loop blocked by PIL'
    )
