"""F-18 (LOW): ffmpeg/ffprobe file paths must not be parsed as options.

A filename beginning with ``-`` would otherwise be parsed as an option
(option injection, defense-in-depth). The two tools differ:

- **ffprobe** supports ``--`` as an option terminator → insert ``--``
  immediately before the path.
- **ffmpeg** has NO ``--`` terminator: ``-i`` consumes the next token as its
  value, so ``--`` would become the filename. Dash-prefixed paths must instead
  be made non-option via a ``./`` prefix (absolute paths already start with
  ``/`` and are never parsed as options).

Covers the 4 duplicated copies (anti-pattern F-29 dedups them later):
- services/thumbnail.py   ``_make_thumbnail_bytes``    (ffmpeg → ./ prefix)
- services/workers.py     ``_generate_thumbnail_sync``  (ffmpeg → ./ prefix)
- tasks/scan.py           ``_video_has_audio_sync``     (ffprobe → --)
- tasks/content_search.py ``_video_has_audio``          (ffprobe → --)
"""

import subprocess

from app.services import thumbnail as thumbnail_mod
from app.services import workers as workers_mod
from app.tasks import content_search as content_search_mod
from app.tasks import scan as scan_mod

DASH_PATH = '-leading-dash.mp4'


class _FakeResult:
    def __init__(self, returncode=0, stdout='', stderr=''):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def _capture_run(monkeypatch):
    """Replace the global subprocess.run with a recorder returning a fake result."""
    captured = {}

    def fake_run(args, **kwargs):
        captured['args'] = args
        return _FakeResult(stdout='audio', stderr='Stream #0:0: Video: h264, 1920x1080')

    monkeypatch.setattr(subprocess, 'run', fake_run)
    return captured


def _assert_ffprobe_dash_before_path(args, path):
    """ffprobe: the ``--`` terminator must sit immediately before the path."""
    assert '--' in args
    assert args[args.index('--') + 1] == path


def _assert_ffmpeg_prefixed_path(args, path):
    """ffmpeg: the dash-prefixed path must be passed as ``./<path>`` (no ``--``)."""
    assert '--' not in args
    assert './' + path in args


# ── ffmpeg (thumbnail.py) ────────────────────────────────────────────────

def test_thumbnail_ffmpeg_dash_before_input(monkeypatch):
    captured = _capture_run(monkeypatch)
    # Real mkstemp creates an empty tmp file; ffmpeg is mocked, so the helper
    # reads back empty bytes and returns None — we only assert the args.
    thumbnail_mod._make_thumbnail_bytes(DASH_PATH)
    _assert_ffmpeg_prefixed_path(captured['args'], DASH_PATH)


# ── ffmpeg (workers.py) ──────────────────────────────────────────────────

def test_workers_ffmpeg_dash_before_input(monkeypatch):
    captured = _capture_run(monkeypatch)
    workers_mod._generate_thumbnail_sync(DASH_PATH)
    _assert_ffmpeg_prefixed_path(captured['args'], DASH_PATH)


# ── ffprobe (scan.py) ────────────────────────────────────────────────────

def test_scan_ffprobe_dash_before_path(monkeypatch):
    captured = _capture_run(monkeypatch)
    scan_mod._FFPROBE_AVAILABLE = True
    try:
        assert scan_mod._video_has_audio_sync(DASH_PATH) is True
    finally:
        scan_mod._FFPROBE_AVAILABLE = None
    _assert_ffprobe_dash_before_path(captured['args'], DASH_PATH)


# ── ffprobe (content_search.py) ──────────────────────────────────────────

def test_content_search_ffprobe_dash_before_path(monkeypatch):
    captured = _capture_run(monkeypatch)
    content_search_mod.shutil.which = lambda name: '/usr/bin/ffprobe'
    try:
        assert content_search_mod._video_has_audio(DASH_PATH) is True
    finally:
        del content_search_mod.shutil.which
    _assert_ffprobe_dash_before_path(captured['args'], DASH_PATH)
