"""Tests for security fixes v1.4.7.2 — _safe_media_path containment.

TDD: vulnerability tests FAIL before the fix (red), all PASS after (green).
Covers C2a (arbitrary file READ via /api/media), C2c (fileinfo leak),
and the read-side of C1.
"""

import os
import tempfile

import pytest

from app.config import _safe_media_path


@pytest.fixture
def media_dir():
    """Create a temp media_dir with known files."""
    with tempfile.TemporaryDirectory() as md:
        img_path = os.path.join(md, 'img.jpg')
        with open(img_path, 'wb') as f:
            f.write(b'fake image data')
        subdir = os.path.join(md, 'subdir')
        os.makedirs(subdir)
        sub_file = os.path.join(subdir, 'nested.png')
        with open(sub_file, 'wb') as f:
            f.write(b'fake nested image')
        yield md, img_path, sub_file


@pytest.fixture
def empty_settings():
    """Settings with empty media_dir and downloads_dir."""
    return {'media_dir': '', 'downloads_dir': ''}


@pytest.fixture
def media_settings(media_dir):
    """Settings with media_dir set and relative downloads_dir."""
    md, _, _ = media_dir
    return {'media_dir': md, 'downloads_dir': 'Downloads'}


# ── Absolute path tests ──


def test_absolute_outside_media_dir_returns_none(media_settings):
    """C2a: absolute path outside media_dir (e.g., /etc/passwd) → None."""
    result = _safe_media_path('/etc/passwd', media_settings)
    assert result is None


def test_absolute_inside_media_dir_returns_path(media_settings, media_dir):
    """Absolute path inside media_dir → resolved path."""
    _, img_path, _ = media_dir
    result = _safe_media_path(img_path, media_settings)
    assert result == os.path.abspath(os.path.realpath(img_path))


def test_absolute_nested_inside_media_dir(media_settings, media_dir):
    """Absolute path to nested file inside media_dir → resolved path."""
    _, _, sub_file = media_dir
    result = _safe_media_path(sub_file, media_settings)
    assert result == os.path.abspath(os.path.realpath(sub_file))


def test_absolute_traversal_returns_none(media_settings, media_dir):
    """Absolute path that traverses outside media_dir → None."""
    md, _, _ = media_dir
    traversal = os.path.join(md, '..', '..', '..', 'etc', 'passwd')
    result = _safe_media_path(traversal, media_settings)
    assert result is None


# ── Relative path tests ──


def test_relative_inside_media_dir(media_settings, media_dir):
    """Relative path inside media_dir → resolved path."""
    md, _, _ = media_dir
    result = _safe_media_path('img.jpg', media_settings)
    expected = os.path.abspath(os.path.realpath(os.path.join(md, 'img.jpg')))
    assert result == expected


def test_relative_nested_inside_media_dir(media_settings, media_dir):
    """Relative nested path inside media_dir → resolved path."""
    md, _, _ = media_dir
    result = _safe_media_path('subdir/nested.png', media_settings)
    expected = os.path.abspath(os.path.realpath(os.path.join(md, 'subdir/nested.png')))
    assert result == expected


def test_relative_traversal_returns_none(media_settings):
    """Path traversal (../../secret) → None."""
    result = _safe_media_path('../../secret', media_settings)
    assert result is None


def test_relative_nonexistent_returns_none(media_settings):
    """Relative path to nonexistent file → None."""
    result = _safe_media_path('nonexistent.jpg', media_settings)
    assert result is None


# ── Empty media_dir tests (the C2a/C1 vulnerability) ──


def test_empty_media_dir_absolute_path_returns_none(empty_settings):
    """C2a: empty media_dir + absolute path to existing file → None."""
    result = _safe_media_path('/etc/passwd', empty_settings)
    assert result is None


def test_empty_media_dir_relative_path_returns_none(empty_settings):
    """C2a: empty media_dir + relative path → None."""
    result = _safe_media_path('img.jpg', empty_settings)
    assert result is None


# ── Downloads dir as additional root ──


def test_absolute_downloads_dir_resolves(empty_settings):
    """Absolute downloads_dir is a separate root → path resolves."""
    with tempfile.TemporaryDirectory() as dl_dir:
        nhentai_dir = os.path.join(dl_dir, 'nhentai')
        os.makedirs(nhentai_dir)
        x_path = os.path.join(nhentai_dir, 'x.jpg')
        with open(x_path, 'wb') as f:
            f.write(b'fake nhentai')

        settings = dict(empty_settings)
        settings['downloads_dir'] = dl_dir
        result = _safe_media_path(x_path, settings, allow_restricted=True)
        assert result == os.path.abspath(os.path.realpath(x_path))


def test_relative_downloads_dir_with_media_dir(media_settings, media_dir):
    """Relative downloads_dir joined with media_dir is a root → path resolves."""
    md, _, _ = media_dir
    dl_dir = os.path.join(md, 'Downloads', 'nhentai')
    os.makedirs(dl_dir)
    x_path = os.path.join(dl_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake nhentai')

    result = _safe_media_path(x_path, media_settings, allow_restricted=True)
    assert result == os.path.abspath(os.path.realpath(x_path))


# ── Restricted folders ──


def test_restricted_path_blocked_by_default(media_settings, media_dir):
    """Path containing 'nhentai' is blocked unless allow_restricted=True."""
    md, _, _ = media_dir
    nhentai_dir = os.path.join(md, 'nhentai')
    os.makedirs(nhentai_dir)
    x_path = os.path.join(nhentai_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake')

    result = _safe_media_path(x_path, media_settings)
    assert result is None


def test_restricted_path_allowed_with_flag(media_settings, media_dir):
    """Path containing 'nhentai' resolves with allow_restricted=True."""
    md, _, _ = media_dir
    nhentai_dir = os.path.join(md, 'nhentai')
    os.makedirs(nhentai_dir)
    x_path = os.path.join(nhentai_dir, 'x.jpg')
    with open(x_path, 'wb') as f:
        f.write(b'fake')

    result = _safe_media_path(x_path, media_settings, allow_restricted=True)
    assert result == os.path.abspath(os.path.realpath(x_path))


# ── allowed_roots parameter ──


def test_allowed_roots_adds_root(empty_settings):
    """allowed_roots adds additional roots beyond media_dir/downloads_dir."""
    with tempfile.TemporaryDirectory() as extra_root:
        x_path = os.path.join(extra_root, 'x.jpg')
        with open(x_path, 'wb') as f:
            f.write(b'fake')

        result = _safe_media_path(x_path, empty_settings, allowed_roots=[extra_root])
        assert result == os.path.abspath(os.path.realpath(x_path))


# ── settings=None default ──


def test_settings_none_loads_settings(empty_settings, monkeypatch):
    """settings=None → load_settings() is called."""
    import app.config as _cfg
    monkeypatch.setattr(_cfg, 'load_settings', lambda: empty_settings)
    result = _safe_media_path('/etc/passwd')
    assert result is None
