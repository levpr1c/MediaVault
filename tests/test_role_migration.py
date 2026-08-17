"""D7: Alembic-миграция ролей/прав пользователей (tests/test_role_migration.py).

Проверяет:
1. upgrade head: users += permissions (Text/JSON); самый старый акк → god,
   admin → admin, user → user; существующие данные не тронуты.
2. downgrade: колонка permissions удаляется, данные сохраняются, god → admin.
3. API: роль 'god' не присваивается; god нельзя снять/удалить; god логинится
   и имеет админ-доступ; permissions читаются/пишутся через users API.
"""

import sqlite3
import sys
from pathlib import Path

from alembic.config import Config
from werkzeug.security import generate_password_hash

from alembic import command

# Registered by tests/conftest.py (importlib-loaded from src/app/config.py with
# _DB_PATH pre-patched to the temp test DB). We re-use that module object so the
# monkeypatch below is picked up by src/alembic/env.py at migration time.
_APP_CONFIG = sys.modules['app.config']

PREV_REV = '9129b98e22d4'


def _alembic_config() -> Config:
    """Alembic Config на src/alembic.ini (см. tests/test_migrations.py)."""
    cfg = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    return cfg


def _columns(db_path: Path, table: str) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        return {row[1] for row in conn.execute(f'PRAGMA table_info({table})').fetchall()}
    finally:
        conn.close()


def _users(db_path: Path) -> list[tuple]:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute(
            'SELECT id, username, role, permissions FROM users ORDER BY id'
        ).fetchall()
    finally:
        conn.close()


def _version_num(db_path: Path) -> str:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
    finally:
        conn.close()


def _insert_users(db_path: Path, rows: list[tuple[str, str, str]]) -> None:
    """Вставляет пользователей в users на старой схеме (до миграции D7)."""
    conn = sqlite3.connect(str(db_path))
    try:
        conn.executemany(
            'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            rows,
        )
        conn.commit()
    finally:
        conn.close()


# ── Миграция данных ─────────────────────────────────────────────────────


def test_migration_promotes_first_account_to_god(tmp_path, monkeypatch):
    """1-й (самый старый) акк → god; admin/user сохраняются; данные целы."""
    db_path = tmp_path / 'roles.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    cfg = _alembic_config()

    # Старая схема (без permissions) + пользователи ДО миграции D7
    command.upgrade(cfg, PREV_REV)
    _insert_users(db_path, [
        ('owner', generate_password_hash('owner123'), 'admin'),   # первый акк
        ('admin2', generate_password_hash('admin123'), 'admin'),
        ('plain', generate_password_hash('user1234'), 'user'),
    ])

    command.upgrade(cfg, 'head')

    assert 'permissions' in _columns(db_path, 'users')

    rows = {r[1]: (r[2], r[3]) for r in _users(db_path)}
    assert len(rows) == 3, 'миграция не должна удалять/дублировать пользователей'
    assert rows['owner'] == ('god', None), 'первый акк должен стать god'
    assert rows['admin2'] == ('admin', None), 'admin должен остаться admin'
    assert rows['plain'] == ('user', None), 'user должен остаться user'


def test_migration_keeps_password_hashes(tmp_path, monkeypatch):
    """Батч-пересоздание таблицы не должно терять пароли/имена."""
    db_path = tmp_path / 'roles_keep.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    cfg = _alembic_config()

    command.upgrade(cfg, PREV_REV)
    _insert_users(db_path, [('owner', 'hash_owner', 'admin'), ('plain', 'hash_plain', 'user')])

    command.upgrade(cfg, 'head')

    conn = sqlite3.connect(str(db_path))
    try:
        data = {
            r[0]: r[1]
            for r in conn.execute('SELECT username, password_hash FROM users').fetchall()
        }
    finally:
        conn.close()
    assert data == {'owner': 'hash_owner', 'plain': 'hash_plain'}


