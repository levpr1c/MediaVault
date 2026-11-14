"""`/api/thumbnail?blur=` — the PRE-BAKED defocus, and its cache identity.

═══════════════════════════════════════════════════════════════════════════════
WHY THIS ENDPOINT EXISTS AT ALL
═══════════════════════════════════════════════════════════════════════════════

The gallery's page change wants a defocus. `filter: blur()` on the media box is a
filter layer inside a box that animates, and this engine re-rasterises such a layer
every frame: at thirty tiles it cost the flight 2-4x its budget, and every cheap
substitute measured (`ui/GalleryGrid.vue`'s VEIL block, `grid-transition-config.ts`)
failed for the same reason — the price is the SURFACE, not the radius. A decoded
bitmap is not a filter: the flight ramps `opacity` over an ordinary `<img>`, which
is compositor work only. That is the one construction left that can both look like
defocus and hold the frame budget.

WHAT THIS FILE PINS, and each item is a property the design depends on:

  1. **The blur is a SEPARATE cache row.** `thumbnail_cache.path` is a primary key
     and the pure key is `md5(filepath)`, so the blurred variant is keyed by
     `md5(f'{filepath}#blur{radius}')` (`thumbnail.blur_cache_key`). Asking for a
     blurred file can neither read nor overwrite the sharp one.
  2. **The sharp bytes are unchanged by a blurred request** — not "equal by
     convention", byte-equal before and after.
  3. **The blur is real**, measured off the pixels rather than inferred from the
     radius: mean absolute neighbour difference falls by an order of magnitude, and
     the file is a fraction of the sharp one (a blur destroys detail, so the file is
     produced small and stretched by the browser).
  4. **The crop geometry is the same** as the sharp thumbnail's, so `object-fit:
     cover` behaves identically for both layers (measured in the live corpus: 16 of
     2832 rows sit outside the 21/9 band and ARE cropped; the rest are not).
  5. **The radius set is closed** — anything else is `400 invalid_blur`, before any
     file is opened, because an open range would mint a cache row per arbitrary
     number.
  6. **The containment is the endpoint's own**: a path outside `media_dir` is
     refused exactly as it is for the sharp thumbnail. The blurred branch adds no
     reach.
"""

import io
import sqlite3
from pathlib import Path

import pytest
from PIL import Image

from app import config as app_config

#: The radii the endpoint accepts. Duplicated HERE on purpose: a test that reads the
#: constant it is checking cannot notice the constant shrinking.
ACCEPTED_RADII = (8, 16, 24)


def _write_source(directory: Path, name: str, size: tuple[int, int] = (900, 600)) -> Path:
    """A deterministic, high-frequency source image.

    High frequency matters: a flat colour would make the "the blur is real" check
    unfalsifiable, because a flat image is already its own blur.
    """
    img = Image.new('RGB', size)
    px = img.load()
    for y in range(size[1]):
        for x in range(size[0]):
            px[x, y] = ((x * 7) % 256, (y * 11) % 256, ((x ^ y) * 5) % 256)
    path = directory / name
    img.save(path, 'PNG')
    return path


def _cache_row(cache_key: str) -> tuple[bytes, int] | None:
    conn = sqlite3.connect(app_config._DB_PATH, timeout=30)
    try:
        return conn.execute(
            'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
            # md5 of the key string — the same derivation `thumbnail.py` performs.
            [__import__('hashlib').md5(cache_key.encode('utf-8')).hexdigest()],
        ).fetchone()
    finally:
        conn.close()


def _neighbour_delta(data: bytes) -> float:
    """Mean absolute difference between horizontally adjacent pixels, 0-255."""
    img = Image.open(io.BytesIO(data)).convert('L')
    w, h = img.size
    if w < 2 or h < 2:
        return 0.0
    px = img.load()
    total = 0
    for y in range(h):
        for x in range(w - 1):
            total += abs(px[x, y] - px[x + 1, y])
    return total / ((w - 1) * h)


@pytest.fixture
def media_file(tmp_path, monkeypatch):
    """A real image inside a `media_dir`, with the ROUTE pointed at it.

    `create_app(settings=…)` populates `app.state`, but the handlers read settings
    through `load_settings()` (the file), which in the test tree holds defaults. So
    the route module's alias is patched for the duration of one test instead of
    writing a settings file that every later test would inherit.
    """
    from app.routes import media as media_routes

    media_dir = tmp_path / 'media'
    media_dir.mkdir()
    path = _write_source(media_dir, 'blur-fixture.png')
    monkeypatch.setattr(
        media_routes,
        '_get_settings',
        lambda: {'media_dir': str(media_dir), 'downloads_dir': 'Downloads'},
    )
    return path, 'blur-fixture.png'


