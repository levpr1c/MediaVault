"""Tag write paths: cache invalidation, category rename, tag rename.

THE THREE PLACES TAGS LIVE (why every assertion below is about a second read)
------------------------------------------------------------------------------
1. `files.tags`                  — a CSV column, the only tag storage anything reads back;
2. `tag_category_members`        — `tag_name` is the SOLE PK, so one category per tag GLOBALLY;
3. `file_tags`                   — written only by `services/db_index.py:137-142`, NEVER read back.

Exactly one statement ever syncs (1) and (2): the `rename_tag` branch of
`categories_post` (`services/tagfetch_ops.py:184-188`). Nothing writes (3) from a
tag-editing route. This file pins the ownership that does exist; migrating the
three locations is recorded debt, deliberately not done here.

DEFECTS COVERED
---------------
A. CACHE NEVER INVALIDATED (class (c)) — `services/tag_read_cache` holds
   `popular_tags` and `categories:<sources>` for `TAG_READ_CACHE_TTL = 60s`
   (`services/cache.py:27`). Every write path is supposed to call
   `invalidate_tag_read_caches()`; only three did. Missing:

   * `services/tagfetch_save.save_file`        — the manual tag editor and every
     `r34`/`dan`/`both` save;
   * `services/tagfetch_save.persist_found_tags` — behind `POST /api/save_all_fetched`
     AND the whole `/api/auto_scan` SSE stream;
   * `routes/comics/tags.py` page tag / untag.

   Effect for the operator: save tags, the file's chips update, and the Tags /
   Categories pages keep the counts and colours they had 60 seconds ago while the
   database is already correct. "The UI looks broken while the DB is fine" —
   the exact symptom class. The read side caches, so the SECOND GET is the only
   proof; every test here asserts it.

B. CATEGORY RENAME ORPHANS ITS MEMBERS — `categories_post`'s `rename` branch
   updated `tag_categories.name` only. `tag_category_members.category` still held
   the old name, and `GET /api/categories` LEFT JOINs on `c.name = m.category`
   (`routes/tagfetch.py:201-213`), so the renamed category rendered with an EMPTY
   member list while its members sat invisible in a category that no longer
   existed. No error, no warning, silent data disappearance in the UI.

C. TAG RENAME IS A SUBSTRING REPLACE — `rename_tag` ran
   `UPDATE files SET tags = REPLACE(tags, :old, :new) WHERE tags LIKE :like` with
   `like = '%' + old + '%'`. `REPLACE` is textual, so renaming `ass` → `big_ass`
   turned `bass` into `bbig_ass` and `glass` into `gbig_asss`, and the `LIKE`
   matched every row merely CONTAINING the substring. Files were silently
   corrupted — worse than not renaming at all, because the UI reports success.
   Tags are whole CSV tokens, so the rewrite is done token-wise in Python.

D. UNKNOWN ACTION ANSWERS `ok: true` (class (a)) — `categories_post` had an
   `if/elif` chain over 11 actions with no `else`. Any other action fell through
   to `await session.commit()` and `return {'ok': True}` having written nothing,
   so a typo in the frontend reported a successful category mutation.
"""

import os
import sqlite3

import pytest

import app.state as app_state
from app.config import _DB_PATH
from app.services.cache import tag_read_cache

# Unique per file so the shared temp DB can host them side by side. DELETE only.
_FILE_A = 'zzw_tagwrite_a.jpg'
_FILE_B = 'zzw_tagwrite_b.jpg'
_CAT_OLD = 'zzw_cat_old'
_CAT_NEW = 'zzw_cat_new'
_TAG_OLD = 'zzw_ass'
_TAG_NEW = 'zzw_big_ass'


def _db() -> sqlite3.Connection:
    conn = sqlite3.connect(_DB_PATH)
    conn.row_factory = None
    return conn


def _seed_files() -> None:
    """One tagged file, one untagged file — both must exist on disk for save_file."""
    for name in (_FILE_A, _FILE_B):
        path = os.path.join(MEDIA_DIR[0], name)
        with open(path, 'wb') as f:
            f.write(b'\xff\xd8\xff\xd9')
    conn = _db()
    try:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            "VALUES (?, ?, 'image', 4, 0, 'photo', 1, 1, 0)",
            (_FILE_A, _FILE_A),
        )
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            "VALUES (?, ?, 'image', 4, 0, '', 1, 1, 0)",
            (_FILE_B, _FILE_B),
        )
        conn.commit()
    finally:
        conn.close()


