"""A negative verdict must EXPIRE; a positive one must not.

THE DEFECT THIS PINS
--------------------
`scan_results` carried one bit (`tags_found`) and no age, so "we asked and the
sources had nothing" was indistinguishable from "we asked during a proxy outage
and the sources had nothing". `was_tags_not_found` read that bit forever, and
`auto_scan` — written alongside it — re-blocked the file after
`/api/clear_tag_cache` deleted only `scan_results`. Two latches, no expiry, one
click-free path back. Measured on the live DB: 91 `tags_found = 0` rows, all 91
also present in `auto_scan`.

THE CONTRACT
------------
`should_skip_scan` is the ONE predicate every skip site asks:

* `tags_found = 1` → skip, forever. A positive verdict is real fetched data,
  not a cache guess, so it gets no TTL.
* `tags_found = 0` inside `NEGATIVE_VERDICT_TTL_SECONDS` → skip
  (`no_tags_found`) — the outage guard from
  `test_auto_scan_source_unreachable.py` is not weakened.
* `tags_found = 0` past the TTL → ADMIT (`stale_negative`) **and delete both
  rows**. The second DELETE is the whole point: leaving `auto_scan` behind
  re-blocks the file on the very next scan.
* `force=True` → admit (`forced`), both rows deleted.
* no row → admit (`not_scanned`).

THE PROXY HALF
--------------
`_tcp_probe` opened a direct socket to port 443 while every real request
traverses `proxy_client_kwargs()` (e.g. `socks5h://127.0.0.1:2080`). Proxy down
+ direct egress up meant the probe said "reachable", the lookup failed, and the
file was marked as having no tags — a durable verdict manufactured by a path
nothing else uses. The probe must now measure the SAME path as the lookups.

`unittest.mock`, `respx` and real HTTP are banned by `tests/AGENTS.md`; the
transport seam is `httpx.MockTransport` + `monkeypatch`.
"""

import contextlib
import sqlite3
import time

import httpx
import pytest

import app.config as app_config
import app.services.tagfetch_scan as scan_mod
from app.config import _DB_PATH
from app.tasks import scan_markers as sm

REL_DIR = 'zzu_negverdict'
REL = f'{REL_DIR}/d41d8cd98f00b204e9800998ecf8427e_zzu.jpg'
PROXY = 'socks5h://127.0.0.1:2080'


def _purge():
    with contextlib.suppress(sqlite3.Error):
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM scan_results WHERE path = ?', (REL,))
            conn.execute('DELETE FROM auto_scan WHERE path = ?', (REL,))
            conn.commit()
        finally:
            conn.close()


@pytest.fixture(autouse=True)
async def _marker_tables():
    """The real tables, created by the real DDL, purged on BOTH sides.

    Purging after is what keeps `test_auto_scanned_paths.py` — which asserts
    `auto_scan` is empty — safe on any collection order.
    """
    await sm.ensure_auto_scan_table()
    await sm.ensure_scan_results_table()
    _purge()
    yield
    _purge()


def _seed_verdict(tags_found, found_at):
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, ?, ?)',
            (REL, tags_found, int(found_at)),
        )
        conn.commit()
    finally:
        conn.close()


def _seed_auto_scanned():
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT OR REPLACE INTO auto_scan (path, scanned_at) VALUES (?, ?)',
            (REL, int(time.time())),
        )
        conn.commit()
    finally:
        conn.close()


def _present(table):
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute(f'SELECT 1 FROM {table} WHERE path = ?', (REL,)).fetchone() is not None
    finally:
        conn.close()


# ── the TTL ──────────────────────────────────────────────────────────────


async def test_a_stale_negative_verdict_is_admitted():
    """`tags_found = 0` past the TTL must stop blocking the file."""
    _seed_verdict(0, time.time() - sm.NEGATIVE_VERDICT_TTL_SECONDS - 60)

    assert await sm.should_skip_scan(REL) == (False, 'stale_negative')


async def test_a_fresh_negative_verdict_still_skips():
    """Inside the TTL the latch holds — the outage guard is NOT weakened.

    `tags_found = 0` written 10s ago is exactly the case the guard exists for;
    expiring it immediately would put the outage-poisoning back.
    """
    _seed_verdict(0, time.time() - 10)

    assert await sm.should_skip_scan(REL) == (True, 'no_tags_found')


async def test_a_positive_verdict_skips_forever_even_when_old():
    """Real fetched data has no TTL — ten TTLs old and still authoritative."""
    _seed_verdict(1, time.time() - 10 * sm.NEGATIVE_VERDICT_TTL_SECONDS)

    assert await sm.should_skip_scan(REL) == (True, 'has_tags')


