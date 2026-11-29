"""ONE shared download path (`services/download_post`) + the wall's download button.

Покрывает ровно то, что владелец попросил починить:

* ``download_post_original`` — вход «URL + метаданные → оригинал скачан и
  проиндексирован» — и то, что каждая запись несёт ``source_site`` /
  ``post_date`` / ``post_id`` / реальные ``width``/``height`` / теги /
  ``folder_type``;
* обёртка sample→оригинал (`services/download_original`) — её форма ответа не
  изменилась, а строка теперь получает сайт и размеры (раньше не получала);
* ``POST /api/new/download`` — auth, CSRF, битое тело, неизвестный источник и
  что задача уходит в СУЩЕСТВУЮЩИЙ канал прогресса;
* ``already_local`` переключается на ``true`` после скачивания именно потому,
  что общий путь пишет пару ``(post_id, source_site)``.

Сети нет: httpx.MockTransport. Настоящей БД касаемся только через строки с
уникальными именами ``dpx*`` (общая temp-БД suite), и чистим их за собой.
"""

import io
import os
import sqlite3

import httpx
import pytest

from app.config import _DB_PATH

_REAL_ASYNC_CLIENT = httpx.AsyncClient

#: sample→оригинал называет файл своим md5, поэтому у этой строки «dpx» в имени
#: быть не может — чистка ниже удаляет её по точному имени.
_MD5 = 'd' * 32
_SAMPLE_NAME = f'{_MD5}.png'


def _purge_rows() -> None:
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM files WHERE name LIKE 'dpx%' OR name = ?", [_SAMPLE_NAME])
        conn.execute("DELETE FROM tag_category_members WHERE tag_name LIKE 'dpx%'")
        conn.execute("DELETE FROM files WHERE path LIKE '%dpx_sample_%'")
        conn.commit()


@pytest.fixture(autouse=True)
def _clean_rows():
    _purge_rows()
    yield
    _purge_rows()


@pytest.fixture
def install_transport(monkeypatch):
    """Point every httpx.AsyncClient at a MockTransport, exactly like the app would."""
    def _install(handler):
        transport = httpx.MockTransport(handler)
        monkeypatch.setattr(httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport))
        return transport

    return _install


def _settings(tmp_path, **extra):
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / '.keep').write_text('mounted', encoding='utf-8')
    settings = {
        'media_dir': str(tmp_path),
        'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery',
        'comics_dir': 'Comics',
    }
    settings.update(extra)
    return settings


def _png(width: int = 4, height: int = 6) -> bytes:
    """A real image, so `files.width/height` come from PIL and not from a mock."""
    from PIL import Image

    buf = io.BytesIO()
    Image.new('RGB', (width, height), (12, 34, 56)).save(buf, format='PNG')
    return buf.getvalue()


def _row(name: str):
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute(
            'SELECT path, tags, width, height, source_site, post_date, post_id, folder_type '
            'FROM files WHERE name = ?',
            [name],
        ).fetchone()


def _rows_with_name_like(pattern: str) -> list[tuple]:
    with sqlite3.connect(_DB_PATH) as conn:
        return conn.execute('SELECT path, name FROM files WHERE name LIKE ?', [pattern]).fetchall()


# ── The one mapping and the one name rule ────────────────────────────────


@pytest.mark.parametrize(('raw', 'folder'), [
    ('r34', 'Rule34'),
    ('dan', 'Danbooru'),
    ('rule34', 'Rule34'),
    ('danbooru', 'Danbooru'),
    ('e621', 'E621'),
    ('eh', 'E-Hentai'),
    ('ehentai', 'E-Hentai'),
    ('yandere', 'Yandere'),
    ('nobody', 'nobody'),
    ('../etc', 'unknown'),
])
def test_source_folder_is_one_map(raw, folder):
    """Canonical ids and their raw aliases share the SAME directory."""
    from app.services.download_post import source_folder

    assert source_folder(raw) == folder


