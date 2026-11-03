"""Cache-Control policy for the static mounts (src/app/static_cache.py)."""

import pytest
from fastapi.testclient import TestClient

from app.static_cache import (
    IMMUTABLE_CACHE_CONTROL,
    REVALIDATE_CACHE_CONTROL,
    CacheControlledStatic,
    cache_control_for,
    is_hashed_asset,
)


@pytest.mark.parametrize('name', [
    'GalleryView-B4HfAi0x.js',
    'MedeoSansVariable-1FNVoUFC.woff2',
    'PhCaretRight.vue-4Bkrlnvk.js',
    '_plugin-vue_export-helper-G9UPA1iU.js',
    'unbounded-latin-ext-400-normal-BRFNvR_h.woff',
    'dist/mediavault/assets/SearchView-DlQkKLN8.js',
])
def test_hashed_chunk_is_immutable(name: str) -> None:
    """Vite content-hashed names get a one-year immutable policy."""
    assert is_hashed_asset(name) is True
    assert cache_control_for(name) == IMMUTABLE_CACHE_CONTROL


@pytest.mark.parametrize('name', [
    'mediavault.js',            # entry chunk, deliberately NOT hashed by Vite
    'admin.js',
    'mediavault.html',
    'base.css',
    'mediavault-vue.css',       # dash in the stem, no hash
    'Unbounded-cyrillic.woff2',  # dash + an 8-letter word tail, still no hash
    'find-originals.ts',
    'index.html',
    'nested/deeper/entry.js',
    'short-abc123.js',          # 6 hash chars < 8
    'da.sh.js',
    'no-ext',
])
def test_unhashed_path_is_revalidated(name: str) -> None:
    """Entries, HTML, plain and word-tailed names must revalidate every load."""
    assert is_hashed_asset(name) is False
    assert cache_control_for(name) == REVALIDATE_CACHE_CONTROL


async def test_mount_stamps_headers(tmp_path) -> None:
    """The subclass injects the header on the real StaticFiles path."""
    (tmp_path / 'mediavault.js').write_text('x')
    (tmp_path / 'GalleryView-B4HfAi0x.js').write_text('x')
    static = CacheControlledStatic(directory=str(tmp_path))
    scope = {'type': 'http', 'method': 'GET', 'headers': [], 'path': '/x', 'query_string': b''}

    hashed = await static.get_response('GalleryView-B4HfAi0x.js', scope)
    entry = await static.get_response('mediavault.js', scope)

    assert hashed.headers['cache-control'] == IMMUTABLE_CACHE_CONTROL
    assert entry.headers['cache-control'] == REVALIDATE_CACHE_CONTROL
    # ETag/Last-Modified stay in place, so no-cache still round-trips as 304,
    # and the 304 carries the policy too.
    assert 'etag' in entry.headers
    revalidate = dict(scope)
    revalidate['headers'] = [(b'if-none-match', entry.headers['etag'].encode())]
    not_modified = await static.get_response('mediavault.js', revalidate)
    assert not_modified.status_code == 304
    assert not_modified.headers['cache-control'] == REVALIDATE_CACHE_CONTROL


def test_live_mount_no_cache_for_allowlisted_dir(client: TestClient) -> None:
    """A real allow-listed asset is served with no-cache."""
    resp = client.get('/static/css/base.css')
    assert resp.status_code == 200
    assert resp.headers['cache-control'] == REVALIDATE_CACHE_CONTROL


def test_live_mount_no_immutable_outside_dist(client: TestClient) -> None:
    """Word-tailed font names must not become immutable by accident."""
    resp = client.get('/static/fonts/Unbounded-cyrillic.woff2')
    assert resp.status_code == 200
    assert resp.headers['cache-control'] == REVALIDATE_CACHE_CONTROL
