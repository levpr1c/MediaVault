"""Local `sample_<md5>` previews → full originals (`services/replace_original.py`).

What is pinned here, and why:

* the FILENAME is the only key — `HASH` is the source's cache token for the ORIGINAL,
  so a 32-hex token is required; a trailing `(1)` browser-duplicate suffix is stripped,
  and the 40-hex siblings on the live corpus are classified as unreplacable (their
  token is a source-side SHA-1 identity, there is no md5 to query with);
* a lookup never raises and never answers bare `None`: it returns a `LookupResult`
  whose `reason` is one of `no_credentials` / `network_error` / `not_on_site` /
  `bad_payload`, and a transport failure is retried before that verdict;
* a failed verification deletes the temp file and changes NOTHING;
* the preview's only exit is `.mv-trash/` through `trash.trash_file` — the test asserts
  the bytes on the other side of that call rather than trusting the call site.

No real network: `httpx.AsyncClient` is replaced by a factory over `MockTransport`, the
same idiom as `tests/test_r34_empty_body_is_a_miss.py`.
"""

import hashlib
import io
import json
import os
import sqlite3
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy import text

from app.database import get_async_session
from app.services import replace_original as ro

HASH = '864335530c14cdd2595eda90a463b16a'
OTHER_HASH = 'cc087d7fbfeb6920971292e71dd280e9'
REL_DIR = 'Downloads/Rule34'


# ── helpers ──


def _jpeg_bytes(width: int, height: int, colour: str = 'red') -> bytes:
    buf = io.BytesIO()
    Image.new('RGB', (width, height), colour).save(buf, format='JPEG')
    return buf.getvalue()


_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _patch_client(monkeypatch, handler):
    def factory(*a, **kw):
        kw.pop('transport', None)
        return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(httpx, 'AsyncClient', factory)


def _allow_urls(monkeypatch, allowed=True):
    """SSRF gate off (no DNS in the suite) — the real gate is covered by SECURITY tests."""
    monkeypatch.setattr(ro, '_validate_download_url', lambda _url: allowed)


def _settings(media_dir: str) -> dict:
    return {'media_dir': media_dir, 'downloads_dir': 'Downloads', 'credentials': {'rule34': {'uid': '1', 'key': 'k'}}}


def _candidate(abs_path: str, rel_path: str, sample_hash: str, width: int = 10, height: int = 10) -> ro.SampleCandidate:
    stat = os.stat(abs_path)
    return ro.SampleCandidate(
        rel_path=rel_path, abs_path=abs_path, hash=sample_hash,
        size=stat.st_size, width=width, height=height, mtime=int(stat.st_mtime),
    )


async def _insert_row(rel_path: str, name: str, size: int, width: int, height: int, tags: str = 'photo') -> None:
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height) '
                'VALUES (:path, :name, :type, :size, :mtime, :tags, :width, :height)'
            ),
            {
                'path': rel_path, 'name': name, 'type': 'image', 'size': size,
                'mtime': 1, 'tags': tags, 'width': width, 'height': height,
            },
        )
        await session.commit()


async def _row(rel_path: str):
    async with get_async_session() as session:
        return (
            await session.execute(
                text('SELECT size, width, height, tags, phash FROM files WHERE path = :path'),
                {'path': rel_path},
            )
        ).fetchone()


async def _cleanup(rel_path: str) -> None:
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': rel_path})
        await session.execute(text('DELETE FROM trash WHERE original_path = :path'), {'path': rel_path})
        await session.commit()


# ── filename parsing ──


def test_parse_sample_name_returns_the_lowercase_source_token():
    assert ro.parse_sample_name(f'sample_{HASH}.jpg') == HASH
    assert ro.parse_sample_name(f'sample_{HASH.upper()}.png') == HASH