def test_default_filename_clamps_remote_extension():
    from app.services.download_post import default_filename

    assert default_filename('https://wimg.rule34.xxx/images/1/abc.jpeg') == 'abc.jpeg'
    # `.html` would plant an executable document inside the library.
    assert default_filename('https://x/evil.html') == 'evil.jpg'
    assert default_filename('https://x/a.png', md5=_MD5) == f'{_MD5}.png'


# ── The shared entry point ───────────────────────────────────────────────


async def test_entry_point_writes_identity_and_real_dimensions(install_transport, tmp_path):
    """URL + metadata → a row with site, post identity, dimensions and tags."""
    from app.services.download_post import download_post_original

    payload = _png()
    install_transport(lambda request: httpx.Response(200, content=payload))
    res = await download_post_original(
        source='danbooru',
        file_url='http://x/dpx_post.png',
        tags=['dpx_artist', 'dpx_char'],
        post_id='424242',
        post_date=1700000000,
        settings=_settings(tmp_path),
    )

    assert res['ok'] is True
    assert res['exists'] is False
    assert res['source_site'] == 'danbooru'
    # The bytes on disk ARE the response body — the temp+rename publishes exactly
    # what was streamed, byte for byte.
    assert (tmp_path / 'Downloads' / 'Danbooru' / 'dpx_post.png').read_bytes() == payload
    path, tags, width, height, site, post_date, post_id, folder_type = _row('dpx_post.png')
    assert path == 'Downloads/Danbooru/dpx_post.png'
    assert (width, height) == (4, 6)
    assert (site, post_date, post_id) == ('danbooru', 1700000000, '424242')
    assert folder_type == 'downloads'
    assert {'dpx_artist', 'dpx_char'} <= set(tags.split(','))


async def test_second_download_reindexes_without_refetching(install_transport, tmp_path):
    """The file is not fetched twice, but it IS re-indexed (callers index it)."""
    from app.services.download_post import download_post_original

    seen = []

    def handler(request):
        seen.append(str(request.url))
        return httpx.Response(200, content=_png())

    install_transport(handler)
    settings = _settings(tmp_path)
    first = await download_post_original(
        source='dan', file_url='http://x/dpx_twice.png', tags='dpx_a',
        post_id='1', post_date=1700000001, settings=settings,
    )
    second = await download_post_original(
        source='dan', file_url='http://x/dpx_twice.png', tags='dpx_b',
        post_id='1', post_date=1700000001, settings=settings,
    )

    assert len(seen) == 1
    assert (first['exists'], second['exists']) == (False, True)
    assert {'dpx_a', 'dpx_b'} <= set(_row('dpx_twice.png')[1].split(','))


async def test_missing_post_date_stays_null_never_mtime(install_transport, tmp_path):
    """No post identity → NULL. `mtime` is the download time and must never leak in."""
    from app.services.download_post import download_post_original

    install_transport(lambda request: httpx.Response(200, content=_png()))
    res = await download_post_original(
        source='danbooru', file_url='http://x/dpx_undated.png', settings=_settings(tmp_path),
    )
    assert res['post_date'] is None
    assert _row('dpx_undated.png')[5] is None


async def test_reindex_coalesces_never_clobbers_post_identity(install_transport, tmp_path):
    """A re-download that could not read a date must not erase the stored one."""
    from app.services.download_post import index_download

    install_transport(lambda request: httpx.Response(200, content=_png()))
    settings = _settings(tmp_path)
    from app.services.download_post import download_post_original

    await download_post_original(
        source='danbooru', file_url='http://x/dpx_keep.png', tags='dpx_a',
        post_id='909', post_date=1700000909, settings=settings,
    )
    await index_download(
        target_path=str(tmp_path / 'Downloads' / 'Danbooru' / 'dpx_keep.png'),
        settings=settings, source='danbooru', tags='dpx_b',
    )
    _path, tags, _w, _h, site, post_date, post_id, _folder = _row('dpx_keep.png')
    assert (site, post_date, post_id) == ('danbooru', 1700000909, '909')
    assert {'dpx_a', 'dpx_b'} <= set(tags.split(','))