def _seed_categories() -> None:
    conn = _db()
    try:
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', (_TAG_OLD + '%',))
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', (_TAG_NEW + '%',))
        conn.execute('DELETE FROM tag_categories WHERE name IN (?, ?)', (_CAT_OLD, _CAT_NEW))
        conn.execute(
            'INSERT OR REPLACE INTO tag_categories (name, color) VALUES (?, ?)', (_CAT_OLD, '#ff0000')
        )
        conn.execute(
            'INSERT OR REPLACE INTO tag_category_members (tag_name, category, source, last_updated, site_id) '
            "VALUES (?, ?, 'manual', 0, '')",
            ('zzw_member_one', _CAT_OLD),
        )
        conn.commit()
    finally:
        conn.close()


# NOT read from ambient `state.settings`: `tests/test_account.py` runs first
# alphabetically and leaves `media_dir` blanked (documented pre-existing leak),
# so an ambient read makes this file order-dependent. `_safe_media_path` returns
# None for an empty root, so a wrong value here makes every save a 400 no-op.
MEDIA_DIR: list[str] = ['']


def _cleanup() -> None:
    conn = _db()
    try:
        for name in (_FILE_A, _FILE_B):
            conn.execute('DELETE FROM files WHERE path = ?', (name,))
            conn.execute('DELETE FROM scan_results WHERE path = ?', (name,))
        conn.execute('DELETE FROM tag_category_members WHERE category IN (?, ?)', (_CAT_OLD, _CAT_NEW))
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', (_TAG_OLD + '%',))
        conn.execute('DELETE FROM tag_category_members WHERE tag_name LIKE ?', (_TAG_NEW + '%',))
        conn.execute('DELETE FROM tag_categories WHERE name IN (?, ?)', (_CAT_OLD, _CAT_NEW))
        conn.commit()
    finally:
        conn.close()


def _file_tags(path: str) -> str:
    conn = _db()
    try:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', (path,)).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


def _member_category(tag: str) -> str | None:
    conn = _db()
    try:
        row = conn.execute(
            'SELECT category FROM tag_category_members WHERE tag_name = ?', (tag,)
        ).fetchone()
        return row[0] if row else None
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    media = tmp_path / 'media'
    media.mkdir()
    MEDIA_DIR[0] = str(media)
    monkeypatch.setitem(app_state.settings, 'media_dir', MEDIA_DIR[0])
    tag_read_cache.clear()
    _seed_files()
    _seed_categories()
    yield
    tag_read_cache.clear()
    _cleanup()


# ── A. cache invalidation ─────────────────────────────────────────────────


def test_save_file_makes_popular_tags_fresh_on_the_next_get(auth_client):
    """`POST /api/save_file` must drop the cached `popular_tags` projection.

    Red before the fix: the first GET cached the pre-save counts for 60s, so the
    second GET answered the OLD counts while `files.tags` was already correct.
    This is the only assertion that can catch it — one GET proves nothing.
    """
    before = {t['name']: t['count'] for t in auth_client.get('/api/popular_tags').json()['tags']}
    assert 'zzw_saved_tag' not in before

    resp = auth_client.post('/api/save_file', json={
        'path': _FILE_A, 'tags': 'zzw_saved_tag', 'source': 'tag_editor',
    })
    assert resp.status_code == 200, resp.text

    after = {t['name']: t['count'] for t in auth_client.get('/api/popular_tags').json()['tags']}
    assert after.get('zzw_saved_tag', 0) >= 1, (
        'popular_tags still stale after save_file — tag_read_cache was not invalidated'
    )


def test_save_all_fetched_makes_popular_tags_fresh_on_the_next_get(auth_client):
    """Same for the bulk path (`persist_found_tags`, behind save_all_fetched)."""
    auth_client.get('/api/popular_tags')  # prime the cache

    conn = _db()
    try:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
            "VALUES (?, ?, 'image', 4, 0, '', 1, 1, 0)",
            (_FILE_B, _FILE_B),
        )
        conn.commit()
    finally:
        conn.close()
    from app.services.media_helpers import compute_md5

    md5 = compute_md5(os.path.join(MEDIA_DIR[0], _FILE_B))
    app_state.api_cache[f'{md5}_dan'] = {'tags': ['zzw_bulk_tag'], 'tag_general': []}

    resp = auth_client.post('/api/save_all_fetched', json={'paths': [_FILE_B]})
    assert resp.status_code == 200, resp.text
    assert resp.json()['saved'] == 1, resp.text

    after = {t['name']: t['count'] for t in auth_client.get('/api/popular_tags').json()['tags']}
    assert after.get('zzw_bulk_tag', 0) >= 1, 'popular_tags stale after save_all_fetched'
    app_state.api_cache.pop(f'{md5}_dan', None)


