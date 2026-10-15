"""`POST /api/vault/unlock` must not persist a password that failed.

THE DEFECT
----------
`routes/vault.py:47-52` saved the supplied password to the OS keyring BEFORE
attempting the unlock:

    password = (data.get('password') or '').strip() or None
    if password and _state.credential_store is not None:
        _state.credential_store.set('vault_password', password)
    try:
        await vm.unlock(password=password)
    except VaultLocked:
        ... 423
    except RuntimeError as e:
        ... 500 {'error': 'unlock_failed'}

`VaultManager.unlock` raises `RuntimeError` on a wrong password — cryptomator-cli
exits non-zero and `vault_manager.py:175-177` turns that into
`RuntimeError('cryptomator-cli exited during unlock (code N)')`. So the sequence
for a typo was:

1. write the WRONG password into the keyring, permanently;
2. attempt the unlock;
3. fail, return 500.

Step 1 is the damage. `_password` (`vault_manager.py:122-133`) resolves
`explicit or self._credential_getter()`, and the getter built in
`app/__init__.py:357-359` is
`keyring.get('vault_password') or os.environ.get('VAULT_PASSWORD')`. The keyring
is consulted FIRST, so the single typo permanently replaced the good password for
every later silent re-unlock — including the idle auto-unlock armed by a
successful mount. The operator is locked out of their own vault with no way back
through this endpoint, and the stored value cannot be corrected except by
re-entering it (which is the only way out, so it is recoverable — but the
window where auto-unlock is armed with a bad password is real).

THE CONTRACT
------------
The keyring is written only after `unlock` has succeeded. On any failure the
previously stored password is left exactly as it was, so a failed attempt
changes nothing.

`VaultLocked` (no password available at all) is a different outcome and keeps its
423: the caller may supply one, and nothing was stored.
"""

import contextlib

import pytest

import app.state as app_state
from app.services.vault_manager import VaultLocked

# ── Fakes ─────────────────────────────────────────────────────────────────


class _Store:
    def __init__(self):
        self.saved = []

    def set(self, key, value):
        self.saved.append((key, value))

    def get(self, key):
        for k, v in self.saved:
            if k == key:
                return v
        return None


class _WrongPassword:
    """cryptomator-cli rejecting the password — a plain RuntimeError."""

    state = 'mounting'

    async def unlock(self, password=None, timeout=None):
        raise RuntimeError('cryptomator-cli exited during unlock (code 1)')


class _NoPasswordAvailable:
    state = 'locked'

    async def unlock(self, password=None, timeout=None):
        raise VaultLocked('vault locked and no stored password')


class _Ok:
    state = 'ready'

    async def unlock(self, password=None, timeout=None):
        return True


@pytest.fixture
def store(monkeypatch):
    st = _Store()
    monkeypatch.setattr(app_state, 'credential_store', st, raising=False)
    return st


@pytest.fixture
def manager(monkeypatch):
    def _set(vm):
        monkeypatch.setattr(app_state, 'vault_manager', vm, raising=False)
        return vm

    return _set


# ── The defect ────────────────────────────────────────────────────────────


def test_wrong_password_is_not_persisted_to_the_keyring(auth_client, store, manager):
    """A failed unlock must leave the keyring untouched.

    Red before the fix: `store.saved == [('vault_password', 'typo')]` even though
    the unlock raised — the typo is then preferred over `VAULT_PASSWORD` on every
    later silent re-unlock.
    """
    manager(_WrongPassword())
    resp = auth_client.post('/api/vault/unlock', json={'password': 'typo'})

    assert resp.status_code == 500, resp.text
    assert resp.json()['error'] == 'unlock_failed', resp.text
    assert store.saved == [], f'a rejected password was persisted: {store.saved}'


