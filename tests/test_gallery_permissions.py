"""Finding 1 (codex-security MEDIUM, 2026-11-28): the library data plane.

Authorization used to live at the HTML page boundary only. `/mediavault/gallery`
was gated by `require_permission('view')` (`routes/pages.py`), but the four
endpoints that actually hand out the bytes — `/api/gallery`, `/api/media`,
`/api/thumbnail`, `/api/fileinfo` — were gated by `require_auth`. Hiding a UI is
not protecting data: any authenticated account without `view` could call them
directly and read the whole library.

The fix is `media_routes.require_library_read()`, which requires ANY of the
permissions of the pages that render library bytes:

    view        gallery SPA, /mediavault (wall, lightbox, backdrops)
    comics      /mediavault/comics: catalog covers + reader pages
    search      /mediavault/search: SearchSamplesOverlay previews
    tag         content-mgmt tagger / Files tab: gallery + thumbnail + fileinfo
    comics-edit content-mgmt ComicsEditorView: cover picker over /api/gallery
    admin       /admin: dashboard, samples, duplicates thumbnails

It is deliberately NOT `view` alone, and `test_tagger_keeps_its_previews`
pins that: an over-broad fix would break the tagger, the reader and the search
overlay for a user who legitimately has those pages but not `view`.

Mutation checks performed (recorded, not assumed):

  * `/api/gallery`, `/api/media`, `/api/thumbnail`, `/api/fileinfo` each put
    back on `require_auth` → `test_view_false_gets_403_*` answers 200, red.
  * `require_library_read` replaced by the raw `require_any_permission` →
    the 403 body becomes `{"error": "{'error': 'forbidden', ...}"}` and the
    exact-shape assertion goes red.
  * `_LIBRARY_READ_PERMS` narrowed to `('view',)` → `test_tagger_keeps_its_
    previews` (+ the comics-reader and search-overlay tests) go red with 403.
  * Each endpoint's `require_library_read()` replaced by `require_auth` in turn
    → that endpoint's `view_false` case answers 200; the parametrised suite
    covers all four, so the four mutations are one per case.
"""

import sqlite3

import pytest
from PIL import Image
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH

_MEDIA_NAME = 'perm_probe.png'
_LIBRARY_READ_ENDPOINTS = (
    '/api/gallery',
    '/api/media',
    '/api/thumbnail',
    '/api/fileinfo',
)


# ── Helpers ──────────────────────────────────────────────────────────────


def _slug(endpoint: str) -> str:
    return endpoint.strip('/').replace('/', '_')


def _create_user(client, username: str, role: str, perms: dict[str, bool] | list[str] | None) -> dict:
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': 'pass1234', 'role': role,
    })
    assert resp.status_code == 200, resp.text
    users = client.get('/api/admin/access').json()['users']
    user = next(u for u in users if u['username'] == username)
    if perms is not None:
        resp = client.post(f"/api/admin/access/{user['id']}/role", json={
            'role': role, 'permissions': perms,
        })
        assert resp.status_code == 200, resp.text
    return user


def _login_as(client, username: str, password: str = 'pass1234'):
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True


def _insert_god(username: str, password: str) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'god'],
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def library_media(tmp_path, monkeypatch):
    """A media dir holding one real image; the route module's settings alias is
    patched (not the settings file) so the shared suite never inherits it — the
    same pattern `tests/test_media_serving_guards.py` uses."""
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


# ── view=false → 403 on every library read ───────────────────────────────


@pytest.mark.parametrize('endpoint', _LIBRARY_READ_ENDPOINTS)
def test_view_false_gets_403_with_the_project_error_shape(auth_client, library_media, endpoint):
    """A user with `view: false` (and nothing that implies a library page) → 403.

    403, not a redirect: the account IS authenticated, the permission is denied.
    Body is the documented `{'error': ...}` shape, and specifically the flat
    `{'error': 'forbidden'}` — the global handler stringifies a dict detail, so
    the raw `require_any_permission` 403 would leak `"{'error': ...}"` as text.
    """
    username = f'perm_noview_{_slug(endpoint)}'
    _create_user(auth_client, username, 'user', {'view': False})
    _login_as(auth_client, username)

    resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})

    assert resp.status_code == 403, f'{endpoint} answered {resp.status_code}'
    assert resp.json() == {'error': 'forbidden'}
    assert 'location' not in {k.lower() for k in resp.headers}


