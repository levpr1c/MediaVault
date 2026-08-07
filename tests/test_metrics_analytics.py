"""Tests for T4: analytical counters on successful operations.

Covers the additive ``.inc()`` calls added to
``src/app/routes/{auth,content_search,admin,db_mgmt}.py`` on the SUCCESS
paths only — validation failures must NOT increment:

(a) login admin → logins_total{device, role=admin}
(b) content search → searches_total{source, type=tag|text}
(c) download → downloads_total{site}; 400 → no increment
(d) rescan/full → scans_total{kind=full}; media_dir unset → no increment
(e) regenerate_thumbnails → thumb_regens_total{kind=all}

Label assertions use ``REGISTRY.get_sample_value`` because
``collect_snapshot()`` returns aggregated sums (no per-label breakdown).
"""

from prometheus_client import REGISTRY

import backends
from app import state as app_state
from app.config import save_settings


def _value(name: str, labels: dict) -> float:
    """Текущее значение labelled-счётчика (0, если серия ещё не создана)."""
    return REGISTRY.get_sample_value(name, labels) or 0.0


def test_a_login_increments_logins_total(client):
    """(a) Успешный login admin → logins_total{device, role=admin} +1.

    Неудачный login (401) НЕ инкрементит счётчик.
    """
    labels = {'device': 'desktop', 'role': 'admin'}
    before = _value('logins_total', labels)
    resp = client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert resp.status_code == 200
    assert resp.json().get('ok') is True
    assert _value('logins_total', labels) == before + 1

    before = _value('logins_total', labels)
    bad = client.post('/api/login', json={'username': 'admin', 'password': 'wrong-pass'})
    assert bad.status_code == 401
    assert _value('logins_total', labels) == before


def test_b_searches_total_tag_and_text(auth_client, monkeypatch):
    """(b) q=cat → searches_total{source=r34,dan, type=tag}; q='my big query' → type=text.

    ``backends.search_tags`` фейкается (как в test_content_search_tags.py) —
    сеть не нужна, эндпоинт отвечает 200 с пустыми результатами.
    """

    async def _fake_search(*args, **kwargs):
        return {'results': [], 'total': 0}

    monkeypatch.setattr(backends, 'search_tags', _fake_search)

    tag_labels = {'source': 'r34,dan', 'type': 'tag'}
    text_labels = {'source': 'r34,dan', 'type': 'text'}

    before_tag = _value('searches_total', tag_labels)
    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'cat', 'sites': 'r34,dan'})
    assert resp.status_code == 200
    assert _value('searches_total', tag_labels) == before_tag + 1

    before_text = _value('searches_total', text_labels)
    resp = auth_client.get('/api/content-mgmt/search', params={'q': 'my big query', 'sites': 'r34,dan'})
    assert resp.status_code == 200
    assert _value('searches_total', text_labels) == before_text + 1


def test_c_downloads_total_success_only(auth_client, tmp_path):
    """(c) download → downloads_total{site=danbooru} +1; неудача → без инкремента.

    Happy-path обходится без сети: файл уже существует в
    media_dir/Downloads/Danbooru/, поэтому httpx-загрузка не выполняется.
    """
    labels = {'site': 'danbooru'}
    before = _value('downloads_total', labels)
    # media_dir не настроен → 400, счётчик не трогаем
    orig = app_state.settings.get('media_dir', '')
    app_state.settings['media_dir'] = ''
    save_settings(dict(app_state.settings))
    try:
        resp = auth_client.post(
            '/api/content-mgmt/search/download',
            json={'url': 'http://example.com/pic.jpg', 'source': 'dan'},
        )
        assert resp.status_code == 400
        assert _value('downloads_total', labels) == before
    finally:
        app_state.settings['media_dir'] = orig
        save_settings(dict(app_state.settings))

    media_dir = tmp_path / 'media'
    target = media_dir / 'Downloads' / 'Danbooru'
    target.mkdir(parents=True)
    (target / 'pic.jpg').write_bytes(b'fake-jpeg-bytes')

    orig = app_state.settings.get('media_dir', '')
    app_state.settings['media_dir'] = str(media_dir)
    save_settings(dict(app_state.settings))
    try:
        before = _value('downloads_total', labels)
        resp = auth_client.post(
            '/api/content-mgmt/search/download',
            json={'url': 'http://example.com/pic.jpg', 'source': 'dan', 'tags': ''},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json().get('exists') is True
        assert _value('downloads_total', labels) == before + 1
    finally:
        app_state.settings['media_dir'] = orig
        save_settings(dict(app_state.settings))


def test_d_scans_total_full(auth_client, tmp_path):
    """(d) rescan/full: media_dir пуст → 400 без инкремента; настроен → scans_total{kind=full}+1."""
    labels = {'kind': 'full'}
    before = _value('scans_total', labels)
    # media_dir не настроен → 400, счётчик не трогаем
    orig = app_state.settings.get('media_dir', '')
    app_state.settings['media_dir'] = ''
    save_settings(dict(app_state.settings))
    try:
        resp = auth_client.post('/api/rescan/full')
        assert resp.status_code == 400
        assert _value('scans_total', labels) == before
    finally:
        app_state.settings['media_dir'] = orig
        save_settings(dict(app_state.settings))

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    orig = app_state.settings.get('media_dir', '')
    app_state.settings['media_dir'] = str(media_dir)
    save_settings(dict(app_state.settings))
    try:
        before = _value('scans_total', labels)
        resp = auth_client.post('/api/rescan/full')
        assert resp.status_code == 200, resp.text
        assert resp.json().get('async') is True
        assert _value('scans_total', labels) == before + 1
    finally:
        app_state.settings['media_dir'] = orig
        save_settings(dict(app_state.settings))


def test_e_thumb_regens_total_all(auth_client):
    """(e) regenerate_thumbnails → thumb_regens_total{kind=all} +1."""
    labels = {'kind': 'all'}
    before = _value('thumb_regens_total', labels)
    resp = auth_client.post('/api/regenerate_thumbnails')
    assert resp.status_code == 200, resp.text
    assert resp.json().get('ok') is True
    assert _value('thumb_regens_total', labels) == before + 1