def test_parse_sample_name_strips_a_browser_duplicate_suffix():
    """`sample_<md5>(1).jpg` is what Firefox writes on a second download.

    The token is still a valid md5, so refusing the name would hide a replacable file.
    """
    assert ro.parse_sample_name(f'sample_{HASH}(1).jpg') == HASH
    assert ro.parse_sample_name(f'sample_{HASH}(12).png') == HASH


def test_sample_name_hash_classifies_md5_and_sha1_names():
    assert ro.sample_name_hash(f'sample_{HASH}.jpg') == (HASH, True)
    assert ro.sample_name_hash(f'sample_{HASH}(1).jpg') == (HASH, True)
    sha1 = 'f' * 40
    assert ro.sample_name_hash(f'sample_{sha1}.jpg') == (sha1, False)
    assert ro.sample_name_hash('ordinary.jpg') is None


@pytest.mark.parametrize('name', [
    'sample_0123456789abcdef.jpg',                   # 16 hex — too short
    'sample_' + 'a' * 40 + '.jpg',                   # 40 hex: a sha1 token, no md5 to query
    'sample_864335530c14cdd2595eda90a463b16a',       # no extension
    '864335530c14cdd2595eda90a463b16a.jpg',          # the prefix is load-bearing
    'sample_864335530c14cdd2595eda90a463b16az.jpg',  # 33 hex
    'sample_{}(1).jpg'.format('a' * 33),             # 33 hex + suffix
    'sample_zzzz35330c14cdd2595eda90a463b16a.jpg',   # not hex
    '',
])
def test_parse_sample_name_rejects_everything_else(name):
    assert ro.parse_sample_name(name) is None


def test_sample_id_is_stable_and_carries_no_path():
    ident = ro.sample_id_for(f'{REL_DIR}/sample_{HASH}.jpg')
    assert ident == ro.sample_id_for(f'{REL_DIR}/sample_{HASH}.jpg')
    assert ident != ro.sample_id_for(f'{REL_DIR}/sample_{OTHER_HASH}.jpg')
    assert '/' not in ident and '.' not in ident and len(ident) == 16


# ── find_samples ──


async def test_find_samples_walks_roots_and_skips_trash(tmp_path):
    media = tmp_path / 'media'
    (media / 'a').mkdir(parents=True)
    (media / '.mv-trash' / '2026-01-01' / 'a').mkdir(parents=True)

    (media / 'a' / f'sample_{HASH}.jpg').write_bytes(_jpeg_bytes(10, 12))
    (media / 'a' / f'sample_{OTHER_HASH}.jpg').write_bytes(_jpeg_bytes(8, 8))
    (media / 'a' / f'sample_{HASH}(1).jpg').write_bytes(_jpeg_bytes(8, 8))
    (media / 'a' / f'sample_{"b" * 40}.jpg').write_bytes(_jpeg_bytes(8, 8))
    (media / 'a' / 'ordinary.jpg').write_bytes(_jpeg_bytes(8, 8))
    # already-replaced previews must never come back as candidates
    (media / '.mv-trash' / '2026-01-01' / 'a' / f'sample_{HASH}.jpg').write_bytes(_jpeg_bytes(10, 12))

    found = await ro.find_samples(_settings(str(media)))

    # every sample-shaped name, including the SHA-1 one and the `(1)` duplicate: the
    # walk is the authority on what exists, the route explains what can be done with it
    assert len(found) == 4
    assert sorted(c.hash for c in found) == sorted([HASH, OTHER_HASH, HASH, 'b' * 40])
    first = next(c for c in found if c.rel_path == f'a/sample_{HASH}.jpg')
    assert (first.width, first.height) == (10, 12)
    assert first.size > 0
    assert all(not c.rel_path.startswith('.mv-trash') for c in found)


async def test_find_samples_returns_empty_without_a_media_root():
    assert await ro.find_samples({'media_dir': '', 'downloads_dir': 'Downloads'}) == []


# ── lookup_original ──


async def test_lookup_reports_missing_credentials(tmp_path):
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, {'media_dir': str(media), 'credentials': {}})

    assert result.ok is False
    assert result.reason == 'no_credentials'
    assert result.attempts == 0


