"""Tests for the JoyReactor download background task and route (two modes).

Covers src/app/tasks/content_search.py bg_download_joyreactor and the
POST /api/content-mgmt/search/download-joyreactor route:

- mode='files': files land directly in {media_dir}/Downloads/JoyReactor/
  with names {slug}-{post_id+offset}.{ext}, no metadata.json, dir=''
- mode='set': files land in {media_dir}/Downloads/JoyReactor/{folder}/
  with names {slug}-{post_id+offset}.{ext} plus metadata.json, dir=folder
- slug comes from post tags (CDN-compatible), not from the passed title
- the route accepts mode, validates it, and passes it to the task
  (default 'set' keeps backward compatibility)

No network access: the JoyReactor clients and httpx downloads are faked.
"""

import base64
import json

import pytest

from backends.joyreactor.models import Post, PostContent, PostDetails, Tag, User


def _relay_id(type_name: str, num: int) -> str:
    return base64.b64encode(f'{type_name}:{num}'.encode()).decode()


def _fake_post(post_id: int = 42, tag_names: tuple[str, ...] = ('fate', 'saber')) -> PostDetails:
    return PostDetails(
        post=Post(
            id=_relay_id('Post', post_id),
            numeric_id=post_id,
            text='multi-image post',
            tags=[Tag(id=_relay_id('Tag', i), name=name) for i, name in enumerate(tag_names, 1)],
            author=User(id=_relay_id('User', 7), username='testuser'),
        ),
        contents=[
            PostContent(
                id=_relay_id('PostAttributePicture', 101),
                url='https://img.joyreactor.cc/pics/post/full/testuser-101.jpg',
                preview_url='https://img.joyreactor.cc/pics/post/testuser-101.jpg',
                content_type='image',
            ),
            PostContent(
                id=_relay_id('PostAttributePicture', 102),
                url='https://img.joyreactor.cc/pics/post/full/testuser-102.png',
                preview_url='https://img.joyreactor.cc/pics/post/testuser-102.png',
                content_type='image',
            ),
        ],
    )


class _FakeHTTPXResponse:
    content = b'fake-image-bytes'

    def raise_for_status(self) -> None:
        return None


class _FakeHTTPXStream:
    """`download_post.fetch_original` shape: status + url + async byte stream."""

    status_code = 200
    url = 'https://img.joyreactor.cc/pics/post/full/probe.jpg'

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def aiter_bytes(self, chunk_size=8192):
        yield b'fake-image-bytes'


