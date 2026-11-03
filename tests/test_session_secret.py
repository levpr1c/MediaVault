"""The session signer lives in ~/.config/MediaVault/session.key, never in settings.json.

Pins the migration path: a legacy `secret_key` in settings.json is MOVED to the
key file (same value, so live sessions survive) and removed from settings.
"""

import json
import os
import stat

import pytest

from app import config

_LEGACY = 'ab' * 32  # 64 hex chars, the shape ensure_session_secret() writes


@pytest.fixture
def settings_dir(tmp_path, monkeypatch):
    """Point config's settings paths at a temp dir and drop the 5 s cache.

    ensure_session_secret() resolves the key path from SETTINGS_DIR at call time
    (like the rest of the path helpers), so patching the module globals is enough.
    """
    settings_file = tmp_path / 'settings.json'
    monkeypatch.setattr(config, 'SETTINGS_DIR', str(tmp_path))
    monkeypatch.setattr(config, 'SETTINGS_FILE', str(settings_file))
    monkeypatch.setattr(config, '_settings_cache', None)
    return tmp_path, settings_file


def _write_settings(path, payload: dict) -> None:
    path.write_text(json.dumps(payload), encoding='utf-8')


def test_session_secret_path_is_beside_settings(settings_dir):
    tmp_path, _ = settings_dir
    assert config.session_secret_path() == os.path.join(str(tmp_path), 'session.key')


def test_migration_moves_key_out_of_settings(settings_dir):
    """Legacy secret_key → key file, same value, gone from settings.json."""
    tmp_path, settings_file = settings_dir
    _write_settings(settings_file, {'secret_key': _LEGACY, 'media_dir': ''})

    secret = config.ensure_session_secret()

    assert secret == _LEGACY, 'migration must KEEP the old key, not generate a new one'
    key_file = tmp_path / 'session.key'
    assert key_file.read_text(encoding='utf-8') == _LEGACY

    saved = json.loads(settings_file.read_text(encoding='utf-8'))
    assert 'secret_key' not in saved, 'settings.json must no longer hold the signer'
    assert saved['media_dir'] == '', 'surrounding settings survive the migration'
    assert config.load_session_secret() == _LEGACY


def test_key_file_is_0600(settings_dir):
    tmp_path, settings_file = settings_dir
    _write_settings(settings_file, {})

    config.ensure_session_secret()

    mode = stat.S_IMODE(os.stat(tmp_path / 'session.key').st_mode)
    assert mode == 0o600, f'key file mode is {oct(mode)}'


def test_two_calls_return_the_same_secret(settings_dir):
    tmp_path, settings_file = settings_dir
    _write_settings(settings_file, {})

    first = config.ensure_session_secret()
    second = config.ensure_session_secret()

    assert first == second
    assert len(first) == 64, 'token_hex(32) is 64 hex chars'
    assert (tmp_path / 'session.key').read_text(encoding='utf-8') == first


def test_fresh_install_generates_and_does_not_touch_settings(settings_dir):
    """No key file + no secret_key → generate; settings.json must not gain one."""
    tmp_path, settings_file = settings_dir
    _write_settings(settings_file, {'media_dir': ''})

    secret = config.ensure_session_secret()

    assert len(secret) == 64
    assert (tmp_path / 'session.key').read_text(encoding='utf-8') == secret
    saved = json.loads(settings_file.read_text(encoding='utf-8'))
    assert 'secret_key' not in saved


def test_create_app_signs_with_the_key_file_secret(settings_dir):
    """create_app() takes the secret from the key file, not from settings.

    The middleware is wired into `user_middleware` and instantiated lazily on
    the first request, so the kwargs are read off the registry entry. Since
    pass 1c-1 the value peppers the sessions.ip_hash/ua_hash columns instead of
    signing a cookie — the key file and its migration path are unchanged.
    """
    from app import create_app
    from app import state as _app_state
    from app.session_server import ServerSessionMiddleware

    _, settings_file = settings_dir
    _write_settings(settings_file, {'secret_key': _LEGACY, 'media_dir': '', 'log_level': 'info'})

    saved_state = _app_state.settings
    try:
        created = create_app(settings={'media_dir': '', 'secret_key': 'ignored-by-create-app'})
    finally:
        _app_state.settings = saved_state

    entry = next(m for m in created.user_middleware if m.cls is ServerSessionMiddleware)
    kwargs = entry.kwargs if getattr(entry, 'kwargs', None) is not None else entry.args[0]
    assert kwargs['secret_key'] == _LEGACY
