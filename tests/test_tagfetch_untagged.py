"""Contract tests for the «Без тегов» tagfetch section (untagged listing + retry).

The section exists because `files` cannot answer WHY a file has no tag. The
answer is already on disk in `scan_results`:

  · no row      → `never_fetched` — nobody ever asked
  · tags_found=0 → `no_match`     — both sources were asked and had nothing

So these tests pin three things:

1. the STATE SPLIT, and that "no real tag" is the project predicate
   (`_has_non_meta_tags`), not `tags = 'photo'`: one seed row carries only
   `animated,sound,video` and another carries `photo,cat` (tagged — must be
   excluded), which a string compare gets exactly backwards;
2. the retry job's DISPATCH (task id + `spawn_task`, one job at a time);
3. that a retry can only move a row between the two states — a match removes it
   from the section, a fresh miss keeps it with a newer `found_at`, and a
   withheld verdict changes nothing. Never a silent drop.

Seed rows use the `tgunseed/` prefix so the listing can be scoped to this file's
own rows: pytest shares one temp DB across the whole run.
"""

import contextlib
import os
import sqlite3

import pytest
from PIL import Image

from app.config import _DB_PATH
from app.database import _has_non_meta_tags
from app.services.tagfetch_helpers import (
    UNTAGGED_NEVER_FETCHED,
    UNTAGGED_NO_MATCH,
    untagged_folder,
    untagged_state,
)
from app.services.tagfetch_ops import list_untagged
from app.state import settings
from app.tasks import tagfetch_retry
from app.tasks.tagfetch_retry import (
    register_retry_job,
    retry_jobs,
    retry_untagged_job,
)

_FOLDER = 'tgunseed'
_OLD_FOUND_AT = 1_690_000_000

# (file name, tags, scan_results tags_found or None, expected state or None=excluded)
_SEED = [
    ('never.png', 'photo', None, UNTAGGED_NEVER_FETCHED),
    ('nomatch.png', '', 0, UNTAGGED_NO_MATCH),
    # Only meta tags, and NOT the word 'photo' — the row a string compare misses.
    ('metaonly.webm', 'animated,sound,video', None, UNTAGGED_NEVER_FETCHED),
    # Positive verdict on a row with no real tags: verdict outlived its data, so
    # the honest state is "ask again", not "the sites had nothing".
    ('stale.png', '', 1, UNTAGGED_NEVER_FETCHED),
    # Real tag next to a meta tag: TAGGED, must not appear at all.
    ('interesting.png', 'photo,cat', 1, None),
]

_UNTAGGED_SEEDS = [name for name, _tags, _found, state in _SEED if state is not None]


def _rel(name: str) -> str:
    return f'{_FOLDER}/{name}'