async def test_lookup_reports_not_on_site_on_a_blank_200(monkeypatch, tmp_path):
    """rule34 answers a miss with a blank 200 — not with `[]`, not with an error.

    A blank 200 is the site's honest "no such post": it must NOT be retried, so the
    attempt count stays at 1.
    """
    calls = {'n': 0}

    def handler(request):
        calls['n'] += 1
        return httpx.Response(200, text='')

    _patch_client(monkeypatch, handler)
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert (result.ok, result.reason, result.attempts) == (False, 'not_on_site', 1)
    assert calls['n'] == 1


async def test_lookup_reports_not_on_site_on_an_empty_array(monkeypatch, tmp_path):
    _patch_client(monkeypatch, lambda request: httpx.Response(200, json=[]))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert (result.ok, result.reason) == (False, 'not_on_site')


async def test_lookup_retries_a_transport_error_then_succeeds(monkeypatch, tmp_path):
    """The owner's failure: a SOCKS5 `start_tls.failed ConnectTimeout` through the proxy.

    Two failures then a hit — the retry is the fix, and the attempt count proves it.
    """
    calls = {'n': 0}

    def handler(request):
        calls['n'] += 1
        if calls['n'] < 3:
            raise httpx.ConnectTimeout('socks5h://127.0.0.1:2080 start_tls.failed')
        return httpx.Response(200, json=[{'id': 18342447, 'tags': 'a', 'file_url': 'https://example.test/f.jpg'}])

    _patch_client(monkeypatch, handler)
    monkeypatch.setattr(ro, '_LOOKUP_BACKOFF_SEC', 0)
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert result.ok is True
    assert result.attempts == 3
    assert result.original is not None and result.original.post_id == '18342447'
    assert calls['n'] == 3


async def test_lookup_reports_network_error_after_the_last_retry(monkeypatch, tmp_path):
    calls = {'n': 0}

    def handler(request):
        calls['n'] += 1
        raise httpx.ConnectTimeout('proxy handshake timed out')

    _patch_client(monkeypatch, handler)
    monkeypatch.setattr(ro, '_LOOKUP_BACKOFF_SEC', 0)
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert (result.ok, result.reason) == (False, 'network_error')
    assert result.attempts == ro._LOOKUP_ATTEMPTS
    assert calls['n'] == ro._LOOKUP_ATTEMPTS


async def test_lookup_retries_a_server_error_but_not_a_client_error(monkeypatch, tmp_path):
    calls = {'n': 0}

    def server_error(request):
        calls['n'] += 1
        return httpx.Response(503, text='down')

    _patch_client(monkeypatch, server_error)
    monkeypatch.setattr(ro, '_LOOKUP_BACKOFF_SEC', 0)
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))
    assert (result.reason, result.attempts, calls['n']) == ('network_error', 3, 3)

    calls['n'] = 0

    def client_error(request):
        calls['n'] += 1
        return httpx.Response(403, text='denied')

    _patch_client(monkeypatch, client_error)
    result = await ro.lookup_original(candidate, _settings(str(media)))
    assert (result.reason, result.attempts, calls['n']) == ('no_credentials', 1, 1)


async def test_lookup_reports_a_non_json_body_as_bad_payload(monkeypatch, tmp_path):
    _patch_client(monkeypatch, lambda request: httpx.Response(200, text='<html>oops</html>'))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert (result.ok, result.reason) == (False, 'bad_payload')


async def test_lookup_reports_a_payload_without_an_http_file_url(monkeypatch, tmp_path):
    payload = [{'tags': 'a', 'file_url': 'file:///etc/passwd', 'width': 100, 'height': 100}]
    _patch_client(monkeypatch, lambda request: httpx.Response(200, json=payload))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert (result.ok, result.reason) == (False, 'bad_payload')


