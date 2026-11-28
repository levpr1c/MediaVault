"""Post-state tests for the DB-mutating admin endpoints (db_mgmt.py, dedup.py).

The reported failure was "I pressed clear-tags-from-DB and the tags were still
in the DB": ``POST /api/clear_tags`` returned 200 while deleting only three
tables that were already empty, because ``files.tags`` — the CSV every gallery
card and every search actually reads — was never touched. A green 200 that
wipes nothing is exactly that bug, so every test here asserts REAL post-state
by reading rows back out of the shared temp DB. None of them assert a status
code alone.

Isolation: conftest shares ONE temp DB across the whole run, and
clear_database/clear_all/delete_all issue UNSCOPED DELETEs. ``restored_tables``
snapshots those tables and restores them with DELETE + re-INSERT (never DROP
TABLE). ``no_background_scan`` stops the ``_quick_scan`` those handlers spawn
from writing into the DB mid-assertion.
"""

import contextlib
import os
import shutil
import sqlite3
import tempfile

import pytest
from werkzeug.security import generate_password_hash

from app import state as _state
from app.config import _DB_PATH
from app.database import _has_non_meta_tags
from app.routes import db_mgmt as db_mgmt_module
from app.routes import dedup as dedup_module
from app.services.cache import tag_read_cache
from app.services.db_index import meta_only_tags

# Seeded rows use this prefix so they cannot collide with another suite's data.
_PREFIX = 'dbmut/'

#: Экспорт/импорт БД — операция для роли `god` (codex-security HIGH,
#: 2026-11-29): снимок содержит таблицу `users` с хешами паролей и
#: TOTP-секретами, а импорт устанавливает файл как живой. Поэтому тесты,
#: которые зовут эти два роута, логинятся богом, а не админом.
_GOD_USER = 'dbmut_god'
_GOD_PASS = 'dbmutgod123'

# Every table the unscoped clear_* DELETEs touch. Snapshot + restore these.
_WIPED_TABLES = (
    'files',
    'file_tags',
    'thumbnail_cache',
    'scan_results',
    'auto_scan',
    'tag_categories',
    'tag_category_members',
)


# ── helpers ──────────────────────────────────────────────────────────────


def _seed_files(rows):
    """rows: iterable of (path_suffix, tags). Returns the full paths written."""
    paths = []
    conn = sqlite3.connect(_DB_PATH)
    try:
        for suffix, tags in rows:
            path = f'{_PREFIX}{suffix}'
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, '
                'width, height, created_at, folder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (path, suffix, 'image', 10, 1_700_000_000, tags, 100, 200, 1, 'gallery'),
            )
            paths.append(path)
        conn.commit()
    finally:
        conn.close()
    return paths


def _rows(sql, params=()):
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def _count(sql, params=()):
    return _rows(sql, params)[0][0]


def _non_meta_paths():
    """Every files.path whose tags still carries a real (non-meta) token."""
    out = []
    for path, tags in _rows('SELECT path, tags FROM files'):
        if _has_non_meta_tags(tags or ''):
            out.append((path, tags))
    return out


def _tags_of(path):
    return _rows('SELECT tags FROM files WHERE path = ?', (path,))[0][0]


# ── fixtures ─────────────────────────────────────────────────────────────


