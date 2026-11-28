"""Guards on what `/api/thumbnail` and `/api/media` may hand the browser.

Two findings, two halves each, and every test here is written so that the OLD
behaviour is red — the mutations were run, not assumed:

1. **`/api/thumbnail` must only answer with bytes it produced itself.**
   The endpoint used to fall back to the untouched original through a bare
   `FileResponse`, which types itself from the extension. An `.svg` therefore
   came back as `image/svg+xml` and an `.html` as `text/html`, both INLINE on
   the app origin — a same-origin script executor reachable by a cross-site
   link (the `csrf` cookie is not HttpOnly). Now: AVIF, or
   `415 {'error': 'thumbnail_unavailable'}`.
   Mutation: restore the `SafeFileResponse` fallback → the first two tests go
   red with 200 + an `image/svg+xml` / `text/html` body.

2. **A relocated candidate must be re-checked AFTER realpath.**
   `_relocate_or_clean` matches a basename during `os.walk` and returns the
   LINK. A symlink planted inside `media_dir` pointing outside it therefore
   passes relocation, and the direct `_safe_media_path` call that would have
   refused it is precisely the call that failed. The fix re-runs containment on
   the resolved path for BOTH endpoints.
   Mutation: drop the realpath re-check → `/api/media` serves the outside
   target (200, secret bytes) and `/api/thumbnail` drops to 415 instead of 404.

The `.svg`/`.html` files are only relevant because this media tree is a
download target: `download_original` once took the extension from a REMOTE URL,
so a hostile booru could plant them here. The live corpus today has **0** `.svg`
and **0** `.html`/`.htm`/`.js` rows (`sqlite3 -readonly`, 3054 files,
2026-11-28), so no real gallery preview depends on either branch.
"""

import os

import pytest
from PIL import Image

_SECRET = b'SECRET-OUTSIDE-CONTENT-do-not-serve'
_SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
_HTML = b'<!doctype html><script>alert(document.cookie)</script>'


def _write_png(path) -> None:
    """A real, decodable image — the branch the wall actually uses."""
    img = Image.new('RGB', (900, 600), (30, 120, 200))
    img.save(path, 'PNG')


@pytest.fixture
def served_media(tmp_path, monkeypatch):
    """A `media_dir` holding a normal image plus the two hostile shapes.

    The route module's `load_settings` alias is patched (not the settings file)
    so later tests in the shared suite never inherit this directory — the same
    pattern `tests/test_thumbnail_blur.py` uses.
    """
    from app.routes import media as media_routes

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    _write_png(media_dir / 'ok.png')
    (media_dir / 'evil.svg').write_bytes(_SVG)
    (media_dir / 'evil.html').write_bytes(_HTML)

    # The escape: a file OUTSIDE the media root, and a symlink inside it that
    # carries a media-looking name. `os.walk` lists the link, so relocation
    # finds it; only realpath reveals where it goes.
    outside = tmp_path / 'outside'
    outside.mkdir()
    target = outside / 'secret.png'
    target.write_bytes(_SECRET)
    os.symlink(target, media_dir / 'escape.png')

    monkeypatch.setattr(
        media_routes,
        '_get_settings',
        lambda: {'media_dir': str(media_dir), 'downloads_dir': 'Downloads'},
    )
    return media_dir


# ── 1a. `/api/thumbnail` never returns a scriptable document ─────────────


@pytest.mark.parametrize(
    ('name', 'forbidden_type'),
    [('evil.svg', 'image/svg'), ('evil.html', 'text/html')],
)
def test_thumbnail_never_serves_a_library_document_inline(auth_client, served_media, name, forbidden_type):
    """No thumbnail → 415, never the original and never its document type."""
    resp = auth_client.get('/api/thumbnail', params={'path': name})

    assert resp.status_code == 415, f'{name} answered {resp.status_code} — the original fallback is back'
    assert resp.json() == {'error': 'thumbnail_unavailable'}
    content_type = resp.headers['content-type']
    assert forbidden_type not in content_type, f'{name} was typed {content_type!r}'
    assert content_type.startswith('application/json')
    # The body must not be the file: no SVG root, no script tag, no alert text.
    assert b'<svg' not in resp.content
    assert b'<script' not in resp.content
    assert b'alert(' not in resp.content


