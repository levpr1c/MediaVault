"""Vault integration (Approach A): status/unlock/lock endpoints + settings keys.

No FUSE/CLI needed: covers locked-state paths, missing-CLI errors,
idempotent lock, and settings plumbing. Live mount paths are verified
manually (fake cryptomator-cli) per plan.
"""
import json


def test_vault_status_locked_by_default(auth_client):
    resp = auth_client.get('/api/vault/status')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['state'] == 'locked'
    assert body['mounted'] is False
    assert 'cli_available' in body
    assert 'vault_configured' in body


def test_vault_unlock_no_password_means_423(auth_client):
    # Point at a dummy executable so the CLI check passes and the
    # missing-password path (423) is exercised instead of 500.
    auth_client.post('/api/settings', json={'cryptomator_cli_path': '/bin/true',
                                              'vault_path': '/tmp/nonexistent-vault'})
    resp = auth_client.post('/api/vault/unlock', json={})
    assert resp.status_code == 423, resp.text
    assert resp.json() == {'error': 'locked_no_password'}
    auth_client.post('/api/settings', json={'cryptomator_cli_path': ''})


def test_vault_unlock_without_cli_means_500(auth_client):
    # Password supplied (skips VaultLocked) but no CLI binary -> RuntimeError -> 500.
    resp = auth_client.post('/api/vault/unlock', json={'password': 'x'})
    assert resp.status_code == 500, resp.text
    assert resp.json() == {'error': 'unlock_failed'}


def test_vault_lock_idempotent(auth_client):
    for _ in range(2):
        resp = auth_client.post('/api/vault/lock')
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True, 'state': 'locked'}


def test_vault_status_requires_auth(client):
    resp = client.get('/api/vault/status')
    assert resp.status_code in (401, 403, 307)


def test_vault_settings_keys_accepted(auth_client):
    payload = {
        'vault_path': '/tmp/nonexistent-vault',
        'vault_mountpoint': '/tmp/nonexistent-mnt',
        'cryptomator_cli_path': '/tmp/nonexistent-cli',
        'vault_idle_minutes': 7,
        'vault_grace_seconds': 5,
    }
    resp = auth_client.post('/api/settings', json=payload)
    assert resp.status_code == 200, resp.text
    resp = auth_client.get('/api/settings')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    for key, value in payload.items():
        assert body.get(key) == value, key
    st = auth_client.get('/api/vault/status').json()
    assert st['vault_configured'] is True
    assert st['cli_available'] is False