@pytest.fixture
def untagged_seed():
    """Insert the seed rows (+ scan_results verdicts) into the shared temp DB."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        for idx, (name, tags, tags_found, _state) in enumerate(_SEED):
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
                (_rel(name), name, 'image', 100 + idx, 1_700_000_000 + idx, tags),
            )
            if tags_found is not None:
                conn.execute(
                    'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, ?, ?)',
                    (_rel(name), tags_found, _OLD_FOUND_AT),
                )
        conn.commit()
    finally:
        conn.close()
    yield
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_FOLDER}/%',))
        conn.execute('DELETE FROM scan_results WHERE path LIKE ?', (f'{_FOLDER}/%',))
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def real_media_file():
    """A real PNG in the live media_dir so the retry pipeline can stat it."""
    media_dir = str(settings.get('media_dir', ''))
    assert media_dir, 'conftest must set media_dir'
    folder = os.path.join(media_dir, _FOLDER)
    os.makedirs(folder, exist_ok=True)
    created: list[str] = []

    def _create(name: str) -> str:
        path = os.path.join(folder, name)
        Image.new('RGB', (2, 3), (10, 20, 30)).save(path)
        created.append(path)
        return _rel(name)

    yield _create
    for path in created:
        with contextlib.suppress(OSError):
            os.remove(path)


@pytest.fixture
def clean_retry_jobs():
    """Restore the job registry so a test job cannot leak into the next one."""
    before = dict(retry_jobs)
    retry_jobs.clear()
    yield
    retry_jobs.clear()
    retry_jobs.update(before)


def _scan_row(rel_path: str):
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT tags_found, found_at FROM scan_results WHERE path = ?', (rel_path,)).fetchone()
    finally:
        conn.close()


def _file_tags(rel_path: str) -> str:
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute('SELECT tags FROM files WHERE path = ?', (rel_path,)).fetchone()
        return row[0] if row else ''
    finally:
        conn.close()


# ── The state split ────────────────────────────────────────────────────────


def test_untagged_state_maps_only_a_negative_verdict_to_no_match():
    """`None` (never asked) and a stale positive are both 'never_fetched'."""
    assert untagged_state(None) == UNTAGGED_NEVER_FETCHED
    assert untagged_state(0) == UNTAGGED_NO_MATCH
    assert untagged_state(1) != UNTAGGED_NO_MATCH


@pytest.mark.asyncio
async def test_listing_splits_never_fetched_from_no_match(untagged_seed):
    payload = await list_untagged(folder=_FOLDER, per_page=0)
    by_name = {item['name']: item for item in payload['items']}

    assert set(by_name) == set(_UNTAGGED_SEEDS), 'the meta-only row must be listed and the photo+cat row must not'
    for name, _tags, _found, expected_state in _SEED:
        if expected_state is None:
            assert name not in by_name
            continue
        assert by_name[name]['state'] == expected_state, name
        assert by_name[name]['folder'] == _FOLDER
        assert not _has_non_meta_tags(by_name[name]['tags'])

    assert by_name['metaonly.webm']['tags'] == 'animated,sound,video'
    assert by_name['nomatch.png']['found_at'] == _OLD_FOUND_AT
    assert by_name['never.png']['found_at'] is None


@pytest.mark.asyncio
async def test_counts_and_total_describe_the_filtered_set(untagged_seed):
    """`total` follows the filter; `counts` describes the whole untagged set."""
    everything = await list_untagged(folder=_FOLDER, per_page=0)
    assert everything['total'] == len(_UNTAGGED_SEEDS)
    assert everything['counts'][UNTAGGED_NO_MATCH] >= 1

    misses = await list_untagged(folder=_FOLDER, state=UNTAGGED_NO_MATCH, per_page=0)
    assert misses['total'] == 1
    assert [i['name'] for i in misses['items']] == ['nomatch.png']
    # The headline numbers are NOT the page's numbers — otherwise a filtered
    # view would claim zero files still wait.
    assert misses['counts']['all'] == everything['counts']['all']


@pytest.mark.asyncio
async def test_pagination_reports_pages_over_the_filtered_set(untagged_seed):
    first = await list_untagged(folder=_FOLDER, per_page=2, page=1)
    second = await list_untagged(folder=_FOLDER, per_page=2, page=2)
    assert first['total'] == len(_UNTAGGED_SEEDS)
    assert first['pages'] == 2
    assert len(first['items']) == 2
    assert len(second['items']) == 2
    assert first['items'][0]['path'] < first['items'][1]['path']  # path ASC
    assert first['items'][0]['path'] < second['items'][0]['path']


@pytest.mark.asyncio
async def test_folder_totals_name_the_directory(untagged_seed):
    payload = await list_untagged(folder=_FOLDER, per_page=0)
    mine = [f for f in payload['folders'] if f['folder'] == _FOLDER]
    assert len(mine) == 1
    assert mine[0]['count'] == len(_UNTAGGED_SEEDS)
    assert mine[0][UNTAGGED_NO_MATCH] == 1
    assert untagged_folder('Downloads/x.png') == 'Downloads'
    assert untagged_folder('root.png') == ''


# ── Retry: what may move ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_retry_that_matches_removes_the_row_from_the_list(
    untagged_seed, real_media_file, clean_retry_jobs, monkeypatch
):
    path = real_media_file('never.png')

    async def fake_lookup(_item):
        return {
            'rel_path': path,
            'r34_result': {'tags': ['cat']},
            'dan_result': {'tags': []},
            'r34_tags': ['cat'],
            'dan_tags': [],
            'all_tags': ['cat'],
            'has_tags': True,
            'unreachable': [],
        }

    monkeypatch.setattr(tagfetch_retry, '_do_lookup', fake_lookup)

    job = register_retry_job('t-match', 1, scope='paths')
    await retry_untagged_job('t-match', [path])

    assert job['status'] == 'done'
    assert job['matched'] == 1
    assert job['still_untagged'] == 0
    assert _has_non_meta_tags(_file_tags(path))
    assert _scan_row(path) is not None and _scan_row(path)[0] == 1

    payload = await list_untagged(folder=_FOLDER, per_page=0)
    assert path not in [item['path'] for item in payload['items']], 'a matched row must leave the section entirely'


@pytest.mark.asyncio
async def test_retry_without_a_match_keeps_the_row_and_refreshes_found_at(
    untagged_seed, real_media_file, clean_retry_jobs, monkeypatch
):
    path = real_media_file('nomatch.png')

    async def fake_lookup(_item):
        return {
            'rel_path': path,
            'r34_result': {},
            'dan_result': {},
            'r34_tags': [],
            'dan_tags': [],
            'all_tags': [],
            'has_tags': False,
            'unreachable': [],
        }

    monkeypatch.setattr(tagfetch_retry, '_do_lookup', fake_lookup)

    job = register_retry_job('t-miss', 1, scope='paths')
    await retry_untagged_job('t-miss', [path])

    assert job['still_untagged'] == 1
    found_at = _scan_row(path)[1]
    assert found_at > _OLD_FOUND_AT, 'a fresh miss must date the verdict again'

    payload = await list_untagged(folder=_FOLDER, state=UNTAGGED_NO_MATCH, per_page=0)
    assert path in [item['path'] for item in payload['items']], 'never silently drop rows'


@pytest.mark.asyncio
async def test_retry_withholds_the_verdict_when_a_source_never_answered(
    untagged_seed, real_media_file, clean_retry_jobs, monkeypatch
):
    path = real_media_file('nomatch.png')

    async def fake_lookup(_item):
        return {
            'rel_path': path,
            'r34_result': {'error': 'http_429'},
            'dan_result': {'error': 'http_429'},
            'r34_tags': [],
            'dan_tags': [],
            'all_tags': [],
            'has_tags': False,
            'unreachable': ['rule34', 'danbooru'],
        }

    monkeypatch.setattr(tagfetch_retry, '_do_lookup', fake_lookup)

    job = register_retry_job('t-withheld', 1, scope='paths')
    await retry_untagged_job('t-withheld', [path])

    assert job['withheld'] == 1
    assert job['still_untagged'] == 0
    assert _scan_row(path) == (0, _OLD_FOUND_AT), 'an unreachable source is not a miss: the old verdict must survive'


# ── Dispatch ───────────────────────────────────────────────────────────────


def test_retry_endpoint_spawns_an_identified_task(auth_client, monkeypatch):
    import app.routes.tagfetch as route_mod

    async def online():
        return True

    spawned: list[tuple] = []

    async def fake_job(task_id, paths):
        return None

    def fake_spawn(name, coro):
        spawned.append((name, coro))
        coro.close()
        return object()

    monkeypatch.setattr(route_mod, '_check_internet', online)
    monkeypatch.setattr(route_mod, 'retry_untagged_job', fake_job)
    monkeypatch.setattr(route_mod, 'spawn_task', fake_spawn)

    before = dict(retry_jobs)
    try:
        resp = auth_client.post('/api/tagfetch/retry', json={'paths': ['a/one.png', 'a/two.png']})
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body['ok'] is True and body['total'] == 2
        assert body['task_id'] in retry_jobs
        assert retry_jobs[body['task_id']]['scope'] == 'paths'
        assert len(spawned) == 1
        assert spawned[0][0] == f'tagfetch_retry:{body["task_id"]}'
    finally:
        for task_id in [t for t in retry_jobs if t not in before]:
            retry_jobs.pop(task_id, None)


def test_retry_endpoint_refuses_a_second_concurrent_job(auth_client, monkeypatch):
    import app.routes.tagfetch as route_mod

    async def online():
        return True

    monkeypatch.setattr(route_mod, '_check_internet', online)
    register_retry_job('t-running', 3, scope='all')
    try:
        resp = auth_client.post('/api/tagfetch/retry', json={'paths': ['a/one.png']})
        assert resp.status_code == 409
        assert resp.json()['task_id'] == 't-running'
    finally:
        retry_jobs.pop('t-running', None)


def test_retry_endpoint_requires_something_to_retry(auth_client):
    resp = auth_client.post('/api/tagfetch/retry', json={})
    assert resp.status_code == 400
    assert resp.json()['error'] == 'nothing to retry'


def test_untagged_listing_rejects_an_unknown_state(auth_client):
    resp = auth_client.get('/api/tagfetch/untagged?state=maybe')
    assert resp.status_code == 400
    assert resp.json()['error'] == 'bad state'


def test_untagged_listing_reports_the_three_counts(auth_client):
    resp = auth_client.get('/api/tagfetch/untagged?per_page=1')
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body['counts']['all'] >= body['counts'][UNTAGGED_NO_MATCH]
    assert body['counts']['all'] == (body['counts'][UNTAGGED_NEVER_FETCHED] + body['counts'][UNTAGGED_NO_MATCH])
    assert body['pages'] == max(1, -(-body['total'] // body['per_page']))
    assert len(body['items']) <= 1
    for item in body['items']:
        assert item['state'] in (UNTAGGED_NEVER_FETCHED, UNTAGGED_NO_MATCH)
        assert not _has_non_meta_tags(item['tags'])