async def test_lookup_reports_the_original_width_height_size_and_tags(monkeypatch, tmp_path):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen['url'] = str(request.url)
        return httpx.Response(200, json=[{
            'id': 424242,
            'tags': 'tag_a tag_b',
            'file_url': 'https://example.test/full.jpg',
            'preview_url': 'https://example.test/prev.jpg',
            'width': '1800',
            'height': '2400',
            'file_size': '123456',
            'tag_info': [{'tag': 'tag_a', 'type': 'artist', 'count': 3}],
        }])

    _patch_client(monkeypatch, handler)
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    result = await ro.lookup_original(candidate, _settings(str(media)))

    assert result.ok is True
    original = result.original
    assert original is not None
    assert original.url == 'https://example.test/full.jpg'
    assert original.tags == ('tag_a', 'tag_b')
    assert original.tag_info == {'tag_a': 'artist'}
    assert (original.width, original.height, original.file_size) == (1800, 2400, 123456)
    assert original.post_id == '424242'
    assert result.reason is None and result.attempts == 1
    assert 'md5%3A' in seen['url'] or f'md5:{HASH}' in seen['url']
    assert f'{HASH}' in seen['url']


# ── replacement refusals: nothing moves ──


async def _prepared_preview(tmp_path):
    """A 40x40 preview on disk plus its `files` row, and a bigger 200x200 original."""
    media = tmp_path / 'media'
    (media / REL_DIR).mkdir(parents=True)
    abs_path = media / REL_DIR / f'sample_{HASH}.jpg'
    preview_bytes = _jpeg_bytes(40, 40, 'blue')
    abs_path.write_bytes(preview_bytes)
    rel_path = f'{REL_DIR}/sample_{HASH}.jpg'
    await _insert_row(rel_path, f'sample_{HASH}.jpg', len(preview_bytes), 40, 40)
    return media, rel_path, str(abs_path), preview_bytes


def _trash_files(media: Path) -> list[Path]:
    trash_root = media / '.mv-trash'
    return sorted(trash_root.rglob('*')) if trash_root.exists() else []


async def test_replacement_refuses_when_the_original_does_not_decode(monkeypatch, tmp_path):
    media, rel_path, abs_path, preview_bytes = await _prepared_preview(tmp_path)
    try:
        _allow_urls(monkeypatch)
        _patch_client(monkeypatch, lambda request: httpx.Response(200, content=b'not an image at all'))
        candidate = _candidate(abs_path, rel_path, HASH, 40, 40)
        original = ro.OriginalInfo(url='https://example.test/full.jpg')

        outcome = await ro.replace_with_original(candidate, original, _settings(str(media)))

        assert outcome.ok is False
        assert outcome.error == 'not_an_image'
        # nothing moved: same bytes, same path, no trash entry, no leftover temp file
        assert Path(abs_path).read_bytes() == preview_bytes
        assert _trash_files(media) == []
        assert [p.name for p in Path(abs_path).parent.iterdir()] == [f'sample_{HASH}.jpg']
        assert (await _row(rel_path))[0] == len(preview_bytes)
    finally:
        await _cleanup(rel_path)


async def test_replacement_refuses_an_original_smaller_than_the_preview(monkeypatch, tmp_path):
    media, rel_path, abs_path, preview_bytes = await _prepared_preview(tmp_path)
    try:
        _allow_urls(monkeypatch)
        _patch_client(monkeypatch, lambda request: httpx.Response(200, content=_jpeg_bytes(20, 20)))
        candidate = _candidate(abs_path, rel_path, HASH, 40, 40)
        original = ro.OriginalInfo(url='https://example.test/full.jpg')

        outcome = await ro.replace_with_original(candidate, original, _settings(str(media)))

        assert (outcome.ok, outcome.error) == (False, 'smaller_than_preview')
        assert Path(abs_path).read_bytes() == preview_bytes
        assert _trash_files(media) == []
    finally:
        await _cleanup(rel_path)


