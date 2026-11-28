"""Decode budget, concurrency bound and temp-file hygiene for thumbnails.

Finding (codex-security MEDIUM, 2026-11-29): «Thumbnail generation performs an
unbounded full-resolution image decode.» `Image.open` is lazy — it reads only the
header (IHDR / SOF) — so `img.size` is the size the FILE CLAIMS. A crafted
header declaring 200 MP made Pillow allocate the whole bitmap before
`thumbnail()` shrank it to 360x840. The same report found a second, smaller leak
in the video branch: the ffmpeg temp file was removed only on the success line,
so a timeout left one `*.avif` per failure in the system temp dir.

What is pinned here, each test written so the OLD behaviour is red:

1. A header-only image above the budget is refused BEFORE `load()`. Mutation:
   raise `config._THUMB_MAX_SOURCE_PIXELS` to 10**12 → the 160 MP case decodes
   (`load` spy fires) and the assertion goes red.
2. 63 MP still thumbnails — the budget must not become a library cut-off. The
   largest real file is 127.7 MP and three exceed 64 MP, so the number in
   `config.py` is chosen above them, not below.
3. The concurrency bound is observable. Mutation: drop `with _GEN_SEM` from
   `_make_thumbnail_bytes` → the peak equals the thread count, red.
4. A forced ffmpeg failure leaves the temp dir empty, and a machine without
   ffmpeg never creates the file at all. Mutation: restore the old
   `os.unlink(tmp)`-on-success-only → the temp dir holds the frame, red.

The 200 MP header is forged (SOI + APP0 + SOF0 + EOI, ~60 bytes): `load()` on it
would fail on truncated data anyway, which is exactly why the test spies on
`Image.Image.load` instead of trusting the return value.
"""

import io
import os
import struct
import subprocess
import threading
import time

import pytest
from PIL import Image

from app import config as app_config
from app.services import thumbnail as thumbnail_mod

#: MP count of the real, largest library image (measured 2026-11-29) — the
#: budget must stay above it; the test below uses 63 MP as the same class.
REAL_LIBRARY_MAX_MP = 127.7


