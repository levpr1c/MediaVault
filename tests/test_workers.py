"""Tests for src/app/services/workers.py (ProcessPoolExecutor pool + async wrappers).

Covers the lazy pool init/shutdown lifecycle and the async wrappers that
fan out CPU-bound work to the pool. Heavy deps (PIL, ffmpeg, real process
spawning) are mocked — we never create a real ProcessPoolExecutor here.
"""

import asyncio
from concurrent.futures import Future

from app.services import workers


class _FakeExecutor:
    """Minimal ProcessPoolExecutor stand-in: records submissions and runs
    the callable synchronously, returning an already-resolved Future."""

    def __init__(self):
        self.submitted = []
        self.shutdown_calls = []

    def submit(self, fn, *args, **kwargs):
        self.submitted.append((fn, args, kwargs))
        fut = Future()
        fut.set_result(fn(*args, **kwargs))
        return fut

    def shutdown(self, wait=True):
        self.shutdown_calls.append(wait)


# ── Pool lifecycle ───────────────────────────────────────────────────────


def test_get_pool_lazy_init(monkeypatch):
    """get_pool() creates a ProcessPoolExecutor on first call and returns
    the SAME instance on subsequent calls (lazy singleton)."""
    monkeypatch.setattr(workers, '_pool', None)
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, 'ProcessPoolExecutor', lambda **kw: fake)

    pool1 = workers.get_pool()
    pool2 = workers.get_pool()

    assert pool1 is fake
    assert pool2 is fake
    assert workers._pool is fake


def test_get_pool_returns_existing(monkeypatch):
    """get_pool() returns the existing pool without re-creating it."""
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, '_pool', fake)
    created = []

    def _ctor(**kw):
        created.append(kw)
        return _FakeExecutor()

    monkeypatch.setattr(workers, 'ProcessPoolExecutor', _ctor)

    assert workers.get_pool() is fake
    assert created == []


def test_shutdown_pool_resets(monkeypatch):
    """shutdown_pool() calls shutdown() on the pool and resets _pool to None."""
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, '_pool', fake)

    workers.shutdown_pool(wait=True)

    assert fake.shutdown_calls == [True]
    assert workers._pool is None


def test_shutdown_pool_noop_when_none(monkeypatch):
    """shutdown_pool() is a no-op when no pool exists."""
    monkeypatch.setattr(workers, '_pool', None)
    workers.shutdown_pool(wait=False)  # must not raise
    assert workers._pool is None


# ── Async wrappers ───────────────────────────────────────────────────────


def test_generate_thumbnail_async_runs_in_pool(monkeypatch):
    """generate_thumbnail_async() submits _generate_thumbnail_sync to the
    pool with the filepath and returns its bytes result."""
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, 'get_pool', lambda: fake)
    monkeypatch.setattr(
        workers, '_generate_thumbnail_sync', lambda path: b'thumb-bytes'
    )

    result = asyncio.run(workers.generate_thumbnail_async('/media/img.jpg'))

    assert result == b'thumb-bytes'
    assert len(fake.submitted) == 1
    fn, args, _ = fake.submitted[0]
    assert fn is workers._generate_thumbnail_sync
    assert args == ('/media/img.jpg',)


def test_generate_thumbnail_async_none_result(monkeypatch):
    """generate_thumbnail_async() propagates a None result (failed thumb)."""
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, 'get_pool', lambda: fake)
    monkeypatch.setattr(workers, '_generate_thumbnail_sync', lambda path: None)

    result = asyncio.run(workers.generate_thumbnail_async('/media/bad.mp4'))

    assert result is None


def test_compute_phash_async_runs_in_pool(monkeypatch):
    """compute_phash_async() submits _compute_phash_sync to the pool."""
    fake = _FakeExecutor()
    monkeypatch.setattr(workers, 'get_pool', lambda: fake)
    monkeypatch.setattr(workers, '_compute_phash_sync', lambda path: 'a' * 16)

    result = asyncio.run(workers.compute_phash_async('/media/img.png'))

    assert result == 'a' * 16
    assert len(fake.submitted) == 1
    fn, args, _ = fake.submitted[0]
    assert fn is workers._compute_phash_sync
    assert args == ('/media/img.png',)


def test_scan_directory_async_uses_to_thread(monkeypatch):
    """scan_directory_async() delegates to _scan_directory_sync via a thread."""
    captured = {}

    def _fake_sync(media_dir):
        captured['media_dir'] = media_dir
        return {'a.jpg', 'b.png'}

    monkeypatch.setattr(workers, '_scan_directory_sync', _fake_sync)

    result = asyncio.run(workers.scan_directory_async('/media'))

    assert result == {'a.jpg', 'b.png'}
    assert captured['media_dir'] == '/media'


def test_rehash_file_async_uses_to_thread(monkeypatch):
    """rehash_file_async() delegates to _rehash_file_sync via a thread."""
    monkeypatch.setattr(workers, '_rehash_file_sync', lambda path: 'd' * 16)

    result = asyncio.run(workers.rehash_file_async('/media/img.png'))

    assert result == 'd' * 16
