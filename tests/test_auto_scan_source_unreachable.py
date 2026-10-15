"""A dead source must not be indistinguishable from a genuine miss.

MEASURED ENVIRONMENT THIS ENCODES
--------------------------------
`rule34.donmai.us` does not resolve (checked against 1.1.1.1, 8.8.8.8 and the
local resolver); `danbooru.donmai.us` answers 200. A live `POST /api/auto_scan`
over 6 R34 files therefore returned `not_found` for all 6 and `{"saved": 0}` —
a total network outage rendered as six confident negative verdicts.

WHY THE OUTAGE REACHES THE VERDICT AT ALL
-----------------------------------------
`ApiRawBackend._fetch_rule34` retries three times, swallows every exception
(`api_raw.py:91-94`) and returns `{'tags': [], ...}` — byte-identical to "this
MD5 has no post". `_do_lookup` therefore cannot tell the two apart from its
return value alone, and `auto_scan_generator` writes whatever it is told:

    await mark_tags_not_found(rel_path)          # tags_found = 0
    await mark_auto_scanned(rel_path)

Both rows are DURABLE. `tags_found = 0` is read by `was_tags_not_found` and
skips the file on every future scan with reason `no_tags_found`; `auto_scan` is
read by `/api/auto_scanned_paths`, which is the "save all from cache" scope.
One DNS failure therefore poisons the vault permanently and the UI reports a
search miss.

THE CONTRACT
------------
`source_unreachable` is a first-class per-file state, distinct from `not_found`:

* a frame carries `status: "source_unreachable"` and `unreachable: [<sites>]`;
* NO `not_found` verdict is written — failing safe means an outage must not
  create a negative record, because that record outlives the outage;
* the file is NOT marked auto-scanned, so a re-scan retries it;
* the terminal `done` frame carries an `unreachable` counter so "nothing found"
  and "could not ask" never collapse into one number.

Reachability is decided by a TCP connect to the source host, cached 60 s per
site (`services/tagfetch_scan.py` holds the probe), because a scan of thousands
of files must not open thousands of probes. The probe is consulted ONLY when a
lookup returned nothing: a site that answered is reachable by definition, so a
successful lookup never pays for a probe.

PARTIAL OUTAGE IS NOT A MISS EITHER
-----------------------------------
Rule34 down but Danbooru answering is still an incomplete search, so the verdict
is withheld. But tags that WERE found are still persisted and the file still
marked found — throwing away real results because one source was down is its own
kind of data loss.
"""

import asyncio
import contextlib
import json
import os
import sqlite3

import pytest

import app.services.tagfetch_scan as scan_mod
import app.state as app_state
from app.config import _DB_PATH
from app.services.tagfetch_scan import auto_scan_generator

REL_DIR = 'zzu_scan'
REL = f'{REL_DIR}/d41d8cd98f00b204e9800998ecf8427e_zzu.jpg'


def _media(tmp_path, monkeypatch):
    media = str(tmp_path / 'media')
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    with open(os.path.join(media, REL), 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')
    return media


def _no_db_writes(monkeypatch):
    """Stub only the side-effect writers; the verdict writers are NOT stubbed —
    the whole point is to assert what they (do not) write."""

    async def _noop(*args, **kwargs):
        return None

    async def _noop_cats(*args, **kwargs):
        return ({}, {})

    monkeypatch.setattr(scan_mod, '_ensure_categories', _noop)
    monkeypatch.setattr(scan_mod, '_ensure_r34_categories', _noop)
    monkeypatch.setattr(scan_mod, '_persist_found_tags', _noop)
    monkeypatch.setattr(scan_mod, '_get_tag_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, '_get_image_dimensions', lambda *args: (0, 0))


def _seed_clean():
    with contextlib.suppress(sqlite3.Error):
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM scan_results WHERE path = ?', (REL,))
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (REL,))
            conn.commit()
        finally:
            conn.close()


def _verdict():
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT tags_found FROM scan_results WHERE path = ?', (REL,)).fetchone()
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _no_marker_leak():
    """Purge the marker tables after EVERY test, not just before.

    Not optional bookkeeping. `test_auto_scan_source_unreachable.py` sorts
    BEFORE `test_auto_scanned_paths.py` (`_` < `n` after the shared
    `test_auto_scan` prefix), and the first test there asserts the `auto_scan`
    table is EMPTY. The reachable-source and partial-outage tests below really do
    call `mark_auto_scanned`, so without this teardown they leave a row behind
    and the next file fails on a leftover path.
    """
    yield
    _seed_clean()


def _scanned() -> bool:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT 1 FROM auto_scan WHERE path = ?', (REL,)).fetchone() is not None
    finally:
        conn.close()


def _empty_lookup(monkeypatch):
    """`fetch_tags` returns the shape a DEAD source produces."""
    import backends

    async def _dead(site, md5, settings):
        return {'tags': [], 'tag_info': {}, 'tag_general': []}

    monkeypatch.setattr(backends, 'fetch_tags', _dead)


def _danbooru_hit(monkeypatch):
    import backends

    async def _hit(site, md5, settings):
        if site == 'danbooru':
            return {
                'tags': ['zzu_dan_tag'], 'tag_general': ['zzu_dan_tag'], 'tag_artist': [],
                'tag_character': [], 'tag_copyright': [], 'tag_meta': [],
            }
        return {'tags': [], 'tag_info': {}}

    monkeypatch.setattr(backends, 'fetch_tags', _hit)


def _unreachable(monkeypatch, sites):
    """Force the reachability verdict for the named sites."""
    sites = set(sites)

    async def _probe(site):
        return site not in sites

    monkeypatch.setattr(scan_mod, 'source_reachable', _probe, raising=False)


async def _drain(paths):
    out = []
    async for chunk in auto_scan_generator(paths, 'gallery', len(paths), asyncio.Lock()):
        out.append(chunk)
    return out


def _frames(chunks):
    return [json.loads(c[len('data: '):]) for c in chunks if c.startswith('data: ')]


# ── the measured scenario: r34 DNS dead ───────────────────────────────────


async def test_dead_source_reports_source_unreachable_not_not_found(tmp_path, monkeypatch):
    """The 6-files-answered-not_found case, reduced to one.

    Red before the fix: `status: "no_tags"`, no way for the operator to tell a
    dead resolver from a genuine miss.
    """
    media = _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, {'rule34', 'danbooru'})

    frames = _frames(await _drain([REL]))
    progress = [f for f in frames if f.get('type') == 'progress' and f.get('path') == REL]

    assert progress, f'no progress frame: {frames}'
    assert progress[0]['status'] == 'source_unreachable', progress[0]
    assert 'rule34' in progress[0].get('unreachable', []), progress[0]
    assert media