async def test_replacement_refuses_an_oversized_download_before_writing_anything(monkeypatch, tmp_path):
    media, rel_path, abs_path, preview_bytes = await _prepared_preview(tmp_path)
    try:
        _allow_urls(monkeypatch)
        _patch_client(
            monkeypatch,
            lambda request: httpx.Response(
                200, content=_jpeg_bytes(200, 200),
                headers={'content-length': str(ro._MAX_DOWNLOAD_BYTES + 1)},
            ),
        )
        candidate = _candidate(abs_path, rel_path, HASH, 40, 40)
        original = ro.OriginalInfo(url='https://example.test/full.jpg')

        outcome = await ro.replace_with_original(candidate, original, _settings(str(media)))

        assert (outcome.ok, outcome.error) == (False, 'too_large')
        assert Path(abs_path).read_bytes() == preview_bytes
        assert _trash_files(media) == []
    finally:
        await _cleanup(rel_path)


async def test_replacement_refuses_a_non_public_url(monkeypatch, tmp_path):
    media, rel_path, abs_path, preview_bytes = await _prepared_preview(tmp_path)
    try:
        _allow_urls(monkeypatch, allowed=False)
        candidate = _candidate(abs_path, rel_path, HASH, 40, 40)
        original = ro.OriginalInfo(url='http://127.0.0.1/full.jpg')

        outcome = await ro.replace_with_original(candidate, original, _settings(str(media)))

        assert (outcome.ok, outcome.error) == (False, 'blocked_url')
        assert Path(abs_path).read_bytes() == preview_bytes
    finally:
        await _cleanup(rel_path)


async def test_replacement_refuses_a_path_outside_the_library(tmp_path):
    media = tmp_path / 'media'
    media.mkdir()
    outside = tmp_path / f'sample_{HASH}.jpg'
    outside.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(outside), f'../../{outside.name}', HASH)

    outcome = await ro.replace_with_original(
        candidate, ro.OriginalInfo(url='https://example.test/full.jpg'), _settings(str(media)),
    )

    assert (outcome.ok, outcome.error) == (False, 'path_not_allowed')
    assert outside.exists()


# ── the happy path, and the trash contract ──


async def test_replacement_trashes_the_preview_and_installs_the_original(monkeypatch, tmp_path):
    """The preview's ONLY exit is `.mv-trash/`, and its bytes survive the move."""
    media, rel_path, abs_path, preview_bytes = await _prepared_preview(tmp_path)
    try:
        _allow_urls(monkeypatch)
        original_bytes = _jpeg_bytes(200, 260, 'green')
        _patch_client(monkeypatch, lambda request: httpx.Response(200, content=original_bytes))
        candidate = _candidate(abs_path, rel_path, HASH, 40, 40)
        original = ro.OriginalInfo(url='https://example.test/full.jpg', tags=('tag_a',))

        outcome = await ro.replace_with_original(candidate, original, _settings(str(media)))

        assert outcome.ok is True, outcome.error
        assert outcome.trash_id is not None
        # the original is now the file at the preview's path
        assert Path(abs_path).read_bytes() == original_bytes
        # the preview was not deleted — it is byte-for-byte inside .mv-trash
        trashed = [p for p in _trash_files(media) if p.is_file()]
        assert len(trashed) == 1
        assert trashed[0].read_bytes() == preview_bytes
        assert trashed[0].name == f'sample_{HASH}.jpg'
        # the row was re-scanned in the same request
        size, width, height, tags, phash = await _row(rel_path)
        assert (width, height) == (200, 260)
        assert size == len(original_bytes)
        assert 'photo' in tags and 'tag_a' in tags
        assert phash != ''
        # the trash row is the audit trail of the removal
        async with get_async_session() as session:
            entry = (
                await session.execute(
                    text('SELECT reason, sha256 FROM trash WHERE id = :id'), {'id': outcome.trash_id},
                )
            ).fetchone()
        assert entry is not None
        assert entry[0] == 'replaced_by_original'
        assert entry[1] == hashlib.sha256(preview_bytes).hexdigest()
    finally:
        await _cleanup(rel_path)


