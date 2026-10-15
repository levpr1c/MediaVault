"""«Нет тегов» — это ответ источника, а не «мы не смогли спросить».

THE MEASURED DAMAGE
-------------------
Files that are 100% tagged upstream came back with zero tags, and 91 rows in
`scan_results` carry `tags_found = 0` for exactly one reason: at the moment we
asked, the source was not reachable. `tags_found = 0` is DURABLE — it is read
by `tasks/scan_markers.was_tags_not_found`, which skips the file on every
future scan with the reason `no_tags_found`, and it is only swept after
`NEGATIVE_VERDICT_TTL_SECONDS`. One DNS failure therefore outranks the truth
for a week, and the operator is shown a confident miss instead of an outage.

THE THREE WRITERS THAT HAD NO REACHABILITY GATE
-----------------------------------------------
* `services/media_fetch.fetch_file_tags` — one manual fetch, one verdict.
* `tasks/tagfetch_comics._comics_auto_tagfetch_bg` — `mark_auto_scanned` was
  called UNCONDITIONALLY, before the `has_tags` test, so a batch run stamped
  every file as scanned even when both sources were dead.
* `services/tagfetch_save.save_file` — guarded only by
  `source in ('r34','dan','both')`, which proves the CALLER reached for the
  network, not that the network ANSWERED.

THE CONTRACT
------------
`backends/api_raw` now returns an additive `'error'` key on its failure
returns only:

* `'error': None` → HTTP 200 with an empty `data` array = a GENUINE MISS.
  A `tags_found = 0` verdict is legitimate and must keep being written.
* `'error': 'exception' | 'http_401' | 'http_503' | 'empty_body'` → WE COULD
  NOT ASK. It must never be persisted as a verdict, and it must never be
  cached: `api_cache` keyed by md5 turns one transient failure into "these
  files have no tags" for the whole process lifetime.

The key is deliberately ABSENT from the early `missing_credentials` /
`invalid_post_id` returns and from every success return, so it is always read
as `.get('error')`.

`tests/test_scan_markers_error_logging.py` statically asserts that every
`log_*` a module CALLS is IMPORTED there; `_mark_tags_not_found` is the same
event `tasks/scan_markers.py:68` logs at DEBUG, so it is asserted here not to
raise an ERROR record on a routine, genuine miss.
"""

import os
import sqlite3

import pytest

import app.services.media_fetch as media_fetch_mod
import app.services.media_helpers as media_helpers_mod
import app.services.tagfetch_save as save_mod
import app.services.tagfetch_scan as scan_mod
import app.state as app_state
import app.tasks.tagfetch_comics as comics_mod
from app.config import _DB_PATH

# Unique per test so `api_cache` (a shared 512-entry TTLCache) never serves one
# test's payload to another. HEX ONLY: `_md5_from_filename` matches
# `^([0-9a-fA-F]{32})(?![0-9a-fA-F])`, and a non-hex placeholder silently falls
# back to `compute_md5(filepath)`, which makes every cache-key assertion in this
# file vacuous (it asserts against a key nothing was ever stored under).
_MD5_EMPTY = 'e' * 32
_MD5_DEAD = 'd' * 32
_MD5_PARTIAL = 'f' * 32
_MD5_COMICS = 'c' * 32

_REL_EMPTY = f'zz_negver/{_MD5_EMPTY}.jpg'
_REL_DEAD = f'zz_negver/{_MD5_DEAD}.jpg'
_REL_PARTIAL = f'zz_negver/{_MD5_PARTIAL}.jpg'
_REL_COMICS = f'Comics/{_MD5_COMICS}.jpg'

_RELS = (_REL_EMPTY, _REL_DEAD, _REL_PARTIAL, _REL_COMICS)
_CACHE_KEYS = tuple(
    f'{md5}_{site}'
    for md5 in (_MD5_EMPTY, _MD5_DEAD, _MD5_PARTIAL, _MD5_COMICS)
    for site in ('r34', 'dan')
)


