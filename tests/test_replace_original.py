"""Local `sample_<md5>` previews → full originals (`services/replace_original.py`).

What is pinned here, and why:

* the FILENAME is the only key — `HASH` is the source's cache token for the ORIGINAL,
  so a 32-hex token is required and the 40-hex siblings on the live corpus are refused
  (there is no md5 to query with);
* a lookup refuses QUIETLY: no credentials, a blank 200 (rule34's miss signal), `[]`,
  an HTTP error, and a non-http(s) `file_url` all return None and never raise;
* a failed verification deletes the temp file and changes NOTHING;
* the preview's only exit is `.mv-trash/` through `trash.trash_file` — the test asserts
  the bytes on the other side of that call rather than trusting the call site.

No real network: `httpx.AsyncClient` is replaced by a factory over `MockTransport`, the
same idiom as `tests/test_r34_empty_body_is_a_miss.py`.
"""

import hashlib
import io
import os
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


def _patch_client(monkeypatch, handler):
    real = httpx.AsyncClient

    def factory(*a, **kw):
        kw.pop('transport', None)
        return real(transport=httpx.MockTransport(handler))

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


@pytest.mark.parametrize('name', [
    'sample_0123456789abcdef.jpg',                   # 16 hex — too short
    'sample_' + 'a' * 40 + '.jpg',                   # 40 hex: a sha1 token, no md5 to query
    'sample_864335530c14cdd2595eda90a463b16a',       # no extension
    '864335530c14cdd2595eda90a463b16a.jpg',          # the prefix is load-bearing
    'sample_864335530c14cdd2595eda90a463b16az.jpg',  # 33 hex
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
    (media / 'a' / f'sample_{"b" * 40}.jpg').write_bytes(_jpeg_bytes(8, 8))
    (media / 'a' / 'ordinary.jpg').write_bytes(_jpeg_bytes(8, 8))
    # already-replaced previews must never come back as candidates
    (media / '.mv-trash' / '2026-01-01' / 'a' / f'sample_{HASH}.jpg').write_bytes(_jpeg_bytes(10, 12))

    found = await ro.find_samples(_settings(str(media)))

    assert [found[0].hash, found[1].hash] == [HASH, OTHER_HASH]
    assert len(found) == 2
    assert found[0].rel_path == f'a/sample_{HASH}.jpg'
    assert (found[0].width, found[0].height) == (10, 12)
    assert found[0].size > 0


async def test_find_samples_returns_empty_without_a_media_root():
    assert await ro.find_samples({'media_dir': '', 'downloads_dir': 'Downloads'}) == []


# ── lookup_original ──


async def test_lookup_returns_none_without_credentials(tmp_path):
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    assert await ro.lookup_original(candidate, {'media_dir': str(media), 'credentials': {}}) is None


async def test_lookup_returns_none_on_a_blank_200(monkeypatch, tmp_path):
    """rule34 answers a miss with a blank 200 — not with `[]`, not with an error."""
    _patch_client(monkeypatch, lambda request: httpx.Response(200, text=''))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    assert await ro.lookup_original(candidate, _settings(str(media))) is None


async def test_lookup_returns_none_on_an_empty_array(monkeypatch, tmp_path):
    _patch_client(monkeypatch, lambda request: httpx.Response(200, json=[]))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    assert await ro.lookup_original(candidate, _settings(str(media))) is None


async def test_lookup_returns_none_on_http_error(monkeypatch, tmp_path):
    _patch_client(monkeypatch, lambda request: httpx.Response(503, text='down'))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    assert await ro.lookup_original(candidate, _settings(str(media))) is None


async def test_lookup_returns_none_when_file_url_is_not_http(monkeypatch, tmp_path):
    payload = [{'tags': 'a', 'file_url': 'file:///etc/passwd', 'width': 100, 'height': 100}]
    _patch_client(monkeypatch, lambda request: httpx.Response(200, json=payload))
    media = tmp_path / 'media'
    media.mkdir()
    path = media / f'sample_{HASH}.jpg'
    path.write_bytes(_jpeg_bytes(10, 10))
    candidate = _candidate(str(path), f'sample_{HASH}.jpg', HASH)

    assert await ro.lookup_original(candidate, _settings(str(media))) is None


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

    original = await ro.lookup_original(candidate, _settings(str(media)))

    assert original is not None
    assert original.url == 'https://example.test/full.jpg'
    assert original.tags == ('tag_a', 'tag_b')
    assert original.tag_info == {'tag_a': 'artist'}
    assert (original.width, original.height, original.file_size) == (1800, 2400, 123456)
    assert original.post_id == '424242'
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


def test_sample_original_404s_for_an_unknown_id(auth_client):
    resp = auth_client.get('/api/samples/0000000000000000/original')
    assert resp.status_code == 404
    assert resp.json()['error'] == 'sample_not_found'
