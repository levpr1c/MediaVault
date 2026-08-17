"""Tests for T15: atomic swap /admin-vue → /admin (legacy admin removed).

(a) GET /admin (admin) → 200 SPA shell, содержит #mv-admin-app;
(b) GET /admin/users (catch-all) → 200 SPA shell;
(c) GET /admin-vue → 404 (старый URL мёртв);
(d) GET /api/admin/access → 200 (API-контракт легаси сохранён для Vue SPA).
"""


def test_admin_serves_vue_spa(auth_client):
    """(a) GET /admin под админом → 200 HTML с #mv-admin-app."""
    resp = auth_client.get('/admin')
    assert resp.status_code == 200
    assert 'text/html' in resp.headers.get('content-type', '')
    assert 'mv-admin-app' in resp.text


def test_admin_users_serves_spa_catch_all(auth_client):
    """(b) GET /admin/users → 200 SPA shell (Vue Router HTML5 history mode)."""
    resp = auth_client.get('/admin/users')
    assert resp.status_code == 200
    assert 'text/html' in resp.headers.get('content-type', '')
    assert 'mv-admin-app' in resp.text


def test_admin_vue_old_url_404(auth_client):
    """(c) GET /admin-vue → 404 (легаси URL удалён атомарно)."""
    resp = auth_client.get('/admin-vue')
    assert resp.status_code == 404


def test_admin_api_users_still_works(auth_client):
    """(d) GET /api/admin/access → 200 + список пользователей (легаси API жив)."""
    resp = auth_client.get('/api/admin/access')
    assert resp.status_code == 200
    data = resp.json()
    assert 'users' in data
    assert any(u['username'] == 'admin' for u in data['users'])
