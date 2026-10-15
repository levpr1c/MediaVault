"""POST /api/settings must REPORT a value it refused to store.

The defect this file locks down
-------------------------------
`apply_settings_update` (`services/settings_ops.py:115`) is the ONLY mutation
path for persisted settings. Before this fix it had two opposite failure modes,
both of which end with the caller unable to tell whether the write happened:

(1) SILENT DROP. `show_gallery_tags` was made tri-state
    (`bool | 'card' | 'simple' | 'below'`), so it needed a normaliser
    (`settings_ops.py:52-65`). The normaliser returns `None` for "rejected", and
    the write site was::

        style = normalize_gallery_tag_style(data[k])
        if style is not None:
            s[k] = style

    So `{'show_gallery_tags': 'CARD'}`, `None`, `1`, `'nonsense'` were refused,
    the old value stayed on disk — and the function still returned
    `{'ok': True, 'scan_needed': False}`. HTTP 200 + `ok: true` for a write that
    did not happen. The caller learns nothing.

(2) BATCH ABORT. The sibling keys were coerced inline with no guard::

        s['metrics_snapshot_interval_sec'] = max(30, int(data[...]))
        s['metrics_retention_days']       = max(1,  int(data[...]))
        s['media_dir']                    = os.path.expanduser(data['media_dir'])

    `int('abc')` / `int(None)` / `os.path.expanduser(123)` all raise, and they
    raise ABOVE `save_settings(s)` (`:162`). One bad key therefore wiped out the
    ENTIRE payload: `theme`, `show_gallery_tags` and every other valid key were
    never written, and the caller got an opaque 500 `internal_error` that names
    nothing. That is the "an unrelated setting looks unsaved" symptom.

The contract these tests pin
----------------------------
* a REFUSED value is named back to the caller — never `ok: true`;
* a refused value does NOT sink the valid keys beside it in the same payload —
  they are applied, and the response says which ones;
* a refusal is a CLIENT error (400), not a 500, and the body names the key;
* a clean payload keeps the historical success shape
  `{'ok': True, 'scan_needed': bool}` byte for byte, because
  `tests/test_settings_show_gallery_tags.py:89,266` assert it with `==` and the
  frontend reads `ok`.

The report rides on a `JSONResponse`, not on a new field of
`schemas.SettingsUpdateResult`: that model is `ok` + `scan_needed` only, and
FastAPI strips undeclared keys through `response_model`. Widening the model for
a report field would be a shared-file change for no benefit — a `Response`
instance bypasses serialisation, which is the idiom `categories_post` and
`save_file` already use.
"""

import contextlib
import json
import os

import pytest

import app.state as _app_state
from app.config import SETTINGS_FILE


@pytest.fixture(autouse=True)
def _restore_settings():
    """Snapshot + restore settings.json AND the contents of `_state.settings`.

    The suite shares one temp settings file and one `state.settings`
    (`conftest.py:34,49-50`) and `POST /api/settings` rewrites the file whole.
    Restoring IN PLACE (`clear` + `update`), never by rebinding: many modules
    hold `from ..state import settings`, so a rebind would leave them pointing
    at stale content — the known cause of the order-dependent auto_scan
    failures.
    """
    state_ref = _app_state.settings
    orig_state = dict(state_ref)
    orig_file = None
    with contextlib.suppress(FileNotFoundError), open(SETTINGS_FILE) as f:
        orig_file = f.read()
    yield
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


# ── (1) silent drop → reported ────────────────────────────────────────────


