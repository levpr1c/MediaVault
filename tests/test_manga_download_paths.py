"""Manga download: an id is an id, and the target is inside the library.

Finding (codex-security MEDIUM, 2026-11-29): «The route treats `gid` as an opaque
identifier and only checks that it is nonempty. The manga task turns it into
`folder_name`, joins it into a destination path, and calls `os.makedirs` and the
file downloader before validating that the resolved path is under the media
library. The gallery fetcher already requires a numeric `gid`, but this sibling
download path omits that control.»

What is pinned here, each test written so the OLD behaviour is red:

1. The route refuses `../../etc`, `/etc/passwd`, `12/../../x`, `1e5` and `-1`
   with one `{'error': 'invalid_id'}` AND spawns no background task — so no
   writer exists to create anything. Mutation: accept any nonempty string again
   → the traversal ids return `{'task_id': ...}`, red.
2. The task refuses the same ids (and a symlinked parent that points outside)
   itself, before `os.makedirs`, without creating a single directory.
   Mutation: drop the `os.path.commonpath` check in
   `services/content_search_manga.resolve_manga_dir` → the symlink case creates
   `outside/<folder>` and returns `ok`, red.
3. A numeric id still downloads, into `<media>/Downloads/nHentai/<title>_<gid>`.
4. `num_pages` is bounded; a caller cannot ask for 10**9 pages.

The directory is built in ONE place (`resolve_manga_dir`) and used by both the
route's pre-flight check and the writer, so the two cannot disagree.
"""

import os

import pytest

from app.services import content_search_manga as manga_svc
from app.tasks import content_search_dl_manga as task_mod

#: `gid` values that must be refused everywhere: `..`, an absolute path, a
#: traversal with a numeric prefix, and two non-numeric scalars.
BAD_IDS = ['../../etc', '/etc/passwd', '12/../../x', '1e5', '-1']


def _settings(media_dir) -> dict:
    return {
        'media_dir': str(media_dir),
        'downloads_dir': 'Downloads',
        'secret_key': 'test-secret',
    }


def _media_tree(tmp_path):
    """A media dir with a `Downloads/` subdir (so `require_storage` is satisfied)."""
    media = tmp_path / 'media'
    (media / 'Downloads').mkdir(parents=True)
    return media


# ── 1. The route ──────────────────────────────────────────────────────────


@pytest.mark.parametrize('bad_gid', BAD_IDS)
def test_the_route_refuses_a_non_numeric_gid(auth_client, monkeypatch, bad_gid):
    from app.routes import content_search as route_mod

    spawned = []
    monkeypatch.setattr(route_mod, 'start_background_task',
                        lambda *args, **kwargs: spawned.append(args) or 'task-id')

    res = auth_client.post(
        '/api/content-mgmt/search/download-manga-async',
        json={'gid': bad_gid, 'media_id': '12345', 'num_pages': 1, 'title': 'T'},
    )

    assert res.status_code == 400, res.text
    assert res.json() == {'error': 'invalid_id'}
    assert spawned == [], 'a background writer must not exist for a refused id'


@pytest.mark.parametrize('bad_media_id', BAD_IDS)
def test_the_route_refuses_a_non_numeric_media_id(auth_client, monkeypatch, bad_media_id):
    from app.routes import content_search as route_mod

    spawned = []
    monkeypatch.setattr(route_mod, 'start_background_task',
                        lambda *args, **kwargs: spawned.append(args) or 'task-id')

    res = auth_client.post(
        '/api/content-mgmt/search/download-manga-async',
        json={'gid': '177013', 'media_id': bad_media_id, 'num_pages': 1},
    )

    assert res.status_code == 400, res.text
    assert res.json() == {'error': 'invalid_id'}
    assert spawned == []


def test_the_route_bounds_the_page_count(auth_client, monkeypatch):
    from app.routes import content_search as route_mod

    spawned = []
    monkeypatch.setattr(route_mod, 'start_background_task',
                        lambda *args, **kwargs: spawned.append(args) or 'task-id')

    huge = auth_client.post(
        '/api/content-mgmt/search/download-manga-async',
        json={'gid': '1', 'media_id': '2', 'num_pages': 10**9},
    )
    assert huge.status_code == 200, huge.text
    assert spawned[-1][4] == manga_svc.MAX_MANGA_PAGES

    nonsense = auth_client.post(
        '/api/content-mgmt/search/download-manga-async',
        json={'gid': '1', 'media_id': '2', 'num_pages': 'lots'},
    )
    assert nonsense.status_code == 400
    assert nonsense.json() == {'error': 'invalid_num_pages'}


# ── 2. The containment itself ─────────────────────────────────────────────


@pytest.mark.parametrize('bad_gid', BAD_IDS)
def test_resolve_manga_dir_refuses_traversal_and_absolute_ids(tmp_path, bad_gid):
    media = _media_tree(tmp_path)
    assert manga_svc.resolve_manga_dir(bad_gid, 'Title', _settings(media)) is None