async def test_replacement_refuses_when_the_preview_is_not_the_sample_named(monkeypatch, tmp_path):
    """A candidate whose hash does not match its own filename is not trusted."""
    media = tmp_path / 'media'
    (media / REL_DIR).mkdir(parents=True)
    abs_path = media / REL_DIR / f'sample_{OTHER_HASH}.jpg'
    abs_path.write_bytes(_jpeg_bytes(40, 40))
    rel_path = f'{REL_DIR}/sample_{OTHER_HASH}.jpg'
    await _insert_row(rel_path, f'sample_{OTHER_HASH}.jpg', 100, 40, 40)
    try:
        _allow_urls(monkeypatch)
        candidate = _candidate(str(abs_path), rel_path, HASH, 40, 40)

        outcome = await ro.replace_with_original(
            candidate, ro.OriginalInfo(url='https://example.test/full.jpg'), _settings(str(media)),
        )

        assert (outcome.ok, outcome.error) == (False, 'name_mismatch')
        assert abs_path.exists()
    finally:
        await _cleanup(rel_path)


# ── routes ──


def test_samples_endpoint_requires_authentication(client):
    assert client.get('/api/samples').status_code == 401


def test_samples_endpoint_lists_only_what_it_can_address(auth_client):
    resp = auth_client.get('/api/samples')
    assert resp.status_code == 200
    body = resp.json()
    assert body['ok'] is True
    assert isinstance(body['samples'], list)
    # every listed entry is addressable and carries no path-shaped URL segment
    for item in body['samples']:
        assert len(item['id']) == 16
        assert '/' not in item['id']
        assert item['state'] in {'ready', 'unindexed', 'unresolvable'}


def test_samples_endpoint_reports_every_state(auth_client):
    """The modal used to see 3 rows of 27: the md5-only filter hid the rest.

    Three states must be distinguishable, `sample_<md5>(1).jpg` must count as ready,
    and a SHA-1-named preview must say so rather than vanish.
    """
    from app.config import _DB_PATH
    from app.state import settings as live

    media = Path(live['media_dir'])
    ready_hash = 'a' * 32
    unindexed_hash = 'c' * 32
    sha1 = 'b' * 40
    named = [
        (f'sample_{ready_hash}.jpg', True),
        (f'sample_{ready_hash}(1).jpg', True),   # browser-duplicate suffix: still an md5
        (f'sample_{sha1}.jpg', True),
        (f'sample_{unindexed_hash}.jpg', False),  # on disk, never indexed
    ]
    made: list[Path] = []
    try:
        for name, _indexed in named:
            path = media / name
            path.write_bytes(_jpeg_bytes(12, 12))
            made.append(path)
        with sqlite3.connect(_DB_PATH) as conn:
            for name, indexed in named:
                if not indexed:
                    continue
                conn.execute(
                    'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height) '
                    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                    (name, name, 'image', 1, 1, 'photo', 12, 12),
                )

        resp = auth_client.get('/api/samples?per_page=200')
        assert resp.status_code == 200
        body = resp.json()
        by_path = {item['path']: item for item in body['samples']}

        assert by_path[f'sample_{ready_hash}.jpg']['state'] == 'ready'
        assert by_path[f'sample_{ready_hash}(1).jpg']['state'] == 'ready'
        assert by_path[f'sample_{ready_hash}(1).jpg']['hash'] == ready_hash
        assert by_path[f'sample_{sha1}.jpg']['state'] == 'unresolvable'
        assert by_path[f'sample_{sha1}.jpg']['hash'] == sha1
        assert by_path[f'sample_{unindexed_hash}.jpg']['state'] == 'unindexed'

        assert body['unresolvable'] >= 1
        assert body['unindexed'] >= 1
        assert body['missing'] == 0, 'every file here exists on disk'
        # ready first, then unindexed, then unresolvable
        order = [item['state'] for item in body['samples']]
        assert order.index('ready') < order.index('unresolvable')
    finally:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.executemany(
                'DELETE FROM files WHERE path = ?', [(name,) for name, _ in named],
            )
        for path in made:
            path.unlink(missing_ok=True)


