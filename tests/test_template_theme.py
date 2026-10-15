"""C5: SPA-шеллы несут data-theme из настроек (паттерн templates/admin.html:2).

Регрессия фазы B: content-mgmt.html/mediavault.html захардкожены
data-theme="dark" — смена темы в настройках не отражалась на SPA-шеллах.
"""

import os
import re

from app.config import SETTINGS_FILE

SPA_SHELLS = ('/content-mgmt/', '/mediavault/', '/mediavault/search', '/mediavault/comics/',
              '/mediavault/gallery-vue')


def _theme_of(html: str) -> str:
    """Достать data-theme из <html ...>."""
    m = re.search(r'<html[^>]*data-theme="([^"]+)"', html)
    assert m, f'data-theme не найден в HTML: {html[:200]!r}'
    return m.group(1)


def _unlink_settings() -> None:
    if os.path.exists(SETTINGS_FILE):
        os.unlink(SETTINGS_FILE)


def test_spa_shells_render_default_theme(auth_client):
    """(a) без файла настроек тема по умолчанию (dark) в обоих SPA-шеллах."""
    _unlink_settings()  # суит шарит settings.json — не полагаемся на чужое состояние
    try:
        for path in SPA_SHELLS:
            resp = auth_client.get(path)
            assert resp.status_code == 200
            assert _theme_of(resp.text) == 'dark'
    finally:
        _unlink_settings()


def test_spa_shells_follow_settings_theme_change(auth_client):
    """(b) POST /api/settings theme=light → шеллы рендерят data-theme="light"."""
    try:
        resp = auth_client.post('/api/settings', json={'theme': 'light'})
        assert resp.status_code == 200
        for path in SPA_SHELLS:
            resp = auth_client.get(path)
            assert resp.status_code == 200
            assert _theme_of(resp.text) == 'light'
    finally:
        auth_client.post('/api/settings', json={'theme': 'dark'})


def _lang_of(html: str) -> str:
    """Достать lang из <html ...>."""
    m = re.search(r'<html[^>]*\blang="([^"]+)"', html)
    assert m, f'lang не найден в HTML: {html[:200]!r}'
    return m.group(1)


def test_cm_shell_lang_follows_cookie(auth_client):
    """task-26: content-mgmt.html был захардкожен lang="en" — vue-i18n читает
    documentElement.lang (i18n/index.ts:13) и не мог загрузить RU даже при
    cookie mediavault_lang=ru (i18n.py get_lang).

    (a) без cookie → lang="en"; (b) cookie mediavault_lang=ru → lang="ru"
    на базовом роуте И на catchall deep-link.
    """
    resp = auth_client.get('/content-mgmt/')
    assert resp.status_code == 200
    assert _lang_of(resp.text) == 'en'

    auth_client.cookies.set('mediavault_lang', 'ru')
    try:
        for path in ('/content-mgmt/', '/content-mgmt/tags'):
            resp = auth_client.get(path)
            assert resp.status_code == 200
            assert _lang_of(resp.text) == 'ru', f'{path} не отдаёт lang="ru"'
    finally:
        auth_client.cookies.delete('mediavault_lang')
