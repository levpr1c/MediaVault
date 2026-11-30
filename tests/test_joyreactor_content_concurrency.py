"""Finding (codex-security MEDIUM, 2026-11-30): the JoyReactor post is a queue.

The scan said: «The JoyReactor task treats the remote `contents` list as its work
queue and translates every entry into a simultaneous download. The shared helper
creates a client per entry while only the byte cap bounds each one.»

`bg_download_joyreactor` used to build one `fetch_original` coroutine per entry
and `asyncio.gather` all of them. `fetch_original` opens its OWN
`httpx.AsyncClient` per call, so a 200-item post opened 200 clients and 200
TCP/TLS handshakes, with no semaphore and no aggregate budget.

What is pinned here:

1. The pool caps in-flight bodies at `JOYREACTOR_CONTENT_CONCURRENCY` and reports
   the peak it MEASURED.
   Mutation: drop `async with semaphore` in
   `content_search_manga.download_pages` → peak becomes 200, red.
2. A post is ONE client, not one per entry.
   Mutation: build the client inside the per-item closure → the constructor count
   is 200, red.
3. The remote list is capped before the gather (`MAX_JOYREACTOR_CONTENTS`).
   Mutation: remove the slice → a 250-item post creates 250 files/rows, red.
4. One failed item is one entry: the other 199 still land.
   Mutation: let the failure escape the per-item coroutine → gather raises and
   the batch dies with no results, red.
5. The aggregate byte budget refuses the rest of the post once it is spent.
   Mutation: drop the `budget.consume` check → the post writes past the budget,
   red.
"""

import asyncio
from types import SimpleNamespace

from app.services import content_search_joyreactor as jr_svc
from app.services.download_post import DownloadError
from app.tasks import content_search_dl_joyreactor as task_mod

CONTENTS = 200


def _details(count=CONTENTS):
    contents = [
        SimpleNamespace(
            url=f'https://img.joyreactor.cc/pics/post/full/testuser-{i}.jpg',
            content_type='image',
        )
        for i in range(count)
    ]
    return SimpleNamespace(
        post=SimpleNamespace(
            numeric_id=42,
            title='T',
            tags=[],
            created_at=None,
        ),
        contents=contents,
    )


class _FakeJRClient:
    def __init__(self, details):
        self._details = details

    async def get_post(self, post_id):
        return self._details

    @staticmethod
    def _build_slug(post):
        return 'probe'


class _CountingClient:
    """Counts `httpx.AsyncClient` constructions for the whole post."""

    made = 0

    def __init__(self, *args, **kwargs):
        type(self).made += 1

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def aclose(self):
        return None


def _settings(tmp_path):
    media = tmp_path / 'media'
    (media / 'Downloads').mkdir(parents=True)
    (media / '.keep').write_text('mounted', encoding='utf-8')
    return {
        'media_dir': str(media),
        'downloads_dir': 'Downloads',
        'credentials': {'joyreactor': {'username': '', 'password': ''}},
    }


def _patch(monkeypatch, details, fetch):
    _CountingClient.made = 0
    monkeypatch.setattr(jr_svc, 'httpx', SimpleNamespace(AsyncClient=_CountingClient))
    monkeypatch.setattr(jr_svc, '_fetch_page', fetch)
    monkeypatch.setattr(task_mod, 'get_joyreactor_client', lambda _s: _async(_FakeJRClient(details)))

    indexed = []

    async def _index(**kwargs):
        indexed.append(kwargs['target_path'])

    monkeypatch.setattr(task_mod, 'index_download', _index)
    return indexed


async def _async(value):
    return value


async def test_peak_in_flight_is_the_bound_and_every_content_lands(tmp_path, monkeypatch):
    live = 0
    peak = 0
    seen = []

    async def _fetch(client, url, dest_path):
        nonlocal live, peak
        live += 1
        peak = max(peak, live)
        seen.append(url)
        try:
            # Yield a few times so a missing semaphore would let every job open
            # before the first one closes.
            for _ in range(3):
                await asyncio.sleep(0)
            with open(dest_path, 'wb') as handle:
                handle.write(b'body')
            return 4
        finally:
            live -= 1

    indexed = _patch(monkeypatch, _details(), _fetch)
    result = await task_mod.bg_download_joyreactor('42', 'T', 'fate', _settings(tmp_path), mode='files')

    assert jr_svc.JOYREACTOR_CONTENT_CONCURRENCY == 6
    assert peak == jr_svc.JOYREACTOR_CONTENT_CONCURRENCY, f'peak was {peak}, not the budget'
    assert len(seen) == CONTENTS, 'every content must reach the fetcher exactly once'
    assert result['count'] == CONTENTS
    assert result['errors'] == 0
    assert len(indexed) == CONTENTS
    assert _CountingClient.made == 1, f'{_CountingClient.made} clients for one post'


async def test_one_failed_content_does_not_abort_the_rest(tmp_path, monkeypatch):
    async def _fetch(client, url, dest_path):
        if url.endswith('testuser-7.jpg'):
            raise DownloadError('HTTP 500')
        with open(dest_path, 'wb') as handle:
            handle.write(b'body')
        return 4

    indexed = _patch(monkeypatch, _details(), _fetch)
    result = await task_mod.bg_download_joyreactor('42', 'T', 'fate', _settings(tmp_path), mode='files')

    assert result['count'] == CONTENTS - 1
    assert result['errors'] == 1
    assert len(indexed) == CONTENTS - 1


async def test_the_remote_list_is_capped_before_the_gather(tmp_path, monkeypatch):
    async def _fetch(client, url, dest_path):
        with open(dest_path, 'wb') as handle:
            handle.write(b'body')
        return 4

    indexed = _patch(monkeypatch, _details(CONTENTS + 50), _fetch)
    result = await task_mod.bg_download_joyreactor('42', 'T', 'fate', _settings(tmp_path), mode='files')

    assert jr_svc.MAX_JOYREACTOR_CONTENTS == 200
    assert result['count'] == jr_svc.MAX_JOYREACTOR_CONTENTS
    assert len(indexed) == jr_svc.MAX_JOYREACTOR_CONTENTS


async def test_the_aggregate_byte_budget_stops_the_rest_of_the_post(tmp_path, monkeypatch):
    # 10 bodies × 4 bytes against a 12-byte budget: exactly three fit, the rest
    # are refused before their body starts.
    monkeypatch.setattr(jr_svc, 'MAX_JOYREACTOR_TOTAL_BYTES', 12)

    async def _fetch(client, url, dest_path):
        with open(dest_path, 'wb') as handle:
            handle.write(b'body')
        return 4

    indexed = _patch(monkeypatch, _details(10), _fetch)
    result = await task_mod.bg_download_joyreactor('42', 'T', 'fate', _settings(tmp_path), mode='files')

    assert result['count'] == 3
    assert result['errors'] == 7
    assert len(indexed) == 3
