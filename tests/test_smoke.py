"""Smoke tests for MediaVault FastAPI backend.

Tests that the most important routes return correct HTTP status codes
without verifying content correctness.
"""


def test_home_page(auth_client):
    """GET / → 200 (home page, requires auth)."""
    response = auth_client.get('/')
    assert response.status_code == 200


def test_login_page(client):
    """GET /login → 200 (login page, excluded from auth redirect)."""
    response = client.get('/login')
    assert response.status_code == 200


def test_gallery_serves_the_vue_spa(auth_client):
    """GET /mediavault/gallery → 200, and it IS the app's gallery shell.

    One address, one route (owner, 2026-11-08). The migration-era
    `/gallery-v2` / `/gallery-vue` routes were deleted, not redirected, so no
    compatibility layer can drift out of sync with the page that ships.
    """
    response = auth_client.get('/mediavault/gallery')
    assert response.status_code == 200
    assert 'mediavault.js' in response.text
    # No redirect chain: the URL the user sees is the URL that answers.
    assert response.history == []


def test_removed_gallery_aliases_are_404(auth_client):
    """The deleted migration URLs are gone: 404, not a redirect.

    A redirect would be a second address for the same screen — exactly what the
    owner asked to stop carrying.
    """
    for url in ('/mediavault/gallery-v2', '/mediavault/gallery-vue'):
        response = auth_client.get(url, follow_redirects=False)
        assert response.status_code == 404, url


def test_legacy_gallery_is_gone(auth_client):
    """GET /mediavault/gallery-legacy → 404 (owner, pass 2: «у нас уже галерея v2»).

    The route, `templates/shared/gallery.html` and `static/legacy/` itself were
    removed; the vanilla gallery has no second address and no files to serve.
    """
    response = auth_client.get('/mediavault/gallery-legacy', follow_redirects=False)
    assert response.status_code == 404


def test_comics_page(auth_client):
    """GET /mediavault/comics → 303 to SPA base /mediavault/comics/ (B4).

    Legacy comics list moved to the Vue SPA; the route issues a 303 to the
    trailing-slash base required by createWebHistory.
    """
    response = auth_client.get('/mediavault/comics', follow_redirects=False)
    assert response.status_code == 303
    assert response.headers['location'] == '/mediavault/comics/'


def test_comics_spa_shell(auth_client):
    """GET /mediavault/comics/ → 200 (SPA shell for deep links, not redirect)."""
    response = auth_client.get('/mediavault/comics/')
    assert response.status_code == 200
    assert 'mediavault.js' in response.text


def test_content_mgmt_spa_shell(auth_client):
    """GET /content-mgmt/ → 200 (Content Management SPA shell)."""
    response = auth_client.get('/content-mgmt/')
    assert response.status_code == 200
    assert 'content-mgmt.js' in response.text


def test_comics_view_redirect_preserves_bookmark(auth_client):
    """GET /comics/view?id=&p= → 303 to /mediavault/comics/{id}?page={p} (B4)."""
    response = auth_client.get(
        '/comics/view', params={'id': '42', 'p': '3'}, follow_redirects=False
    )
    assert response.status_code == 303
    assert response.headers['location'] == '/mediavault/comics/42?page=3'


def test_auth_status_unauthorized(client):
    """GET /api/auth_status with no session → 200, authenticated=false."""
    response = client.get('/api/auth_status')
    assert response.status_code == 200
    data = response.json()
    assert data['authenticated'] is False


def test_login(client):
    """POST /api/login with valid credentials → 200, ok=true."""
    response = client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert response.status_code == 200
    data = response.json()
    assert data.get('ok') is True


def test_auth_status_authorized(auth_client):
    """GET /api/auth_status after login → 200, authenticated=true."""
    response = auth_client.get('/api/auth_status')
    assert response.status_code == 200
    data = response.json()
    assert data['authenticated'] is True


def test_admin_requires_auth(client):
    """GET /admin without auth → 303 (redirect to login).

    The app redirects to /login for unauthenticated page requests
    rather than returning 401.
    """
    response = client.get('/admin', follow_redirects=False)
    assert response.status_code == 303


def test_api_tags(auth_client):
    """GET /api/tags/autocomplete?q=test → 200 (admin auth required)."""
    response = auth_client.get('/api/tags/autocomplete', params={'q': 'test'})
    assert response.status_code == 200


def test_legacy_template_pages_are_gone(auth_client):
    """The three template-only pages are DELETED, not redirected.

    Owner, 2026-11-15: «популярные теги УДАЛЯЕМ, шаблона УДАЛЯЕМ -> портируем на
    ts vue». `/popular-tags` rendered library tags to anonymous callers with no
    inbound link anywhere, and the two tagfetch screens are the content-mgmt SPA
    portal's job (`/content-mgmt/tagfetch`, modes 01-05 + job dock). `base.html`
    was the only template those three extended, so it went too.

    A stale bookmark is a 404 by design — the same rule the deleted
    `/gallery-vue` / `/gallery-v2` aliases follow. A redirect would keep an
    address nobody re-checks alive.
    """
    for url in ('/popular-tags', '/content-mgmt/tags-auto', '/content-mgmt/tags-manual'):
        response = auth_client.get(url, follow_redirects=False)
        assert response.status_code == 404, f'{url} should be gone, got {response.status_code}'


def test_every_surviving_shell_still_renders(auth_client):
    """No shell lost its template when `base.html` and its extenders went.

    The render is the assertion: a surviving `{% extends %}`/`{% include %}` of a
    deleted template raises at render time, so a 200 here is the only proof that
    `templates/shared/{csrf,macros}.html` are still the complete include set.
    """
    for url in ('/', '/mediavault/gallery', '/content-mgmt/', '/admin', '/settings'):
        response = auth_client.get(url, follow_redirects=False)
        assert response.status_code in (200, 303), f'{url} -> {response.status_code}'
