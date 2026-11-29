"""Request-path relocation must not be an unbounded walk per request.

codex-security MEDIUM (2026-11-29): the basename fallback in
``routes/media._relocate_readonly`` ran a COMPLETE ``os.walk`` over ``media_dir``
whenever path containment failed, and its only reuse control was a negative memo
keyed by the caller's basename. ``/api/thumbnail?path=no-such-<n>`` accepts a new
name per request, so an authenticated reader could force one full tree walk per
request.

The three controls under test (``routes/media.py``):

1. the negative memo is keyed by the FULL requested path in addition to the
   basename;
2. the walk is bounded by ``_RELOCATE_WALK_MAX_ENTRIES`` / ``..._MAX_SECONDS``;
3. a token bucket (``_RELOCATE_WALK_BURST`` burst, one token per
   ``_RELOCATE_WALK_REFILL_SECONDS``) meters misses. A walk that FINDS the file
   refunds its token.

Mutation: remove the bucket (walk unconditionally) → the first test goes red.
Remove the refund → the relocation test goes red. Drop the full-path memo key →
the cache test's key assertion goes red.
"""

import os

import pytest

import app.routes.media as media_routes
from app.services import media_helpers


def _reset_relocation_state():
    """Clear the shared memo and reset the bucket (module level, shared process)."""
    media_helpers._relocate_negative_cache.clear()
    media_routes._relocate_walk_tokens = float(media_routes._RELOCATE_WALK_BURST)
    media_routes._relocate_walk_refilled_at = 0.0


@pytest.fixture
def media_root(tmp_path):
    root = tmp_path / 'media'
    (root / 'Gallery').mkdir(parents=True)
    (root / 'Gallery' / 'decoy.png').write_bytes(b'\x89PNG\r\n\x1a\n')
    (root / 'Downloads').mkdir()
    (root / 'Downloads' / 'alpha.png').write_bytes(b'\x89PNG\r\n\x1a\n')
    (root / 'Downloads' / 'bravo.png').write_bytes(b'\x89PNG\r\n\x1a\n')
    _reset_relocation_state()
    yield str(root)
    _reset_relocation_state()


def _counting_walk(calls: dict):
    real_walk = os.walk

    def _walk(path, *args, **kwargs):
        calls['n'] += 1
        return real_walk(path, *args, **kwargs)

    return _walk


async def test_distinct_bogus_names_cost_at_most_the_burst(media_root, monkeypatch):
    """Six distinct missing basenames must not buy six full tree walks."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))
    # No refill inside the test: the burst is the whole budget.
    monkeypatch.setattr(media_routes, '_RELOCATE_WALK_BURST', 2)
    monkeypatch.setattr(media_routes, '_RELOCATE_WALK_REFILL_SECONDS', 3600.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_tokens', 2.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_refilled_at', 0.0)
    settings = {'media_dir': media_root}

    results = [
        await media_routes._relocate_readonly(f'no-such-name-{i}.png', settings)
        for i in range(6)
    ]

    assert results == [None] * 6
    assert calls['n'] == 2, f'{calls["n"]} walks for 6 distinct misses — the budget did not hold'


async def test_budget_refusal_walks_nothing_and_memoises_nothing(media_root, monkeypatch):
    """Past the budget: no walk, and no memo entry claiming the file is gone."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))
    monkeypatch.setattr(media_routes, '_RELOCATE_WALK_BURST', 1)
    monkeypatch.setattr(media_routes, '_RELOCATE_WALK_REFILL_SECONDS', 3600.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_tokens', 1.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_refilled_at', 0.0)
    settings = {'media_dir': media_root}

    assert await media_routes._relocate_readonly('first-miss.png', settings) is None
    assert await media_routes._relocate_readonly('second-miss.png', settings) is None

    assert calls['n'] == 1
    assert (media_root, 'full:second-miss.png') not in media_helpers._relocate_negative_cache


async def test_normal_relocation_still_resolves_and_refunds_its_token(media_root, monkeypatch):
    """A moved file is still found, and a hit does not consume budget."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))
    monkeypatch.setattr(media_routes, '_relocate_walk_tokens', 1.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_refilled_at', 0.0)
    settings = {'media_dir': media_root}

    found = await media_routes._relocate_readonly('/old/disk/bravo.png', settings)

    assert found is not None
    assert os.path.basename(found) == 'bravo.png'
    assert os.path.realpath(found).startswith(os.path.realpath(media_root) + os.sep)
    assert calls['n'] == 1
    assert media_routes._relocate_walk_tokens == pytest.approx(1.0), 'a hit consumed budget'


async def test_identical_miss_is_served_from_the_memo(media_root, monkeypatch):
    """The second identical request must not walk again, and the full path is a key."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))
    settings = {'media_dir': media_root}

    first = await media_routes._relocate_readonly('ghost.png', settings)
    second = await media_routes._relocate_readonly('ghost.png', settings)

    assert first is None and second is None
    assert calls['n'] == 1, f'os.walk ran {calls["n"]} times — the negative memo did not answer'
    assert (media_root, 'full:ghost.png') in media_helpers._relocate_negative_cache
    assert (media_root, 'ghost.png') in media_helpers._relocate_negative_cache


async def test_walk_stops_at_the_entry_cap(media_root, monkeypatch):
    """The walk itself is finite: past the entry cap the miss is answered, not hunted.

    A synthetic tree pins the cap exactly (directory order on a real filesystem
    is not a contract), and a positive control shows the same walk does find a
    name that sits inside the cap.
    """
    settings = {'media_dir': media_root}
    consumed = {'n': 0}

    def _fake_walk(_root):
        for i in range(1000):
            consumed['n'] += 1
            yield f'{media_root}/d{i}', [], [f'file-{i}.png']

    monkeypatch.setattr(os, 'walk', _fake_walk)
    monkeypatch.setattr(media_routes, '_RELOCATE_WALK_MAX_ENTRIES', 3)
    monkeypatch.setattr(media_routes, '_relocate_walk_tokens', 10.0)
    monkeypatch.setattr(media_routes, '_relocate_walk_refilled_at', 0.0)

    assert await media_routes._relocate_readonly('never-there.png', settings) is None
    assert consumed['n'] == 3, f'the bounded walk visited {consumed["n"]} directories, cap was 3'

    def _fake_walk_hit(_root):
        yield f'{media_root}/d0', [], ['other.png']
        yield f'{media_root}/d1', [], ['inside-cap.png']

    monkeypatch.setattr(os, 'walk', _fake_walk_hit)
    _reset_relocation_state()
    found = await media_routes._relocate_readonly('inside-cap.png', settings)
    assert found is not None and os.path.basename(found) == 'inside-cap.png'


async def test_no_media_dir_is_a_cheap_none(monkeypatch):
    """No media_dir configured → no walk, no budget charge."""
    calls = {'n': 0}
    monkeypatch.setattr(os, 'walk', _counting_walk(calls))

    assert await media_routes._relocate_readonly('anything.png', {}) is None
    assert calls['n'] == 0
