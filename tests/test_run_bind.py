"""B1: deployment-режим — POST /api/settings (admin-only) + resolve_bind в run.py.

- POST /api/settings {'deployment': 'public'} под админом → сохранено в settings.json;
- под не-админом → проигнорировано (фильтр _USER_EDITABLE_SETTINGS_KEYS, L201-202 misc.py);
- невалидное значение → валидация по _SETUP_DEPLOYMENT_MODES → 'personal';
- resolve_bind: personal → 127.0.0.1, public → 0.0.0.0, явный CLI --bind в приоритете.
"""

import contextlib
import json
import os

import pytest

from app import state as _app_state
from app.config import SETTINGS_FILE, load_settings
from run import resolve_bind


@pytest.fixture(autouse=True)
def _restore_settings_file():
    """Снимок settings.json + _state.settings до теста, восстановление после.

    Суит не изолирован: /api/settings пишет в общий файл (паттерн
    test_account._restore_app_settings / test_effects_level).
    """
    orig_state = _app_state.settings
    orig_file = None
    with contextlib.suppress(FileNotFoundError), open(SETTINGS_FILE) as f:
        orig_file = f.read()
    yield
    _app_state.settings = orig_state
    if orig_file is None:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(SETTINGS_FILE)
    else:
        with open(SETTINGS_FILE, 'w') as f:
            f.write(orig_file)


def _write_settings(payload: dict) -> None:
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(payload, f)


def test_api_settings_deployment_admin_saved(auth_client):
    """(a) admin POST {deployment: public} → сохранено."""
    _write_settings({'deployment': 'personal'})
    resp = auth_client.post('/api/settings', json={'deployment': 'public'})
    assert resp.status_code == 200
    s = auth_client.get('/api/settings').json()
    assert s['deployment'] == 'public'
    with open(SETTINGS_FILE) as f:
        assert json.load(f)['deployment'] == 'public'


def test_api_settings_deployment_non_admin_ignored(user_client):
    """(b) не-админ POST {deployment: public} → проигнорировано (осталось 'personal')."""
    _write_settings({'deployment': 'personal'})
    resp = user_client.post('/api/settings', json={'deployment': 'public'})
    assert resp.status_code == 200
    s = user_client.get('/api/settings').json()
    assert s['deployment'] == 'personal'
    with open(SETTINGS_FILE) as f:
        assert json.load(f)['deployment'] == 'personal'


def test_api_settings_deployment_invalid_value_falls_back(auth_client):
    """(c) невалидный режим (не из _SETUP_DEPLOYMENT_MODES) → 'personal'."""
    _write_settings({'deployment': 'personal'})
    resp = auth_client.post('/api/settings', json={'deployment': 'lan'})
    assert resp.status_code == 200
    s = auth_client.get('/api/settings').json()
    assert s['deployment'] == 'personal'


def test_load_settings_defaults_deployment_personal():
    """(d) config.load_settings: отсутствие ключа → 'personal' (контракт setdefault)."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)
    s = load_settings()
    assert s['deployment'] == 'personal'


def test_resolve_bind_public():
    """(e) deployment=public → 0.0.0.0."""
    assert resolve_bind(None, {'deployment': 'public'}) == '0.0.0.0'


def test_resolve_bind_personal():
    """(f) deployment=personal → 127.0.0.1."""
    assert resolve_bind(None, {'deployment': 'personal'}) == '127.0.0.1'


def test_resolve_bind_cli_wins():
    """(g) явный CLI --bind в приоритете над settings.json."""
    assert resolve_bind('192.168.1.5', {'deployment': 'public'}) == '192.168.1.5'
    assert resolve_bind('0.0.0.0', {'deployment': 'personal'}) == '0.0.0.0'


def test_resolve_bind_default_localhost():
    """(h) нет deployment в settings → 127.0.0.1 (безопасный дефолт)."""
    assert resolve_bind(None, {}) == '127.0.0.1'
