"""Finding 1 (codex-security HIGH, 2026-11-29): whole-DB export/import.

`require_admin` accepts BOTH `admin` and `god`, and the import validator only
checked the SQLite magic plus the presence of `files`/`alembic_version`. So a
caller-supplied `users` table was trusted: `_swap_db_file` installed the
uploaded file as the live DB and `_invalidate_users_cache` made its `users`
table authoritative. An `admin` (not god) could therefore export the credential
table (`users` — password hashes, TOTP secrets, recovery codes — plus
`sessions`) and import a DB whose `users` table made them god: the exact
boundary the `god` role exists to enforce.

Two independent halves, because they fail differently:

  1. THE GATE — `/api/export_db` and `/api/import_db` require the `god` role
     (`db_mgmt.require_god`). An `admin` gets a real 403 with the project's
     `{'error': 'forbidden'}` shape.
  2. THE PRESERVATION — independent of the gate, because a gate can be walked
     around by editing the file: an imported `users`/`sessions` table may not
     change god identities or add accounts (the import is REFUSED, 400), and
     after the swap the live `users`/`sessions` rows are restored into the new
     file, so imported credentials are never authoritative.

Mutation checks performed (recorded, not assumed):

  * `require_god` replaced by `require_admin` on both routes →
    `test_export_db_is_god_only` / `test_import_db_is_god_only` answer 200, red.
  * the god-preservation dropped (`_restore_auth_state` not called) →
    `test_god_import_keeps_the_live_accounts` sees the imported password hash,
    red.
  * `_check_imported_auth_state` made a no-op →
    `test_import_refuses_a_second_god` / `..._new_accounts` answer 200, red.
"""

import sqlite3

import pytest
from werkzeug.security import generate_password_hash

from app.config import _DB_PATH
from app.routes import db_mgmt as db_mgmt_module

_GOD_USER = 'god_probe'
_GOD_PASS = 'godprobe123'
_ADMIN_USER = 'admin'


# ── helpers ──────────────────────────────────────────────────────────────


def _snapshot(src: str, dest: str) -> None:
    """Consistent snapshot of a DB file (the same VACUUM INTO the export uses)."""
    conn = sqlite3.connect(src, timeout=30)
    try:
        conn.execute(f"VACUUM INTO '{dest.replace(chr(39), chr(39) * 2)}'")
    finally:
        conn.close()


def _rows(db_path: str, sql: str, params=()) -> list[tuple]:
    conn = sqlite3.connect(db_path)
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def _insert_god(db_path: str, username: str, password: str) -> None:
    conn = sqlite3.connect(db_path)
    try:
        # INSERT OR IGNORE, не REPLACE: пересоздание строки меняло бы её id, а
        # на id висят сессионные строки (`sessions.user_id`) — и живая сессия
        # бога вдруг стала бы «чужой» для правила про сессии.
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'god'],
        )
        conn.commit()
    finally:
        conn.close()


def _insert_user(db_path: str, username: str, role: str = 'user') -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash('mallory123'), role],
        )
        conn.commit()
    finally:
        conn.close()


def _insert_session(db_path: str, row_id: str, user_id: int, data: dict) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO sessions (id, user_id, data, created_at, last_seen, '
            'expires_at) VALUES (?, ?, ?, ?, ?, ?)',
            [row_id, user_id, _dump(data), '2026-01-01T00:00:00+00:00',
             '2026-01-01T00:00:00+00:00', '2099-01-01T00:00:00+00:00'],
        )
        conn.commit()
    finally:
        conn.close()


def _dump(data: dict) -> str:
    import json

    return json.dumps(data)


def _login_as(client, username: str, password: str):
    client.post('/api/logout')
    resp = client.post('/api/login', json={'username': username, 'password': password})
    assert resp.status_code == 200, f'login failed for {username}: {resp.text}'
    assert resp.json().get('ok') is True


def _upload(client, path: str):
    with open(path, 'rb') as fh:
        return client.post(
            '/api/import_db',
            files={'file': ('mediavault.db', fh, 'application/octet-stream')},
        )


# ── fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture
def god_user():
    """A god account in the shared test DB.

    It STAYS (the suite's DB is shared and other suites do the same — see
    `test_gallery_permissions._insert_god`): deleting and re-inserting the row
    would change its id, and the session rows that point at it would then look
    like foreign sessions.
    """
    _insert_god(_DB_PATH, _GOD_USER, _GOD_PASS)
    return _GOD_USER


@pytest.fixture
def god_client(client, god_user):
    _login_as(client, _GOD_USER, _GOD_PASS)
    return client


@pytest.fixture
def isolated_live_db(tmp_path, monkeypatch):
    """A COPY of the live test DB that an import is allowed to replace.

    The suite shares ONE temp DB, so an import test must not touch it: the
    handler's `_DB_PATH` (and the backup service's) are pointed at a copy.
    """
    from app.services import backup as backup_module

    copy_path = str(tmp_path / 'live.db')
    _snapshot(_DB_PATH, copy_path)
    monkeypatch.setattr(db_mgmt_module, '_DB_PATH', copy_path)
    monkeypatch.setattr(backup_module, '_DB_PATH', copy_path)
    monkeypatch.setattr(backup_module, '_BACKUP_DIR', str(tmp_path / 'db_backup'))
    return copy_path


# ── 1. the gate ──────────────────────────────────────────────────────────


def test_export_db_is_god_only(auth_client):
    """`admin` (not god) → 403 with the project's error shape."""
    resp = auth_client.get('/api/export_db')

    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'forbidden'}


