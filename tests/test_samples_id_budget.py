"""Sample-id resolution: a malformed id is a 400, a miss is metered.

Third control scan (MEDIUM): the ``{sample_id}`` segment reached
``routes.samples._resolve()`` unvalidated, and a lookup miss fell back to a FULL
``find_samples()`` walk with no negative cache — one tree walk per request for
any new opaque id. A malformed id could never match anyway, so the walk was
pure waste.

Controls under test (``routes/samples.py`` + ``services/replace_original.py``):

1. ``sample_id_well_formed`` accepts EXACTLY what ``sample_id_for`` emits —
   ``sha256(path)[:16]``, 16 lowercase hex chars — and nothing else (so 32 hex,
   40 hex, uppercase and garbage are all refused) BEFORE any DB read or walk;
2. a miss is memoised per FULL id for ``_SAMPLE_MISS_TTL_SECONDS`` in an
   entry-capped memo;
3. the fallback walk is metered by a token bucket that refunds a walk which
   FINDS the preview.

Mutations: drop the shape check → the malformed-id test goes red. Remove the
token bucket (walk unconditionally) → the distinct-missing-ids test goes red.
Drop the refund → the real-id test goes red.
"""

import os
from pathlib import Path

import pytest

import app.routes.samples as samples_routes
from app import state as app_state
from app.services import replace_original as ro

#: `state.settings` is process-global and several earlier suites clear it (the
#: documented order-dependent class). The pytest media root is captured at IMPORT
#: time — collection imports every module before any test runs — and `media_root`
#: re-establishes it when a leaked clear removed the key.
_TEST_MEDIA_DIR = app_state.settings.get('media_dir', '')


@pytest.fixture
def media_root():
    """The pytest media root, restored when an earlier suite cleared settings."""
    live = app_state.settings
    restored = False
    if not live.get('media_dir') and _TEST_MEDIA_DIR:
        live['media_dir'] = _TEST_MEDIA_DIR
        restored = True
    yield Path(live['media_dir'])
    if restored:
        live.pop('media_dir', None)


def _reset_budget() -> None:
    samples_routes._sample_miss_seen.clear()
    samples_routes._sample_walk_tokens = float(samples_routes._SAMPLE_WALK_BURST)
    samples_routes._sample_walk_refilled_at = 0.0


@pytest.fixture(autouse=True)
def _fresh_sample_budget():
    """The memo and the bucket are process-global: reset them per test."""
    _reset_budget()
    yield
    _reset_budget()


def _counting_walk(calls: dict):
    real_walk = os.walk

    def _walk(path, *args, **kwargs):
        calls['n'] += 1
        return real_walk(path, *args, **kwargs)

    return _walk


def test_the_accepted_shape_is_exactly_what_the_generator_emits():
    assert ro.sample_id_well_formed(ro.sample_id_for('Downloads/sample_x.jpg'))
    assert len(ro.sample_id_for('Downloads/sample_x.jpg')) == 16
    for bad in ('a' * 32, 'a' * 40, 'A' * 16, 'a' * 15, 'a' * 17, 'a' * 16 + 'x', '', 'zzzzzzzzzzzzzzzz'):
        assert not ro.sample_id_well_formed(bad), bad


def test_malformed_id_is_a_cheap_400(auth_client, monkeypatch):
    """No `os.walk` may run for an id the generator could not have produced."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))

    for bad in ('a' * 40, 'A' * 16, 'not-an-id'):
        resp = auth_client.get(f'/api/samples/{bad}/original')
        assert resp.status_code == 400, bad
        assert resp.json()['error'] == 'invalid_sample_id'
    assert calls['n'] == 0


def test_malformed_id_is_a_cheap_400_on_every_endpoint(auth_client, monkeypatch):
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))

    assert auth_client.post('/api/samples/' + 'b' * 40 + '/iqdb').status_code == 400
    assert auth_client.post('/api/samples/' + 'b' * 40 + '/replace').status_code == 400
    assert calls['n'] == 0


async def test_distinct_missing_ids_cost_at_most_the_burst(monkeypatch):
    """N distinct well-formed-but-missing ids buy at most the budget's walks."""
    monkeypatch.setattr(samples_routes, '_SAMPLE_WALK_BURST', 2)
    monkeypatch.setattr(samples_routes, '_SAMPLE_WALK_REFILL_SECONDS', 3600.0)
    monkeypatch.setattr(samples_routes, '_sample_walk_tokens', 2.0)
    monkeypatch.setattr(samples_routes, '_sample_walk_refilled_at', 0.0)

    calls = {'n': 0}

    async def _fake_find(_settings):
        calls['n'] += 1
        return []

    monkeypatch.setattr(samples_routes, 'find_samples', _fake_find)

    for i in range(8):
        row, candidate = await samples_routes._resolve(f'{i:016x}')
        assert (row, candidate) == (None, None)
    assert calls['n'] == 2


async def test_repeating_one_miss_walks_once(monkeypatch):
    """The negative memo answers the second request for the same id."""
    calls = {'n': 0}

    async def _fake_find(_settings):
        calls['n'] += 1
        return []

    monkeypatch.setattr(samples_routes, 'find_samples', _fake_find)

    assert await samples_routes._resolve('c' * 16) == (None, None)
    assert await samples_routes._resolve('c' * 16) == (None, None)
    assert calls['n'] == 1


async def test_a_found_preview_refunds_its_walk_token(monkeypatch, media_root):
    """A walk that finds the preview is free, so the next miss still gets one."""
    monkeypatch.setattr(samples_routes, '_SAMPLE_WALK_BURST', 1)
    monkeypatch.setattr(samples_routes, '_SAMPLE_WALK_REFILL_SECONDS', 3600.0)
    monkeypatch.setattr(samples_routes, '_sample_walk_tokens', 1.0)
    monkeypatch.setattr(samples_routes, '_sample_walk_refilled_at', 0.0)

    media = media_root
    name = f'sample_{"e" * 32}.jpg'
    path = media / name
    calls = {'n': 0}
    real_find = samples_routes.find_samples

    async def _counting_find(settings):
        calls['n'] += 1
        return await real_find(settings)

    monkeypatch.setattr(samples_routes, 'find_samples', _counting_find)
    try:
        path.write_bytes(b'\xff\xd8\xff\xd9')
        row, candidate = await samples_routes._resolve(ro.sample_id_for(name))
        assert row is None
        assert candidate is not None
        assert calls['n'] == 1

        # The token came back, so a distinct miss still gets its walk.
        assert await samples_routes._resolve('d' * 16) == (None, None)
        assert calls['n'] == 2
    finally:
        path.unlink(missing_ok=True)
