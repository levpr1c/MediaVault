"""POST /api/theme and POST /api/effects — validate, and never rebind state.

Three defects, all on the same two handlers in `routes/misc.py`:

1. REBIND (`misc.py:316`, `:328`). Both handlers did::

        s = load_settings()
        s['theme'] = data['theme']        # or apply_effects_level(s, ...)
        save_settings(s)
        _state.settings = s              # ← REBIND

   `load_settings()` returns a FRESH dict on every call (`config.py:218` returns
   `dict(_settings_cache)`, the file branch returns a freshly parsed `s`), so
   this replaced the process-wide settings object. Every module holding
   `from ..state import settings` — `routes/tagfetch.py`, `routes/admin.py`,
   `routes/dedup.py`, `services/download_original.py`, the scans — kept the OLD
   dict and went permanently stale, so the next in-place write through
   `apply_settings_update` (`settings_ops.py:175-176`) mutated the NEW object
   while the from-import holders never saw it. That is the documented 'no
   media_dir' symptom (`tests/test_misc_remediation.py:119-140` pins the correct
   in-place discipline for `POST /api/settings`; these two endpoints never got it).

2. NO VALIDATION (`misc.py:314`). `s['theme'] = data['theme']` accepted anything
   — `'neon'`, `42`, `null` — and persisted it. `/setup` has always validated
   `theme in ('dark', 'light')` (`misc.py:117`) and the shell renders off the
   stored value, so junk produced a page with no theme variables at all.
   `apply_settings_update` refuses the same value (`_THEME_MODES`), so the two
   write paths disagreed about what a theme is.

3. SUCCESS WITHOUT A WRITE (`misc.py:312`, `:324`). `POST /api/theme` with no
   `theme` key, and `POST /api/effects` with neither `effects_level` nor
   `effects`, both fell through to `return {'ok': True}` having written nothing —
   a caller cannot distinguish "switched" from "ignored".

The success shape stays `{'ok': True}` (`test_misc_remediation.py:245` asserts it
with `==`); only the "nothing was written" branch changes, from a false `ok: true`
to an explicit 400.
"""

import contextlib
import json
import os

import pytest

import app.state as _app_state
from app.config import SETTINGS_FILE


@pytest.fixture(autouse=True)
def _restore_settings():
    """Snapshot + restore settings.json AND the CONTENTS of `_state.settings`.

    `conftest.py` shares one temp settings file and one `state.settings` across
    the whole run. Restore IN PLACE (`clear` + `update`) — restoring by rebinding
    is exactly the bug under test.

    The BINDING is restored too, first. These handlers rebind
    `_app_state.settings` (the defect under test), so if that happens the object
    captured here stops being `_app_state.settings` and every later test would
    inherit the rebound object. Undo the rebind before restoring contents.
    """
    state_ref = _app_state.settings
    orig_state = dict(state_ref)
    orig_file = None
    with contextlib.suppress(FileNotFoundError), open(SETTINGS_FILE) as f:
        orig_file = f.read()
    yield
    _app_state.settings = state_ref
    state_ref.clear()
    state_ref.update(orig_state)
    if orig_file is None:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(SETTINGS_FILE)
    else:
        with open(SETTINGS_FILE, 'w') as f:
            f.write(orig_file)


def _write_settings(payload: dict) -> None:
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(payload, f)


def _read_settings() -> dict:
    with open(SETTINGS_FILE) as f:
        return json.load(f)


# ── (1) rebind ────────────────────────────────────────────────────────────


def test_theme_keeps_from_import_settings_references_live(auth_client):
    """`POST /api/theme` must refresh state.settings IN PLACE.

    `ref` stands in for `admin._settings` / `tagfetch.settings`, bound at their
    import time. Red before the fix: `_state.settings is ref` was False — a
    brand-new dict — and every holder of the old one was stale for the rest of
    the process lifetime.
    """
    _write_settings({'theme': 'dark'})
    ref = _app_state.settings

    resp = auth_client.post('/api/theme', json={'theme': 'light'})
    assert resp.status_code == 200, resp.text
    assert _app_state.settings is ref, 'settings rebound — from-import holders go stale'
    assert ref.get('theme') == 'light', 'in-place holder kept the old value'


