"""Regen-stream disconnect hardening (T6, Wave 1).

Verifies that the SSE generator inside
``api_regen_thumbnails_stream`` (src/app/routes/db_mgmt.py) re-raises
``asyncio.CancelledError`` on client disconnect instead of swallowing it,
while still resetting the ``running`` flag.

TDD: RED before the envelope fix (no CancelledError handler in the
generator source), GREEN after.

No network: thumbnail work is mocked (nonexistent media path takes the
SKIP branch, ``_get_thumbnail`` is never reached). No real DB writes:
``get_async_session`` is stubbed; the shared temp-DB is untouched
(never DROP TABLE).
"""

import asyncio
import inspect
import re
from types import SimpleNamespace

import pytest

from app import state as _state
from app.routes import db_mgmt


class _FakeResult:
    def fetchall(self):  # noqa: D102
        return [('ghost-regen-t6.jpg',)]


class _FakeSession:
    """Minimal async-CM stub for ``get_async_session()``."""

    async def __aenter__(self):  # noqa: D105
        return self

    async def __aexit__(self, *exc):  # noqa: D105
        return False

    async def execute(self, *args, **kwargs):  # noqa: ARG002, D102
        return _FakeResult()

    async def commit(self):  # noqa: D102
        return None


def _stub_session_factory():
    return _FakeSession()


async def test_regen_generate_reraises_cancelled(monkeypatch):
    """Given: regen stream suspended at the first SSE frame.

    When: the client disconnects (CancelledError thrown into the generator).
    Then: CancelledError propagates (not swallowed / not converted to an
    ``error`` frame), ``running`` is reset to False, the user-cancel
    ``cancelled`` frame path is untouched, and the source carries an
    explicit ``except ... CancelledError: ... raise`` envelope.
    """
    # ── Given: stubbed settings/session, idle progress state ──────────
    monkeypatch.setattr(db_mgmt, '_load_settings', lambda: {'media_dir': ''})
    monkeypatch.setattr(db_mgmt, 'get_async_session', _stub_session_factory)

    saved_progress = dict(_state.thumb_regen_progress)
    saved_cancel = _state.thumb_regen_cancel
    _state.thumb_regen_progress['running'] = False
    try:
        # The stream requires the one-time token minted by POST .../start (the
        # endpoint must not be reachable by a bare cross-site GET), and the token
        # is bound to the session's user_id — so the test needs a request-shaped
        # object and a token for that owner. Before the split this call passed
        # `request=None`, which is exactly what a GET-with-write used to allow.
        request = SimpleNamespace(session={'user_id': 7})
        token = db_mgmt._mint_regen_stream_token(7)
        resp = await db_mgmt.api_regen_thumbnails_stream(
            request=request, token=token, user={'username': 'admin', 'role': 'admin'}
        )
        it = resp.body_iterator
        try:
            first = await it.__anext__()
            assert '"start"' in first

            # ── When: disconnect mid-stream ──
            with pytest.raises(asyncio.CancelledError):
                await it.athrow(asyncio.CancelledError())
        finally:
            with __import__('contextlib').suppress(Exception):
                await it.aclose()

        # ── Then: state reset, no swallowed cancel ──
        assert _state.thumb_regen_progress['running'] is False

        # ── Then: explicit re-raise envelope present in source ──
        # (this assertion is the RED gate: fails before the fix because
        # the generator only has ``except GeneratorExit: pass``)
        src = inspect.getsource(db_mgmt.api_regen_thumbnails_stream)
        assert re.search(
            r'except\s+(?:asyncio\.)?CancelledError\s*:.*?raise',
            src,
            re.DOTALL,
        ), 'generate() must carry an explicit CancelledError re-raise envelope'
        # GeneratorExit cleanup + user-cancel frame + finally reset kept
        assert 'GeneratorExit' in src
        assert '"cancelled"' in src or "'cancelled'" in src
        assert "'running'" in src or '"running"' in src
    finally:
        _state.thumb_regen_progress.clear()
        _state.thumb_regen_progress.update(saved_progress)
        _state.thumb_regen_cancel = saved_cancel
