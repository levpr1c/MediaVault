"""Regression: hardened POST /api/import_db failure modes (DB import fix).

The import flow must reject non-SQLite / truncated uploads without touching
the live DB, refuse concurrent imports with 409, and produce an unconditional
pre-import backup on success.
"""

import contextlib
import glob
import os
import shutil
import sqlite3
import tempfile

from app import state as _state
from app.config import _DB_PATH


def _copy_live_db() -> str:
    """Copy the live test DB to a temp payload path."""
    fd, payload = tempfile.mkstemp(suffix='_mediavault_import.db')
    os.close(fd)
    shutil.copyfile(_DB_PATH, payload)
    return payload


def _post_import(auth_client, payload: str):
    with open(payload, 'rb') as f:
        return auth_client.post(
            '/api/import_db',
            files={'file': ('mediavault.db', f, 'application/octet-stream')},
        )


def _backup_dir() -> str:
    return os.path.join(os.path.dirname(_DB_PATH), 'db_backup')


def test_import_db_rejects_non_sqlite_and_keeps_live_db(auth_client):
    """Uploading a plain text file must 400 and leave the live DB untouched."""
    inode_before = os.stat(_DB_PATH).st_ino

    fd, payload = tempfile.mkstemp(suffix='_not_sqlite.bin')
    os.close(fd)
    try:
        with open(payload, 'wb') as f:
            f.write(b'this is definitely not a sqlite database' * 100)

        resp = _post_import(auth_client, payload)
    finally:
        with contextlib.suppress(OSError):
            os.remove(payload)

    assert resp.status_code == 400, f'expected 400, got {resp.status_code} {resp.text}'
    data = resp.json()
    assert 'error' in data

    # Live DB untouched: same inode (os.replace would change it) + admin survives.
    assert os.stat(_DB_PATH).st_ino == inode_before, 'live DB must not be replaced'
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute("SELECT COUNT(*) FROM users WHERE username = 'admin'").fetchone()
        assert row[0] == 1, 'admin must survive a rejected import'
    finally:
        conn.close()


def test_import_db_rejects_truncated_sqlite(auth_client):
    """A truncated SQLite copy (valid magic, broken pages) must be rejected."""
    inode_before = os.stat(_DB_PATH).st_ino

    payload = _copy_live_db()
    try:
        with open(payload, 'r+b') as f:
            f.truncate(2048)

        resp = _post_import(auth_client, payload)
    finally:
        with contextlib.suppress(OSError):
            os.remove(payload)

    assert resp.status_code == 400, f'expected 400, got {resp.status_code} {resp.text}'
    assert os.stat(_DB_PATH).st_ino == inode_before, 'live DB must not be replaced'


def test_import_db_concurrent_import_returns_409(auth_client):
    """While an import is flagged in progress, a second one must 409."""
    payload = _copy_live_db()
    try:
        _state.db_import_in_progress = True
        try:
            resp = _post_import(auth_client, payload)
        finally:
            _state.db_import_in_progress = False
    finally:
        with contextlib.suppress(OSError):
            os.remove(payload)

    assert resp.status_code == 409, f'expected 409, got {resp.status_code} {resp.text}'
    data = resp.json()
    assert 'error' in data


def test_import_db_valid_upload_creates_preimport_backup(auth_client):
    """A valid upload must 200 and create a MediaVaultDataBase-preimport-* backup."""
    payload = _copy_live_db()
    try:
        resp = _post_import(auth_client, payload)
    finally:
        with contextlib.suppress(OSError):
            os.remove(payload)

    assert resp.status_code == 200, f'expected 200, got {resp.status_code} {resp.text}'
    data = resp.json()
    assert data.get('ok') is True, f'expected ok=True, got {data}'
    assert 'backup' in data

    backups = glob.glob(os.path.join(_backup_dir(), 'MediaVaultDataBase-preimport-*.db'))
    assert backups, 'a pre-import backup must exist after a successful import'

    # The imported file is byte-identical to the previous live DB → admin survives.
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute("SELECT COUNT(*) FROM users WHERE username = 'admin'").fetchone()
        assert row[0] == 1, 'admin must survive the import'
    finally:
        conn.close()
