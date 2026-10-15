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


def test_gallery_page(auth_client):
    """GET /mediavault/gallery → 200 (MV gallery page, requires auth)."""
    response = auth_client.get('/mediavault/gallery')
    assert response.status_code == 200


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


def test_gallery_vue_spa_shell(auth_client):
    """GET /mediavault/gallery-vue → 200 (Gallery-Vue SPA shell, perm view)."""
    response = auth_client.get('/mediavault/gallery-vue')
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