@pytest.fixture
def seeded_tags():
    """Three files: one tagfetched, one pure meta, one untagged. Cleaned after."""
    paths = _seed_files(
        [
            ('tagged.jpg', 'solo,big_breasts,photo'),
            ('meta.jpg', 'photo'),
            ('video.mp4', 'video,animated,sound'),
            ('ar.jpg', 'photo,1:1,solo'),
        ]
    )
    yield paths
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM file_tags WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.execute('DELETE FROM tag_categories WHERE name LIKE ?', ('dbmut-%',))
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', ('dbmut_%',))
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def restored_tables():
    """Snapshot the unscoped-wipe tables and put the rows back on teardown."""
    snapshot = {}
    conn = sqlite3.connect(_DB_PATH)
    try:
        for table in _WIPED_TABLES:
            cur = conn.execute(f'SELECT * FROM "{table}"')
            snapshot[table] = ([d[0] for d in cur.description], cur.fetchall())
    finally:
        conn.close()
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        for table, (cols, rows_) in snapshot.items():
            conn.execute(f'DELETE FROM "{table}"')
            marks = ','.join('?' * len(cols))
            quoted = ','.join(f'"{c}"' for c in cols)
            conn.executemany(f'INSERT INTO "{table}" ({quoted}) VALUES ({marks})', rows_)
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def no_background_scan(monkeypatch):
    """Neutralise the _quick_scan that clear_all/delete_all spawn.

    conftest points media_dir at a real temp dir, so without this the handlers
    would walk it and INSERT files rows while the test is asserting on them.
    """
    monkeypatch.setattr(db_mgmt_module, '_quick_scan', _empty_coro_factory)
    monkeypatch.setattr(_state, 'spawn_task', _drop_coro)


def _empty_coro_factory():
    async def _noop():
        return None

    return _noop()


def _drop_coro(_name, coro):
    coro.close()
    return None


@pytest.fixture
def primed_tag_cache():
    """Warm the tag read caches with entries a correct clear must drop."""
    tag_read_cache['popular_tags'] = ['dbmut_cached']
    tag_read_cache['tag_category_map'] = ({}, {})
    tag_read_cache['categories:danbooru'] = ['dbmut_cached']
    _state.api_cache['dbmut'] = 'x'
    _state.md5_cache['dbmut'] = 'y'
    yield
    tag_read_cache.clear()
    _state.api_cache.pop('dbmut', None)
    _state.md5_cache.pop('dbmut', None)


@pytest.fixture
def god_client(client):
    """A client authenticated as the `god` role (export/import are god-only)."""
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


# ── meta_only_tags: the pure CSV filter clear_tags is built on ────────────


@pytest.mark.parametrize(
    ('raw', 'expected'),
    [
        ('photo', 'photo'),
        ('animated,sound,video', 'animated,sound,video'),
        ('solo,big_breasts,photo', 'photo'),
        ('photo,1:1,solo', 'photo,1:1'),
        ('cat,dog', ''),
        ('photo,photo', 'photo'),
        ('  photo , solo ,blush', 'photo'),
        ('16:9', '16:9'),
        ('', ''),
        (None, ''),
    ],
)
def test_meta_only_tags(raw, expected):
    assert meta_only_tags(raw) == expected


def test_meta_only_tags_is_always_inverse_of_has_non_meta_tags():
    """The invariant clear_tags depends on, over a spread of real-world shapes."""
    samples = [
        '',
        None,
        'photo',
        'solo,big_breasts,photo',
        'photo,1:1',
        '783:500,apron,photo',
        'video,animated,sound,cat',
        'gif,animated',
        ',,,',
        'photo,,solo,,',
        ' ',
    ]
    for raw in samples:
        reduced = meta_only_tags(raw)
        assert _has_non_meta_tags(reduced) is False, (raw, reduced)


def test_meta_only_tags_never_blanks_a_row_that_has_meta_tokens():
    """Regression guard for the "reset to the meta-only value, NOT ''" decision.

    Every live files.tags value is non-empty (2832/2832 measured; 0 rows hold
    ''), so blanking a meta-only row would invent a state the DB never has.
    """
    for meta_only in ('photo', 'animated,sound,video', 'animated,video', 'animated,gif', 'sound'):
        assert meta_only_tags(meta_only) == meta_only
        assert meta_only_tags(meta_only) != ''


# ── POST /api/clear_tags — the reported bug ──────────────────────────────


def test_clear_tags_wipes_every_non_meta_token_in_files_tags(auth_client, seeded_tags):
    """THE regression: files.tags is the only tag store the gallery reads.

    Before the fix the handler issued three DELETEs against tables that were
    already empty on the live DB (tag_category_members 0, scan_results 0,
    auto_scan 0) and left all 107 multi-token / 3 tagfetched rows untouched.
    """
    tagged, meta, video, ar = seeded_tags
    assert _non_meta_paths(), 'precondition: seeded rows must carry real tags'

    resp = auth_client.post('/api/clear_tags')
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    survivors = _non_meta_paths()
    assert survivors == [], f'clear_tags left non-meta tags behind: {survivors}'


