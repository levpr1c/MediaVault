"""Finding (codex-security LOW, 2026-11-30): thumbnail auth must be tri-state.

The scan said: «The thumbnail route checks authentication with the lossy boolean
`_has_users()` instead of the tri-state users state. A users-table exception
becomes "no users" and the route allows anonymous access.»

The `/thumbs/{filename}` mount was the lossy call site: `if await _has_users() and
not authenticated: 401` meant a database failure (`unknown`) looked exactly like
"no users" and served the bytes anonymously. It now asks `_users_state()`:
`unknown` → 503 `auth_unavailable`, `present` → session required, `absent` → the
one intentional anonymous case.

`/api/thumbnail` already goes through `require_auth` → `_users_state()`; these
tests pin that contract at the endpoint, because the scan named it too.

What is pinned here:

1. Users query raises → `/api/thumbnail` answers 503 `auth_unavailable` and
   serves no bytes. Mutation: `except: return USERS_ABSENT` in
   `auth._query_users_state` → the request falls through to the synthetic admin
   and answers 200, red.
2. Users present, no session → 401.
3. Zero users → the anonymous path still works (no session needed).
4. `/thumbs/{filename}` (the boolean call site) answers 503 on the same failure.
"""

import io

import pytest
from PIL import Image

from app import auth as auth_module

_MEDIA_NAME = 'thumb_users_state.png'


@pytest.fixture
def library_media(tmp_path, monkeypatch):
    from app.routes import media as media_routes

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    Image.new('RGB', (320, 200), (10, 90, 180)).save(media_dir / _MEDIA_NAME, 'PNG')
    monkeypatch.setattr(
        media_routes,
        '_get_settings',
        lambda: {'media_dir': str(media_dir), 'downloads_dir': 'Downloads'},
    )
    return media_dir


class _Boom:
    async def __aenter__(self):
        raise RuntimeError('database is gone')

    async def __aexit__(self, *exc):
        return False


def _stub_db_failure(monkeypatch):
    import app.database as database

    monkeypatch.setattr(database, 'get_async_session', lambda: _Boom())
    auth_module._invalidate_users_cache()


def test_api_thumbnail_users_unknown_is_503_and_no_bytes(client, library_media, monkeypatch):
    _stub_db_failure(monkeypatch)
    try:
        resp = client.get('/api/thumbnail', params={'path': _MEDIA_NAME})
    finally:
        auth_module._invalidate_users_cache()

    assert resp.status_code == 503, resp.text
    assert resp.json() == {'error': 'auth_unavailable'}
    assert resp.content != b'' and b'AVIF' not in resp.content[:64]
    assert resp.headers.get('content-type', '').startswith('application/json')


def test_api_thumbnail_users_present_without_session_is_401(client, library_media):
    auth_module._invalidate_users_cache()
    resp = client.get('/api/thumbnail', params={'path': _MEDIA_NAME})
    assert resp.status_code == 401, resp.text


def test_api_thumbnail_zero_users_still_anonymous(client, library_media, monkeypatch):
    async def _no_users():
        return False

    monkeypatch.setattr(auth_module, '_has_users', _no_users)

    resp = client.get('/api/thumbnail', params={'path': _MEDIA_NAME})

    assert resp.status_code == 200, resp.text
    assert resp.headers['content-type'].startswith('image/avif')
    assert Image.open(io.BytesIO(resp.content)).size[0] > 0


def test_thumbs_mount_users_unknown_is_503(app, client, monkeypatch):
    media_dir = app.state.settings['media_dir']
    thumb = f'{media_dir}/thumbs/users_state_probe.jpg'
    with open(thumb, 'wb') as handle:
        handle.write(b'secret thumb')

    _stub_db_failure(monkeypatch)
    try:
        resp = client.get('/thumbs/users_state_probe.jpg')
    finally:
        auth_module._invalidate_users_cache()

    assert resp.status_code == 503, resp.text
    assert resp.json() == {'error': 'auth_unavailable'}
    assert resp.content != b'secret thumb'