async def test_entry_point_refuses_non_public_url(install_transport, tmp_path):
    """The SSRF gate is opt-in per call site, and where it is on it fails closed."""
    from app.services.download_post import download_post_original

    install_transport(lambda request: httpx.Response(200, content=_png()))
    res = await download_post_original(
        source='danbooru', file_url='http://127.0.0.1/dpx_local.png',
        settings=_settings(tmp_path), validate_url=True,
    )
    assert res == {'error': 'blocked_url'}
    assert not (tmp_path / 'Downloads' / 'Danbooru' / 'dpx_local.png').exists()


# ── Поток в temp + rename: оборванная загрузка не оставляет файла ────────


async def test_interrupted_body_leaves_no_file_at_either_path(install_transport, tmp_path):
    """Streaming dies mid-body → the destination AND the temp file are both absent."""
    from app.services.download_post import download_post_original

    def handler(request):
        async def _body():
            yield b'first-chunk'
            raise RuntimeError('connection dropped')

        return httpx.Response(200, content=_body(), request=request)

    install_transport(handler)
    res = await download_post_original(
        source='danbooru', file_url='http://x/dpx_interrupted.png', settings=_settings(tmp_path),
    )

    assert res == {'error': 'download_failed: RuntimeError'}
    dest_dir = tmp_path / 'Downloads' / 'Danbooru'
    assert not (dest_dir / 'dpx_interrupted.png').exists()
    # Neither the final name nor a `.mvdl-*.part` temp may survive.
    assert os.listdir(dest_dir) == []
    assert _row('dpx_interrupted.png') is None


async def test_interrupted_body_keeps_a_preexisting_file_untouched(install_transport, tmp_path):
    """A failed re-download must not eat the previous, complete copy."""
    from app.services.download_post import download_post_original

    previous = _png(width=2, height=2)
    dest_dir = tmp_path / 'Downloads' / 'Danbooru'
    dest_dir.mkdir(parents=True, exist_ok=True)
    (dest_dir / 'dpx_keep_old.png').write_bytes(previous)

    def handler(request):
        async def _body():
            yield b'partial'
            raise RuntimeError('dropped')

        return httpx.Response(200, content=_body(), request=request)

    install_transport(handler)
    res = await download_post_original(
        source='danbooru', file_url='http://x/dpx_keep_old.png',
        settings=_settings(tmp_path), overwrite=True,
    )

    assert 'error' in res
    # `overwrite=True` aimed at the same name: the old complete body survives.
    assert (dest_dir / 'dpx_keep_old.png').read_bytes() == previous
    assert os.listdir(dest_dir) == ['dpx_keep_old.png']


# ── Existence is not proof of completeness ───────────────────────────────


async def test_zero_byte_existing_file_is_downloaded_again(install_transport, tmp_path):
    """A `touch`ed / abandoned zero-byte file is not a completed download."""
    from app.services.download_post import download_post_original

    payload = _png()
    dest_dir = tmp_path / 'Downloads' / 'Danbooru'
    dest_dir.mkdir(parents=True, exist_ok=True)
    (dest_dir / 'dpx_zero.png').write_bytes(b'')

    install_transport(lambda request: httpx.Response(200, content=payload))
    res = await download_post_original(
        source='danbooru', file_url='http://x/dpx_zero.png',
        tags='dpx_a', post_id='55', settings=_settings(tmp_path),
    )

    assert res['ok'] is True
    assert res['exists'] is False, 'a zero-byte file must not be reported as already here'
    assert (dest_dir / 'dpx_zero.png').read_bytes() == payload
    assert _row('dpx_zero.png') is not None


async def test_zero_byte_existing_file_is_not_indexed_when_the_fetch_fails(install_transport, tmp_path):
    """If it is not a complete download and cannot be finished, no row is written."""
    from app.services.download_post import download_post_original

    dest_dir = tmp_path / 'Downloads' / 'Danbooru'
    dest_dir.mkdir(parents=True, exist_ok=True)
    (dest_dir / 'dpx_zero_fail.png').write_bytes(b'')

    install_transport(lambda request: httpx.Response(500))
    res = await download_post_original(
        source='danbooru', file_url='http://x/dpx_zero_fail.png', settings=_settings(tmp_path),
    )

    assert res == {'error': 'HTTP 500'}
    assert _row('dpx_zero_fail.png') is None, 'an empty file must never be indexed as complete'
    assert os.listdir(dest_dir) == ['dpx_zero_fail.png']