def test_thumbnail_still_produces_avif_for_a_normal_image(auth_client, served_media):
    """The wall's happy path is unchanged: a real image still yields AVIF."""
    resp = auth_client.get('/api/thumbnail', params={'path': 'ok.png'})

    assert resp.status_code == 200
    assert resp.headers['content-type'] == 'image/avif'
    assert b'ftyp' in resp.content[:32]  # ISO-BMFF/AVIF box header, not the source PNG


def test_media_serves_an_svg_only_as_an_opaque_attachment(auth_client, served_media):
    """`/api/media` may hand a `.svg` over as bytes — never as an SVG document.

    `.svg` is deliberately absent from `media_serve._INLINE_MIME_BY_EXT`: SVG can
    carry `<script>`, so `image/svg+xml` inline is a same-origin script URL.
    """
    resp = auth_client.get('/api/media', params={'path': 'evil.svg'})

    assert resp.status_code == 200
    assert resp.headers['content-type'].startswith('application/octet-stream')
    assert resp.headers['content-type'] != 'image/svg+xml'
    assert resp.headers['content-disposition'].startswith('attachment')
    # The global middleware re-emits the header (its `existing` set holds bytes
    # while it compares str, so it appends even when present), hence the set
    # comparison: nosniff must be the ONLY value on this response.
    nosniff_values = {v.strip() for v in resp.headers['x-content-type-options'].split(',')}
    assert nosniff_values == {'nosniff'}


# ── 2. Symlink escape through `_relocate_or_clean` ───────────────────────


def test_media_refuses_a_symlink_that_escapes_after_relocation(auth_client, served_media):
    """A link inside media_dir must not become a reader for its outside target."""
    resp = auth_client.get('/api/media', params={'path': 'escape.png'})

    assert resp.status_code == 404, f'relocation served the symlink target ({resp.status_code})'
    assert _SECRET not in resp.content


def test_thumbnail_refuses_a_symlink_that_escapes_after_relocation(auth_client, served_media):
    """Same door on the preview endpoint — it must refuse, not fall through."""
    resp = auth_client.get('/api/thumbnail', params={'path': 'escape.png'})

    assert resp.status_code == 404, f'relocation reached the symlink ({resp.status_code})'
    assert _SECRET not in resp.content


def test_relocated_candidate_inside_the_root_is_still_served(auth_client, served_media):
    """The check is a containment re-check, not a blanket ban on relocation.

    A file that moved (here: a stale ABSOLUTE path from another disk layout) is
    found by basename; its realpath is INSIDE media_dir, so it must keep working.
    """
    from app.services import media_helpers

    media_helpers._relocate_negative_cache.clear()
    resp = auth_client.get('/api/thumbnail', params={'path': '/old/disk/Downloads/ok.png'})

    assert resp.status_code == 200
    assert resp.headers['content-type'] == 'image/avif'


# ── 3. GET may relocate in memory, never write (codex-security MEDIUM) ────
#
# `_relocate_or_clean` was called from `/api/media` and `/api/thumbnail`, both
# GET, and it could `UPDATE files.path` or `DELETE FROM files/file_tags`. A
# cross-site navigation therefore could rewrite or delete a library row: the
# session cookie rides on GET. The persisted half now belongs to the existing
# background reconciler `tasks/scan_quick.quick_scan()` (startup pipeline, admin
# «scan», import/export post-hooks), which walks the tree once and does both in
# one transaction (`tasks/scan_quick.quick_scan()` and the startup
# `tasks/pipeline` full scan). The GET keeps the in-memory lookup so a moved
# file still displays.
#
# Mutation: put `_relocate_or_clean` back on the route → the session spy records
# the UPDATE and this test goes red.