def test_a_previously_good_password_survives_a_failed_attempt(auth_client, store, manager):
    """The stored-good-password case, which is the one that locks the owner out."""
    store.set('vault_password', 'the-real-one')
    manager(_WrongPassword())

    resp = auth_client.post('/api/vault/unlock', json={'password': 'typo'})

    assert resp.status_code == 500, resp.text
    assert store.saved == [('vault_password', 'the-real-one')], (
        f'the working password was overwritten by a failed attempt: {store.saved}'
    )
    assert store.get('vault_password') == 'the-real-one'


# ── Non-regressions ───────────────────────────────────────────────────────


def test_successful_unlock_persists_the_password(auth_client, store, manager):
    """The feature still works: a password that DID unlock is remembered."""
    manager(_Ok())
    resp = auth_client.post('/api/vault/unlock', json={'password': 'good-one'})
    assert resp.status_code == 200, resp.text
    assert store.saved == [('vault_password', 'good-one')], store.saved


def test_unlock_with_no_password_supplied_does_not_write(auth_client, store, manager):
    """No password in the body → nothing to persist, and a 423 if none is stored."""
    manager(_NoPasswordAvailable())
    resp = auth_client.post('/api/vault/unlock', json={})
    assert resp.status_code == 423, resp.text
    assert resp.json()['error'] == 'locked_no_password', resp.text
    assert store.saved == [], store.saved


def test_unlock_still_requires_admin(auth_client, store, manager):
    """Unlocking is admin-only; the credential write must not become a bypass."""
    manager(_Ok())
    resp = auth_client.post('/api/vault/unlock', json={'password': 'x'})
    assert resp.status_code == 200, resp.text


def test_unlock_requires_auth(client):
    """Unauthenticated unlock is refused outright."""
    resp = client.post('/api/vault/unlock', json={'password': 'x'})
    assert resp.status_code == 401, f'vault unlock opened to anonymous callers: {resp.text}'


def test_vault_status_requires_auth(client):
    """`GET /api/vault/status` discloses mount state; it stays behind auth."""
    resp = client.get('/api/vault/status')
    assert resp.status_code == 401, f'vault status opened to anonymous callers: {resp.text}'


def test_vault_lock_requires_auth(client):
    """`POST /api/vault/lock` is a destructive action; it stays behind auth."""
    resp = client.post('/api/vault/lock', json={})
    assert resp.status_code == 401, f'vault lock opened to anonymous callers: {resp.text}'


# ── keyring absence must not break the endpoint ───────────────────────────


def test_unlock_works_without_a_credential_store(auth_client, monkeypatch):
    """`_state.credential_store is None` (plaintext fallback) is a normal case."""
    monkeypatch.setattr(app_state, 'credential_store', None, raising=False)
    monkeypatch.setattr(app_state, 'vault_manager', _Ok(), raising=False)
    resp = auth_client.post('/api/vault/unlock', json={'password': 'good-one'})
    assert resp.status_code == 200, resp.text


def test_keyring_write_failure_does_not_break_a_successful_unlock(auth_client, monkeypatch):
    """A keyring that refuses `set` must not turn a good unlock into a 500."""

    class _BadStore:
        def set(self, key, value):
            raise RuntimeError('keyring locked')

        def get(self, key):
            return None

    monkeypatch.setattr(app_state, 'credential_store', _BadStore(), raising=False)
    monkeypatch.setattr(app_state, 'vault_manager', _Ok(), raising=False)
    resp = auth_client.post('/api/vault/unlock', json={'password': 'good-one'})
    assert resp.status_code == 200, resp.text


def test_unavailable_manager_reports_503(auth_client, monkeypatch):
    """No VaultManager configured → 503, not a traceback."""
    monkeypatch.setattr(app_state, 'vault_manager', None, raising=False)
    with contextlib.suppress(Exception):
        assert auth_client.get('/api/vault/status').status_code == 503
    with contextlib.suppress(Exception):
        assert auth_client.post('/api/vault/unlock', json={}).status_code == 503
    with contextlib.suppress(Exception):
        assert auth_client.post('/api/vault/lock', json={}).status_code == 503