class _FakeHTTPXClient:
    """Stands in for httpx.AsyncClient in the download task."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc_info):
        return False

    async def get(self, url, headers=None, timeout=None):
        return _FakeHTTPXResponse()

    def stream(self, *args, **kwargs):
        return _FakeHTTPXStream()


class _FakeJRClient:
    """Stands in for both JoyReactor clients (auth + no-login)."""

    def __init__(self, *args, **kwargs):
        pass

    async def login(self) -> bool:
        return True

    async def get_post(self, post_id):
        return _fake_post(int(str(post_id).strip('/').split('/')[-1]))

    @staticmethod
    def _build_slug(post: Post) -> str:
        parts: list[str] = []
        if post.author and post.author.username:
            parts.append(post.author.username.replace(' ', '-'))
        for tag in post.tags:
            tag_name = tag.name.replace('#', '--').replace(' ', '-').strip()
            if tag_name:
                parts.append(tag_name)
        return '-'.join(parts)


def _patch_deps(monkeypatch) -> None:
    monkeypatch.setattr('backends.joyreactor.client.GraphQLClient', _FakeJRClient)
    monkeypatch.setattr('backends.joyreactor.graphql_no_login.JoyReactorGraphQLNoLogin', _FakeJRClient)
    monkeypatch.setattr('app.tasks.content_search.httpx.AsyncClient', _FakeHTTPXClient)


def _settings(media_dir) -> dict:
    media_dir.mkdir(parents=True, exist_ok=True)
    (media_dir / '.keep').write_text('mounted', encoding='utf-8')
    return {
        'media_dir': str(media_dir),
        'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery',
        'comics_dir': 'Comics',
        'credentials': {'joyreactor': {'username': '', 'password': ''}},
    }


# ─── Task: mode='files' ─────────────────────────────────────────────────────


async def test_files_mode_flat_no_subfolder(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    _patch_deps(monkeypatch)
    result = await bg_download_joyreactor('42', 'My Title', 'fate', _settings(tmp_path), mode='files')

    joy_dir = tmp_path / 'Downloads' / 'JoyReactor'
    assert joy_dir.is_dir()
    # Files land directly in Downloads/JoyReactor/ — no post subfolder
    files = sorted(p.name for p in joy_dir.iterdir() if p.is_file())
    assert files == ['testuser-fate-saber-42.jpg', 'testuser-fate-saber-43.png']
    assert not (joy_dir / 'metadata.json').exists()
    assert (joy_dir / 'testuser-fate-saber-42.jpg').read_bytes() == b'fake-image-bytes'
    assert result == {'ok': True, 'count': 2, 'errors': 0, 'dir': ''}


async def test_files_mode_slug_from_tags_not_title(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    _patch_deps(monkeypatch)
    # Title would slug to "my-custom-title" — the tag-derived slug must win.
    await bg_download_joyreactor('42', 'My Custom Title', '', _settings(tmp_path), mode='files')

    joy_dir = tmp_path / 'Downloads' / 'JoyReactor'
    names = sorted(p.name for p in joy_dir.iterdir() if p.is_file())
    assert 'testuser-fate-saber-42.jpg' in names
    assert 'my-custom-title-42.jpg' not in names


async def test_files_mode_empty_slug_falls_back_to_post_id(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    class _NoTagsClient(_FakeJRClient):
        @staticmethod
        def _build_slug(post: Post) -> str:
            return ''

    monkeypatch.setattr('backends.joyreactor.client.GraphQLClient', _NoTagsClient)
    monkeypatch.setattr('backends.joyreactor.graphql_no_login.JoyReactorGraphQLNoLogin', _NoTagsClient)
    monkeypatch.setattr('app.tasks.content_search.httpx.AsyncClient', _FakeHTTPXClient)

    await bg_download_joyreactor('7', '', '', _settings(tmp_path), mode='files')

    joy_dir = tmp_path / 'Downloads' / 'JoyReactor'
    names = sorted(p.name for p in joy_dir.iterdir() if p.is_file())
    assert names == ['7-7.jpg', '7-8.png']


# ─── Task: mode='set' ───────────────────────────────────────────────────────


async def test_set_mode_folder_and_metadata_json(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    _patch_deps(monkeypatch)
    result = await bg_download_joyreactor('42', 'My Title', 'fate,servant', _settings(tmp_path), mode='set')

    target_dir = tmp_path / 'Downloads' / 'JoyReactor' / 'My_Title_42'
    assert target_dir.is_dir()
    files = sorted(p.name for p in target_dir.iterdir() if p.is_file())
    assert files == ['metadata.json', 'testuser-fate-saber-42.jpg', 'testuser-fate-saber-43.png']
    assert result == {
        'ok': True,
        'count': 2,
        'errors': 0,
        'dir': str(target_dir),
    }

    meta = json.loads((target_dir / 'metadata.json').read_text(encoding='utf-8'))
    assert meta['post_id'] == '42'
    assert meta['slug'] == 'testuser-fate-saber'
    assert meta['title'] == 'My Title'
    assert meta['source'] == 'joyreactor'
    assert meta['source_id'] == '42'
    assert meta['source_url'] == 'https://joyreactor.cc/post/42'
    assert meta['tags'] == ['fate', 'saber', 'servant']
    assert meta['count'] == 2
    assert meta['files'] == ['testuser-fate-saber-42.jpg', 'testuser-fate-saber-43.png']
    assert meta['cover'] == 'testuser-fate-saber-42.jpg'
    assert meta['version'] == 1


async def test_default_mode_is_set(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    _patch_deps(monkeypatch)
    result = await bg_download_joyreactor('42', 'My Title', 'fate', _settings(tmp_path))

    target_dir = tmp_path / 'Downloads' / 'JoyReactor' / 'My_Title_42'
    assert target_dir.is_dir()
    assert (target_dir / 'metadata.json').exists()
    assert result['dir'] == str(target_dir)
    assert result['count'] == 2


async def test_invalid_mode_raises(tmp_path, monkeypatch):
    from app.tasks.content_search import bg_download_joyreactor

    _patch_deps(monkeypatch)
    with pytest.raises(ValueError, match='Invalid JoyReactor download mode'):
        await bg_download_joyreactor('42', 'T', 'fate', _settings(tmp_path), mode='bogus')


# ─── Route ──────────────────────────────────────────────────────────────────


def test_route_rejects_invalid_mode(auth_client):
    resp = auth_client.post(
        '/api/content-mgmt/search/download-joyreactor',
        json={'id': '42', 'mode': 'bogus'},
    )
    assert resp.status_code == 400
    assert resp.json()['error'] == 'invalid mode'


def test_route_passes_mode_to_task(auth_client, tmp_path, monkeypatch):
    captured = {}

    def _fake_start(task_type, fn, *args, **kwargs):
        captured['task_type'] = task_type
        captured['fn'] = fn
        captured['args'] = args
        return 'fake-task-id'

    monkeypatch.setattr('app.routes.content_search.start_background_task', _fake_start)
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / '.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(
        'app.routes.content_search.load_settings',
        lambda: {'media_dir': str(tmp_path), 'downloads_dir': 'Downloads'},
    )

    resp = auth_client.post(
        '/api/content-mgmt/search/download-joyreactor',
        json={'id': '42', 'title': 'T', 'tags': 'fate', 'mode': 'files'},
    )
    assert resp.status_code == 200
    assert resp.json()['task_id'] == 'fake-task-id'
    assert captured['task_type'] == 'joyreactor_download'
    assert captured['args'] == (
        '42',
        'T',
        'fate',
        {'media_dir': str(tmp_path), 'downloads_dir': 'Downloads'},
        'files',
    )


def test_route_defaults_mode_to_set(auth_client, tmp_path, monkeypatch):
    captured = {}

    def _fake_start(task_type, fn, *args, **kwargs):
        captured['args'] = args
        return 'fake-task-id'

    monkeypatch.setattr('app.routes.content_search.start_background_task', _fake_start)
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / '.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(
        'app.routes.content_search.load_settings',
        lambda: {'media_dir': str(tmp_path), 'downloads_dir': 'Downloads'},
    )

    resp = auth_client.post(
        '/api/content-mgmt/search/download-joyreactor',
        json={'id': '42', 'title': 'T', 'tags': 'fate'},
    )
    assert resp.status_code == 200
    assert captured['args'][4] == 'set'


def test_route_accepts_numeric_id(auth_client, tmp_path, monkeypatch):
    captured = {}

    def _fake_start(task_type, fn, *args, **kwargs):
        captured['args'] = args
        return 'fake-task-id'

    monkeypatch.setattr('app.routes.content_search.start_background_task', _fake_start)
    tmp_path.mkdir(parents=True, exist_ok=True)
    (tmp_path / '.keep').write_text('mounted', encoding='utf-8')
    monkeypatch.setattr(
        'app.routes.content_search.load_settings',
        lambda: {'media_dir': str(tmp_path), 'downloads_dir': 'Downloads'},
    )

    resp = auth_client.post(
        '/api/content-mgmt/search/download-joyreactor',
        json={'id': 3501, 'mode': 'files'},
    )
    assert resp.status_code == 200
    assert resp.json()['task_id'] == 'fake-task-id'
    assert captured['args'][0] == '3501'
