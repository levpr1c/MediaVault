"""Tests for POST /api/check_status — saved field (tagfetch-redesign-v2 task 2).

Verifies the ``saved`` boolean in check_status responses:
- saved=True  when file has non-meta DB tags AND was found by tagfetch pipeline
- saved=False when file found but not persisted (no DB tags)
- saved=False when file has no tags at all

Mocking: find_file_in_db, has_tags_found, was_tags_not_found at
app.routes.tagfetch module level (they are imported there).
"""

from unittest.mock import patch

# ── Helpers ──────────────────────────────────────────────────────────────

_PATCH = 'app.routes.tagfetch'


def _check(client, paths):
    """POST /api/check_status and return parsed JSON."""
    resp = client.post('/api/check_status', json={'paths': paths})
    assert resp.status_code == 200
    return resp.json()


# ── Tests ────────────────────────────────────────────────────────────────


def test_saved_true_when_db_tags_and_found(client):
    """File with non-meta DB tags + has_tags_found=True → saved=True, status='db'."""
    row = {'path': 'test/img.png', 'name': 'img.png', 'tags': 'photo,landscape', 'type': 'image'}
    with (
        patch(f'{_PATCH}.find_file_in_db', return_value=row),
        patch(f'{_PATCH}.has_tags_found', return_value=True),
    ):
        result = _check(client, ['test/img.png'])

    entry = result['test/img.png']
    assert entry['saved'] is True
    assert entry['status'] == 'db'


def test_saved_false_when_found_but_no_db_tags(client):
    """File found by tagfetch but no non-meta DB tags → saved=False, status='found'."""
    with (
        patch(f'{_PATCH}.find_file_in_db', return_value=None),
        patch(f'{_PATCH}.has_tags_found', return_value=True),
    ):
        result = _check(client, ['test/found.png'])

    entry = result['test/found.png']
    assert entry['saved'] is False
    assert entry['status'] == 'found'


def test_saved_false_when_no_tags(client):
    """File with no DB tags and not found → saved=False, status='no_tags'."""
    with (
        patch(f'{_PATCH}.find_file_in_db', return_value=None),
        patch(f'{_PATCH}.has_tags_found', return_value=False),
    ):
        result = _check(client, ['test/unknown.png'])

    entry = result['test/unknown.png']
    assert entry['saved'] is False
    assert entry['status'] == 'no_tags'


def test_saved_key_present_in_response(client):
    """Every path in the response must include a 'saved' key."""
    with (
        patch(f'{_PATCH}.find_file_in_db', return_value=None),
        patch(f'{_PATCH}.has_tags_found', return_value=False),
    ):
        result = _check(client, ['a.png', 'b.png'])

    for path in ('a.png', 'b.png'):
        assert 'saved' in result[path], f'missing saved key for {path}'
        assert isinstance(result[path]['saved'], bool)
