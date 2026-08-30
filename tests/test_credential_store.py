"""Phase E: credential_store (Secret Service) — unit + create_app wiring tests.

Патчим АТРИБУТЫ модуля credential_store (keyring, _HAVE_KEYRING), НЕ
sys.modules['keyring'] — иначе ломается импорт-тайм try/except в самом
модуле. create_app-wiring тесты ОБЯЗАНЫ восстанавливать module-global
singleton _app_state.credential_store / _app_state.settings (fixture
restore_state), иначе тесты заразят друг друга.
"""

from typing import cast

import pytest

import app.state as _state
import credential_store
from app import create_app


class FakeKeyring:
    """In-memory keyring: dict[(service, key)] -> value."""

    def __init__(self, store=None, fail_get=False):
        self._store = dict(store or {})
        self._fail_get = fail_get

    def get_keyring(self):
        return self

    def get_password(self, service, key):
        if self._fail_get:
            raise RuntimeError('wallet locked')
        return self._store.get((service, key))

    def set_password(self, service, key, value):
        self._store[(service, key)] = value

    def delete_password(self, service, key):
        self._store.pop((service, key), None)


@pytest.fixture
def fake_keyring(monkeypatch):
    fk = FakeKeyring()
    monkeypatch.setattr(credential_store, 'keyring', fk)
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', True)
    return fk


@pytest.fixture
def restore_state():
    """Save/restore module-global singletons mutated by create_app()."""
    saved_settings = _state.settings
    saved_cs = _state.credential_store
    yield
    _state.settings = saved_settings
    _state.credential_store = saved_cs


# ── is_available ─────────────────────────────────────────────


def test_is_available_true(fake_keyring):
    assert credential_store.KeyringStore().is_available() is True


def test_is_available_false_no_keyring(monkeypatch):
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', False)
    assert credential_store.KeyringStore().is_available() is False


def test_is_available_false_keyring_error(monkeypatch):
    class BrokenKeyring:
        def get_keyring(self):
            raise RuntimeError('no dbus session')

    monkeypatch.setattr(credential_store, 'keyring', BrokenKeyring())
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', True)
    assert credential_store.KeyringStore().is_available() is False


# ── get/set/delete passthrough ───────────────────────────────


def test_get_set_delete_passthrough(fake_keyring):
    ks = credential_store.KeyringStore()
    ks.set('api:rule34:key', 'v1')
    assert ks.get('api:rule34:key') == 'v1'
    ks.delete('api:rule34:key')
    assert ks.get('api:rule34:key') is None


def test_get_returns_none_on_error(fake_keyring):
    fake_keyring._fail_get = True
    ks = credential_store.KeyringStore()
    assert ks.get('api:rule34:key') is None


# ── init_credential_store ────────────────────────────────────


def test_init_returns_none_when_unavailable(monkeypatch):
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', False)
    assert credential_store.init_credential_store() is None


def test_init_returns_store_when_available(fake_keyring):
    ks = credential_store.init_credential_store()
    assert isinstance(ks, credential_store.KeyringStore)


# ── migrate_old_keys ─────────────────────────────────────────


def test_migrate_flat_keys_to_nested():
    s = {
        'r34_uid': 'u1', 'r34_key': 'k1',
        'dan_login': 'dl', 'dan_key': 'dk',
        'nh_key': 'nk', 'eh_key': 'ek',
    }
    result = credential_store.migrate_old_keys(None, s)
    assert result['credentials']['rule34'] == {'uid': 'u1', 'key': 'k1'}
    assert result['credentials']['danbooru'] == {'login': 'dl', 'key': 'dk'}
    assert result['credentials']['nhentai'] == {'key': 'nk'}
    assert result['credentials']['ehentai'] == {'key': 'ek'}
    assert 'r34_uid' not in result
    assert 'dan_login' not in result


def test_migrate_transfer_and_delete_old_keyring_keys(monkeypatch):
    fk = FakeKeyring(store={
        ('mediavault', 'api:r34_uid'): 'ku',
        ('mediavault', 'api:r34_key'): 'kk',
    })
    monkeypatch.setattr(credential_store, 'keyring', fk)
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', True)
    result = credential_store.migrate_old_keys(credential_store.KeyringStore(), {})
    assert result['credentials']['rule34']['uid'] == 'ku'
    assert result['credentials']['rule34']['key'] == 'kk'
    assert ('mediavault', 'api:r34_uid') not in fk._store
    assert ('mediavault', 'api:r34_key') not in fk._store


def test_migrate_replenish_from_new_keyring_keys(monkeypatch):
    fk = FakeKeyring(store={('mediavault', 'api:rule34:key'): 'rk'})
    monkeypatch.setattr(credential_store, 'keyring', fk)
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', True)
    result = credential_store.migrate_old_keys(credential_store.KeyringStore(), {})
    assert result['credentials']['rule34']['key'] == 'rk'


def test_migrate_setdefault_empty_strings():
    result = credential_store.migrate_old_keys(None, {})
    assert result['credentials'] == {
        'rule34': {'uid': '', 'key': ''},
        'danbooru': {'login': '', 'key': ''},
        'nhentai': {'key': ''},
        'ehentai': {'key': ''},
        'joyreactor': {'username': '', 'password': ''},
    }


def test_migrate_locked_wallet_noop(monkeypatch):
    """Locked wallet: get/delete silently no-op — migration safely deferred."""
    fk = FakeKeyring(store={('mediavault', 'api:r34_uid'): 'ku'}, fail_get=True)
    monkeypatch.setattr(credential_store, 'keyring', fk)
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', True)
    result = credential_store.migrate_old_keys(credential_store.KeyringStore(), {})
    assert result['credentials']['rule34']['uid'] == ''
    assert ('mediavault', 'api:r34_uid') in fk._store  # not deleted


# ── create_app wiring ────────────────────────────────────────


def test_create_app_wiring_sets_credential_store(monkeypatch, fake_keyring, restore_state):
    settings: dict[str, object] = {
        'media_dir': '',
        'secret_key': 'test-secret-key',
        'credential_backend': 'KeyringStore',
        'r34_uid': 'flat_uid',
    }
    create_app(settings=settings)
    assert _state.credential_store is not None
    assert _state.credential_store.name() == 'KeyringStore'
    creds = cast(dict[str, dict[str, str]], settings['credentials'])
    assert creds['rule34']['uid'] == 'flat_uid'
    assert 'r34_uid' not in settings


def test_create_app_wiring_failed_init_keeps_backend(monkeypatch, restore_state):
    monkeypatch.setattr(credential_store, '_HAVE_KEYRING', False)
    settings = {
        'media_dir': '',
        'secret_key': 'test-secret-key',
        'credential_backend': 'KeyringStore',
    }
    create_app(settings=settings)
    assert _state.credential_store is None
    assert _state.settings.get('credential_backend') == 'KeyringStore'