def test_migration_downgrade_removes_column_and_reverts_god(tmp_path, monkeypatch):
    """downgrade → permissions удалена, данные целы, god → admin (доступ сохранён)."""
    db_path = tmp_path / 'roles_down.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    cfg = _alembic_config()

    command.upgrade(cfg, PREV_REV)
    _insert_users(db_path, [
        ('owner', generate_password_hash('owner123'), 'admin'),
        ('plain', generate_password_hash('user1234'), 'user'),
    ])

    command.upgrade(cfg, 'head')
    assert _users(db_path)[0][2] == 'god'

    command.downgrade(cfg, PREV_REV)

    assert _version_num(db_path) == PREV_REV
    assert 'permissions' not in _columns(db_path, 'users')
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute('SELECT id, username, role FROM users ORDER BY id').fetchall()
    finally:
        conn.close()
    assert len(rows) == 2, 'downgrade не должен терять пользователей'
    assert rows[0][2] == 'admin', 'god должен вернуться к admin'
    assert rows[1][2] == 'user'


def test_migration_no_users_is_noop(tmp_path, monkeypatch):
    """Пустая users-таблица: upgrade head не падает, god никому не присвоен."""
    db_path = tmp_path / 'roles_empty.db'
    monkeypatch.setattr(_APP_CONFIG, '_DB_PATH', str(db_path))
    cfg = _alembic_config()

    command.upgrade(cfg, 'head')

    assert 'permissions' in _columns(db_path, 'users')
    assert _users(db_path) == []


# ── Защита GOD и API ────────────────────────────────────────────────────


def _insert_god_user(uid_username_password: tuple) -> int:
    """Вставляет god-юзера напрямую (миграция — единственный легальный источник)."""
    username, password = uid_username_password
    conn = sqlite3.connect(_APP_CONFIG._DB_PATH)
    try:
        conn.execute(
            'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, generate_password_hash(password), 'god'],
        )
        conn.commit()
        row = conn.execute('SELECT id FROM users WHERE username = ?', [username]).fetchone()
        return int(row[0])
    finally:
        conn.close()


def test_god_role_not_assignable_via_api(auth_client):
    """Роль god нельзя присвоить: ни при создании, ни через role-эндпоинт."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'wannabe_god', 'password': 'pass1234', 'role': 'god',
    })
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'

    # обычный user создаётся — role-эндпоинту есть на чём проверять
    resp = auth_client.post('/api/admin/access', json={
        'username': 'plain_api', 'password': 'pass1234', 'role': 'user',
    })
    assert resp.status_code == 200
    users = auth_client.get('/api/admin/access').json()['users']
    uid = next(u['id'] for u in users if u['username'] == 'plain_api')

    resp = auth_client.post(f'/api/admin/access/{uid}/role', json={'role': 'god'})
    assert resp.status_code == 400
    assert resp.json().get('error') == 'god_role_not_assignable'


def test_god_cannot_be_demoted_or_deleted(auth_client):
    """Роль god нельзя снять; юзера-владельца нельзя удалить."""
    god_id = _insert_god_user(('god_owner', 'godpass123'))

    resp = auth_client.post(f'/api/admin/access/{god_id}/role', json={'role': 'user'})
    assert resp.status_code == 400
    assert resp.json().get('error') == 'cannot_change_god_role'

    resp = auth_client.delete(f'/api/admin/access/{god_id}')
    assert resp.status_code == 400
    assert resp.json().get('error') == 'cannot_delete_protected_role'

    # god на месте и всё ещё god
    users = auth_client.get('/api/admin/access').json()['users']
    god = next(u for u in users if u['id'] == god_id)
    assert god['role'] == 'god'


def test_god_can_login_and_access_admin_api(client):
    """god логинится и имеет админ-доступ (require_admin принимает god)."""
    _insert_god_user(('god_admin', 'godpass123'))

    resp = client.post('/api/login', json={'username': 'god_admin', 'password': 'godpass123'})
    assert resp.status_code == 200

    resp = client.get('/api/admin/access')
    assert resp.status_code == 200
    assert 'users' in resp.json()


def test_permissions_read_and_write_via_api(auth_client):
    """permissions читаются в GET и пишутся через role-эндпоинт (D7-плюмбинг)."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'perm_user', 'password': 'pass1234', 'role': 'user',
    })
    assert resp.status_code == 200
    users = auth_client.get('/api/admin/access').json()['users']
    uid = next(u['id'] for u in users if u['username'] == 'perm_user')

    resp = auth_client.post(f'/api/admin/access/{uid}/role', json={
        'role': 'admin', 'permissions': '{"view": true, "tag": true}',
    })
    assert resp.status_code == 200

    users = auth_client.get('/api/admin/access').json()['users']
    updated = next(u for u in users if u['id'] == uid)
    assert updated['role'] == 'admin'
    assert updated['permissions'] == '{"view": true, "tag": true}'