@pytest.mark.parametrize('endpoint', _LIBRARY_READ_ENDPOINTS)
def test_view_true_gets_200(auth_client, library_media, endpoint):
    """`view: true` alone is enough for all four reads → 200 with real bytes."""
    username = f'perm_view_{_slug(endpoint)}'
    _create_user(auth_client, username, 'user', ['view'])
    _login_as(auth_client, username)

    resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})

    assert resp.status_code == 200, f'{endpoint} answered {resp.status_code}: {resp.text[:200]}'


@pytest.mark.parametrize('endpoint', _LIBRARY_READ_ENDPOINTS)
def test_god_gets_200(auth_client, library_media, endpoint):
    """`god` bypasses the permission check and must keep working."""
    _insert_god('perm_god', 'godpass123')
    _login_as(auth_client, 'perm_god', 'godpass123')

    resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})

    assert resp.status_code == 200, f'{endpoint} answered {resp.status_code}: {resp.text[:200]}'


@pytest.mark.parametrize('endpoint', _LIBRARY_READ_ENDPOINTS)
def test_admin_role_gets_200(auth_client, library_media, endpoint):
    """The admin role preset (all eight permissions) keeps every read working.

    `auth_client` is the seeded `admin` account, so this also covers "the admin
    dashboard/tagger paths are not collateral damage".
    """
    resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})

    assert resp.status_code == 200, f'{endpoint} answered {resp.status_code}: {resp.text[:200]}'


# ── The deliberate exception: content-mgmt and the comics reader ─────────


def test_tagger_keeps_its_previews(auth_client, library_media):
    """`tag` without `view` still reads thumbnails/gallery/fileinfo.

    This is the caller audit in executable form. `TagManagerView`, the Files tab
    and the tagger render library bytes under the `tag` permission and never ask
    for `view`; narrowing the gate to `('view',)` would blank those pages.
    """
    _create_user(auth_client, 'perm_tagger_only', 'user', {'tag': True})
    _login_as(auth_client, 'perm_tagger_only')

    for endpoint in ('/api/gallery', '/api/thumbnail', '/api/fileinfo'):
        resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})
        assert resp.status_code == 200, f'{endpoint} answered {resp.status_code}: {resp.text[:200]}'


def test_comics_reader_keeps_its_pages(auth_client, library_media):
    """`comics` without `view` still reads pages and thumbnails."""
    _create_user(auth_client, 'perm_comics_only', 'user', {'comics': True})
    _login_as(auth_client, 'perm_comics_only')

    for endpoint in ('/api/media', '/api/thumbnail'):
        resp = auth_client.get(endpoint, params={'path': _MEDIA_NAME})
        assert resp.status_code == 200, f'{endpoint} answered {resp.status_code}: {resp.text[:200]}'


def test_search_overlay_keeps_its_thumbnails(auth_client, library_media):
    """`search` without `view` still reads /api/thumbnail (SearchSamplesOverlay)."""
    _create_user(auth_client, 'perm_search_only', 'user', {'search': True})
    _login_as(auth_client, 'perm_search_only')

    resp = auth_client.get('/api/thumbnail', params={'path': _MEDIA_NAME})

    assert resp.status_code == 200, f'/api/thumbnail answered {resp.status_code}: {resp.text[:200]}'


# ── Endpoints deliberately left on a different gate ──────────────────────


def test_cdn_proxy_is_not_a_library_read(auth_client):
    """`/api/cdn` stays `require_auth`: it relays an allow-listed REMOTE host.

    It carries no library bytes — only cdn.donmai.us / danbooru.donmai.us — so
    `view` has nothing to do with it. The host allow-list is the gate.
    """
    from app.routes import media as media_routes

    assert 'cdn.donmai.us' in media_routes._CDN_PROXY_ALLOWED_HOSTS
    assert 'evil.test' not in media_routes._CDN_PROXY_ALLOWED_HOSTS

    resp = auth_client.get('/api/cdn', params={'url': 'https://evil.test/x.png'})
    assert resp.status_code == 400
    assert resp.json() == {'error': 'url_not_allowed'}
