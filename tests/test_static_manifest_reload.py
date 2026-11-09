"""The anonymous `dist/` allow-list follows the build manifest without a restart.

`app.static_cache.prelogin_assets()` caches the exact path set from
`dist/prelogin-assets.json`. `bun run build` rewrites every content hash, so a
cache filled once per process named files that no longer existed: the new portal
chunks were not in the set, the gate answered 404 for all of them and `/login`
rendered an EMPTY body — no form, no server error, only `Failed to load
resource: 404` in the console. Restarting the server was the only cure.

The fix stats the manifest (`mtime_ns` + size) and re-reads it when it moved, at
most once per TTL, so a rebuild is picked up while the server keeps running.

Cases:
  * a changed manifest replaces the set after the TTL (new entry served, old one
    gated) — the rebuild case, and the one that must never regress;
  * a corrupt / empty / deleted manifest keeps the PREVIOUS set: a stale list is
    safer than `frozenset()`, which would switch on the `dist/portal/` fallback
    prefix and re-open everything under it;
  * the same reload seen over HTTP: an on-disk admin chunk is 404 anonymous with
    a stale manifest and 200 anonymous once the manifest lists it, with no
    server restart in between.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from starlette.testclient import TestClient

DIST_DIR = Path(__file__).resolve().parents[1] / 'static' / 'dist'

# Fake but well-shaped chunk names: the gate is a string match, so the file does
# not have to exist for the predicate cases (`_FALLBACK_DIST_PREFIXES` and the
# exact set are both pure path logic).
OLD_ASSET = '/static/dist/assets/Chunk-AAAAAAAA.js'
NEW_ASSET = '/static/dist/assets/Chunk-BBBBBBBB.js'
# Never in a manifest this suite writes; used to prove the gate is still shut.
GATED_ASSET = '/static/dist/assets/AccessView-deadbeef.js'

# Past whatever TTL the test set, not a fixed production wait.
_WAIT = 0.1


def _write_manifest(path: Path, files: list[str]) -> None:
    path.write_text(json.dumps({'files': files}), encoding='utf-8')


@pytest.fixture
def manifest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A throwaway manifest + a 50 ms TTL, with the module state restored after.

    `monkeypatch` reverts the path and the TTL, but not the cached set, so the
    cache is dropped again in teardown — otherwise every later test in the
    session would run against this file's contents.
    """
    from app import static_cache

    path = tmp_path / 'prelogin-assets.json'
    monkeypatch.setattr(static_cache, 'PRELIGN_ASSETS_MANIFEST', str(path))
    monkeypatch.setattr(static_cache, '_MANIFEST_TTL_SECONDS', 0.05)
    static_cache.reload_prelogin_assets()
    try:
        yield path
    finally:
        monkeypatch.undo()
        static_cache.reload_prelogin_assets()


def test_manifest_change_is_picked_up_after_the_ttl(manifest: Path) -> None:
    """A rebuild's new hashes become servable without restarting the server."""
    from app import static_cache

    _write_manifest(manifest, [OLD_ASSET])
    static_cache.reload_prelogin_assets()
    assert static_cache.static_allowed_unauthenticated(OLD_ASSET), 'manifest not read'
    assert not static_cache.static_allowed_unauthenticated(NEW_ASSET)

    # The rebuild: same file, new content hashes, different size.
    _write_manifest(manifest, [NEW_ASSET])
    assert not static_cache.static_allowed_unauthenticated(NEW_ASSET), (
        'the TTL window has not elapsed yet — this request is still served from'
        ' the cached set, which is the whole point of the throttle'
    )

    time.sleep(_WAIT)
    assert static_cache.static_allowed_unauthenticated(NEW_ASSET), (
        'new manifest entry still gated after the TTL — a rebuild needs a restart again'
    )
    assert not static_cache.static_allowed_unauthenticated(OLD_ASSET), (
        'the previous build is still anonymous — the set was merged instead of replaced'
    )


@pytest.mark.parametrize('damage', ['corrupt', 'empty', 'deleted'])
def test_unreadable_manifest_keeps_the_previous_set(manifest: Path, damage: str) -> None:
    """Never fail open: a broken manifest keeps the set it already had.

    Falling back to `frozenset()` would be worse than being stale — the gate
    then serves every path under `dist/portal/` by prefix, which is exactly the
    "hide the door, open the walls" regression the exact-path set exists to stop.
    """
    from app import static_cache

    _write_manifest(manifest, [OLD_ASSET])
    static_cache.reload_prelogin_assets()
    assert static_cache.static_allowed_unauthenticated(OLD_ASSET)

    if damage == 'corrupt':
        manifest.write_text('{"files": [', encoding='utf-8')  # a half-written build
    elif damage == 'empty':
        _write_manifest(manifest, [])
    else:
        manifest.unlink()

    time.sleep(_WAIT)
    assert static_cache.static_allowed_unauthenticated(OLD_ASSET), (
        f'{damage} manifest dropped the previous set — the reload failed open'
    )
    assert not static_cache.static_allowed_unauthenticated(GATED_ASSET), (
        f'{damage} manifest let an admin chunk through'
    )
    if damage == 'deleted':
        # That the fallback prefix did NOT switch on is the sharp version of the
        # check: `not exact` is what activates it.
        assert not static_cache.static_allowed_unauthenticated('/static/dist/portal/assets/portal.js'), (
            'deleted manifest degraded to the dist/portal/ fallback instead of keeping the last known set'
        )


def test_gate_serves_a_new_manifest_entry_without_restarting(
    app, manifest: Path,
) -> None:
    """HTTP-level proof: anonymous 404 → anonymous 200 with no app rebuild.

    Uses a real admin chunk already on disk (never anonymous), so the 200 can
    only come from the reloaded manifest. `TestClient(app)` is bare on purpose:
    the `client` fixture carries no session either, but this keeps the anonymous
    direction explicit.
    """
    if not DIST_DIR.is_dir():
        pytest.skip('dist/ not built (run `bun run build`)')
    target = next(iter(sorted(DIST_DIR.rglob('AccessView-*.js'))), None)
    if target is None:
        pytest.skip('no AccessView chunk on disk (this build produced none)')
    url = '/static/dist/' + target.relative_to(DIST_DIR).as_posix()

    _write_manifest(manifest, ['/static/dist/shell/boot.js'])
    from app import static_cache

    static_cache.reload_prelogin_assets()

    with TestClient(app) as c:
        assert c.get(url).status_code == 404, f'{url} must be gated while the manifest omits it'
        _write_manifest(manifest, ['/static/dist/shell/boot.js', url])
        time.sleep(_WAIT)
        served = c.get(url)
    assert served.status_code == 200, (
        f'{url}: expected 200 after the manifest reload, got {served.status_code}'
    )