class _NoWriteSession:
    """Session factory that records every statement and refuses to be written to."""

    def __init__(self, issued: list[str]) -> None:
        self.issued = issued

    async def __aenter__(self):
        self.issued.append('<session>')
        return self

    async def __aexit__(self, *args):
        return False

    async def execute(self, statement, params=None):  # noqa: ARG002
        self.issued.append(str(statement))
        raise AssertionError(f'GET issued SQL: {statement}')

    async def commit(self):
        self.issued.append('COMMIT')


def test_media_get_relocates_without_touching_the_database(auth_client, served_media, monkeypatch):
    """A stale path is served from the walk result; the DB sees no statement."""
    from app.services import media_helpers

    issued: list[str] = []
    factory = lambda: _NoWriteSession(issued)  # noqa: E731
    monkeypatch.setattr('app.routes.media.get_async_session', factory)
    monkeypatch.setattr('app.services.media_helpers.get_async_session', factory)
    media_helpers._relocate_negative_cache.clear()

    resp = auth_client.get('/api/media', params={'path': '/old/disk/ok.png'})

    assert resp.status_code == 200, resp.text
    assert resp.headers['content-type'] == 'image/png'
    assert issued == [], f'the GET wrote to the DB: {issued}'


def test_thumbnail_get_relocates_without_touching_the_database(auth_client, served_media, monkeypatch):
    """The same guarantee on the preview endpoint."""
    from app.services import media_helpers

    issued: list[str] = []
    factory = lambda: _NoWriteSession(issued)  # noqa: E731
    monkeypatch.setattr('app.routes.media.get_async_session', factory)
    monkeypatch.setattr('app.services.media_helpers.get_async_session', factory)
    media_helpers._relocate_negative_cache.clear()

    resp = auth_client.get('/api/thumbnail', params={'path': '/old/disk/ok.png'})

    assert resp.status_code == 200, resp.text
    assert issued == [], f'the GET wrote to the DB: {issued}'


# ── 4. Authenticated library bytes are private, not publicly cacheable (LOW) ──
#
# `_cache_control_header` answers `public, max-age=86400, immutable` by default,
# which is right for anonymous static assets and wrong for a file that sits
# behind a session: a shared proxy may hand one user's bytes to the next. The
# operator's `browser_cache` mode still applies, downgraded to `private`, and
# vault content is `no-store` because it must not outlive the unlock.


def test_library_bytes_are_private_and_vary_on_cookie(auth_client, served_media):
    media = auth_client.get('/api/media', params={'path': 'ok.png'})

    assert media.status_code == 200
    assert media.headers['cache-control'].startswith('private')
    assert 'public' not in media.headers['cache-control']
    assert 'cookie' in media.headers['vary'].lower()

    thumb = auth_client.get('/api/thumbnail', params={'path': 'ok.png'})

    assert thumb.status_code == 200
    assert thumb.headers['cache-control'].startswith('private')
    assert 'public' not in thumb.headers['cache-control']
    assert 'cookie' in thumb.headers['vary'].lower()


def test_vault_content_is_no_store(auth_client, tmp_path, monkeypatch):
    """Bytes from the Cryptomator mount are not stored anywhere, at any age."""
    from app.routes import media as media_routes

    vault = tmp_path / 'vault'
    vault.mkdir()
    _write_png(vault / 'vault.png')
    monkeypatch.setattr(
        media_routes,
        '_get_settings',
        lambda: {
            'media_dir': str(vault),
            'downloads_dir': 'Downloads',
            'vault_path': str(tmp_path / 'encrypted'),
            'vault_mountpoint': str(vault),
        },
    )

    resp = auth_client.get('/api/media', params={'path': 'vault.png'})

    assert resp.status_code == 200
    assert resp.headers['cache-control'] == 'no-store'


