"""T16 verification: /settings рендерится для залогиненного не-админа (read-only Vue shell).

Паттерн user-роли из test_settings_metrics.py (T10): INSERT OR IGNORE 'regular'
в users + POST /api/login, затем GET страницы.
"""

import sqlite3

from werkzeug.security import generate_password_hash

from app.config import _DB_PATH


def test_settings_page_accessible_for_user(client):
    """GET /settings под залогиненным юзером → 200, Vue mount shell без легаси."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            "INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)",
            ['regular', generate_password_hash('pass123'), 'user'],
        )
        conn.commit()
    finally:
        conn.close()

    resp = client.post('/api/login', json={'username': 'regular', 'password': 'pass123'})
    assert resp.status_code == 200

    page = client.get('/settings')
    assert page.status_code == 200
    html = page.text
    assert 'id="mv-settings"' in html
    assert 'data-is-admin="false"' in html
    assert 'data-settings=' in html
    assert 'var SettingsApp' not in html
    assert 'settings.css' not in html
