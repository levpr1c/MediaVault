"""Disconnect/cancel contract for SSE source-testing streams (T5).

Both generators must re-raise ``asyncio.CancelledError`` — never swallow
cancel as a result frame — and must not emit ``complete`` on cancel.
``request.is_disconnected()`` break behavior is preserved (stub returns False
so the streams reach the fetch/dispatch awaits where cancel is injected).

Hermetic: mocked ``backend_search_tags`` + ``httpx.MockTransport`` guard
(any real request raises), shared temp DB via conftest (SELECT only).
"""

import asyncio
import inspect
import json

import httpx
import pytest

import backends
from app.services import source_testing_streams as streams


class _StubState:
    """`app.state` as the streams see it: nothing (the plugin state was deleted)."""


class _StubApp:
    state = _StubState()


class _StubRequest:
    app = _StubApp()

    async def is_disconnected(self):
        return False


@pytest.fixture
def no_network(monkeypatch):
    """Replace httpx.AsyncClient with a MockTransport client that fails closed."""
    def _handler(request):
        raise AssertionError(f'network disabled in test: {request.url}')

    def _factory(*args, **kwargs):
        kwargs.pop('transport', None)
        return httpx.AsyncClient(transport=httpx.MockTransport(_handler), timeout=10.0)

    monkeypatch.setattr(httpx, 'AsyncClient', _factory)


def _frames(chunks):
    out = []
    for chunk in chunks:
        assert chunk.startswith('data: ')
        out.append(json.loads(chunk[len('data: '):].strip()))
    return out


async def _cancelled_search(*args, **kwargs):
    raise asyncio.CancelledError()


async def test_ping_stream_reraises_cancelled(monkeypatch, no_network):
    # Given: backend search is cancelled mid-fetch
    monkeypatch.setattr(backends, 'search_tags', _cancelled_search)

    # When: consuming the SSE stream
    gen = streams.ping_stream(_StubRequest())
    chunks = []
    with pytest.raises(asyncio.CancelledError):
        async for chunk in gen:
            chunks.append(chunk)

    # Then: cancel propagated, never became a result; no complete frame
    frames = _frames(chunks)
    assert frames and frames[0].get('status') == 'started'
    assert any(f.get('status') == 'testing' for f in frames)
    assert all(f.get('status') in ('started', 'testing', 'skipped') for f in frames)
    assert not any(f.get('status') == 'complete' for f in frames)
    # Explicit re-raise envelope pins the contract: CancelledError is
    # BaseException on py3.8+, so `except Exception` already lets it through;
    # the envelope guards against future broadening to BaseException/bare except.
    assert 'except asyncio.CancelledError' in inspect.getsource(streams.ping_stream)


async def test_source_test_stream_reraises_cancelled(monkeypatch, no_network):
    # Given: step dispatch is cancelled mid-step
    async def _cancelled_step(*args, **kwargs):
        raise asyncio.CancelledError()

    monkeypatch.setattr(streams, '_step_search', _cancelled_step)

    # When: consuming the SSE stream
    gen = streams.source_test_stream(_StubRequest(), ['rule34'], ['search'])
    chunks = []
    with pytest.raises(asyncio.CancelledError):
        async for chunk in gen:
            chunks.append(chunk)

    # Then: cancel propagated, never became a step result; no terminal frames
    frames = _frames(chunks)
    assert frames and frames[0].get('status') == 'started'
    assert any(f.get('status') == 'testing' for f in frames)
    assert not any(f.get('status') in ('complete', 'source_complete', 'step_result') for f in frames)
    # Same envelope pin as above (see comment in ping test).
    assert 'except asyncio.CancelledError' in inspect.getsource(streams.source_test_stream)
