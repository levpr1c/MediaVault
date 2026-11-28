"""Regression: POST /api/import_db must recognize a multipart file (Metis A1).

`fastapi.UploadFile` is a SUBCLASS of `starlette.datastructures.UploadFile`,
but `request.form()` returns plain starlette instances → the old
`isinstance(file, UploadFile)` check was ALWAYS False → every DB import
attempt returned 400 {'error': 'no file'} even with a real file attached.

Regression: POST a real multipart file (a copy of the live test DB) and
expect the file to be RECOGNIZED (not a 400 'no file').

The caller is a `god`: since 2026-11-29 the import is god-only
(`db_mgmt.require_god`), because the imported file becomes the live DB and may
carry a `users` table.
"""

import contextlib
import os
import shutil
import sqlite3
import tempfile

import pytest
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH

_GOD_USER = 'dbimpup_god'
_GOD_PASS = 'dbimpupgod123'


@pytest.fixture
def god_client(client):
    """A client authenticated as the `god` role (import is god-only)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [_GOD_USER, generate_password_hash(_GOD_PASS), 'god'],
        )
        conn.commit()
    finally:
        conn.close()
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': _GOD_USER, 'password': _GOD_PASS})
    assert resp.status_code == 200, f'god login failed: {resp.text}'
    return client


def test_import_db_recognizes_uploaded_file(god_client):
    """Uploading a real DB file must not 400 with 'no file'."""
    assert os.path.exists(_DB_PATH), 'test DB must exist (conftest bootstraps it)'

    # Build the multipart payload: a valid SQLite DB. Copy the live test DB so
    # a successful import replaces _DB_PATH with byte-identical content (safe
    # for the shared, non-isolated test DB).
    fd, payload_path = tempfile.mkstemp(suffix='_mediavault_import.db')
    os.close(fd)
    try:
        shutil.copyfile(_DB_PATH, payload_path)
        # Sanity: the payload really is a valid DB with the `files` table.
        conn = sqlite3.connect(payload_path)
        try:
            conn.execute('SELECT COUNT(*) FROM files')
        finally:
            conn.close()

        # Field name `file` mirrors static/legacy/mediavault/mediavault.js
        # importDB(): fd.append('file', file).
        with open(payload_path, 'rb') as f:
            resp = god_client.post(
                '/api/import_db',
                files={'file': ('mediavault.db', f, 'application/octet-stream')},
            )
    finally:
        with contextlib.suppress(OSError):
            os.remove(payload_path)

    # Old code: isinstance(starlette.UploadFile, fastapi.UploadFile) == False
    # → always 400 {'error': 'no file'}. Fixed code: file is recognized.
    assert resp.status_code == 200, (
        f'file was not recognized: {resp.status_code} {resp.text}'
    )
    data = resp.json()
    assert data.get('ok') is True, f'expected ok=True, got {data}'

    # The import replaced the shared test DB with our copy — verify the admin
    # user survived so the rest of the suite is unaffected.
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute("SELECT COUNT(*) FROM users WHERE username = 'admin'").fetchone()
        assert row[0] == 1, 'shared test DB must keep the admin user after import'
    finally:
        conn.close()