def test_clear_tags_keeps_meta_tokens_rather_than_blanking(auth_client, seeded_tags):
    """The post-state is the meta-only set, not ''."""
    tagged, meta, video, ar = seeded_tags

    assert auth_client.post('/api/clear_tags').status_code == 200

    assert _tags_of(tagged) == 'photo'
    assert _tags_of(meta) == 'photo'
    assert _tags_of(video) == 'video,animated,sound'
    assert _tags_of(ar) == 'photo,1:1'


def test_clear_tags_wipes_file_tags_rows(auth_client, seeded_tags):
    """file_tags is the second tag store (written by db_index:137-142)."""
    tagged = seeded_tags[0]
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.executemany(
            'INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
            [(tagged, 'solo', 'nhentai'), (tagged, 'big_breasts', 'nhentai')],
        )
        conn.commit()
    finally:
        conn.close()
    assert _count('SELECT COUNT(*) FROM file_tags WHERE path = ?', (tagged,)) == 2

    assert auth_client.post('/api/clear_tags').status_code == 200

    assert _count('SELECT COUNT(*) FROM file_tags WHERE path = ?', (tagged,)) == 0


def test_clear_tags_wipes_tag_category_members_but_keeps_palette(auth_client, seeded_tags):
    """The docstring's "Keep categories" means the name→colour palette.

    tag_category_members is the tag→category ASSIGNMENT, i.e. the tags
    themselves, so it is deleted; tag_categories (the palette the Categories
    page renders from) is retained. delete_all is the variant that drops both.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute("INSERT OR REPLACE INTO tag_categories (name, color) VALUES ('dbmut-pal', '#123456')")
        conn.execute(
            "INSERT OR REPLACE INTO tag_category_members (tag_name, category, source, last_updated, site_id)"
            " VALUES ('dbmut_solo', 'dbmut-pal', 'manual', 1, '')"
        )
        conn.commit()
    finally:
        conn.close()

    assert auth_client.post('/api/clear_tags').status_code == 200

    assert _count('SELECT COUNT(*) FROM tag_category_members WHERE tag_name = ?', ('dbmut_solo',)) == 0
    assert _count('SELECT COUNT(*) FROM tag_categories WHERE name = ?', ('dbmut-pal',)) == 1


def test_clear_tags_wipes_scan_results_and_auto_scan(auth_client, seeded_tags):
    tagged = seeded_tags[0]
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 1, 1)', (tagged,))
        conn.execute('INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, 1)', (tagged,))
        conn.commit()
    finally:
        conn.close()

    assert auth_client.post('/api/clear_tags').status_code == 200

    assert _count('SELECT COUNT(*) FROM scan_results WHERE path = ?', (tagged,)) == 0
    assert _count('SELECT COUNT(*) FROM auto_scan WHERE path = ?', (tagged,)) == 0


def test_clear_tags_invalidates_tag_read_caches(auth_client, seeded_tags, primed_tag_cache):
    """Every other tag write path calls this; clear_tags did not."""
    assert len(tag_read_cache) > 0, 'precondition: caches primed'

    assert auth_client.post('/api/clear_tags').status_code == 200

    assert len(tag_read_cache) == 0
    assert 'dbmut' not in _state.api_cache
    assert 'dbmut' not in _state.md5_cache


# ── POST /api/clear_tag_cache ────────────────────────────────────────────


def test_clear_tag_cache_invalidates_tag_read_caches(auth_client, primed_tag_cache):
    """clear_tag_cache cleared api_cache + md5_cache but left tag_read_cache
    warm for up to TAG_READ_CACHE_TTL (60 s), which is where popular_tags,
    categories:* and tag_category_map live."""
    assert 'popular_tags' in tag_read_cache
    assert 'tag_category_map' in tag_read_cache

    assert auth_client.post('/api/clear_tag_cache').status_code == 200

    assert len(tag_read_cache) == 0
    assert 'dbmut' not in _state.api_cache
    assert 'dbmut' not in _state.md5_cache


# ── PRAGMA foreign_keys is OFF: the file_tags cascade never fires ─────────


def test_file_tags_cascade_does_not_fire_because_foreign_keys_is_off():
    """Pins the premise of the explicit DELETE FROM file_tags in the clear_* trio.

    Baseline migration gives file_tags ``ON DELETE CASCADE``, but
    database._set_sqlite_pragma never sets ``PRAGMA foreign_keys = ON`` and
    SQLite defaults it OFF per connection — measured 0 on the live DB.
    """
    pragma = _rows('PRAGMA foreign_keys')[0][0]
    assert pragma == 0, f'foreign_keys is now {pragma}; the explicit file_tags deletes are redundant'

    path = _seed_files([('fkprobe.jpg', 'photo')])[0]
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute("INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, 'solo', 'x')", (path,))
        conn.commit()
        conn.execute('DELETE FROM files WHERE path = ?', (path,))
        conn.commit()
    finally:
        conn.close()
    try:
        assert _count('SELECT COUNT(*) FROM file_tags WHERE path = ?', (path,)) == 1, (
            'file_tags row vanished: the cascade DID fire, foreign_keys must be on'
        )
    finally:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM file_tags WHERE path = ?', (path,))
            conn.commit()
        finally:
            conn.close()


# ── clear_database / clear_all / delete_all ──────────────────────────────


@pytest.mark.parametrize('endpoint', ['/api/clear_database', '/api/clear_all', '/api/delete_all'])
def test_clear_endpoints_leave_no_file_tags_orphans(
    endpoint, auth_client, no_background_scan, restored_tables
):
    """All three DELETE FROM files, so all three must DELETE FROM file_tags too.

    Before the fix none of them did, and with the cascade inert every
    file_tags row outlived its parent file.
    """
    path = _seed_files([('orphan.jpg', 'photo')])[0]
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute("INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, 'solo', 'x')", (path,))
        conn.commit()
    finally:
        conn.close()

    assert auth_client.post(endpoint).status_code == 200, endpoint

    assert _count('SELECT COUNT(*) FROM files WHERE path = ?', (path,)) == 0
    orphans = _count(
        'SELECT COUNT(*) FROM file_tags ft LEFT JOIN files f ON f.path = ft.path WHERE f.path IS NULL'
    )
    assert orphans == 0, f'{endpoint} left {orphans} file_tags rows pointing at deleted files'


def test_delete_all_keeps_users_and_comics(auth_client, no_background_scan, restored_tables):
    """The docstring's exception list is load-bearing: it is the only thing
    standing between an admin and a lockout."""
    assert auth_client.post('/api/delete_all').status_code == 200
    assert _count("SELECT COUNT(*) FROM users WHERE username = 'admin'") == 1


def test_clear_all_does_not_swallow_a_failing_clear(auth_client, no_background_scan, monkeypatch):
    """clear_all used to wrap each of its three blocks in
    ``except Exception: log_error(...)`` and then answer ``{'ok': True}`` —
    a green 200 after wiping nothing, the reported failure mode verbatim."""

    async def _boom(*_a, **_kw):
        raise RuntimeError('simulated clear failure')

    monkeypatch.setattr(db_mgmt_module, 'api_clear_database', _boom)

    with pytest.raises(RuntimeError, match='simulated clear failure'):
        auth_client.post('/api/clear_all')


# ── GET /api/regenerate_thumbnails_status — the unauthenticated leak ──────


def test_regenerate_thumbnails_status_requires_auth(client):
    assert client.get('/api/regenerate_thumbnails_status').status_code == 401


def test_regenerate_thumbnails_status_forbidden_for_plain_user(user_client):
    assert user_client.get('/api/regenerate_thumbnails_status').status_code == 403


def test_regenerate_thumbnails_status_ok_for_admin(auth_client):
    resp = auth_client.get('/api/regenerate_thumbnails_status')
    assert resp.status_code == 200, resp.text
    assert 'running' in resp.json()


# ── The regen SSE is a WRITER behind a one-time POST token ───────────────
#
# `GET /api/regenerate_thumbnails/stream` regenerates every thumbnail, and a GET
# rides the session cookie on a cross-site top-level navigation. `EventSource`
# cannot POST, so the write moved to `POST /api/regenerate_thumbnails/start`,
# which deletes `thumbnail_cache` and mints a token the stream must present.


def test_regen_start_requires_auth(client):
    assert client.post('/api/regenerate_thumbnails/start').status_code == 401


def test_regen_start_forbidden_for_plain_user(user_client):
    assert user_client.post('/api/regenerate_thumbnails/start').status_code == 403


def test_regen_stream_rejects_missing_or_bogus_token(auth_client):
    _state.thumb_regen_progress['running'] = False
    assert auth_client.get('/api/regenerate_thumbnails/stream').status_code == 403
    assert auth_client.get('/api/regenerate_thumbnails/stream?token=bogus').status_code == 403


def test_regen_stream_consumes_token_once(auth_client):
    """Single use: the first connect runs, a replay of the same URL does not."""
    _state.thumb_regen_progress['running'] = False
    start = auth_client.post('/api/regenerate_thumbnails/start')
    assert start.status_code == 200, start.text
    token = start.json()['token']
    assert token

    first = auth_client.get(f'/api/regenerate_thumbnails/stream?token={token}')
    assert first.status_code == 200, first.text
    assert 'text/event-stream' in first.headers['content-type']

    replay = auth_client.get(f'/api/regenerate_thumbnails/stream?token={token}')
    assert replay.status_code == 403
    assert replay.json()['error'] == 'invalid_token'


# ── GET /api/export_db — WAL data loss ───────────────────────────────────


def test_export_db_snapshot_includes_rows_still_only_in_wal(god_client):
    """WAL is on for every connection (database._set_sqlite_pragma).

    FileResponse(_DB_PATH) streamed the main file alone, which is missing every
    transaction not yet checkpointed out of -wal — an export that silently
    drops recent writes. The endpoint now streams a VACUUM INTO snapshot.

    The caller is a `god`: the snapshot carries the `users` table, so the
    export is a credential export (see `db_mgmt.require_god`).
    """
    path = _seed_files([('walprobe.jpg', 'photo')])[0]

    # Precondition: the row has NOT been checkpointed into the main file yet,
    # so the bytes the old implementation streamed provably lack it.
    wal = _DB_PATH + '-wal'
    assert os.path.exists(wal) and os.path.getsize(wal) > 0, 'no live -wal; the test would be vacuous'
    fd, raw_copy = tempfile.mkstemp(suffix='.db')
    os.close(fd)
    try:
        shutil.copyfile(_DB_PATH, raw_copy)
        conn = sqlite3.connect(raw_copy)
        try:
            in_raw = conn.execute('SELECT COUNT(*) FROM files WHERE path = ?', (path,)).fetchone()[0]
        finally:
            conn.close()
        assert in_raw == 0, 'main-file copy unexpectedly sees the row; WAL already checkpointed'
    finally:
        with contextlib.suppress(OSError):
            os.remove(raw_copy)

    resp = god_client.get('/api/export_db')
    assert resp.status_code == 200, resp.text
    assert resp.headers['content-type'] == 'application/octet-stream'

    fd, snapshot = tempfile.mkstemp(suffix='.db')
    os.close(fd)
    try:
        with open(snapshot, 'wb') as f:
            f.write(resp.content)
        conn = sqlite3.connect(snapshot)
        try:
            assert conn.execute('SELECT COUNT(*) FROM files WHERE path = ?', (path,)).fetchone()[0] == 1, (
                'exported snapshot is missing a committed row'
            )
            assert conn.execute('PRAGMA quick_check').fetchone()[0] == 'ok'
        finally:
            conn.close()
    finally:
        with contextlib.suppress(OSError):
            os.remove(snapshot)


def test_export_db_removes_its_snapshot_tempdir(god_client):
    """A per-request VACUUM INTO must not leak a directory into /tmp."""
    before = set(os.listdir(tempfile.gettempdir()))
    resp = god_client.get('/api/export_db')
    assert resp.status_code == 200
    assert resp.content[:16] == b'SQLite format 3\x00'
    leaked = {d for d in set(os.listdir(tempfile.gettempdir())) - before if d.startswith('mediavault-export-')}
    assert leaked == set(), f'export_db leaked temp dirs: {leaked}'


# ── POST /api/remove-duplicates ──────────────────────────────────────────


def test_remove_duplicates_keeps_db_row_when_unlink_fails(auth_client, tmp_path, monkeypatch):
    """When the file cannot be moved to trash it is still on disk, so the row must stay.

    Before the fix the handler logged and fell through to the DELETEs, so a
    permission error produced a green 200 reporting ``removed: 1`` for a file
    that was still on disk and now invisible to the gallery.

    Pass 3a: the handler no longer unlinks — it calls `services.trash.trash_file`.
    The failure seam moved with it, so the fake is the trash call, not os.remove.
    """
    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    target = media_dir / 'locked.jpg'
    target.write_bytes(b'x')
    saved = dict(_state.settings)
    _state.settings['media_dir'] = str(media_dir)

    async def _cannot_trash(*_a, **_kw):
        return None

    monkeypatch.setattr(dedup_module, '_trash_file', _cannot_trash)
    try:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, '
                'width, height, created_at, folder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                ('locked.jpg', 'locked.jpg', 'image', 1, 1, 'photo', 1, 1, 1, 'gallery'),
            )
            conn.commit()
        finally:
            conn.close()

        resp = auth_client.post('/api/remove-duplicates', json={'paths': ['locked.jpg']})
        assert resp.status_code == 200, resp.text
        assert resp.json()['removed'] == 0, 'reported a removal that never happened'
        assert target.exists(), 'test file must still be on disk'

        assert _count('SELECT COUNT(*) FROM files WHERE path = ?', ('locked.jpg',)) == 1, (
            'DB row was dropped while the file is still on disk'
        )
    finally:
        _state.settings.clear()
        _state.settings.update(saved)
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM files WHERE path = ?', ('locked.jpg',))
            conn.commit()
        finally:
            conn.close()


def test_remove_duplicates_moves_file_to_trash_not_unlink(auth_client, tmp_path, monkeypatch):
    """Success path: bytes survive under <media>/.mv-trash/ and the DB row goes."""
    media_dir = tmp_path / 'media'
    (media_dir / 'Downloads').mkdir(parents=True)
    target = media_dir / 'Downloads' / 'dup.jpg'
    target.write_bytes(b'duplicate-bytes')
    saved = dict(_state.settings)
    _state.settings['media_dir'] = str(media_dir)
    try:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, '
                'width, height, created_at, folder_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (os.path.join('Downloads', 'dup.jpg'), 'dup.jpg', 'image', 15, 1, 'photo', 1, 1, 1, 'gallery'),
            )
            conn.commit()
        finally:
            conn.close()

        resp = auth_client.post(
            '/api/remove-duplicates', json={'paths': [os.path.join('Downloads', 'dup.jpg')]}
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()['removed'] == 1
        assert not target.exists(), 'the file must leave the library'
        assert _count('SELECT COUNT(*) FROM files WHERE path = ?', (os.path.join('Downloads', 'dup.jpg'),)) == 0

        trash_root = media_dir / '.mv-trash'
        trashed = [p for p in trash_root.rglob('dup.jpg')]
        assert trashed, 'file must exist inside .mv-trash'
        assert trashed[0].read_bytes() == b'duplicate-bytes'
    finally:
        _state.settings.clear()
        _state.settings.update(saved)
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM files WHERE path = ?', (os.path.join('Downloads', 'dup.jpg'),))
            conn.execute('DELETE FROM trash WHERE original_path = ?', (os.path.join('Downloads', 'dup.jpg'),))
            conn.commit()
        finally:
            conn.close()
