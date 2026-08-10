"""T16 verification: /settings рендерится для залогиненного не-админа (read-only Vue shell).

Использует user_client фикстуру (conftest.py) — user-роль 'regular' + POST /api/login.
Standalone-сборка: страница грузит только свой settings-бандл, без lightbox.js.
"""


def test_settings_page_accessible_for_user(user_client):
    """GET /settings под залогиненным юзером → 200, standalone Vue mount shell."""
    resp = user_client.get('/settings')
    assert resp.status_code == 200
    html = resp.text
    assert 'id="mv-settings"' in html
    assert 'data-is-admin="false"' in html
    assert 'data-settings=' in html
    assert '/static/dist/settings/assets/settings.css' in html
    assert '/static/dist/settings/assets/settings.js' in html
    assert 'lightbox.js' not in html
    assert 'var SettingsApp' not in html
