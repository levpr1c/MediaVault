"""B1: глобальный effects_level 0..3 (миграция bool → уровень).

- load_settings мигрирует legacy effects/three_bg в effects_level;
- POST /api/effects принимает {effects_level} и legacy {effects: bool},
  после сохранения уровня bool-производные пересчитываются;
- POST /api/settings принимает effects_level и legacy effects/three_bg.
"""

import contextlib
import json
import os

import pytest

from app import state as _app_state
from app.config import SETTINGS_FILE, load_settings


@pytest.fixture(autouse=True)
def _restore_settings_file():
    """Снимок settings.json + _state.settings до теста, восстановление после.

    Суит не изолирован: /api/effects и /api/settings пишут в общий файл
    (паттерн test_account._restore_app_settings).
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


def test_load_settings_migrates_legacy_bools_to_level():
    """(a) legacy bool-настройки → effects_level по контракту миграции."""
    cases = [
        ({'effects': False, 'three_bg': False}, 1),
        ({'effects': True, 'three_bg': False}, 2),
        ({'effects': True, 'three_bg': True}, 3),
    ]
    for legacy, expected in cases:
        _write_settings(legacy)
        s = load_settings()
        assert s['effects_level'] == expected, legacy
        # старые bool не удаляются (совместимость с легаси-читателями)
        assert 'effects' in s and 'three_bg' in s


def test_load_settings_keeps_existing_effects_level():
    """(b) уже записанный effects_level не переопределяется миграцией."""
    _write_settings({'effects': True, 'three_bg': True, 'effects_level': 0})
    s = load_settings()
    assert s['effects_level'] == 0


def test_load_settings_defaults_level_3():
    """(c) отсутствие файла настроек → дефолты, уровень 3."""
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)
    s = load_settings()
    assert s['effects_level'] == 3


def test_api_effects_level_saves_with_derived_bools(auth_client):
    """(d) POST /api/effects {effects_level: 2} → уровень + производные."""
    resp = auth_client.post('/api/effects', json={'effects_level': 2})
    assert resp.status_code == 200
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 2
    assert s['effects'] is True      # level >= 2
    assert s['three_bg'] is False    # level < 3


def test_api_effects_clamps_level(auth_client):
    """(e) уровень вне 0..3 зажимается."""
    resp = auth_client.post('/api/effects', json={'effects_level': 9})
    assert resp.status_code == 200
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 3
    assert s['three_bg'] is True


def test_api_effects_legacy_bool_converted(auth_client):
    """(f) legacy {effects: bool} → уровень (true→3, false→1)."""
    auth_client.post('/api/effects', json={'effects': True})
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 3
    assert s['three_bg'] is True

    auth_client.post('/api/effects', json={'effects': False})
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 1
    assert s['effects'] is False
    assert s['three_bg'] is False


def test_api_settings_accepts_effects_level(auth_client):
    """(g) POST /api/settings {effects_level: 0} → уровень 0 + производные False."""
    resp = auth_client.post('/api/settings', json={'effects_level': 0})
    assert resp.status_code == 200
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 0
    assert s['effects'] is False
    assert s['three_bg'] is False


def test_api_settings_legacy_bools_to_level(auth_client):
    """(h) legacy effects/three_bg в payload /api/settings → уровень + производные."""
    auth_client.post('/api/effects', json={'effects_level': 3})  # базовая линия: оба True
    auth_client.post('/api/settings', json={'three_bg': False})
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 2
    assert s['effects'] is True
    assert s['three_bg'] is False

    auth_client.post('/api/settings', json={'effects': False})
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 1

    auth_client.post('/api/settings', json={'effects': True, 'three_bg': True})
    s = auth_client.get('/api/settings').json()
    assert s['effects_level'] == 3
    assert s['three_bg'] is True