async def test_no_marker_row_at_all_is_not_scanned():
    """The never-seen path: admit, and say so."""
    assert await sm.should_skip_scan(REL) == (False, 'not_scanned')


# ── the second latch ─────────────────────────────────────────────────────


async def test_admitting_a_stale_negative_deletes_its_auto_scan_partner():
    """THE fix. Without the DELETE, `is_auto_scanned` re-blocks the file on the
    very next scan and 'just clear the cache' still never worked."""
    _seed_verdict(0, time.time() - sm.NEGATIVE_VERDICT_TTL_SECONDS - 60)
    _seed_auto_scanned()

    skip, _reason = await sm.should_skip_scan(REL)

    assert skip is False, 'a stale negative verdict still blocks the scan'
    assert not _present('scan_results'), 'the stale verdict survived admission'
    assert not _present('auto_scan'), 'auto_scan still re-blocks the file on the next scan'


async def test_a_skipped_fresh_negative_keeps_both_rows():
    """Non-regression: a skip must not delete what it skipped on.

    Deleting on skip would make the TTL meaningless — every scan would clear the
    row it was asked to honour, and the next scan would re-look-up the file.
    """
    _seed_verdict(0, time.time() - 10)
    _seed_auto_scanned()

    assert await sm.should_skip_scan(REL) == (True, 'no_tags_found')
    assert _present('scan_results'), 'a skip deleted the verdict it honoured'
    assert _present('auto_scan'), 'a skip deleted the auto_scan row it did not read'


# ── force ────────────────────────────────────────────────────────────────


async def test_force_admits_any_row():
    """`force=True` overrides even a fresh negative — the manual re-scan path."""
    _seed_verdict(0, time.time())

    assert await sm.should_skip_scan(REL, force=True) == (False, 'forced')


async def test_force_admits_a_positive_verdict_too():
    """Force is unconditional: the caller asked, not the row."""
    _seed_verdict(1, time.time())
    _seed_auto_scanned()

    assert await sm.should_skip_scan(REL, force=True) == (False, 'forced')
    assert not _present('scan_results')
    assert not _present('auto_scan')


# ── the reachability probe must use the same path as the lookups ─────────


async def test_the_reachability_probe_uses_the_configured_proxy(monkeypatch):
    """`source_reachable` must measure the SAME network path as `fetch_tags`.

    Red before the fix: `_tcp_probe` called `asyncio.open_connection(host, 443)`
    directly, so it never consulted `proxy_client_kwargs` at all. With the
    SOCKS proxy down and direct egress up the probe reported "reachable", the
    lookup failed, and the file was permanently marked as having no tags.
    """
    captured = {}

    def _kwargs(settings=None):
        captured['resolved'] = True
        return {'proxy': PROXY, 'trust_env': True}

    def _handler(request):
        captured['url'] = str(request.url)
        return httpx.Response(200)

    real_client = httpx.AsyncClient

    def _client_factory(*args, **kwargs):
        captured['proxy'] = kwargs.get('proxy')
        captured['trust_env'] = kwargs.get('trust_env')
        kwargs.pop('proxy', None)  # MockTransport replaces the transport wholesale
        kwargs['transport'] = httpx.MockTransport(_handler)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(app_config, 'proxy_client_kwargs', _kwargs)
    monkeypatch.setattr(httpx, 'AsyncClient', _client_factory)

    assert await scan_mod._tcp_probe('api.rule34.xxx') is True
    assert captured.get('resolved') is True, 'the probe never asked for the configured proxy'
    assert captured.get('proxy') == PROXY, captured
    assert captured.get('trust_env') is True, captured
    assert captured.get('url') == 'https://api.rule34.xxx/', captured


async def test_the_probe_still_reports_failure_as_unreachable(monkeypatch):
    """Over-tightening guard: a failing probe must stay `False`.

    `False` is what withholds the verdict during an outage, so the proxy rewrite
    must not turn every error into `True`.
    """

    def _boom(request):
        raise OSError('proxy refused the tunnel')

    monkeypatch.setattr(
        app_config, 'proxy_client_kwargs', lambda settings=None: {'proxy': PROXY, 'trust_env': True}
    )
    monkeypatch.setattr(
        httpx, 'AsyncClient', lambda *a, **kw: httpx.AsyncClient(transport=httpx.MockTransport(_boom))
    )

    assert await scan_mod._tcp_probe('api.rule34.xxx') is False