# ── 5. Only comics pages read Comics/nhentai ORIGINALS (MEDIUM) ───────────
#
# `/api/media` hands out the full file, so `search` was dropped from its set:
# the search page's own surface asks only for previews (`/api/thumbnail`) — its
# local samples via SearchSamplesOverlay and its remote posts via the CDN proxy
# or the remote URL itself, never `/api/media`. Restricted folders additionally
# require a permission whose page works with comics (`comics` reader or
# `comics-edit` editor); previews stay available to every reader so a view-only
# account's tile does not become a broken image.
#
# Mutations: put `search` back into `_LIBRARY_ORIGINAL_PERMS` → the search-only
# case answers 200, red. Drop the `is_restricted_path` check → the view-only and
# tag-only cases answer 200, red.


def _create_permission_user(client, username: str, perms: dict[str, bool]) -> None:
    resp = client.post('/api/admin/access', json={
        'username': username, 'password': 'pass1234', 'role': 'user',
    })
    assert resp.status_code == 200, resp.text
    user = next(u for u in client.get('/api/admin/access').json()['users'] if u['username'] == username)
    resp = client.post(f"/api/admin/access/{user['id']}/role", json={
        'role': 'user', 'permissions': perms,
    })
    assert resp.status_code == 200, resp.text


def _login_as(client, username: str) -> None:
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': 'pass1234'})
    assert resp.status_code == 200, resp.text


@pytest.fixture
def restricted_media(tmp_path, monkeypatch):
    """`media_dir` with a root-level image and a page under `Comics/`."""
    from app.routes import media as media_routes

    media_dir = tmp_path / 'media'
    (media_dir / 'Comics').mkdir(parents=True)
    _write_png(media_dir / 'ok.png')
    _write_png(media_dir / 'Comics' / 'page.png')
    monkeypatch.setattr(
        media_routes,
        '_get_settings',
        lambda: {'media_dir': str(media_dir), 'downloads_dir': 'Downloads'},
    )
    return media_dir


def test_search_only_cannot_read_an_original_but_keeps_its_thumbnails(auth_client, restricted_media):
    _create_permission_user(auth_client, 'guard_search_only', {'search': True})
    _login_as(auth_client, 'guard_search_only')

    assert auth_client.get('/api/media', params={'path': 'ok.png'}).status_code == 403
    # Its OWN surface: previews of files it already knows.
    thumb = auth_client.get('/api/thumbnail', params={'path': 'ok.png'})
    assert thumb.status_code == 200, thumb.text


def test_view_only_reads_originals_but_not_comics_originals(auth_client, restricted_media):
    _create_permission_user(auth_client, 'guard_view_only', {'view': True})
    _login_as(auth_client, 'guard_view_only')

    assert auth_client.get('/api/media', params={'path': 'ok.png'}).status_code == 200
    # The gallery tile is still a preview; only the ORIGINAL is refused.
    assert auth_client.get('/api/thumbnail', params={'path': 'Comics/page.png'}).status_code == 200
    denied = auth_client.get('/api/media', params={'path': 'Comics/page.png'})
    assert denied.status_code == 403, denied.text
    assert denied.json() == {'error': 'forbidden'}


def test_tag_only_cannot_read_comics_originals(auth_client, restricted_media):
    _create_permission_user(auth_client, 'guard_tag_only', {'tag': True})
    _login_as(auth_client, 'guard_tag_only')

    assert auth_client.get('/api/media', params={'path': 'ok.png'}).status_code == 200
    assert auth_client.get('/api/media', params={'path': 'Comics/page.png'}).status_code == 403


def test_comics_reader_reads_comics_originals(auth_client, restricted_media):
    _create_permission_user(auth_client, 'guard_comics_only', {'comics': True})
    _login_as(auth_client, 'guard_comics_only')

    resp = auth_client.get('/api/media', params={'path': 'Comics/page.png'})

    assert resp.status_code == 200, resp.text
    assert resp.headers['content-type'] == 'image/png'


def test_comics_editor_reads_comics_originals(auth_client, restricted_media):
    """`comics-edit` is the editor's permission; the editor previews page originals."""
    _create_permission_user(auth_client, 'guard_comics_edit', {'comics-edit': True})
    _login_as(auth_client, 'guard_comics_edit')

    resp = auth_client.get('/api/media', params={'path': 'Comics/page.png'})

    assert resp.status_code == 200, resp.text