# ── sample → original wrapper ────────────────────────────────────────────


def _use_state_media(monkeypatch, settings):
    from app import state as app_state

    old = dict(app_state.settings)
    app_state.settings.update(settings)

    def _restore():
        app_state.settings.clear()
        app_state.settings.update(old)

    return _restore


async def test_download_original_keeps_shape_and_retires_the_sample(install_transport, monkeypatch, tmp_path):
    """The md5 flavour: same answer shape, sample moved to trash, row now sized."""
    from app.services import download_original as guard_module
    from app.services.download_original import download_and_store_original

    install_transport(lambda request: httpx.Response(200, content=_png()))
    # No DNS in tests: the guard itself is pinned by test_security_fixes and by
    # `test_entry_point_refuses_non_public_url` above (real loopback address).
    monkeypatch.setattr(guard_module, '_validate_download_url', lambda url: True)
    settings = _settings(tmp_path)
    restore = _use_state_media(monkeypatch, settings)
    sample_rel = f'Downloads/dpx_sample_{_MD5}.jpg'
    sample_full = tmp_path / sample_rel
    sample_full.parent.mkdir(parents=True, exist_ok=True)
    sample_full.write_bytes(b'sample-bytes')
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) '
            'VALUES (?, ?, ?, ?, ?, ?)',
            [sample_rel, f'sample_{_MD5}.jpg', 'image', 12, 0, ''],
        )
        conn.commit()
    try:
        res = await download_and_store_original(
            _MD5, f'http://x/dpx_{_MD5}.png', 'dan', ['dpx_a', 'dpx_b'],
            post_id='31337', post_date=1700003133,
        )
    finally:
        restore()

    assert res['ok'] is True
    assert res['tags'] == 'dpx_a,dpx_b'
    assert res['path'] == f'Downloads/Danbooru/{_MD5}.png'
    _path, tags, width, height, site, post_date, post_id, _folder = _row(_SAMPLE_NAME)
    assert (width, height) == (4, 6)
    assert (site, post_date, post_id) == ('danbooru', 1700003133, '31337')
    assert {'dpx_a', 'dpx_b'} <= set(tags.split(','))
    # Superseded sample: file moved out of the library, row gone.
    assert not sample_full.exists()
    assert _rows_with_name_like(f'sample_{_MD5}%') == []


async def test_download_original_keeps_the_sample_when_the_fetch_fails(install_transport, monkeypatch, tmp_path):
    """A failed download must not cost the preview: nothing is trashed early."""
    from app.services import download_original as guard_module
    from app.services.download_original import download_and_store_original

    install_transport(lambda request: httpx.Response(404, content=b'nope'))
    monkeypatch.setattr(guard_module, '_validate_download_url', lambda url: True)
    settings = _settings(tmp_path)
    restore = _use_state_media(monkeypatch, settings)
    sample_rel = f'Downloads/dpx_sample_{_MD5}.jpg'
    sample_full = tmp_path / sample_rel
    sample_full.parent.mkdir(parents=True, exist_ok=True)
    sample_full.write_bytes(b'sample-bytes')
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) '
            'VALUES (?, ?, ?, ?, ?, ?)',
            [sample_rel, f'sample_{_MD5}.jpg', 'image', 12, 0, ''],
        )
        conn.commit()
    try:
        res = await download_and_store_original(
            _MD5, f'http://x/dpx_{_MD5}.png', 'dan', ['dpx_a'],
        )
    finally:
        restore()

    assert res == {'error': 'HTTP 404'}
    assert sample_full.exists()
    assert _rows_with_name_like(f'sample_{_MD5}%') != []


