"""Terminal-visible per-file lines for tagfetch auto_scan.

Covers the `[MV]`-style one-line-per-file summary added to
`app.services.tagfetch_scan.auto_scan_generator`:

- success line carries tried sites + category counts (via caplog on the
  real `log_info` helper — proves terminal visibility, no mocks);
- lookup failure surfaces an ERROR line (pre-existing `log_error` path);
- pre-filter skip surfaces a `skipped <reason>` line.

No real network: `_do_lookup` is monkeypatched; no-ops stand in for the
DB marker/category writers. No `state.settings` mutation.
"""

import asyncio
import contextlib
import logging
import os

import pytest

import app.services.tagfetch_scan as scan_mod
from app.services.tagfetch_scan import _auto_scan_counts, auto_scan_generator
from app.state import md5_cache

REL_DIR = 'astl-scope'
FNAME = 'd41d8cd98f00b204e9800998ecf8427e_astl.jpg'
REL = f'{REL_DIR}/{FNAME}'

CANNED_RESULT = {
    'rel_path': REL,
    'r34_result': {'tags': ['r34a', 'r34g'], 'tag_info': {'r34a': 'artist', 'r34g': 'tag'}},
    'dan_result': {
        'tags': ['d1', 'da1', 'dc1'],
        'tag_general': ['d1'],
        'tag_artist': ['da1'],
        'tag_character': [],
        'tag_copyright': ['dc1'],
        'tag_meta': [],
    },
    'r34_tags': ['r34a', 'r34g'],
    'dan_tags': ['d1', 'da1', 'dc1'],
    'all_tags': ['r34a', 'r34g', 'd1', 'da1', 'dc1'],
    'has_tags': True,
}


@pytest.fixture(autouse=True)
def isolated_media(tmp_path, monkeypatch):
    """Point state.settings at a fresh tmp media_dir (save/restore via monkeypatch).

    Earlier-alphabetical suites (e.g. test_account) leave media_dir mutated;
    without this the scan file and _safe_media_path resolve against different
    roots and every lookup degrades to `skipped not_found`.
    """
    from app import state as app_state

    media = str(tmp_path / 'media')
    os.makedirs(os.path.join(media, REL_DIR), exist_ok=True)
    monkeypatch.setitem(app_state.settings, 'media_dir', media)
    yield media


@pytest.fixture
def scan_file(isolated_media):
    d = os.path.join(isolated_media, REL_DIR)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, FNAME), 'wb') as f:
        f.write(b'\xff\xd8\xff\xe0fakejpg')
    yield REL
    with contextlib.suppress(OSError):
        os.unlink(os.path.join(d, FNAME))
    with contextlib.suppress(Exception):
        md5_cache.pop(REL, None)


@pytest.fixture
def no_db_writes(monkeypatch):
    async def _noop(*args, **kwargs):
        return None

    async def _noop_cats(*args, **kwargs):
        return ({}, {})

    monkeypatch.setattr(scan_mod, '_ensure_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, '_ensure_r34_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, 'mark_auto_scanned', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_found', _noop)
    monkeypatch.setattr(scan_mod, 'mark_tags_not_found', _noop)
    monkeypatch.setattr(scan_mod, '_persist_found_tags', _noop)
    monkeypatch.setattr(scan_mod, '_get_tag_categories', _noop_cats)
    monkeypatch.setattr(scan_mod, '_get_image_dimensions', lambda *args: (0, 0))


async def _drain(paths):
    out = []
    async for chunk in auto_scan_generator(paths, 'all', len(paths), asyncio.Lock()):
        out.append(chunk)
    return out


def test_counts_derive_sites_and_buckets():
    tried, counts = _auto_scan_counts(CANNED_RESULT)
    assert tried == 'rule34+danbooru'
    assert counts == {'artist': 2, 'character': 0, 'copyright': 1, 'general': 2, 'meta': 0}


def test_counts_non_dict_results_yield_none():
    tried, counts = _auto_scan_counts({'r34_result': None, 'dan_result': 'oops'})
    assert tried == 'none'
    assert all(v == 0 for v in counts.values())


async def test_success_line_lists_sites_and_counts(caplog, monkeypatch, scan_file, no_db_writes):
    async def _fake_lookup(item):
        return dict(CANNED_RESULT)

    monkeypatch.setattr(scan_mod, '_do_lookup', _fake_lookup)
    caplog.set_level(logging.INFO, logger='mediavault')
    caplog.clear()
    await _drain([scan_file])
    # Контракт изменился вместе с переездом логов на structlog (`5ede954`):
    # printf-строка `auto_scan[1/1] ... artist:2` стала событием
    # `auto_scan: lookup result` с полями. Тест проверяет то, что реально
    # печатается, а не исчезнувший формат — иначе он охранял бы строку, которой
    # больше нет ни в одном логе.
    lines = [r.getMessage() for r in caplog.records if 'auto_scan: lookup result' in r.getMessage()]
    assert len(lines) == 1
    line = lines[0]
    # Запись structlog приходит в caplog как repr словаря событий: проверяем
    # ИМЯ события и поля, а не конкретный рендер, чтобы тест не ломался от смены
    # форматтера.
    assert "'event': 'auto_scan: lookup result'" in line
    assert "'tried': 'rule34+danbooru'" in line
    assert "'tags': 5" in line
    assert "'artist': 2" in line and "'character': 0" in line
    assert "'copyright': 1" in line and "'general': 2" in line and "'meta': 0" in line


async def test_lookup_failure_logs_error_line(caplog, monkeypatch, scan_file, no_db_writes):
    async def _boom(item):
        raise RuntimeError('astl-boom')

    monkeypatch.setattr(scan_mod, '_do_lookup', _boom)
    caplog.set_level(logging.INFO, logger='mediavault')
    caplog.clear()
    await _drain([scan_file])
    errors = [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR]
    # Событие `auto_scan: ERROR` с полями index/total/path/error — то, что
    # оператор видит в терминале сегодня.
    assert any("'event': 'auto_scan: ERROR'" in m and "'error':" in m for m in errors), errors


async def test_prefilter_skip_logs_skipped_line(caplog, no_db_writes):
    caplog.set_level(logging.INFO, logger='mediavault')
    caplog.clear()
    await _drain(['astl-scope/missing-astl.jpg'])
    lines = [r.getMessage() for r in caplog.records if 'auto_scan: skipped not_found' in r.getMessage()]
    assert len(lines) == 1
    assert "'index': 1" in lines[0] and "'total': 1" in lines[0]
    assert "'file': 'missing-astl.jpg'" in lines[0]