def test_lookup_failure_carries_a_reason_on_the_wire():
    """`{'error': ...}` per state, and `not_on_site` keeps its historical name."""
    from app.routes.samples import _lookup_failure
    from app.services.replace_original import LookupResult

    miss = _lookup_failure(LookupResult(reason='not_on_site'))
    assert miss.status_code == 404
    assert json.loads(miss.body) == {'error': 'original_not_found', 'reason': 'not_on_site'}

    for reason, status in (('network_error', 502), ('bad_payload', 502), ('no_credentials', 409)):
        response = _lookup_failure(LookupResult(reason=reason, attempts=3))
        assert response.status_code == status
        assert json.loads(response.body) == {'error': reason, 'reason': reason}


async def test_unindexed_preview_is_addressable_by_its_id():
    """The md5 lives in the filename, so a preview with no `files` row still resolves.

    The owner's `0de808c2…` case: on disk, not indexed, and it was unreachable before
    because the route only looked at DB rows.
    """
    from app.routes.samples import _resolve
    from app.state import settings as live

    media = Path(live['media_dir'])
    name = f'sample_{"d" * 32}.jpg'
    path = media / name
    try:
        path.write_bytes(_jpeg_bytes(12, 12))
        row, candidate = await _resolve(ro.sample_id_for(name))

        assert row is None
        assert candidate is not None
        assert (candidate.rel_path, candidate.hash) == (name, 'd' * 32)
    finally:
        path.unlink(missing_ok=True)


# ── manual fallback: post id or URL ──


async def test_manual_numeric_id_is_an_authenticated_api_query(monkeypatch, tmp_path):
    seen = {}

    def handler(request):
        seen['url'] = str(request.url)
        return httpx.Response(200, json=[{
            'id': 18342447, 'tags': 'a b', 'file_url': 'https://example.test/f.jpg',
            'width': 1720, 'height': 2400,
        }])

    _patch_client(monkeypatch, handler)
    result = await ro.resolve_manual('18342447', _settings(str(tmp_path)))

    assert result.ok is True
    assert result.original is not None
    assert result.original.post_id == '18342447'
    assert (result.original.width, result.original.height) == (1720, 2400)
    assert 'id%3A18342447' in seen['url'] or 'id:18342447' in seen['url']
    assert 'user_id=1' in seen['url'] and 'api_key=k' in seen['url']


async def test_manual_rejects_anything_that_is_neither_an_id_nor_http(tmp_path):
    for value in ('', '   ', 'file:///etc/passwd', 'not-an-id', 'ftp://example.test/a.jpg'):
        result = await ro.resolve_manual(value, _settings(str(tmp_path)))
        assert (result.ok, result.reason) == (False, 'invalid_value'), value


async def test_manual_url_must_pass_the_ssrf_gate(monkeypatch, tmp_path):
    monkeypatch.setattr(ro, '_validate_download_url', lambda _url: False)
    blocked = await ro.resolve_manual('http://127.0.0.1:8080/a.jpg', _settings(str(tmp_path)))
    assert (blocked.ok, blocked.reason) == (False, 'blocked_url')

    _allow_urls(monkeypatch)
    allowed = await ro.resolve_manual('https://example.test/a.jpg', _settings(str(tmp_path)))
    assert allowed.ok is True
    assert allowed.original is not None
    assert allowed.original.url == 'https://example.test/a.jpg'