# ── The wall button ──────────────────────────────────────────────────────


async def test_wall_download_flips_already_local(install_transport, monkeypatch, tmp_path):
    """Before: not local. After: the same post answers `already_local: true`."""
    from app.services import download_original as guard_module
    from app.services.artist_feed_posts import mark_already_local
    from app.tasks import new_feed_download as task

    install_transport(lambda request: httpx.Response(200, content=_png()))
    settings = _settings(tmp_path)
    monkeypatch.setattr(task, 'load_settings', lambda: settings)
    # The wall task validates the URL (SSRF gate); no DNS in tests.
    monkeypatch.setattr(guard_module, '_validate_download_url', lambda url: True)

    url = 'http://x/dpx_wall_0123456789abcdef0123456789abcdef.png'
    post = {'id': '777001', 'source': 'danbooru', 'file_url': url}
    await mark_already_local([post])
    assert post['already_local'] is False

    result = await task.bg_download_wall_post(
        source='danbooru', file_url=url, tags='dpx_artist dpx_char',
        post_id='777001', post_date=1700000123, page_url='https://danbooru.donmai.us/posts/777001',
    )
    assert result['ok'] is True
    assert result['page_url'].endswith('777001')

    again = {'id': '777001', 'source': 'danbooru', 'file_url': url}
    await mark_already_local([again])
    assert again['already_local'] is True

    _path, tags, width, height, site, post_date, post_id, _folder = _row(
        'dpx_wall_0123456789abcdef0123456789abcdef.png',
    )
    assert (site, post_date, post_id) == ('danbooru', 1700000123, '777001')
    assert (width, height) == (4, 6)
    assert {'dpx_artist', 'dpx_char'} <= set(tags.split(','))


async def test_wall_task_raises_on_fetch_failure(install_transport, monkeypatch, tmp_path):
    """A failed download must fail the TASK (the page polls `message`), not lie."""
    from app.services import download_original as guard_module
    from app.tasks import new_feed_download as task

    install_transport(lambda request: httpx.Response(503, content=b''))
    monkeypatch.setattr(task, 'load_settings', lambda: _settings(tmp_path))
    monkeypatch.setattr(guard_module, '_validate_download_url', lambda url: True)

    with pytest.raises(ValueError, match='HTTP 503'):
        await task.bg_download_wall_post(
            source='danbooru', file_url='http://x/dpx_down.png', post_id='1',
        )


# ── POST /api/new/download ───────────────────────────────────────────────


_WALL_BODY = {
    'source': 'danbooru',
    'file_url': 'http://x/dpx_api.png',
    'page_url': 'https://danbooru.donmai.us/posts/5',
    'post_id': '5',
    'post_date': 1700000005,
    'tags': 'dpx_artist dpx_second',
}


@pytest.fixture
def spawned(monkeypatch):
    """Capture what the endpoint asks the shared task manager to run."""
    from app.routes import new_download as route

    calls: list[dict] = []

    def _fake(task_type, fn, *args, **kwargs):
        calls.append({'type': task_type, 'fn': fn, 'args': args, 'kwargs': kwargs})
        return 'dpx-task-id'

    monkeypatch.setattr(route, 'start_background_task', _fake)
    return calls


def test_endpoint_requires_authentication(client):
    """Anonymous → 401 from `require_server_download()` (never a task)."""
    resp = client.post('/api/new/download', json=_WALL_BODY)
    assert resp.status_code == 401


def test_endpoint_denies_search_account_without_server_download(user_client):
    """`search` is NOT enough: the server-download policy gates the write.

    The `regular` fixture is a `user`-role account, which the role preset gives
    `search` — so this 403 can only come from `require_server_download`, not from
    the permission the route used to require. The body keeps the app-wide quirk
    (`__init__.py:508` stringifies a dict detail), so only the status is asserted.
    """
    resp = user_client.post('/api/new/download', json=_WALL_BODY)
    assert resp.status_code == 403