async def test_dead_source_writes_no_not_found_verdict(tmp_path, monkeypatch):
    """The fail-safe half: an outage must not create a durable negative record.

    `tags_found = 0` outlives the outage — it survives restarts and is read by
    every later scan — so writing it during a DNS failure is data loss, not a
    cache miss.
    """
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, {'rule34', 'danbooru'})

    await _drain([REL])
    assert _verdict() is None, f'an outage wrote a negative verdict: {_verdict()}'


async def test_dead_source_does_not_mark_the_file_scanned(tmp_path, monkeypatch):
    """`auto_scan` must stay empty so a re-scan actually retries the file."""
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, {'rule34', 'danbooru'})

    await _drain([REL])
    assert not _scanned(), 'file was marked scanned during an outage — a re-scan would skip it'


async def test_done_frame_counts_unreachable_separately(tmp_path, monkeypatch):
    """`saved: 0` must not be the only number the operator sees.

    Before the fix the terminal frame was `{saved, errors, skipped, total}`; a
    dead source produced `saved: 0, skipped: 0`, indistinguishable from "scanned
    nothing because there was nothing".
    """
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, {'rule34', 'danbooru'})

    frames = _frames(await _drain([REL]))
    done = next(f for f in frames if f.get('type') == 'done')
    assert done['unreachable'] == 1, done
    assert done['saved'] == 0, done


# ── non-regression: a healthy source that simply has no match ─────────────


async def test_reachable_source_with_no_match_still_marks_not_found(tmp_path, monkeypatch):
    """Over-tightening guard: the verdict must survive a genuine miss.

    If reachability were consulted unconditionally, every real miss would become
    `source_unreachable` and nothing would ever be recorded as "not found".
    """
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, set())  # both sources reachable

    frames = _frames(await _drain([REL]))
    progress = [f for f in frames if f.get('type') == 'progress' and f.get('path') == REL]

    assert progress[0]['status'] == 'no_tags', progress[0]
    assert _verdict() == (0,), f'genuine miss not recorded: {_verdict()}'
    assert _scanned(), 'genuine miss did not mark the file scanned'


# ── partial outage ────────────────────────────────────────────────────────


async def test_partial_outage_keeps_the_tags_the_other_source_found(tmp_path, monkeypatch):
    """r34 down, danbooru answers → persist what we have, mark found.

    Discarding real results because one source was down is its own data loss.
    """
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _danbooru_hit(monkeypatch)
    _unreachable(monkeypatch, {'rule34'})

    frames = _frames(await _drain([REL]))
    progress = [f for f in frames if f.get('type') == 'progress' and f.get('path') == REL]

    assert progress[0]['status'] == 'ok', progress[0]
    assert 'zzu_dan_tag' in progress[0].get('r34_tags', []) + progress[0].get('dan_general', []), progress[0]
    assert 'rule34' in progress[0].get('unreachable', []), (
        f'partial outage not surfaced on the frame: {progress[0]}'
    )


