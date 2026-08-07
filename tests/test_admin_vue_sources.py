"""Tests for /api/admin-vue/sources — capabilities advertisement.

Регрессия: ping_mirror не объявлялся в capabilities плагинов с mirror_url,
из-за чего фронтенд (availableTests из usePingTest) всегда держал чекбокс
«Пинг зеркала» задизейбленным — зеркала было невозможно пинговать.
"""


class _StubPluginManager:
    """Мини-заглушка PluginManager.list_loaded() для теста sources API."""

    def __init__(self, plugins: list[dict]):
        self._plugins = plugins

    def list_loaded(self) -> list[dict]:
        return self._plugins


def _plugin_entry(name: str, mirror: str = '', methods: list[str] | None = None) -> dict:
    return {
        'name': name,
        'display_name': name.capitalize(),
        'methods': methods or ['search'],
        'metadata': ({'mirror': mirror} if mirror else {}),
    }


def test_sources_plugin_with_mirror_gets_ping_mirror_capability(app, auth_client):
    """Плагин с mirror_url объявляет ping_mirror в capabilities."""
    app.state.plugin_manager = _StubPluginManager(
        [_plugin_entry('hentaichan', mirror='https://x9.h-chan.me')]
    )

    resp = auth_client.get('/api/admin-vue/sources')
    assert resp.status_code == 200

    hentaichan = next(s for s in resp.json()['sources'] if s['id'] == 'hentaichan')
    assert hentaichan['type'] == 'plugin'
    assert hentaichan['mirror_url'] == 'https://x9.h-chan.me'
    assert 'ping_mirror' in hentaichan['capabilities']
    # Базовые тесты плагина не должны пропасть
    assert set(['ping', 'search', 'preview', 'details']).issubset(hentaichan['capabilities'])


def test_sources_plugin_without_mirror_has_no_ping_mirror(app, auth_client):
    """Плагин без зеркала НЕ объявляет ping_mirror."""
    app.state.plugin_manager = _StubPluginManager(
        [_plugin_entry('plainplugin')]
    )

    resp = auth_client.get('/api/admin-vue/sources')
    assert resp.status_code == 200

    plugin = next(s for s in resp.json()['sources'] if s['id'] == 'plainplugin')
    assert plugin['mirror_url'] == ''
    assert 'ping_mirror' not in plugin['capabilities']


def test_sources_plugin_without_search_is_skipped(app, auth_client):
    """Плагин без метода search не попадает в sources (нет ping_mirror)."""
    app.state.plugin_manager = _StubPluginManager(
        [_plugin_entry('nosearch', methods=['download'])]
    )

    resp = auth_client.get('/api/admin-vue/sources')
    assert resp.status_code == 200

    ids = [s['id'] for s in resp.json()['sources']]
    assert 'nosearch' not in ids
