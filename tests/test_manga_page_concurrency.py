"""Finding (codex-security MEDIUM, 2026-11-29): WORK bound != CONCURRENCY budget.

The scan said: «``num_pages`` is treated as a work count but not as a
concurrency budget. The fallback path can manufacture the maximum number of page
URLs, and the task awaits one gather over every URL with no semaphore or global
task cap.»

`MAX_MANGA_PAGES` (2000) bounds what the task CREATES. It says nothing about how
many bodies are in flight, so the pre-fix task asked the CDN for 2000 pages in
one tick and `download_post.fetch_original` — which builds its own client per
call — opened 2000 clients and 2000 handshakes. What is pinned here:

1. The pool caps in-flight requests at `MANGA_PAGE_CONCURRENCY` and reports the
   peak it MEASURED (that number, not the constant, is the evidence).
   Mutation: drop the `async with semaphore` in
   `content_search_manga.download_pages` → `peak` becomes 200, red.
2. One page failing is one entry: the other 199 still land.
   Mutation: let the failure escape the per-job coroutine (or drop the per-page
   `except`) → `gather` raises and the batch dies with no results, red.
3. A gallery is ONE client, not one per page.
   Mutation: call `download_post.fetch_original` per page again (or construct a
   client inside the per-job coroutine) → the constructor count is 200, red.
4. The batch path keeps the single-file path's body rules: `MAX_DOWNLOAD_BYTES`
   is enforced and an oversized body leaves neither the destination nor a
   `.mvdl-*.part` temp file behind.
5. At the task level: a gallery whose page 2 fails returns `count=2, errors=1`
   and indexes exactly the two that landed.
"""

import os
from types import SimpleNamespace

import pytest

from app.services import content_search_manga as manga_svc
from app.tasks import content_search_dl_manga as task_mod

PAGES = 200


def _jobs(count=PAGES, root='/tmp/manga-probe'):
    return [(f'https://i.nhentai.net/galleries/1/{i}.jpg', f'{root}/{i}.jpg')
            for i in range(1, count + 1)]


# ── 1 + 2. The bound, and one failure is not an abort ────────────────────


async def test_peak_in_flight_is_the_semaphore_and_every_page_lands():
    live = 0
    peak = 0
    seen = []

    async def _fetch(url, dest_path):
        nonlocal live, peak
        live += 1
        peak = max(peak, live)
        seen.append(url)
        try:
            # Yield a few times so a missing semaphore would let every job open
            # before the first one closes.
            for _ in range(3):
                await manga_svc.asyncio.sleep(0)
        finally:
            live -= 1

    results, reported = await manga_svc.download_pages(
        _jobs(), settings={}, client=object(), fetch=_fetch)

    assert len(results) == PAGES
    assert all(result is None for result in results)
    assert len(seen) == PAGES, 'every page must reach the fetcher exactly once'
    assert manga_svc.MANGA_PAGE_CONCURRENCY == 6
    assert peak == manga_svc.MANGA_PAGE_CONCURRENCY, f'peak was {peak}, not the budget'
    assert reported == peak, 'the reported peak must be the MEASURED one'


async def test_one_failing_page_does_not_abort_the_rest():
    async def _fetch(url, dest_path):
        if '/7.jpg' in url:
            raise manga_svc.DownloadError('HTTP 404')

    results, _peak = await manga_svc.download_pages(
        _jobs(), settings={}, client=object(), fetch=_fetch)

    failed = [result for result in results if result is not None]
    assert len(results) == PAGES
    assert len(failed) == 1
    assert isinstance(failed[0], manga_svc.DownloadError)
    assert sum(1 for result in results if result is None) == PAGES - 1


# ── 3 + 4. One client per gallery, and the body rules still apply ─────────


class _Body:
    """One page body: the shape `_fetch_page` streams (status + bytes only)."""

    status_code = 200

    def __init__(self, chunks=(b'\x89PNG\r\n\x1a\n',)):
        self._chunks = chunks

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aiter_bytes(self, chunk_size=8192):
        for chunk in self._chunks:
            yield chunk


class _Client:
    """Counts constructions and serves every `stream()` as a page body."""

    made = 0
    chunks = (b'\x89PNG\r\n\x1a\n',)

    def __init__(self, *args, **kwargs):
        type(self).made += 1

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aclose(self):
        return None

    def stream(self, *args, **kwargs):
        return _Body(type(self).chunks)


