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
    """GET /mediavault/comics → 200 (MV comics list page, requires auth)."""
    response = auth_client.get('/mediavault/comics')
    assert response.status_code == 200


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
