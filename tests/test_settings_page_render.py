"""T9 verification (throwaway): /settings renders standalone Vue shell, no inline SettingsApp JS."""

def test_settings_page_renders_vue_shell(auth_client):
    resp = auth_client.get('/settings')
    assert resp.status_code == 200
    html = resp.text
    assert 'id="mv-settings"' in html
    assert 'data-is-admin="true"' in html
    assert 'data-settings=' in html
    assert 'var SettingsApp' not in html
    assert 'SettingsApp.switchTab' not in html
    assert '/static/dist/settings/assets/settings.css' in html
    assert '/static/dist/settings/assets/settings.js' in html
    assert 'lightbox.js' not in html