async def test_the_batch_opens_exactly_one_client_for_the_whole_gallery(tmp_path, monkeypatch):
    _Client.made = 0
    _Client.chunks = (b'\x89PNG\r\n\x1a\n',)
    monkeypatch.setattr(manga_svc, 'httpx', SimpleNamespace(AsyncClient=_Client))

    jobs = [(url, str(tmp_path / os.path.basename(dest))) for url, dest in _jobs()]
    results, _peak = await manga_svc.download_pages(jobs, settings={})

    assert _Client.made == 1, f'{_Client.made} clients for {PAGES} pages'
    assert all(result is None for result in results)
    assert len(list(tmp_path.iterdir())) == PAGES
    assert not [name for name in os.listdir(tmp_path) if name.startswith('.mvdl-')]


async def test_an_oversized_body_leaves_neither_the_file_nor_a_temp_file(tmp_path, monkeypatch):
    """The batch path imports the single-file path's cap, it does not drop it."""
    _Client.chunks = (b'x' * 64,)
    monkeypatch.setattr(manga_svc, 'MAX_DOWNLOAD_BYTES', 16)
    monkeypatch.setattr(manga_svc, 'httpx', SimpleNamespace(AsyncClient=_Client))

    dest = tmp_path / '1.jpg'
    results, _peak = await manga_svc.download_pages(
        [('https://i.nhentai.net/galleries/1/1.jpg', str(dest))], settings={})

    assert len(results) == 1
    assert isinstance(results[0], manga_svc.DownloadError)
    assert 'too_large' in str(results[0])
    assert not dest.exists(), 'a refused body must not appear under the final name'
    assert os.listdir(tmp_path) == [], 'the dot-prefixed temp file must be gone'


# ── 5. The task reports it, and indexes what landed ──────────────────────


class _MetaResp:
    status_code = 200

    def json(self):
        return {
            'upload_date': 1_700_000_000,
            'tags': [{'name': 'a_tag', 'type': 'tag'}],
            'pages': [{'path': f'galleries/12345/{i}.jpg'} for i in (1, 2, 3)],
        }


class _TaskClient:
    """`httpx.AsyncClient` stand-in: metadata, then one page stream per body."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aclose(self):
        return None

    async def get(self, *args, **kwargs):
        return _MetaResp()

    def stream(self, method, url, *args, **kwargs):
        if '/2.jpg' in url:
            raise manga_svc.DownloadError('HTTP 500')
        return _Body()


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


async def test_the_task_counts_one_failed_page_and_indexes_the_others(tmp_path, monkeypatch):
    media = tmp_path / 'media'
    (media / 'Downloads').mkdir(parents=True)
    settings = {'media_dir': str(media), 'downloads_dir': 'Downloads', 'secret_key': 's'}
    monkeypatch.setattr(task_mod, 'load_settings', lambda: settings)
    monkeypatch.setattr(task_mod, 'get_async_session', lambda: _FakeSessionCM())
    monkeypatch.setattr(task_mod, 'httpx', SimpleNamespace(AsyncClient=_TaskClient))
    indexed = []

    async def _fake_index(**kwargs):
        indexed.append(kwargs['target_path'])

    monkeypatch.setattr(task_mod, 'index_download', _fake_index)

    res = await task_mod.bg_download_manga('177013', '12345', 3, 'Some Title', 'tag')

    assert res['ok'] is True
    assert res['count'] == 2
    assert res['errors'] == 1
    target_dir = res['dir']
    assert sorted(os.listdir(target_dir)) == ['1.jpg', '3.jpg']
    assert sorted(os.path.basename(path) for path in indexed) == ['1.jpg', '3.jpg']


@pytest.mark.parametrize('concurrency', [1, 3])
async def test_a_smaller_budget_is_actually_honoured(concurrency):
    """The bound is the ARGUMENT, not a hardcoded 6."""
    live = 0
    peak = 0

    async def _fetch(url, dest_path):
        nonlocal live, peak
        live += 1
        peak = max(peak, live)
        try:
            await manga_svc.asyncio.sleep(0)
        finally:
            live -= 1

    results, reported = await manga_svc.download_pages(
        _jobs(30), settings={}, client=object(), fetch=_fetch, concurrency=concurrency)

    assert all(result is None for result in results)
    assert peak == reported == concurrency