def test_blur_is_a_separate_cache_row_and_never_touches_the_sharp_one(auth_client, media_file):
    """THE CENTRAL PROPERTY: separate file, sharp bytes byte-identical afterwards."""
    path, rel = media_file

    sharp_first = auth_client.get('/api/thumbnail', params={'path': rel})
    assert sharp_first.status_code == 200, sharp_first.text
    assert sharp_first.headers['content-type'] == 'image/avif'
    sharp_bytes = sharp_first.content

    blurred = auth_client.get('/api/thumbnail', params={'path': rel, 'blur': 16})
    assert blurred.status_code == 200, blurred.text
    assert blurred.content != sharp_bytes

    sharp_again = auth_client.get('/api/thumbnail', params={'path': rel})
    assert sharp_again.status_code == 200
    assert sharp_again.content == sharp_bytes, (
        'asking for a blurred thumbnail changed the sharp one — the two are supposed '
        'to be independent cache rows'
    )

    # Two rows, both present, one per identity.
    from app.services.thumbnail import blur_cache_key

    sharp_row = _cache_row(str(path))
    blur_row = _cache_row(blur_cache_key(str(path), 16))
    assert sharp_row is not None, 'the sharp thumbnail was not cached'
    assert blur_row is not None, 'the blurred variant was not cached'
    assert bytes(sharp_row[0]) == sharp_bytes
    assert bytes(blur_row[0]) == blurred.content
    assert blur_row[0] != sharp_row[0], 'one row is aliasing the other'


@pytest.mark.parametrize('radius', ACCEPTED_RADII)
def test_the_blur_is_real_and_the_file_is_small(auth_client, media_file, radius):
    """Pixels, not a promise: high frequencies are gone and the file is a fraction."""
    _, rel = media_file
    sharp = auth_client.get('/api/thumbnail', params={'path': rel}).content
    resp = auth_client.get('/api/thumbnail', params={'path': rel, 'blur': radius})
    assert resp.status_code == 200, resp.text
    blurred = resp.content

    sharp_delta = _neighbour_delta(sharp)
    blur_delta = _neighbour_delta(blurred)
    assert blur_delta < sharp_delta / 5, (
        f'blur={radius} left {blur_delta:.2f} of neighbour detail against the sharp '
        f"{sharp_delta:.2f} — that is not a defocus"
    )

    # Small on purpose: downscale first, blur, serve. A decoded bitmap this size is
    # what makes the client-side layer free; a 700px one would be bytes for nothing.
    img = Image.open(io.BytesIO(blurred))
    assert max(img.size) <= app_config._THUMB_BLUR_LONG
    assert len(blurred) < len(sharp) / 2, (
        f'blurred file is {len(blurred)}B against a {len(sharp)}B sharp one'
    )


def test_the_crop_geometry_matches_the_sharp_thumbnail(auth_client, media_file):
    """Same aspect ratio, so `object-fit: cover` crops both layers identically.

    The source is 900x600 (inside the 21/9 band, so neither file is cropped); the
    comparison is of the two SERVED aspect ratios at their own scales, which is the
    only thing the two layers can disagree about.
    """
    path, rel = media_file
    sharp = Image.open(io.BytesIO(auth_client.get('/api/thumbnail', params={'path': rel}).content))
    blurred = Image.open(io.BytesIO(
        auth_client.get('/api/thumbnail', params={'path': rel, 'blur': 16}).content
    ))
    assert blurred.size[0] / blurred.size[1] == pytest.approx(sharp.size[0] / sharp.size[1], abs=0.02)
    assert path.exists()


@pytest.mark.parametrize('raw', ['0', '7', '17', '1000', '-16', 'abc', '', '16.5'])
def test_unknown_blur_is_rejected_before_any_file_is_opened(auth_client, media_file, raw):
    _, rel = media_file
    resp = auth_client.get('/api/thumbnail', params={'path': rel, 'blur': raw})
    assert resp.status_code == 400, f'blur={raw!r} was not rejected: {resp.status_code}'
    assert resp.json() == {'error': 'invalid_blur'}


def test_the_blurred_branch_does_not_escape_the_media_dir(auth_client):
    """Containment is the route's own `_safe_media_path`, unchanged by this feature."""
    resp = auth_client.get('/api/thumbnail', params={'path': '../../etc/passwd', 'blur': 16})
    assert resp.status_code in (403, 404), resp.status_code
    assert resp.headers['content-type'] != 'image/avif'


def test_a_blur_request_without_a_path_is_still_a_404(auth_client):
    """The blur parameter does not turn a missing path into a 400."""
    assert auth_client.get('/api/thumbnail', params={'blur': 16}).status_code == 404
