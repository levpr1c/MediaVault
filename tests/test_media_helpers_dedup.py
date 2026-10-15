"""Tests for F-29: deduplicated media helpers in src/app/services/media_helpers.py.

Verifies the canonical implementations (compute_dhash, get_image_dimensions,
get_file_type, get_aspect_ratio_tag, compute_md5, _md5_from_filename) produce
correct output, and that every consuming module re-exports the SAME function
object (identity) so there is a single source of truth.
"""

import hashlib
import os

from PIL import Image

from app.services import media_helpers
from app.services.media_helpers import (
    _md5_from_filename,
    compute_dhash,
    compute_md5,
    get_aspect_ratio_tag,
    get_file_type,
    get_image_dimensions,
)


def _make_image(tmp_path, name='img.png', size=(100, 60), color=(200, 30, 30)):
    """Create a small PNG and return its absolute path."""
    path = os.path.join(str(tmp_path), name)
    img = Image.new('RGB', size, color)
    img.save(path)
    return path


# ── Canonical function correctness ──

def test_compute_dhash_returns_16_hex(tmp_path):
    path = _make_image(tmp_path)
    h = compute_dhash(path)
    assert len(h) == 16
    assert all(c in '0123456789abcdef' for c in h)


def test_compute_dhash_deterministic(tmp_path):
    path = _make_image(tmp_path)
    assert compute_dhash(path) == compute_dhash(path)


def test_compute_dhash_missing_file_returns_empty(tmp_path):
    assert compute_dhash(os.path.join(str(tmp_path), 'nope.png')) == ''


def test_get_image_dimensions(tmp_path):
    path = _make_image(tmp_path, size=(320, 200))
    assert get_image_dimensions(path) == (320, 200)


def test_get_image_dimensions_missing_returns_zero(tmp_path):
    assert get_image_dimensions(os.path.join(str(tmp_path), 'nope.png')) == (0, 0)


def test_get_file_type():
    # Callers lowercase the extension before calling (see scan_quick/scan_full).
    assert get_file_type('.jpg') == 'image'
    assert get_file_type('.png') == 'image'
    assert get_file_type('.mp4') == 'video'
    assert get_file_type('.mp3') == 'audio'
    assert get_file_type('.txt') == 'other'


def test_get_aspect_ratio_tag():
    assert get_aspect_ratio_tag(1920, 1080) == '16:9'
    assert get_aspect_ratio_tag(4, 3) == '4:3'
    assert get_aspect_ratio_tag(0, 100) == ''
    assert get_aspect_ratio_tag(100, 0) == ''


def test_compute_md5(tmp_path):
    path = _make_image(tmp_path)
    with open(path, 'rb') as f:
        expected = hashlib.md5(f.read()).hexdigest()
    assert compute_md5(path) == expected


def test_md5_from_filename():
    assert _md5_from_filename('d41d8cd98f00b204e9800998ecf8427e.png') == 'd41d8cd98f00b204e9800998ecf8427e'
    assert _md5_from_filename('D41D8CD98F00B204E9800998ECF8427E.png') == 'd41d8cd98f00b204e9800998ecf8427e'
    assert _md5_from_filename('not-a-hash.png') is None


def test_md5_from_filename_rejects_sha1_length_stem():
    """A 40-char SHA-1 hex stem is NOT an MD5: its 32-char prefix never matches upstream."""
    assert _md5_from_filename('263fe360b372aaa3055306b607134cd488ca31b6.jpg') is None


def test_md5_from_filename_rejects_33_hex_stem():
    """One char past MD5 length must not be truncated to its 32-char prefix."""
    assert _md5_from_filename('263fe360b372aaa3055306b607134cd4a.jpg') is None


def test_md5_from_filename_accepts_exact_32_hex_stem():
    """The boundary still matches: exactly 32 hex chars followed by a non-hex separator."""
    assert _md5_from_filename('263fe360b372aaa3055306b607134cd4.jpg') == '263fe360b372aaa3055306b607134cd4'


# ── Re-export identity: every consumer must point at the SAME function ──

def test_thumbnail_reexports_compute_dhash():
    from app.services import thumbnail
    assert thumbnail._compute_dhash is media_helpers.compute_dhash


def test_workers_reexports_compute_dhash():
    from app.services import workers
    assert workers._compute_phash_sync is media_helpers.compute_dhash


def test_dedup_reexports_compute_dhash():
    from app.routes import dedup
    assert dedup._compute_dhash is media_helpers.compute_dhash


def test_scan_helpers_reexports():
    from app.tasks import scan_helpers
    assert scan_helpers._compute_dhash_sync is media_helpers.compute_dhash
    assert scan_helpers._get_image_dimensions_sync is media_helpers.get_image_dimensions


def test_content_search_helpers_reexports():
    from app.tasks import content_search_helpers
    assert content_search_helpers._compute_dhash is media_helpers.compute_dhash
    assert content_search_helpers._get_image_dimensions is media_helpers.get_image_dimensions
    assert content_search_helpers._get_file_type is media_helpers.get_file_type
    assert content_search_helpers._get_aspect_ratio_tag is media_helpers.get_aspect_ratio_tag