def test_rejected_gallery_tag_style_is_named_back_to_the_caller(auth_client):
    """A refused `show_gallery_tags` must not answer 200 `{'ok': True}`.

    Red before the fix: 200 with `ok: true` while settings.json kept the old
    value. The whole point is the RESPONSE — the stored value was already
    correct (that is what `test_settings_show_gallery_tags.py` checks); the
    missing half is that the caller is never told.
    """
    _write_settings({'show_gallery_tags': 'card'})

    resp = auth_client.post('/api/settings', json={'show_gallery_tags': 'CARD'})

    assert resp.status_code == 400, f'refused value answered {resp.status_code}: {resp.text}'
    body = resp.json()
    assert body['error'] == 'invalid_setting_value'
    assert 'show_gallery_tags' in body['rejected'], f'rejected key not named: {body}'
    # The prior value really is untouched — a refusal is not a silent coercion.
    assert _read_settings()['show_gallery_tags'] == 'card'


def test_every_rejected_gallery_tag_style_is_reported(auth_client):
    """The whole junk set from `normalize_gallery_tag_style` is refused loudly.

    `None`, `1`, `0`, `'1'`, `'true'`, `[]`, `{}` — every value the normaliser
    rejects. Before the fix each of them returned `ok: true`.
    """
    for junk in ('CARD', 'Below', 'true', '1', 1, 0, None, [], {}, {'card': 1}, ''):
        _write_settings({'show_gallery_tags': 'below'})
        resp = auth_client.post('/api/settings', json={'show_gallery_tags': junk})
        assert resp.status_code == 400, f'{junk!r} answered {resp.status_code}: {resp.text}'
        assert 'show_gallery_tags' in resp.json()['rejected'], f'{junk!r}: {resp.text}'
        assert _read_settings()['show_gallery_tags'] == 'below', f'{junk!r} was coerced'


