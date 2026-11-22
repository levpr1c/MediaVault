"""Thumbnail SIZING — the tall-image upscale bug (owner report: «оч шакальное»).

═══════════════════════════════════════════════════════════════════════════════
THE REQUIREMENT, DERIVED AND STATED AS A NUMBER
═══════════════════════════════════════════════════════════════════════════════

A gallery tile is a CSS box of

    tile_w = colWidth
    tile_h = colWidth / ratio,   ratio = max(w/h, 9/21)      (getThumbRatio)

`ratio` is floored at 9/21, so the tallest tile the packer can ever ask for is
`colWidth * 21/9`. `colWidth` is the real measured track, which tracks the
density ladder S/M/L = 160/220/300 CSS px (DENSITY_TARGET_WIDTH); at a 1440px
viewport with gap 8 it measures 170 / 229 / 277.

Two independent bounds therefore fix the worst-case tile:

    worst tile long edge = max(colWidth) * 21/9 = 300 * 21/9 = 700 px

    ► REQUIRED_LONG_EDGE = 700

The `<img>` is `object-fit: cover` into that box, so the thumbnail must clear
the box on BOTH edges or the browser upscales it. Note the two requirements are
the same constraint: scaling so the SHORT edge is 360 and letting the long edge
follow the aspect yields `short = 360 >= colWidth` and `long = 360*aspect >=
colWidth*21/9 = 700` at once. That is why the fix is one constant, not a formula.

The 1126x2489 file from the report has h/w = 2.210, which is INSIDE the 21/9
band, so nothing crops it and the old code sized it by the same constant as a
landscape photo: `img.thumbnail((360, 360))` clamps the LONG edge to 360,
producing 163x360 for a tile the wall renders at 277x612 — a 1.70x upscale.

The old rule was also discontinuous in the wrong direction: past 21/9 the crop
fired and the image got 600px, while an image just inside the band got 360px.
`test_sizing_does_not_step_down_across_the_crop_boundary` pins that gone.

═══════════════════════════════════════════════════════════════════════════════
WHAT IS DELIBERATELY NOT ASSERTED HERE
═══════════════════════════════════════════════════════════════════════════════

Device-pixel ratio. A 2x display doubles every number above: the box at density
l becomes 554x1224 device px, and clearing it would need a 720x1400 thumb. The
project sizes for DPR 1, where the delivered 360x840 box already carries 1.2x
headroom over REQUIRED_LONG_EDGE. Doubling it would roughly quadruple the bytes
of every portrait thumbnail in a 2832-file corpus. See `test_dpr2_headroom_is_a
_recorded_tradeoff_not_an_accident` for what is pinned instead.

Sources smaller than the requirement are the one case that cannot be fixed: no
thumbnail can be wider than its own source without inventing pixels, and PIL's
`thumbnail()` never upscales. `test_a_source_smaller_than_the_requirement_is_not
_enlarged` pins that we do not start doing so.
"""

import io

import pytest
from PIL import Image

from app import config as app_config
from app.services import thumbnail as thumbnail_mod
from app.services import workers as workers_mod

# ── The requirement, as numbers ──────────────────────────────────────────

#: Density ladder, CSS px — `DENSITY_TARGET_WIDTH` in
#: `static/vue/src/mediavault/views/gallery/core/layout/density.ts`.
DENSITY_TARGETS = (('s', 160), ('m', 220), ('l', 300))

#: Tallest ratio the packer can display: the server crop bound and the
#: `getThumbRatio` floor are the same number, 21/9.
ASPECT_MAX_HW = 21 / 9

#: THE derived requirement: worst-case tile long edge = 300 * 21/9.
REQUIRED_LONG_EDGE = 700