async def test_partial_outage_still_reports_unreachable_sites(tmp_path, monkeypatch):
    """The frame names the dead site even though the scan succeeded."""
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _danbooru_hit(monkeypatch)
    _unreachable(monkeypatch, {'rule34'})

    frames = _frames(await _drain([REL]))
    progress = [f for f in frames if f.get('type') == 'progress' and f.get('path') == REL]
    assert progress[0].get('unreachable') == ['rule34'], progress[0]


# ── the probe itself ──────────────────────────────────────────────────────


async def test_source_reachable_is_false_when_the_connect_raises(monkeypatch):
    """A DNS/TCP failure resolves False — that is the whole signal.

    The failure is injected at `asyncio.open_connection`, NOT at `_tcp_probe`:
    `_tcp_probe` IS the function that converts the exception into False, so
    replacing it would test the stub instead of the catch.
    """

    async def _refused(*args, **kwargs):
        raise OSError('Name or service not known')

    monkeypatch.setattr(asyncio, 'open_connection', _refused)
    monkeypatch.setattr(scan_mod, '_SOURCE_PROBE_CACHE', {})
    assert await scan_mod.source_reachable('rule34') is False


async def test_tcp_probe_timeout_resolves_false(monkeypatch):
    """A hung connect must not hang the scan — `wait_for` bounds it."""
    import asyncio as _a

    async def _hang(*args, **kwargs):
        await _a.sleep(3600)

    monkeypatch.setattr(_a, 'open_connection', _hang)
    monkeypatch.setattr(scan_mod, '_SOURCE_PROBE_TIMEOUT', 0.05)
    assert await scan_mod._tcp_probe('api.rule34.xxx') is False


async def test_source_reachable_is_true_when_the_connect_succeeds(monkeypatch):
    async def _ok(host, timeout=None):
        return True

    monkeypatch.setattr(scan_mod, '_tcp_probe', _ok)
    monkeypatch.setattr(scan_mod, '_SOURCE_PROBE_CACHE', {})
    assert await scan_mod.source_reachable('rule34') is True


async def test_source_reachable_caches_per_site(monkeypatch):
    """One probe per site per TTL — a scan must not open one probe per file."""
    calls = []

    async def _counting(host, timeout=None):
        calls.append(host)
        return False

    monkeypatch.setattr(scan_mod, '_tcp_probe', _counting)
    monkeypatch.setattr(scan_mod, '_SOURCE_PROBE_CACHE', {})
    for _ in range(50):
        await scan_mod.source_reachable('rule34')
    assert len(calls) == 1, f'probe ran {len(calls)} times for 50 calls'


async def test_source_reachable_returns_true_for_an_unknown_site(monkeypatch):
    """An unprobed site is not assumed dead — otherwise every verdict vanishes."""
    monkeypatch.setattr(scan_mod, '_SOURCE_PROBE_CACHE', {})
    assert await scan_mod.source_reachable('nhentai') is True


def test_probe_seam_is_exported_from_tagfetch_scan():
    """`_do_lookup` imports this by name; a rename would silently kill the check."""
    assert hasattr(scan_mod, 'source_reachable')
    assert hasattr(scan_mod, '_tcp_probe')


# ── the outage's residue must not outlive the outage ──────────────────────


def _seed_stale_negative():
    """The pair a real outage left behind: `tags_found = 0` plus its `auto_scan`
    partner, both older than `NEGATIVE_VERDICT_TTL_SECONDS`.

    Seeding BOTH is the point: `auto_scan` alone re-blocks the file after
    `/api/clear_tag_cache` deletes `scan_results`, which is why "just clear the
    cache" never worked.
    """
    import time

    from app.tasks.scan_markers import NEGATIVE_VERDICT_TTL_SECONDS

    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
            (REL, int(time.time()) - NEGATIVE_VERDICT_TTL_SECONDS - 3600),
        )
        conn.execute(
            'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)',
            (REL, int(time.time())),
        )
        conn.commit()
    finally:
        conn.close()


async def test_a_stale_negative_row_is_retried_by_auto_scan_generator(tmp_path, monkeypatch):
    """The generator must ADMIT an expired verdict and write a fresh one.

    The skip frame carries no `path` key (only the result frame does), so an
    empty `progress` list is precisely the "the file was skipped" failure — the
    pre-fix behaviour, where an outage's residue blocked the file forever and no
    amount of re-clicking fixed it.
    """
    _media(tmp_path, monkeypatch)
    _no_db_writes(monkeypatch)
    _seed_clean()
    _seed_stale_negative()
    _empty_lookup(monkeypatch)
    _unreachable(monkeypatch, set())  # sources are back: this is a genuine miss

    frames = _frames(await _drain([REL]))
    progress = [f for f in frames if f.get('type') == 'progress' and f.get('path') == REL]

    assert progress, f'the expired verdict still skipped the file: {frames}'
    assert progress[0]['status'] == 'no_tags', progress[0]
    assert _verdict() == (0,), 'the retried verdict was not recorded'