def _forged_jpeg_header(path, width: int, height: int) -> None:
    """A ~60-byte JPEG that declares `width x height` and carries no scan data."""

    def seg(marker: int, payload: bytes) -> bytes:
        return b'\xff' + bytes([marker]) + struct.pack('>H', len(payload) + 2) + payload

    sof = seg(
        0xC0,
        bytes([8])
        + struct.pack('>HH', height, width)
        + bytes([3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    )
    app0 = seg(0xE0, b'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00')
    path.write_bytes(b'\xff\xd8' + app0 + sof + b'\xff\xd9')


@pytest.mark.parametrize(
    ('width', 'height'),
    [(20000, 10000), (16000, 10000)],  # 200 MP and 160 MP, both above the budget
)
def test_a_header_only_image_is_refused_without_decoding(tmp_path, monkeypatch, width, height):
    """The declared size is refused from the HEADER — `load()` is never reached."""
    path = tmp_path / 'huge.jpg'
    _forged_jpeg_header(path, width, height)
    assert path.stat().st_size < 1024, 'the fixture must be header-only'

    decode_calls = []
    real_load = Image.Image.load

    def _spy_load(self, *args, **kwargs):
        decode_calls.append(1)
        return real_load(self, *args, **kwargs)

    monkeypatch.setattr(Image.Image, 'load', _spy_load)

    assert width * height > app_config._THUMB_MAX_SOURCE_PIXELS
    assert thumbnail_mod._make_thumbnail_bytes(str(path)) is None
    assert decode_calls == [], f'{width * height} px was decoded before being refused'


def test_the_budget_keeps_the_largest_real_class(tmp_path):
    """63 MP is decoded normally: the budget is above the real library, not a cut-off."""
    assert app_config._THUMB_MAX_SOURCE_PIXELS > 63_000_000
    assert REAL_LIBRARY_MAX_MP * 1_000_000 < app_config._THUMB_MAX_SOURCE_PIXELS

    path = tmp_path / 'big.png'
    Image.new('L', (9000, 7000), 128).save(path, 'PNG')  # 63 000 000 px

    data = thumbnail_mod._make_thumbnail_bytes(str(path))

    assert data, 'a 63 MP library-class image must still produce a thumbnail'
    with Image.open(io.BytesIO(data)) as thumb:
        # 9000x7000 is landscape inside the 21/9 band, so the box's short side
        # (360) is the binding constraint and nothing is cropped.
        assert max(thumb.size) == app_config._THUMB_LARGE
        assert min(thumb.size) <= app_config._THUMB_LONG


def test_generation_concurrency_is_bounded(tmp_path, monkeypatch):
    """At most `_THUMB_GENERATION_CONCURRENCY` decodes run at once — but more than one."""
    path = tmp_path / 'small.png'
    Image.new('RGB', (200, 120), (1, 2, 3)).save(path, 'PNG')

    lock = threading.Lock()
    state = {'active': 0, 'peak': 0}
    real_prepare = thumbnail_mod._prepare_image_thumb

    def _slow_prepare(img):
        with lock:
            state['active'] += 1
            state['peak'] = max(state['peak'], state['active'])
        try:
            time.sleep(0.05)
            return real_prepare(img)
        finally:
            with lock:
                state['active'] -= 1

    monkeypatch.setattr(thumbnail_mod, '_prepare_image_thumb', _slow_prepare)

    errors = []

    def _run():
        try:
            thumbnail_mod._make_thumbnail_bytes(str(path))
        except Exception as exc:  # noqa: BLE001 — surfaced below, not swallowed
            errors.append(exc)

    threads = [threading.Thread(target=_run) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert state['peak'] <= app_config._THUMB_GENERATION_CONCURRENCY, state
    assert state['peak'] > 1, 'the bound must still allow parallel generation'


def _fake_mkstemp(thumb_dir):
    def _create(*args, **kwargs):  # noqa: ARG001 — signature parity with tempfile
        path = thumb_dir / 'frame.avif'
        fd = os.open(path, os.O_CREAT | os.O_RDWR)
        return fd, str(path)

    return _create


def test_a_forced_video_failure_leaves_no_temp_file(tmp_path, monkeypatch):
    """Timeout on the ffmpeg branch must still remove the temp file."""
    thumb_dir = tmp_path / 'tmp'
    thumb_dir.mkdir()
    monkeypatch.setattr(thumbnail_mod.tempfile, 'mkstemp', _fake_mkstemp(thumb_dir))
    monkeypatch.setattr(thumbnail_mod.shutil, 'which', lambda name: '/usr/bin/ffmpeg')

    def _timeout(*args, **kwargs):  # noqa: ARG001
        raise subprocess.TimeoutExpired(cmd='ffmpeg', timeout=30)

    monkeypatch.setattr(thumbnail_mod.subprocess, 'run', _timeout)
    thumbnail_mod._video_failure_cache.clear()

    assert thumbnail_mod._make_thumbnail_bytes(str(tmp_path / 'clip.mp4')) is None
    assert list(thumb_dir.iterdir()) == []


def test_without_ffmpeg_no_temp_file_is_created(tmp_path, monkeypatch):
    """Availability is checked BEFORE `mkstemp`: no ffmpeg → no file, no spawn."""
    created = []

    def _mkstemp(*args, **kwargs):  # noqa: ARG001
        created.append(1)
        raise AssertionError('mkstemp must not be reached without ffmpeg')

    monkeypatch.setattr(thumbnail_mod.tempfile, 'mkstemp', _mkstemp)
    monkeypatch.setattr(thumbnail_mod.shutil, 'which', lambda name: None)

    assert thumbnail_mod._make_thumbnail_bytes(str(tmp_path / 'clip.mp4')) is None
    assert created == []


def test_a_failed_video_is_not_respawned_within_the_ttl(tmp_path, monkeypatch):
    """Negative results are cached per path+mtime, so a broken tile costs one spawn."""
    thumb_dir = tmp_path / 'tmp'
    thumb_dir.mkdir()
    monkeypatch.setattr(thumbnail_mod.tempfile, 'mkstemp', _fake_mkstemp(thumb_dir))
    monkeypatch.setattr(thumbnail_mod.shutil, 'which', lambda name: '/usr/bin/ffmpeg')

    spawns = []

    def _timeout(*args, **kwargs):  # noqa: ARG001
        spawns.append(1)
        raise subprocess.TimeoutExpired(cmd='ffmpeg', timeout=30)

    monkeypatch.setattr(thumbnail_mod.subprocess, 'run', _timeout)
    thumbnail_mod._video_failure_cache.clear()

    # The file must EXIST: a failure is cached against `(path, mtime)`, and a
    # path that cannot be stat'ed has no mtime to expire the entry against, so
    # the code deliberately remembers nothing for it (a missing file can appear
    # later). A broken tile on the wall is a real file that fails to decode.
    clip = tmp_path / 'clip.mp4'
    clip.write_bytes(b'not a video')
    for _ in range(2):
        thumbnail_mod._make_thumbnail_bytes(str(clip))

    assert len(spawns) == 1