def test_comics_page_tag_makes_popular_tags_fresh(auth_client):
    """`POST /api/comics/pages/tag` writes `files.tags` and must invalidate too."""
    auth_client.get('/api/popular_tags')  # prime the cache

    resp = auth_client.post('/api/comics/pages/tag', json={
        'path': _FILE_B, 'tag': 'zzw_comics_tag', 'source': 'manual',
    })
    assert resp.status_code == 200, resp.text

    after = {t['name']: t['count'] for t in auth_client.get('/api/popular_tags').json()['tags']}
    assert after.get('zzw_comics_tag', 0) >= 1, 'popular_tags stale after comics page tag'


def test_comics_page_untag_makes_popular_tags_fresh(auth_client):
    """Untagging is a write to `files.tags` and needs the same invalidation."""
    resp = auth_client.post('/api/comics/pages/tag', json={
        'path': _FILE_B, 'tag': 'zzw_doomed_tag', 'source': 'manual',
    })
    assert resp.status_code == 200, resp.text
    assert 'zzw_doomed_tag' in {
        t['name'] for t in auth_client.get('/api/popular_tags').json()['tags']
    }

    untag = auth_client.post('/api/comics/pages/untag', json={'path': _FILE_B, 'tag': 'zzw_doomed_tag'})
    assert untag.status_code == 200, untag.text

    assert 'zzw_doomed_tag' not in {
        t['name'] for t in auth_client.get('/api/popular_tags').json()['tags']
    }, 'popular_tags stale after comics page untag'


def test_renaming_a_category_refreshes_the_categories_projection(auth_client):
    """`POST /api/categories {action: rename}` must drop the cached categories."""
    before = auth_client.get('/api/categories').json()
    assert before['members'].get(_CAT_OLD) == ['zzw_member_one'], f'seed not visible: {before}'

    resp = auth_client.post('/api/categories', json={
        'action': 'rename', 'old_name': _CAT_OLD, 'new_name': _CAT_NEW,
    })
    assert resp.status_code == 200, resp.text

    after = auth_client.get('/api/categories').json()
    assert after['members'].get(_CAT_NEW) == ['zzw_member_one'], (
        f'categories projection stale or members lost after rename: {after}'
    )


# ── B. category rename orphans members ────────────────────────────────────


def test_renaming_a_category_carries_its_members(auth_client):
    """`tag_category_members.category` must follow the new name.

    Red before the fix: only `tag_categories.name` was updated, and
    `GET /api/categories` joins on `c.name = m.category`, so the renamed category
    showed zero members and the member row became invisible in the UI.
    """
    resp = auth_client.post('/api/categories', json={
        'action': 'rename', 'old_name': _CAT_OLD, 'new_name': _CAT_NEW,
    })
    assert resp.status_code == 200, resp.text
    assert _member_category('zzw_member_one') == _CAT_NEW, (
        'member left behind in the old category name'
    )

    body = auth_client.get('/api/categories').json()
    assert _CAT_NEW in body['members'], f'renamed category missing: {body}'
    assert body['members'][_CAT_NEW] == ['zzw_member_one'], f'members lost: {body}'
    assert body['cat_map']['zzw_member_one'] == _CAT_NEW


# ── C. tag rename is not a substring replace ──────────────────────────────