def _purge() -> None:
    """Marker rows AND files rows, before and after EVERY test.

    The teardown is not bookkeeping: the shared temp DB outlives this file, and
    `should_skip_scan` reads `scan_results` on entry, so a leftover row from
    this file would make the NEXT test skip its file before doing anything.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        for rel in _RELS:
            conn.execute('DELETE FROM scan_results WHERE path = ?', (rel,))
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (rel,))
            conn.execute('DELETE FROM files WHERE path = ?', (rel,))
        conn.commit()
    finally:
        conn.close()
    for key in _CACHE_KEYS:
        app_state.api_cache.pop(key, None)


@pytest.fixture(autouse=True)
def _clean():
    _purge()
    yield
    _purge()


def _verdict(rel: str):
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT tags_found FROM scan_results WHERE path = ?', (rel,)).fetchone()
    finally:
        conn.close()


def _scanned(rel: str) -> bool:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute('SELECT 1 FROM auto_scan WHERE path = ?', (rel,)).fetchone() is not None
    finally:
        conn.close()


def _genuine_empty(site: str) -> dict:
    """HTTP 200 + `data: []` — the shape of "upstream has no such post"."""
    if site == 'danbooru':
        return {'tags': [], 'tag_general': [], 'tag_artist': [], 'tag_character': [],
                'tag_copyright': [], 'tag_meta': [], 'file_url': '', 'large_file_url': '',
                'preview_file_url': '', 'source': 'danbooru', 'error': None}
    return {'tags': [], 'file_url': '', 'preview_url': '', 'tag_info': {}, 'error': None}


def _unreachable_answer(site: str, error: str = 'exception') -> dict:
    """The shape a DEAD source produces: empty tags plus a truthy `'error'`."""
    payload = _genuine_empty(site)
    payload['error'] = error
    return payload


def _install_fetch(monkeypatch, payloads: dict[str, dict], *, on_comics: bool = False) -> None:
    """Point `fetch_tags` at fixed per-site payloads.

    `on_comics` selects WHICH module holds the name the caller resolves:
    `media_fetch` does `from backends import fetch_tags` inside the function
    body, so its patch belongs on `backends`; `tagfetch_comics` binds the name
    at module scope, so its patch belongs on the task module. Patching the
    wrong one is a no-op that silently reaches the real network.

    No marker writer is ever patched. Every "did not write" assertion below
    reads the real DB, because a stubbed `mark_tags_not_found` would make them
    vacuously true — the trap `tests/test_auto_scan_source_unreachable.py`
    documents at length.
    """
    import backends

    async def _fake(site, md5, settings):
        return payloads[site]

    monkeypatch.setattr(comics_mod if on_comics else backends, 'fetch_tags', _fake)


def _install_probe(monkeypatch, *, unreachable: set[str]) -> None:
    """Force the reachability verdict so no test opens a socket."""
    sites = set(unreachable)

    async def _probe(site):
        return site not in sites

    monkeypatch.setattr(scan_mod, 'source_reachable', _probe, raising=False)


def _write(media: str, rel: str, data: bytes = b'\xff\xd8\xff\xe0fakejpg') -> str:
    path = os.path.join(media, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)
    return path


# ── counterweight: a genuine miss must keep working ───────────────────────


async def test_a_genuinely_empty_danbooru_result_IS_cached(tmp_path, monkeypatch):
    """`error: None` + no tags is REAL DATA and belongs in `api_cache`.

    Written first and GREEN before any fix, deliberately: the cache guard added
    below is on the `'error'` key, so a guard written on `len(tags) == 0` would
    throw this away. Skipping the cache on an empty result means re-asking both
    boorus on every single fetch — API_DELAY x2 per click — and it is the
    opposite bug: it makes the vault forget answers it was given.
    """
    media = str(tmp_path / 'media')
    filepath = _write(media, _REL_EMPTY)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(media_fetch_mod, 'API_DELAY', 0)
    _install_fetch(monkeypatch, {'rule34': _genuine_empty('rule34'),
                                 'danbooru': _genuine_empty('danbooru')})
    _install_probe(monkeypatch, unreachable=set())

    await media_fetch_mod.fetch_file_tags(_REL_EMPTY, filepath, app_state.settings)

    cached = app_state.api_cache.get(f'{_MD5_EMPTY}_dan')
    assert cached is not None, 'a genuine danbooru miss was dropped from api_cache'
    assert cached.get('error') is None, cached


async def test_a_reachable_source_that_answers_empty_does_write_the_verdict(tmp_path, monkeypatch):
    """The over-tightening guard for the manual fetch path.

    If reachability were consulted unconditionally, every real miss would be
    withheld and nothing would ever be recorded as "not found" again.
    """
    media = str(tmp_path / 'media')
    filepath = _write(media, _REL_EMPTY)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(media_fetch_mod, 'API_DELAY', 0)
    _install_fetch(monkeypatch, {'rule34': _genuine_empty('rule34'),
                                 'danbooru': _genuine_empty('danbooru')})
    _install_probe(monkeypatch, unreachable=set())

    await media_fetch_mod.fetch_file_tags(_REL_EMPTY, filepath, app_state.settings)

    assert _verdict(_REL_EMPTY) == (0,), f'a genuine miss stopped being recorded: {_verdict(_REL_EMPTY)}'


# ── 3a. the manual fetch path ─────────────────────────────────────────────


async def test_manual_fetch_withholds_a_verdict_when_the_source_is_unreachable(tmp_path, monkeypatch):
    """`GET /api/fetch_file` must not stamp `tags_found = 0` on a dead source.

    Red before the fix: the `else` branch ran for every empty lookup, so one DNS
    failure recorded a verdict that outlives the outage by a week.
    """
    media = str(tmp_path / 'media')
    filepath = _write(media, _REL_DEAD)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(media_fetch_mod, 'API_DELAY', 0)
    _install_fetch(monkeypatch, {'rule34': _unreachable_answer('rule34'),
                                 'danbooru': _unreachable_answer('danbooru')})
    _install_probe(monkeypatch, unreachable={'rule34', 'danbooru'})

    await media_fetch_mod.fetch_file_tags(_REL_DEAD, filepath, app_state.settings)

    assert _verdict(_REL_DEAD) is None, (
        f'the manual fetch wrote a verdict for a source it could not reach: {_verdict(_REL_DEAD)}'
    )


async def test_a_failed_danbooru_lookup_is_not_written_to_the_api_cache(tmp_path, monkeypatch):
    """One transient failure must not pin "zero tags" for the whole process.

    Red before the fix: the cache write was unconditional and the re-fetch guard
    was `if dan_result is None` — an empty dict is not `None`, so the first
    failure answered every later request for that md5 until the process died.

    Rule34 answers with a genuine empty in the SAME call, which is what proves
    the guard keys on `'error'` and not on emptiness: an emptiness-keyed guard
    would drop both entries and fail the second assertion.
    """
    media = str(tmp_path / 'media')
    filepath = _write(media, _REL_PARTIAL)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(media_fetch_mod, 'API_DELAY', 0)
    _install_fetch(monkeypatch, {'rule34': _genuine_empty('rule34'),
                                 'danbooru': _unreachable_answer('danbooru', 'http_503')})
    _install_probe(monkeypatch, unreachable={'danbooru'})

    await media_fetch_mod.fetch_file_tags(_REL_PARTIAL, filepath, app_state.settings)

    assert f'{_MD5_PARTIAL}_dan' not in app_state.api_cache, (
        f'a failed danbooru lookup was cached as a result: '
        f'{app_state.api_cache.get(f"{_MD5_PARTIAL}_dan")}'
    )
    assert app_state.api_cache.get(f'{_MD5_PARTIAL}_r34') is not None, (
        'the genuine empty rule34 answer was dropped too — the guard is on emptiness, not on error'
    )


# ── 3b. the comics batch ──────────────────────────────────────────────────


async def test_comics_scan_withholds_a_verdict_and_does_not_stamp_auto_scan(tmp_path, monkeypatch):
    """A dead source must not create a negative record OR block the retry.

    Red before the fix: `mark_auto_scanned` ran unconditionally, before the
    `has_tags` test, so a total outage marked every comic file as scanned AND
    wrote `tags_found = 0` for each. The pair is doubly permanent — the verdict
    survives `/api/clear_tag_cache` only as long as the `auto_scan` row does.

    `Comics/` is behind `_safe_media_path`'s restricted-path gate; the sibling
    suite resolves straight through it because neither test is about path
    gating, and neither is this one.
    """
    media = str(tmp_path / 'media')
    _write(media, _REL_COMICS)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(comics_mod, 'API_DELAY', 0)
    monkeypatch.setattr(comics_mod, '_safe_media_path',
                        lambda rel_path, settings: os.path.join(media, rel_path))
    _install_fetch(monkeypatch, {'rule34': _unreachable_answer('rule34'),
                                 'danbooru': _unreachable_answer('danbooru')}, on_comics=True)
    _install_probe(monkeypatch, unreachable={'rule34', 'danbooru'})

    snapshot = dict(app_state.scan_progress)
    try:
        await comics_mod._comics_auto_tagfetch_bg(media)
    finally:
        app_state.scan_progress.clear()
        app_state.scan_progress.update(snapshot)

    assert _verdict(_REL_COMICS) is None, (
        f'the comics batch wrote a verdict for a dead source: {_verdict(_REL_COMICS)}'
    )
    assert not _scanned(_REL_COMICS), (
        'the comics batch stamped auto_scan during an outage — the file would never be retried'
    )


async def test_comics_scan_with_a_reachable_empty_source_still_stamps_auto_scan(tmp_path, monkeypatch):
    """The over-tightening guard for the comics batch."""
    media = str(tmp_path / 'media')
    _write(media, _REL_COMICS)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    monkeypatch.setattr(comics_mod, 'API_DELAY', 0)
    monkeypatch.setattr(comics_mod, '_safe_media_path',
                        lambda rel_path, settings: os.path.join(media, rel_path))
    _install_fetch(monkeypatch, {'rule34': _genuine_empty('rule34'),
                                 'danbooru': _genuine_empty('danbooru')}, on_comics=True)
    _install_probe(monkeypatch, unreachable=set())

    snapshot = dict(app_state.scan_progress)
    try:
        await comics_mod._comics_auto_tagfetch_bg(media)
    finally:
        app_state.scan_progress.clear()
        app_state.scan_progress.update(snapshot)

    assert _verdict(_REL_COMICS) == (0,), f'a genuine comics miss stopped being recorded: {_verdict(_REL_COMICS)}'
    assert _scanned(_REL_COMICS), 'a genuine comics miss did not mark the file scanned'


# ── 3c. the manual save ───────────────────────────────────────────────────


async def test_save_file_withholds_a_verdict_when_the_source_is_unreachable(tmp_path, monkeypatch):
    """Saving after a dead fetch must not record "the sources found nothing".

    Red before the fix: the only gate was `source in ('r34','dan','both')`,
    which holds for every manual tagfetch save whether the upstream answered
    with a 503 or with an empty `data` array.
    """
    media = str(tmp_path / 'media')
    _write(media, _REL_DEAD)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    app_state.md5_cache[_REL_DEAD] = _MD5_DEAD
    app_state.api_cache[f'{_MD5_DEAD}_r34'] = _unreachable_answer('rule34')
    app_state.api_cache[f'{_MD5_DEAD}_dan'] = _unreachable_answer('danbooru', 'http_503')

    out = await save_mod.save_file(_REL_DEAD, '', 'both')

    assert out['ok'] is True, out
    assert _verdict(_REL_DEAD) is None, (
        f'a save after a failed fetch wrote a verdict: {_verdict(_REL_DEAD)}'
    )


async def test_save_file_withholds_a_verdict_when_nothing_was_ever_fetched(tmp_path, monkeypatch):
    """No payload at all is the strongest form of "we did not ask".

    The cache miss is the case a `'tags'`-based gate cannot see: `api_tags` is
    empty for exactly the same reason it is empty on a genuine miss.
    """
    media = str(tmp_path / 'media')
    _write(media, _REL_EMPTY)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    app_state.md5_cache[_REL_EMPTY] = _MD5_EMPTY

    out = await save_mod.save_file(_REL_EMPTY, '', 'both')

    assert out['ok'] is True, out
    assert _verdict(_REL_EMPTY) is None, (
        f'a save with no fetch on record wrote a verdict: {_verdict(_REL_EMPTY)}'
    )


# ── 3d. the log level ─────────────────────────────────────────────────────


async def test_a_tags_not_found_mark_is_not_logged_at_error_level(caplog):
    """A genuine miss is routine, so it is logged like `scan_markers` logs it.

    `tasks/scan_markers.py:68` already emits the identical event through
    `log_debug_red`; `services/media_helpers._mark_tags_not_found` used
    `log_error`, which at the live `log_level='info'` fires on every true miss
    and buries the real failures in a wall of noise.

    The row must still be written — the defect is the LEVEL, not the write, so
    the assertion pair (no ERROR record, verdict present) is what distinguishes
    "demoted" from "deleted".
    """
    await media_helpers_mod._ensure_scan_results_table()

    with caplog.at_level('ERROR'):
        await media_helpers_mod._mark_tags_not_found(_REL_EMPTY)

    assert _verdict(_REL_EMPTY) == (0,), 'the demotion also removed the write'
    offenders = [r.getMessage() for r in caplog.records
                 if r.levelname == 'ERROR' and 'tags_not_found marked' in r.getMessage()]
    assert not offenders, f'a routine miss was logged at ERROR: {offenders}'