def test_effects_keeps_from_import_settings_references_live(auth_client):
    """Same rebind defect on `POST /api/effects` (`misc.py:328`)."""
    _write_settings({'effects_level': 3, 'effects': True, 'three_bg': True})
    ref = _app_state.settings

    resp = auth_client.post('/api/effects', json={'effects_level': 1})
    assert resp.status_code == 200, resp.text
    assert _app_state.settings is ref, 'settings rebound — from-import holders go stale'
    assert ref.get('effects_level') == 1, 'in-place holder kept the old level'


def test_theme_write_is_visible_to_a_from_import_holder(auth_client):
    """The actual failure chain: theme → /api/settings → holder sees nothing.

    Reproduces the 'no media_dir' symptom end to end. A rebind by /api/theme
    makes the following in-place `apply_settings_update` write into an object
    the holder never sees, so a scan launched right after still reads the old
    `media_dir` and answers `no media dir`.
    """
    _write_settings({'media_dir': '/tmp/mv-before', 'theme': 'dark'})
    ref = _app_state.settings

    assert auth_client.post('/api/theme', json={'theme': 'light'}).status_code == 200
    resp = auth_client.post('/api/settings', json={'media_dir': '/tmp/mv-after'})
    assert resp.status_code == 200, resp.text

    assert _app_state.settings is ref, 'settings rebound by /api/theme'
    assert ref.get('media_dir') == '/tmp/mv-after', 'from-import holder missed the update'


# ── (2) validation ────────────────────────────────────────────────────────


def test_theme_refuses_an_unknown_value(auth_client):
    """Junk theme is refused, not persisted.

    Red before the fix: `s['theme'] = data['theme']` wrote `neon`, `42` and
    `null` straight into settings.json, and the shell then rendered off a value
    no stylesheet matches.
    """
    for junk in ('neon', 'DARK', 42, None, [], ''):
        _write_settings({'theme': 'dark'})
        resp = auth_client.post('/api/theme', json={'theme': junk})
        assert resp.status_code == 400, f'{junk!r} answered {resp.status_code}: {resp.text}'
        assert resp.json()['error'] == 'invalid_setting_value', resp.text
        assert _read_settings()['theme'] == 'dark', f'{junk!r} was persisted'


def test_theme_accepts_both_valid_modes(auth_client):
    """`dark` / `light` still work in both directions — no over-tightening."""
    for mode in ('light', 'dark'):
        _write_settings({'theme': 'dark'})
        resp = auth_client.post('/api/theme', json={'theme': mode})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True}
        assert _read_settings()['theme'] == mode


# ── (3) success without a write ───────────────────────────────────────────


def test_theme_without_a_theme_key_reports_instead_of_claiming_success(auth_client):
    """`POST /api/theme {}` used to answer `{'ok': True}` having written nothing."""
    _write_settings({'theme': 'dark'})
    resp = auth_client.post('/api/theme', json={})
    assert resp.status_code == 400, f'claimed success without a write: {resp.status_code} {resp.text}'
    assert _read_settings()['theme'] == 'dark'


def test_effects_without_a_level_key_reports_instead_of_claiming_success(auth_client):
    """`POST /api/effects {}` used to answer `{'ok': True}` having written nothing."""
    _write_settings({'effects_level': 3, 'effects': True, 'three_bg': True})
    resp = auth_client.post('/api/effects', json={})
    assert resp.status_code == 400, f'claimed success without a write: {resp.status_code} {resp.text}'
    saved = _read_settings()
    assert saved['effects_level'] == 3, 'level changed on an empty payload'


def test_effects_persists_the_level_and_its_derived_bools(auth_client):
    """The happy path: level + the `effects`/`three_bg` derivations all land."""
    _write_settings({'effects_level': 3, 'effects': True, 'three_bg': True})
    resp = auth_client.post('/api/effects', json={'effects_level': 1})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True}
    saved = _read_settings()
    assert saved['effects_level'] == 1
    assert saved['effects'] is False, 'derived bool not recomputed'
    assert saved['three_bg'] is False, 'derived bool not recomputed'


def test_effects_clamps_out_of_range_levels(auth_client):
    """`-5` / `9` clamp to 0 / 3 rather than being stored raw."""
    for raw, expected in ((-5, 0), (9, 3)):
        _write_settings({'effects_level': 3, 'effects': True, 'three_bg': True})
        resp = auth_client.post('/api/effects', json={'effects_level': raw})
        assert resp.status_code == 200, resp.text
        assert _read_settings()['effects_level'] == expected, f'{raw} не зажат'