def test_renaming_a_tag_touches_only_whole_tokens(auth_client):
    """`ass` → `zzw_big_ass` must leave `zzw_bass` and `zzw_glass` alone.

    Red before the fix: `REPLACE(tags, 'ass', 'zzw_big_ass')` produced
    `zzw_bzzw_big_ass` and `zzw_glzzw_big_asss` — silent, unreported corruption
    of every file whose tags merely contained the substring.
    """
    conn = _db()
    try:
        conn.execute(
            'UPDATE files SET tags = ? WHERE path = ?',
            ('anal,zzw_ass,zzw_bass,zzw_glass', _FILE_A),
        )
        conn.commit()
    finally:
        conn.close()

    resp = auth_client.post('/api/categories', json={
        'action': 'rename_tag', 'old_tag': _TAG_OLD, 'new_tag': _TAG_NEW,
    })
    assert resp.status_code == 200, resp.text

    tags = {t for t in _file_tags(_FILE_A).split(',') if t}
    assert 'zzw_big_ass' in tags, f'the renamed tag is missing: {tags}'
    assert 'zzw_bass' in tags, f'`zzw_bass` was corrupted by a substring replace: {tags}'
    assert 'zzw_glass' in tags, f'`zzw_glass` was corrupted by a substring replace: {tags}'
    assert _TAG_OLD not in tags, f'old tag survived: {tags}'


def test_renaming_a_tag_skips_files_that_merely_contain_the_substring(auth_client):
    """A file tagged only `zzw_bass` was matched by `LIKE '%zzw_ass%'` and mangled.

    Red before the fix: that row was REPLACEd into `zzw_bzzw_big_ass` even
    though it never had the tag being renamed — and it still shows as "succeeded".
    """
    conn = _db()
    try:
        conn.execute('UPDATE files SET tags = ? WHERE path = ?', ('zzw_bass', _FILE_B))
        conn.commit()
    finally:
        conn.close()

    resp = auth_client.post('/api/categories', json={
        'action': 'rename_tag', 'old_tag': _TAG_OLD, 'new_tag': _TAG_NEW,
    })
    assert resp.status_code == 200, resp.text
    assert _file_tags(_FILE_B) == 'zzw_bass', (
        f'file without the tag was rewritten: {_file_tags(_FILE_B)!r}'
    )


def test_renaming_a_tag_moves_the_category_membership(auth_client):
    """The category side is the other half of the one statement that syncs (1)+(2)."""
    conn = _db()
    try:
        conn.execute(
            'INSERT OR REPLACE INTO tag_category_members (tag_name, category, source, last_updated, site_id) '
            "VALUES (?, ?, 'manual', 0, '')",
            (_TAG_OLD, _CAT_OLD),
        )
        conn.commit()
    finally:
        conn.close()

    resp = auth_client.post('/api/categories', json={
        'action': 'rename_tag', 'old_tag': _TAG_OLD, 'new_tag': _TAG_NEW,
    })
    assert resp.status_code == 200, resp.text
    assert _member_category(_TAG_NEW) == _CAT_OLD, 'new tag name has no category row'
    assert _member_category(_TAG_OLD) is None, 'old tag name still in tag_category_members'


# ── D. unknown action must not report success ─────────────────────────────


def test_unknown_category_action_is_refused(auth_client):
    """A typo must not answer `{'ok': True}` having written nothing (class (a))."""
    resp = auth_client.post('/api/categories', json={'action': 'add_categorie', 'name': 'nope'})
    assert resp.status_code == 400, f'unknown action answered {resp.status_code}: {resp.text}'
    assert resp.json()['error'] == 'unknown_action', resp.text

    body = auth_client.get('/api/categories').json()
    assert 'nope' not in {c['name'] for c in body['categories']}, 'unknown action created a category'


def test_every_known_action_is_still_accepted(auth_client):
    """Guard against over-tightening: the 11 real actions keep working.

    An `unknown_action` 400 is only safe if the real actions are unaffected —
    a single mis-spelled `elif` would otherwise turn the whole Categories page
    into a 400.
    """
    checks = [
        {'action': 'add_category', 'name': _CAT_NEW, 'color': '#00ff00'},
        {'action': 'assign_tag', 'tag': 'zzw_assigned', 'category': _CAT_NEW},
        {'action': 'add_tag', 'tag_name': 'zzw_added', 'cat_name': _CAT_NEW},
        {'action': 'update_color', 'name': _CAT_NEW, 'color': '#0000ff'},
        {'action': 'rename_tag', 'old_tag': 'zzw_added', 'new_tag': 'zzw_added2'},
        {'action': 'remove_tag', 'tag': 'zzw_added2'},
        {'action': 'delete_category', 'name': _CAT_NEW},
        {'action': 'check_exists', 'name': _CAT_OLD},
    ]
    for payload in checks:
        resp = auth_client.post('/api/categories', json=payload)
        assert resp.status_code == 200, f'{payload["action"]} → {resp.status_code} {resp.text}'