def test_import_db_is_god_only(auth_client, tmp_path):
    """`admin` (not god) → 403, and the upload is not even looked at."""
    path = str(tmp_path / 'whatever.db')
    _snapshot(_DB_PATH, path)

    resp = _upload(auth_client, path)

    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'forbidden'}


def test_plain_user_cannot_export_or_import(user_client, tmp_path):
    """A `user` account is refused both ways."""
    path = str(tmp_path / 'whatever.db')
    _snapshot(_DB_PATH, path)

    assert user_client.get('/api/export_db').status_code == 403
    assert _upload(user_client, path).status_code == 403


def test_god_can_export(god_client):
    """The god's own flow keeps working: a real snapshot comes back."""
    resp = god_client.get('/api/export_db')

    assert resp.status_code == 200, resp.text
    assert resp.headers['content-type'] == 'application/octet-stream'
    assert resp.content[:16] == b'SQLite format 3\x00'


# ── 2. the preservation: refusal ─────────────────────────────────────────


def test_import_refuses_a_second_god(god_client, tmp_path):
    """An imported DB that carries ANOTHER god is refused (400), file untouched."""
    gods_before = {
        row[0] for row in _rows(_DB_PATH, "SELECT username FROM users WHERE role = 'god'")
    }
    path = str(tmp_path / 'second_god.db')
    _snapshot(_DB_PATH, path)
    _insert_god(path, 'mallory', 'mallory123')

    resp = _upload(god_client, path)

    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'import_changes_god_accounts'}
    # The live DB still has exactly the gods it had before.
    gods_after = {
        row[0] for row in _rows(_DB_PATH, "SELECT username FROM users WHERE role = 'god'")
    }
    assert gods_after == gods_before
    assert 'mallory' not in gods_after


def test_import_refuses_new_accounts(god_client, tmp_path):
    """An imported DB that adds an ACCOUNT is refused (400)."""
    path = str(tmp_path / 'extra_account.db')
    _snapshot(_DB_PATH, path)
    _insert_user(path, 'mallory', role='user')

    resp = _upload(god_client, path)

    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'import_adds_accounts'}
    assert not [
        row for row in _rows(_DB_PATH, 'SELECT username FROM users WHERE username = ?', ('mallory',))
    ]


def test_import_refuses_a_session_that_claims_god(god_client, tmp_path):
    """An imported session that carries `role='god'` for a non-god is refused."""
    path = str(tmp_path / 'god_session.db')
    _snapshot(_DB_PATH, path)
    admin_id = _rows(_DB_PATH, "SELECT id FROM users WHERE username = ?", (_ADMIN_USER,))[0][0]
    _insert_session(path, 'f' * 64, admin_id, {
        'authenticated': True,
        'user_id': admin_id,
        'username': _ADMIN_USER,
        'role': 'god',
    })

    resp = _upload(god_client, path)

    assert resp.status_code == 400, resp.text
    assert resp.json() == {'error': 'import_changes_god_accounts'}


# ── 3. the preservation: the live accounts survive the swap ──────────────


def test_god_import_keeps_the_live_accounts(god_client, isolated_live_db, tmp_path):
    """A successful import carries the DATA and leaves the ACCESS alone.

    The imported file changes the god's password hash — the same god, new
    credentials. The import is allowed (the god SET did not change), and the
    live hash must survive: the import is data, not authentication state.
    """
    original_hash = _rows(
        isolated_live_db, 'SELECT password_hash FROM users WHERE username = ?', (_GOD_USER,)
    )[0][0]

    imported = str(tmp_path / 'imported.db')
    _snapshot(isolated_live_db, imported)
    conn = sqlite3.connect(imported)
    try:
        conn.execute(
            'UPDATE users SET password_hash = ? WHERE username = ?',
            ['imported-hash-must-not-win', _GOD_USER],
        )
        conn.execute(
            "INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, "
            "created_at, folder_type) VALUES ('dbimport/marker.jpg', 'marker.jpg', 'image', 1, "
            "1700000000, 'photo', 1, 1, 1, 'gallery')"
        )
        conn.commit()
    finally:
        conn.close()

    resp = _upload(god_client, imported)

    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    # The DATA came in …
    markers = _rows(
        isolated_live_db, 'SELECT COUNT(*) FROM files WHERE path = ?', ('dbimport/marker.jpg',)
    )
    assert markers[0][0] == 1, 'the imported file did not become the live DB'

    # … and the ACCESS did not.
    god_rows = _rows(
        isolated_live_db, 'SELECT password_hash, role FROM users WHERE username = ?', (_GOD_USER,)
    )
    assert god_rows[0][0] == original_hash, 'the imported credential became authoritative'
    assert god_rows[0][1] == 'god'


def test_god_import_does_not_adopt_imported_sessions(god_client, isolated_live_db, tmp_path):
    """The live sessions survive; the imported ones are not adopted."""
    live_sessions = {
        row[0] for row in _rows(isolated_live_db, 'SELECT id FROM sessions')
    }

    imported = str(tmp_path / 'imported_sessions.db')
    _snapshot(isolated_live_db, imported)
    _insert_session(imported, 'a' * 64, 1, {
        'authenticated': True,
        'user_id': 1,
        'username': _ADMIN_USER,
        'role': 'user',
    })

    resp = _upload(god_client, imported)

    assert resp.status_code == 200, resp.text
    after = {row[0] for row in _rows(isolated_live_db, 'SELECT id FROM sessions')}
    assert after == live_sessions, 'the imported sessions were adopted'