def test_a_clean_payload_keeps_the_historical_success_shape(auth_client):
    """No rejections → exactly `{'ok': True, 'scan_needed': False}`.

    `tests/test_settings_show_gallery_tags.py:89` asserts this with `==`, and the
    settings page reads `ok`. Adding a `rejected: []` key unconditionally would
    break both, and would be a breaking change for a case that never failed.
    """
    _write_settings({'show_gallery_tags': 'below'})
    resp = auth_client.post('/api/settings', json={'show_gallery_tags': 'card'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'scan_needed': False}


# ── (2) batch abort → the valid keys survive ──────────────────────────────


def test_rejected_key_does_not_sink_the_valid_keys_beside_it(auth_client):
    """`{theme, show_gallery_tags}` with a junk mode → theme IS saved.

    Red before the fix: the drop was silent, so `theme` saved and the mode did
    not — the operator sees the light theme apply and the tag mode stubbornly
    stay put, with two different `ok: true` responses. Now the refusal is
    reported AND the sibling key is applied.
    """
    _write_settings({'theme': 'dark', 'show_gallery_tags': 'card'})

    resp = auth_client.post('/api/settings', json={
        'theme': 'light',
        'show_gallery_tags': 'nonsense',
    })

    assert resp.status_code == 400, resp.text
    assert set(resp.json()['rejected']) == {'show_gallery_tags'}, resp.text
    assert 'theme' in resp.json()['applied'], f'valid key not reported as applied: {resp.text}'
    saved = _read_settings()
    assert saved['theme'] == 'light', 'valid sibling key was lost'
    assert saved['show_gallery_tags'] == 'card', 'refused key was written anyway'


def test_unparseable_metrics_interval_rejects_only_that_key(auth_client):
    """`int('abc')` used to raise ABOVE `save_settings` and kill the payload.

    Red before the fix: HTTP 500 `internal_error`, `theme` never written even
    though it was valid and first in the same payload.
    """
    _write_settings({'theme': 'dark', 'metrics_snapshot_interval_sec': 300})

    resp = auth_client.post('/api/settings', json={
        'theme': 'light',
        'metrics_snapshot_interval_sec': 'abc',
    })

    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert set(resp.json()['rejected']) == {'metrics_snapshot_interval_sec'}, resp.text
    saved = _read_settings()
    assert saved['theme'] == 'light', 'valid sibling key was lost'
    assert saved['metrics_snapshot_interval_sec'] == 300, 'refused key was coerced'


def test_unparseable_metrics_retention_rejects_only_that_key(auth_client):
    """Same for `metrics_retention_days` — the second unguarded `int()`."""
    _write_settings({'theme': 'dark', 'metrics_retention_days': 7})
    resp = auth_client.post('/api/settings', json={
        'theme': 'light',
        'metrics_retention_days': None,
    })
    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert set(resp.json()['rejected']) == {'metrics_retention_days'}, resp.text
    saved = _read_settings()
    assert saved['theme'] == 'light'
    assert saved['metrics_retention_days'] == 7


def test_non_string_media_dir_is_refused_not_a_500(auth_client):
    """`os.path.expanduser(123)` raised TypeError and lost the whole payload.

    A non-string `media_dir` is a client mistake. It is reported like every
    other refused value instead of taking the batch down with it.
    """
    _write_settings({'theme': 'dark', 'media_dir': '/tmp/mv-original'})
    resp = auth_client.post('/api/settings', json={'theme': 'light', 'media_dir': 123})
    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert 'media_dir' in resp.json()['rejected'], resp.text
    saved = _read_settings()
    assert saved['theme'] == 'light', 'valid sibling key was lost'
    assert saved['media_dir'] == '/tmp/mv-original'


def test_unknown_log_level_is_refused_instead_of_persisted_as_junk(auth_client):
    """`_set_log_level` fell back to 'info' while settings.json kept the junk.

    The in-memory level and the persisted level disagreed, so the log level
    silently reverted on the next restart. Now the value is refused and named.
    """
    _write_settings({'theme': 'dark', 'log_level': 'warning'})
    resp = auth_client.post('/api/settings', json={'theme': 'light', 'log_level': 'verbose'})
    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert 'log_level' in resp.json()['rejected'], resp.text
    saved = _read_settings()
    assert saved['theme'] == 'light', 'valid sibling key was lost'
    assert saved['log_level'] == 'warning', 'junk log level was persisted'


def test_unknown_theme_is_refused_instead_of_written_verbatim(auth_client):
    """`theme` was in `_SETTINGS_DIRECT_KEYS`, so ANY value was persisted.

    `/setup` already validates `theme in ('dark', 'light')` (`misc.py:117`), and
    `settings.html` renders on the stored value, so junk here produced a shell
    with no theme variables at all.
    """
    _write_settings({'theme': 'dark'})
    resp = auth_client.post('/api/settings', json={'theme': 'neon'})
    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert 'theme' in resp.json()['rejected'], resp.text
    assert _read_settings()['theme'] == 'dark'


def test_several_rejected_keys_are_all_named_in_one_response(auth_client):
    """One response must list every refused key, not just the first."""
    _write_settings({'theme': 'dark'})
    resp = auth_client.post('/api/settings', json={
        'theme': 'neon',
        'show_gallery_tags': 'junk',
        'log_level': 'verbose',
    })
    assert resp.status_code == 400, f'expected 400, got {resp.status_code}: {resp.text}'
    assert set(resp.json()['rejected']) == {'theme', 'show_gallery_tags', 'log_level'}, resp.text


def test_non_admin_filtering_is_not_reported_as_a_rejection(user_client):
    """D6 contract: admin-only keys are dropped for a non-admin WITH `ok: true`.

    `tests/test_settings_show_gallery_tags.py:127-158` pins that boundary and
    states there must be no 403 — a user-level role legitimately cannot write
    `media_dir`, and telling them "invalid value" would be a lie. Permission
    filtering and value rejection stay two different things.
    """
    _write_settings({'theme': 'dark', 'media_dir': '/tmp/mv-kept'})
    resp = user_client.post('/api/settings', json={'media_dir': '/tmp/evil', 'theme': 'light'})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'scan_needed': False}
    saved = _read_settings()
    assert saved['media_dir'] == '/tmp/mv-kept', 'admin-only key was written by a non-admin'
    assert saved['theme'] == 'light'