def test_manual_endpoint_resolves_a_post_id(auth_client, monkeypatch):
    """A SHA-1-named row has no addressable md5 — the manual field is its only path."""
    from app.state import settings as live

    media = Path(live['media_dir'])
    name = f'sample_{"e" * 40}.jpg'
    path = media / name
    saved = live.get('credentials')
    live['credentials'] = {'rule34': {'uid': '1', 'key': 'k'}}
    seen = {}

    def handler(request):
        seen['url'] = str(request.url)
        return httpx.Response(200, json=[{
            'id': 18342447, 'tags': 'a b', 'file_url': 'https://example.test/f.jpg',
            'width': 1720, 'height': 2400,
        }])

    try:
        path.write_bytes(_jpeg_bytes(12, 12))
        _patch_client(monkeypatch, handler)
        sample_id = ro.sample_id_for(name)

        resp = auth_client.post(f'/api/samples/{sample_id}/manual', json={'manual': '18342447'})

        assert resp.status_code == 200
        body = resp.json()
        assert body['manual'] is True
        assert body['original']['post_id'] == '18342447'
        assert 'id%3A18342447' in seen['url'] or 'id:18342447' in seen['url']

        bad = auth_client.post(f'/api/samples/{sample_id}/manual', json={'manual': 'file:///etc/passwd'})
        assert bad.status_code == 400
        assert bad.json()['reason'] == 'invalid_value'

        empty = auth_client.post(f'/api/samples/{sample_id}/manual', json={})
        assert empty.status_code == 400
    finally:
        path.unlink(missing_ok=True)
        if saved is None:
            live.pop('credentials', None)
        else:
            live['credentials'] = saved


def test_replace_accepts_a_manual_url_and_still_gates_it(auth_client, monkeypatch):
    """A manually supplied URL replaces the preview — after passing the SSRF gate."""
    from app.config import _DB_PATH
    from app.state import settings as live

    media = Path(live['media_dir'])
    folder = media / 'samples_probe_replace'
    folder.mkdir(parents=True, exist_ok=True)
    rel_path = f'samples_probe_replace/sample_{HASH}.jpg'
    abs_path = folder / f'sample_{HASH}.jpg'
    preview = _jpeg_bytes(40, 40, 'blue')
    abs_path.write_bytes(preview)
    sample_id = ro.sample_id_for(rel_path)
    saved = live.get('credentials')
    live['credentials'] = {'rule34': {'uid': '1', 'key': 'k'}}
    try:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute(
                'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                (rel_path, abs_path.name, 'image', len(preview), 1, 'photo', 40, 40),
            )

        # the gate refuses before anything is downloaded
        _allow_urls(monkeypatch, allowed=False)
        blocked = auth_client.post(
            f'/api/samples/{sample_id}/replace', json={'manual': 'http://127.0.0.1/a.jpg'},
        )
        assert blocked.status_code == 502
        assert blocked.json()['reason'] == 'blocked_url'
        assert abs_path.read_bytes() == preview

        _allow_urls(monkeypatch)
        original_bytes = _jpeg_bytes(200, 260, 'green')
        _patch_client(monkeypatch, lambda request: httpx.Response(200, content=original_bytes))

        resp = auth_client.post(
            f'/api/samples/{sample_id}/replace', json={'manual': 'https://example.test/full.jpg'},
        )

        assert resp.status_code == 200, resp.text
        assert abs_path.read_bytes() == original_bytes
        with sqlite3.connect(_DB_PATH) as conn:
            width, height = conn.execute(
                'SELECT width, height FROM files WHERE path = ?', (rel_path,),
            ).fetchone()
        assert (width, height) == (200, 260)
    finally:
        abs_path.unlink(missing_ok=True)
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute('DELETE FROM files WHERE path = ?', (rel_path,))
            conn.execute('DELETE FROM trash WHERE original_path = ?', (rel_path,))
        if saved is None:
            live.pop('credentials', None)
        else:
            live['credentials'] = saved


def test_sample_original_404s_for_an_unknown_id(auth_client):
    resp = auth_client.get('/api/samples/0000000000000000/original')
    assert resp.status_code == 404
    assert resp.json()['error'] == 'sample_not_found'