def test_endpoint_allows_a_role_in_the_server_download_list(auth_client, spawned):
    """The same POST succeeds for a role the policy lists (moderator)."""
    resp = auth_client.post('/api/admin/access', json={
        'username': 'dpxmod', 'password': 'pass1234', 'role': 'moderator',
    })
    assert resp.status_code == 200, resp.text
    try:
        auth_client.post('/api/logout')
        login = auth_client.post('/api/login', json={'username': 'dpxmod', 'password': 'pass1234'})
        assert login.status_code == 200, login.text

        resp = auth_client.post('/api/new/download', json=_WALL_BODY)
        assert resp.status_code == 200, resp.text
        assert len(spawned) == 1
    finally:
        with sqlite3.connect(_DB_PATH) as conn:
            conn.execute("DELETE FROM users WHERE username = 'dpxmod'")
            conn.commit()


def test_endpoint_obeys_csrf(auth_client):
    """No `X-CSRF-Token` mirroring the cookie → 403 `csrf_failed` (app/csrf.py)."""
    token = auth_client.headers.pop('X-CSRF-Token')
    try:
        resp = auth_client.post('/api/new/download', json=_WALL_BODY)
        assert resp.status_code == 403
        assert resp.json() == {'error': 'csrf_failed'}
    finally:
        auth_client.headers['X-CSRF-Token'] = token


@pytest.mark.parametrize(('body', 'error'), [
    ([], 'invalid_data'),
    ({}, 'source_required'),
    ({'source': ' danbooru '}, 'file_url_required'),
    ({'source': 'nowhere', 'file_url': 'http://x/a.png'}, 'unknown_source'),
    ({'source': 'joyreactor', 'file_url': 'http://x/a.png'}, 'unknown_source'),
    ({'source': 'danbooru', 'file_url': 'ftp://x/a.png'}, 'invalid_url'),
    ({'source': 'danbooru', 'file_url': 'http://x/a.png', 'tags': 'x' * 9000}, 'tags_too_long'),
])
def test_endpoint_rejects_bad_bodies(auth_client, body, error):
    resp = auth_client.post('/api/new/download', json=body)
    assert resp.status_code == 400
    assert resp.json() == {'error': error}


def test_endpoint_rejects_broken_json(auth_client):
    resp = auth_client.post(
        '/api/new/download', content=b'{not json', headers={'Content-Type': 'application/json'},
    )
    assert resp.status_code == 400
    assert resp.json() == {'error': 'invalid_json'}


def test_endpoint_starts_the_shared_wall_task(auth_client, spawned):
    """One task in the EXISTING manager, with the body normalized for the shared path."""
    from app.tasks.new_feed_download import bg_download_wall_post

    resp = auth_client.post('/api/new/download', json=_WALL_BODY)
    assert resp.status_code == 200
    assert resp.json() == {'task_id': 'dpx-task-id'}
    assert len(spawned) == 1
    call = spawned[0]
    assert call['type'] == 'wall'
    assert call['fn'] is bg_download_wall_post
    # The wall sends SPACE-separated tags; `files.tags` is CSV.
    assert call['kwargs']['tags'] == 'dpx_artist,dpx_second'
    assert call['kwargs']['post_id'] == '5'
    assert call['kwargs']['post_date'] == 1700000005
    assert call['kwargs']['source'] == 'danbooru'


def test_task_status_endpoint_is_the_reused_channel(auth_client):
    """The id the endpoint returns is polled by the content-search status route."""
    from app.tasks.content_search_manager import download_tasks

    task_id = 'dpx-poll-task'
    download_tasks[task_id] = {
        'type': 'wall', 'status': 'completed', 'progress': 1, 'total': 1,
        'errors': 0, 'message': '', 'result_data': {'path': 'Downloads/Danbooru/dpx.png'},
    }
    try:
        resp = auth_client.get(f'/api/content-mgmt/search/task/{task_id}')
    finally:
        download_tasks.pop(task_id, None)
    assert resp.status_code == 200
    payload = resp.json()
    assert payload['status'] == 'completed'
    assert payload['type'] == 'wall'
    assert payload['result']['path'] == 'Downloads/Danbooru/dpx.png'
