"""SSRF gate on the LIVE content-search download task (`bg_download_file`).

`POST /api/content-mgmt/search/download-async` takes `url` straight out of the
request body and hands it to `tasks.content_search_dl_file.bg_download_file`.
That task used to pass `validate_url=False`, so nothing except the
`require_server_download()` permission stood between a user and an arbitrary
server-side GET: loopback, RFC1918, link-local and the cloud-metadata address
all reached `httpx`, the body was written under `media_dir`, and the same user
read it back through `/api/media`. The two sibling paths
(`services/download_original` and `tasks/new_feed_download`) already asked the
guard; this module pins the third one and the way its refusal is reported.

No resolver is needed: every refused target is an IP LITERAL (the gate resolves
numeric hosts syntactically) and the allowed one is a public literal, so the
real `socket.getaddrinfo` runs offline. HTTP is `httpx.MockTransport`, as
everywhere else in this suite.
"""

import sqlite3

import httpx
import pytest

from app.config import _DB_PATH

_REAL_ASYNC_CLIENT = httpx.AsyncClient

#: Bodies are refused by the gate itself — none of these may be resolved through
#: a network request, they are refused on the address family alone.
_REFUSED_URLS = [
    'http://127.0.0.1:8000/x.png',              # loopback
    'http://10.0.0.1/x.png',                    # RFC1918
    'http://169.254.169.254/latest/meta-data/',  # link-local / cloud metadata
]

_PUBLIC_URL = 'http://93.184.216.34/csdl_public.png'
_PUBLIC_NAME = 'csdl_public.png'


def _purge_rows() -> None:
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute("DELETE FROM files WHERE name LIKE 'csdl_%'")
        conn.commit()


@pytest.fixture(autouse=True)
def _clean_rows():
    _purge_rows()
    yield
    _purge_rows()


@pytest.fixture
def settings(tmp_path, monkeypatch):
    """Point the task at a mounted temp library (its own `load_settings`)."""
    from app.tasks import content_search_dl_file as task

    tmp_path.joinpath('.keep').write_text('mounted', encoding='utf-8')
    values = {
        'media_dir': str(tmp_path),
        'downloads_dir': 'Downloads',
        'gallery_dir': 'Gallery',
        'comics_dir': 'Comics',
    }
    monkeypatch.setattr(task, 'load_settings', lambda: values)
    return values


@pytest.fixture
def no_http(monkeypatch):
    """Fail loudly if the task constructs a client for a refused URL."""
    from app.services import download_post as shared

    opened: list[tuple] = []

    def _client(*args, **kwargs):
        opened.append((args, kwargs))
        raise AssertionError('httpx.AsyncClient built for a URL the gate refused')

    monkeypatch.setattr(shared.httpx, 'AsyncClient', _client)
    return opened


def _written_files(root) -> list[str]:
    return sorted(
        str(p.relative_to(root))
        for p in root.rglob('*')
        if p.is_file() and p.name != '.keep'
    )


# ── The gate is asked BEFORE the request ─────────────────────────────────


@pytest.mark.parametrize('url', _REFUSED_URLS)
async def test_refused_before_any_request(url, settings, no_http, tmp_path):
    """Loopback / RFC1918 / metadata are refused with zero outbound calls."""
    from app.tasks.content_search_dl_file import bg_download_file

    res = await bg_download_file(url, 'danbooru', '', {})

    assert res == {'error': 'blocked_url'}
    assert no_http == []
    assert _written_files(tmp_path) == []


async def test_refusal_is_reported_as_a_failed_task(settings, no_http):
    """The page polls status+message: a refusal must land there, not as success."""
    from app import state as app_state
    from app.tasks.content_search_dl_file import bg_download_file
    from app.tasks.content_search_manager import download_tasks, start_background_task

    before = set(app_state._bg_tasks)
    task_id = start_background_task('single', bg_download_file, _REFUSED_URLS[0], 'danbooru', '', {})
    spawned = set(app_state._bg_tasks) - before
    assert len(spawned) == 1
    try:
        await spawned.pop()
        status = download_tasks[task_id]
        assert status['status'] == 'failed'
        assert status['message'] == 'blocked_url'
        assert status['result_data'] is None
    finally:
        download_tasks.pop(task_id, None)


# ── A public URL still downloads ─────────────────────────────────────────


async def test_public_url_still_downloads(settings, monkeypatch, tmp_path):
    """The gate must not become a blanket refusal: a public literal gets through."""
    from app.services import download_post as shared
    from app.tasks.content_search_dl_file import bg_download_file

    seen: list[str] = []

    def handler(request):
        seen.append(str(request.url))
        return httpx.Response(200, content=b'csdl-public-bytes')

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        shared.httpx, 'AsyncClient', lambda *a, **k: _REAL_ASYNC_CLIENT(transport=transport),
    )

    res = await bg_download_file(_PUBLIC_URL, 'danbooru', '', {})

    assert seen == [_PUBLIC_URL]
    assert res['exists'] is False
    downloaded = tmp_path / 'Downloads' / 'Danbooru' / _PUBLIC_NAME
    assert res['path'] == str(downloaded)
    assert downloaded.read_bytes() == b'csdl-public-bytes'


# ── The route's gate is untouched ────────────────────────────────────────


def test_download_async_still_requires_authentication(client):
    """Anonymous → 401 from `require_server_download()` (never a task)."""
    resp = client.post(
        '/api/content-mgmt/search/download-async',
        json={'url': _REFUSED_URLS[0], 'source': 'danbooru'},
    )
    assert resp.status_code == 401


def test_download_async_still_denies_a_role_without_server_download(user_client):
    """`regular` is not in `download_server_roles` → 403 before any task starts."""
    resp = user_client.post(
        '/api/content-mgmt/search/download-async',
        json={'url': _REFUSED_URLS[0], 'source': 'danbooru'},
    )
    assert resp.status_code == 403
    assert 'forbidden' in resp.text


def test_download_async_still_spawns_the_live_task(auth_client, monkeypatch):
    """Admin still gets a task_id for the SAME coroutine — the path under test."""
    from app.routes import content_search as route
    from app.tasks.content_search_dl_file import bg_download_file

    calls: list[dict] = []

    def _fake(task_type, fn, *args, **kwargs):
        calls.append({'type': task_type, 'fn': fn, 'args': args, 'kwargs': kwargs})
        return 'csdl-task-id'

    monkeypatch.setattr(route, 'start_background_task', _fake)
    resp = auth_client.post(
        '/api/content-mgmt/search/download-async',
        json={'url': _REFUSED_URLS[0], 'source': 'danbooru'},
    )

    assert resp.status_code == 200
    assert resp.json() == {'task_id': 'csdl-task-id'}
    assert len(calls) == 1
    assert calls[0]['fn'] is bg_download_file
    assert calls[0]['args'][0] == _REFUSED_URLS[0]