def test_resolve_manga_dir_refuses_a_symlinked_parent(tmp_path):
    """`Downloads/nHentai` → outside the library: realpath must lose the containment."""
    media = _media_tree(tmp_path)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (media / 'Downloads' / 'nHentai').symlink_to(outside, target_is_directory=True)

    assert manga_svc.resolve_manga_dir('177013', 'Title', _settings(media)) is None


def test_resolve_manga_dir_allows_a_normal_numeric_id(tmp_path):
    media = _media_tree(tmp_path)
    resolved = manga_svc.resolve_manga_dir('177013', 'Some Title', _settings(media))
    assert resolved == os.path.join(
        os.path.realpath(media), 'Downloads', 'nHentai', 'Some_Title_177013')


def test_the_gallery_id_rule_is_ascii_only():
    """`str.isdigit()` accepts `²`; an id is ASCII digits or it is not an id."""
    assert manga_svc.is_numeric_id('177013') is True
    assert manga_svc.is_numeric_id('  177013  ') is True
    for bad in ['', '²', '١٢٣', '1 2', '1e5', '13.5', None, 12]:
        assert manga_svc.is_numeric_id(bad) is False, bad


# ── 3. The writer refuses without writing ─────────────────────────────────


async def test_the_task_creates_nothing_for_a_traversal_id(tmp_path, monkeypatch):
    media = _media_tree(tmp_path)
    outside = tmp_path / 'outside'
    outside.mkdir()
    monkeypatch.setattr(task_mod, 'load_settings', lambda: _settings(media))

    for bad_gid in BAD_IDS:
        with pytest.raises(ValueError):
            await task_mod.bg_download_manga(bad_gid, '12345', 1, 'Title', 'tag')

    assert os.listdir(outside) == []
    assert not (media / 'Downloads' / 'nHentai').exists(), 'nothing may be created'


async def test_the_task_creates_nothing_through_a_symlinked_parent(tmp_path, monkeypatch):
    media = _media_tree(tmp_path)
    outside = tmp_path / 'outside'
    outside.mkdir()
    (media / 'Downloads' / 'nHentai').symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(task_mod, 'load_settings', lambda: _settings(media))

    with pytest.raises(ValueError):
        await task_mod.bg_download_manga('177013', '12345', 1, 'Title', 'tag')

    assert os.listdir(outside) == []


# ── 4. A numeric id still downloads ───────────────────────────────────────


class _FakeResp:
    status_code = 200

    def json(self):
        return {
            'upload_date': 1_700_000_000,
            'tags': [{'name': 'a_tag', 'type': 'tag'}],
            'pages': [{'path': 'galleries/12345/1.jpg'}],
        }


class _FakeClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aclose(self):
        """The task keeps one client for the whole job (`download_pages`)."""

    async def get(self, *args, **kwargs):
        return _FakeResp()

    def stream(self, *args, **kwargs):
        return _FakePageStream()


class _FakePageStream:
    """One page body over the shared client: the shape `_fetch_page` reads."""

    status_code = 200

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aiter_bytes(self, chunk_size=8192):
        yield b'\x89PNG\r\n\x1a\n'


class _FakeResult:
    lastrowid = 1

    def fetchone(self):
        return None


class _FakeSession:
    async def execute(self, *args, **kwargs):
        return _FakeResult()

    async def commit(self):
        pass


class _FakeSessionCM:
    async def __aenter__(self):
        return _FakeSession()

    async def __aexit__(self, *exc):
        return False


async def test_a_numeric_id_still_downloads_into_the_library(tmp_path, monkeypatch):
    media = _media_tree(tmp_path)
    monkeypatch.setattr(task_mod, 'load_settings', lambda: _settings(media))
    monkeypatch.setattr(task_mod, 'get_async_session', lambda: _FakeSessionCM())
    monkeypatch.setattr(task_mod, 'httpx', _FakeHttpx())
    indexed = []

    async def _fake_index(**kwargs):
        indexed.append(kwargs['target_path'])

    monkeypatch.setattr(task_mod, 'index_download', _fake_index)

    res = await task_mod.bg_download_manga('177013', '12345', 1, 'Some Title', 'tag')

    assert res['ok'] is True
    assert res['count'] == 1
    inside = os.path.join(os.path.realpath(media), 'Downloads', 'nHentai', 'Some_Title_177013')
    assert res['dir'] == inside
    assert os.listdir(inside) == ['1.jpg']
    assert indexed == [os.path.join(inside, '1.jpg')]


class _FakeHttpx:
    """Stands in for the `httpx` module: only `AsyncClient` is touched here."""

    AsyncClient = _FakeClient


def test_the_module_still_imports_the_shared_helper():
    """The route and the writer must not grow a second copy of the id rule."""
    import inspect

    from app.routes import content_search as route_mod

    route_src = inspect.getsource(route_mod)
    assert 'is_numeric_id' in route_src
    assert 'fullmatch' not in route_src and 'isdigit' not in route_src