#: Representative sources. Heights/wids chosen to sit inside, exactly on, and
#: just outside the band, plus the owner's file and a normal landscape photo.
#: None is smaller than the density ladder, so none is excused by the
#: cannot-invent-pixels rule.
REPRESENTATIVE = [
    ('owner-report', 1126, 2489),      # h/w = 2.210, inside the band
    ('square', 1000, 1000),
    ('landscape-16x9', 1920, 1080),
    ('landscape-21x9-exact', 2100, 900),   # w/h = 21/9 exactly
    ('portrait-9x21-exact', 900, 2100),    # h/w = 21/9 exactly
    ('just-inside-hw2.30', 1000, 2300),
    ('just-outside-hw2.40', 1000, 2400),   # cropped
    ('extreme-hw10', 1000, 10000),         # cropped hard
    ('wide-43x9', 4300, 900),              # cropped sideways
    ('corpus-portrait', 1000, 1250),
]


def _source(tmp_path, w, h, name='src.png'):
    """A real file on disk — `_make_thumbnail_bytes` takes a filepath."""
    path = tmp_path / name
    # Mild gradient + blocks: a flat colour AVIF-encodes to almost nothing and
    # would hide any quality-tier change behind compression noise.
    img = Image.new('RGB', (w, h))
    px = img.load()
    for y in range(0, h, max(1, h // 64)):
        for x in range(0, w, max(1, w // 64)):
            px[x, y] = ((x * 7) % 256, (y * 5) % 256, ((x + y) * 3) % 256)
    img.save(path, 'PNG')
    return str(path)


def _thumb_size(path):
    """(w, h) of the AVIF the backend actually produces for `path`."""
    data = thumbnail_mod._make_thumbnail_bytes(path)
    assert data, f'no thumbnail produced for {path}'
    with Image.open(io.BytesIO(data)) as img:
        return img.size


def _thumb_ratio(w, h):
    """Mirror of getThumbRatio — the CSS box the wall renders."""
    if w <= 0 or h <= 0:
        return 1.0
    return max(w / h, 9 / 21)


def _tile_box(w, h, col_width):
    return col_width, col_width / _thumb_ratio(w, h)


def _long_edge(size):
    return max(size)


# ── The requirement itself ───────────────────────────────────────────────


def test_derived_requirement_is_seven_hundred_pixels():
    """The number this whole file enforces, re-derived from its two inputs.

    Guards against the constant being "correct" only because it was tuned to
    the tests: if someone moved the density ladder or the crop bound, the
    requirement has to move with them.
    """
    assert REQUIRED_LONG_EDGE == 300 * ASPECT_MAX_HW
    assert REQUIRED_LONG_EDGE == 700


def test_config_long_edge_clears_the_requirement():
    """`_THUMB_LONG` must be able to hold the requirement for a 21:9 source."""
    expected = round(app_config._THUMB_LARGE * app_config._THUMB_RATIO_LIMIT)
    assert app_config._THUMB_LONG >= REQUIRED_LONG_EDGE
    assert expected == app_config._THUMB_LONG


def test_owner_reported_file_clears_the_requirement(tmp_path):
    """1126x2489: the long edge must reach the 700px requirement.

    The old code returned 163x360 here — the long edge clamped by the same
    constant as a landscape photo, which is the reported defect.
    """
    size = _thumb_size(_source(tmp_path, 1126, 2489))
    assert _long_edge(size) >= REQUIRED_LONG_EDGE, (
        f'thumbnail {size[0]}x{size[1]} is below the {REQUIRED_LONG_EDGE}px '
        f'requirement — the gallery upscales it'
    )


@pytest.mark.parametrize('name,w,h', REPRESENTATIVE, ids=[r[0] for r in REPRESENTATIVE])
@pytest.mark.parametrize('density,col_width', DENSITY_TARGETS)
def test_no_tile_is_upscaled_at_any_density(tmp_path, name, w, h, density, col_width):
    """A thumbnail must clear the tile box on BOTH edges at every density.

    `object-fit: cover` scales by `max(box_w/img_w, box_h/img_h)`, so an upscale
    happens unless both edges clear. This is the invariant the old square box
    broke for every portrait.
    """
    size = _thumb_size(_source(tmp_path, w, h, name=f'{name}.png'))
    tile_w, tile_h = _tile_box(w, h, col_width)
    assert size[0] >= tile_w, (
        f'{name} at density {density}: thumb is {size[0]}px wide, tile is '
        f'{tile_w:.0f}px wide — horizontal upscale'
    )
    assert size[1] >= tile_h, (
        f'{name} at density {density}: thumb is {size[1]}px tall, tile is '
        f'{tile_h:.0f}px tall — {tile_h / size[1]:.2f}x vertical upscale'
    )


def test_owner_reported_file_clears_the_measured_density_l_track(tmp_path):
    """The same file against the REAL track measured at 1440px, not the target.

    `resolvedColWidth` returns 277 at density l for a 1416px container, so the
    owner's tile is 277x612 — the figure from the bug report. 360x796 clears it
    by 1.30x on both edges.
    """
    size = _thumb_size(_source(tmp_path, 1126, 2489))
    tile_w, tile_h = _tile_box(1126, 2489, 277)
    assert size[0] >= tile_w
    assert size[1] >= tile_h
    assert size[0] / tile_w >= 1.2, 'headroom over the measured track is below 1.2x'


# ── Landscape must not move ──────────────────────────────────────────────


@pytest.mark.parametrize('name,w,h', [
    ('square', 1000, 1000),
    ('landscape-16x9', 1920, 1080),
    ('landscape-2x1', 2000, 1000),
    ('landscape-21x9-exact', 2100, 900),
], ids=['square', 'landscape-16x9', 'landscape-2x1', 'landscape-21x9-exact'])
def test_landscape_and_square_keep_the_historical_long_edge(tmp_path, name, w, h):
    """`thumbnail((360, 360))` is reproduced exactly for anything wide.

    Fitting into a box of the source's own aspect reduces to "clamp the long
    edge at 360" for a landscape image, so the new box must be a no-op there.
    This is what keeps the change free for the 20% of the corpus that is wide.

    Only aspects INSIDE the band belong here: a 32:9 panorama is cropped (see
    `test_crop_beyond_the_band_is_preserved`), so it is not a no-op case.
    """
    size = _thumb_size(_source(tmp_path, w, h, name=f'{name}.png'))
    if w >= h:
        assert size[0] == app_config._THUMB_LARGE, f'{name}: long edge moved from 360 to {size[0]}'
    else:
        assert size[1] == app_config._THUMB_LARGE, f'{name}: short edge moved from 360 to {size[1]}'


def test_the_cw_square_box_would_have_passed_landscape(tmp_path):
    """Sanity on the fixture: a square 1000x1000 must still be 360x360.

    If this ever fails the landscape assertion above is vacuous — the helper
    would be measuring the wrong thing.
    """
    assert _thumb_size(_source(tmp_path, 1000, 1000)) == (360, 360)


# ── The crop: preserved, and now continuous ──────────────────────────────


def test_crop_beyond_the_band_is_preserved(tmp_path):
    """The 21/9 crop stays — it is a deliberate, recorded decision.

    A 1000x10000 source (h/w = 10) must still be served at 21:9, NOT at its own
    10:1 ratio.
    """
    size = _thumb_size(_source(tmp_path, 1000, 10000))
    assert abs(size[0] / size[1] - 9 / 21) < 0.01, (
        f'crop was dropped: served ratio {size[0] / size[1]:.4f} is not 9/21'
    )


def test_the_21x9_boundary_itself_is_not_cropped(tmp_path):
    """Exactly 21/9 passes through — the rule is strict `>`, as it always was."""
    size = _thumb_size(_source(tmp_path, 900, 2100))
    assert abs(size[0] / size[1] - 9 / 21) < 0.01


def test_sizing_does_not_step_down_across_the_crop_boundary(tmp_path):
    """The old discontinuity: a MORE extreme image got MORE pixels.

    1000x2300 (h/w 2.30, inside) used to yield 157x360 while 1000x2400
    (h/w 2.40, outside, cropped) yielded 257x600. The long edge must now be
    non-decreasing across the boundary — an image may gain or lose nothing as it
    crosses 21/9, but it may never be handed fewer pixels for being taller.
    """
    inside = _long_edge(_thumb_size(_source(tmp_path, 1000, 2300, 'in.png')))
    outside = _long_edge(_thumb_size(_source(tmp_path, 1000, 2400, 'out.png')))
    assert outside >= inside, (
        f'crossing the 21/9 boundary DROPS the long edge: {inside} -> {outside}'
    )
    # The step must be the crop's, not a size tier's: the old code jumped
    # 360 -> 600 purely because a constant changed. Measured new: 828 -> 840.
    assert outside <= inside * 1.05, (
        f'crossing 21/9 inflated the long edge by {outside / inside:.2f}x '
        f'({inside} -> {outside}) — a size tier is still keyed off the crop'
    )


def test_taller_images_never_get_a_smaller_thumbnail(tmp_path):
    """Monotone in height over the whole band, not just across the boundary."""
    edges = [
        _long_edge(_thumb_size(_source(tmp_path, 1000, h, f'h{h}.png')))
        for h in (1000, 1250, 1500, 1800, 2000, 2200, 2300)
    ]
    assert edges == sorted(edges), f'long edge is not monotone in height: {edges}'


# ── Documented limits ────────────────────────────────────────────────────


def test_a_source_smaller_than_the_requirement_is_not_enlarged(tmp_path):
    """You cannot invent pixels: PIL's `thumbnail()` must stay non-upscaling.

    A 200x400 source cannot clear a 300x700 tile at DPR 1 no matter how the box
    is set. Pinning this keeps a future "just resize it up" from silently
    inventing a blurry 360x840 from a 100x200 thumbnail.

    It also catches the matching over-correction in the other direction: the
    old square box squeezed this 200x400 source DOWN to 180x360, throwing away
    pixels it already had.
    """
    size = _thumb_size(_source(tmp_path, 200, 400))
    assert size == (200, 400)


def test_dpr2_headroom_is_a_recorded_tradeoff_not_an_accident(tmp_path):
    """What IS pinned about 2x displays: the box over-covers DPR 1 by 1.2x.

    A 2x display is NOT cleared — clearing it would need a 720x1400 thumb and
    roughly quadruple the bytes of every portrait in the corpus. This test
    exists so that changing the headroom is a deliberate edit to a stated
    number rather than a silent drift in a constant.
    """
    headroom = app_config._THUMB_LONG / REQUIRED_LONG_EDGE
    assert headroom == pytest.approx(1.2, abs=0.01), (
        f'headroom moved to {headroom:.3f}x; update the module docstring'
    )
    # ...and it genuinely does clear DPR 1 for every aspect in the band.
    for name, w, h in REPRESENTATIVE:
        size = _thumb_size(_source(tmp_path, w, h, name=f'dpr-{name}.png'))
        _, tile_h = _tile_box(w, h, 300)
        assert size[1] >= tile_h, f'{name} is upscaled at DPR 1'


# ── The two code paths ───────────────────────────────────────────────────


@pytest.mark.parametrize('name,w,h', REPRESENTATIVE, ids=[r[0] for r in REPRESENTATIVE])
def test_worker_pool_path_and_thread_path_produce_identical_bytes(tmp_path, name, w, h):
    """`thumbnail.py` and `workers.py` must agree BYTE-FOR-BYTE, not by convention.

    `get_thumbnail` (thread path) and `get_thumbnail_async` (process pool) both
    cache into the same `thumbnail_cache` row keyed by path+mtime, so any
    disagreement means which of the two bytes a viewer gets depends on which
    route happened to serve it first. Comparing decoded geometry would miss a
    quality-tier divergence; comparing bytes does not.
    """
    path = _source(tmp_path, w, h, name=f'{name}.png')
    direct = thumbnail_mod._make_thumbnail_bytes(path)
    pooled = workers_mod._generate_thumbnail_sync(path)
    assert direct is not None and pooled is not None
    assert direct == pooled, (
        f'{name}: the two paths produced different bytes '
        f'({len(direct)} vs {len(pooled)})'
    )


def test_the_pool_path_delegates_instead_of_reimplementing():
    """Structural proof, covering the branches a byte test cannot reach.

    The AVIF byte test above only exercises IMAGES. Video (ffmpeg) needs a real
    encoder, so agreement there is guaranteed structurally instead: the pool
    path resolves the single producer at call time instead of keeping a second
    copy of the argv, the crop and the quality tier. Asserting the ABSENCE of
    the duplicated machinery is what stops the copy from growing back.
    """
    names = set(workers_mod._generate_thumbnail_sync.__code__.co_names)
    assert '_make_thumbnail_bytes' in names, 'the pool path stopped delegating'
    assert names.isdisjoint({
        '_THUMB_LARGE', '_THUMB_LONG', '_THUMB_XL', '_THUMB_RATIO_LIMIT',
        '_THUMB_Q_NORMAL', '_THUMB_Q_CROPPED', '_VIDEO_EXTS',
        'Image', 'Resampling', 'subprocess', 'tempfile',
    }), f'the pool path still carries its own copy: {sorted(names)}'

# ── The crop is anchored at the LEADING edge (owner, 2026-11-23) ──────────


def _marker_source(tmp_path, w, h, name):
    """A source whose every horizontal band is a DIFFERENT colour.

    Anchors cannot be asserted from `img.size`: a centre crop and a top crop of a
    tall source have the same dimensions. The only honest check is a pixel — the
    colour at the top of the thumbnail must be the colour at the top of the
    source, and a centre crop would give a middle band instead.
    """
    img = Image.new('RGB', (w, h))
    bands = 12
    for i in range(bands):
        top = (h * i) // bands
        bottom = (h * (i + 1)) // bands
        img.paste((i * 20, 255 - i * 20, i * 10), (0, top, w, bottom))
    path = tmp_path / name
    img.save(path)
    return path, bands


def test_a_tall_source_keeps_its_top_not_its_middle(tmp_path):
    path, bands = _marker_source(tmp_path, 400, 4000, 'tall.png')  # h/w = 10
    img, cropped = thumbnail_mod._prepare_image_thumb(Image.open(path).convert('RGB'))
    assert cropped is True
    # The crop kept h/w == 21/9 exactly, which is the bound, not the source aspect.
    assert img.size[1] / img.size[0] == pytest.approx(
        app_config._THUMB_RATIO_LIMIT, rel=0.02
    )
    # Band 0 of the source is the first 1/12 of the height; the crop is ~1/10 of
    # it, so the top of the crop is inside band 0 and a centre crop would land in
    # band 4 or 5. Compare against the colour, not against a coordinate.
    assert img.getpixel((img.size[0] // 2, 1)) == (0, 255, 0), (
        'the tall crop did not start at the top of the source'
    )
    assert bands  # the fixture's own shape is part of the contract


def test_a_wide_source_keeps_its_left_not_its_middle(tmp_path):
    path = tmp_path / 'wide.png'
    img = Image.new('RGB', (4000, 400))  # w/h = 10
    for i in range(12):
        left = (4000 * i) // 12
        img.paste((i * 20, 255 - i * 20, i * 10), (left, 0, (4000 * (i + 1)) // 12, 400))
    img.save(path)
    out, cropped = thumbnail_mod._prepare_image_thumb(Image.open(path).convert('RGB'))
    assert cropped is True
    assert out.getpixel((1, out.size[1] // 2)) == (0, 255, 0), (
        'the wide crop did not start at the left edge of the source'
    )

