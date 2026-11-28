"""Pixel confirmation + comics-page exclusion in POST /api/find-duplicates.

Two real false positives the owner hit on 2026-11-28:

1. Pages of DIFFERENT comic editions shared a phash (translations of one page,
   blank white/black pages) and the modal offered to trash a whole page. Fixed
   by excluding every path present in `comic_pages` from grouping.
2. Two DIFFERENT drawings (both rear views — one with a dress over the
   buttock, one without — both 1553x2048) shared the dhash
   `b2b27071716168e8`. A perceptual hash is a candidate filter, not proof.
   Fixed by confirming every candidate group on pixels: 64x64 grayscale split
   into 8x8-px blocks, compared by the WORST block's mean absolute difference
   (limit 5.0 out of 255). A global mean would keep the pair together; a
   locally changed element must push one block over the line.

Both fixes are pinned here. Remove the `comic_pages` filter and
`test_comic_page_is_never_grouped` fails; remove the pixel confirmation and
`test_different_pictures_with_same_phash_stay_apart` (plus the live-pair and
blank-page tests) fail.
"""

import os
import shutil
import sqlite3

import pytest
from PIL import Image, ImageDraw

from app import state as app_state
from app.config import _DB_PATH
from app.routes import dedup as dedup_route

# A Cryptomator/vault path that is locked or missing simply skips the live test.
LIVE_MEDIA_DIR = os.path.expanduser('~/.local/share/Cryptomator/mnt/Encrypted files')
LIVE_PAIR = (
    'Downloads/Rule34/fabb857b44c5a3ba3f91db12e238023d.jpg',
    'Downloads/Rule34/e807bb1afbe75179ccf636e6e09dccf3.jpg',
)


def _db():
    return sqlite3.connect(_DB_PATH)


def _seed_file(rel_path, phash, width=160, height=120, size=1000):
    conn = _db()
    try:
        conn.execute(
            'INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags, width, height, phash) '
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [rel_path, os.path.basename(rel_path), 'image', size, 0, '', width, height, phash],
        )
        conn.commit()
    finally:
        conn.close()


def _seed_comic_page(rel_path):
    """Register a path in `comic_pages` (FKs are off in SQLite by default)."""
    conn = _db()
    try:
        conn.execute(
            'INSERT INTO comics (id, title, created_at, source) VALUES (900, ?, 0, ?)',
            ['dedup test comic', 'manual'],
        )
        conn.execute(
            'INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (900, 1, ?)',
            [rel_path],
        )
        conn.commit()
    finally:
        conn.close()


def _draw(base, rel_path, kind, size=(160, 120)):
    """Write an image whose pixel layout depends on `kind`."""
    full = os.path.join(str(base), rel_path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    img = Image.new('RGB', size, 'white')
    draw = ImageDraw.Draw(img)
    if kind == 'vertical':
        draw.rectangle([0, 0, size[0] // 2 - 1, size[1] - 1], fill='black')
    elif kind == 'horizontal':
        draw.rectangle([0, 0, size[0] - 1, size[1] // 2 - 1], fill='black')
    elif kind == 'circle':
        draw.ellipse([20, 10, 140, 110], fill='black')
    img.save(full)
    return full


@pytest.fixture
def media_dir(monkeypatch, tmp_path):
    """Isolate media_dir and neutralise the unrelated stale-record cleanup.

    `find-duplicates` walks every `files` row and DELETEs rows whose file is
    gone. That branch is not under test here, and the shared temp DB is full of
    rows seeded by other tests with no file behind them — letting it run would
    prune their fixtures. The comics filter and the pixel confirmation are both
    applied before/independently of it.
    """
    monkeypatch.setitem(app_state.settings, 'media_dir', str(tmp_path))
    async def _noop(_path):
        return None

    monkeypatch.setattr(dedup_route, '_relocate_or_clean', _noop)
    return tmp_path


def _paths(payload):
    return [{f['path'] for f in g['files']} for g in payload['groups']]


def _find_duplicates(auth_client):
    resp = auth_client.post('/api/find-duplicates')
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_comic_page_is_never_grouped(auth_client, media_dir):
    """Same file content, same phash — but one path is a comic page.

    Removing the `comic_pages` exclusion groups them and fails here.
    """
    _draw(media_dir, 'deep_dedup/page.png', 'circle')
    shutil.copyfile(
        os.path.join(str(media_dir), 'deep_dedup/page.png'),
        os.path.join(str(media_dir), 'deep_dedup/page_copy.png'),
    )
    _seed_file('deep_dedup/page.png', 'fe00fe00fe000001')
    _seed_file('deep_dedup/page_copy.png', 'fe00fe00fe000001')
    _seed_comic_page('deep_dedup/page.png')

    payload = _find_duplicates(auth_client)

    assert {'deep_dedup/page.png', 'deep_dedup/page_copy.png'} not in _paths(payload)
    assert all('deep_dedup/page.png' not in group for group in _paths(payload))


def test_different_pictures_with_same_phash_stay_apart(auth_client, media_dir):
    """Two DIFFERENT drawings forced onto one phash must not be one group.

    Removing the 64x64 pixel confirmation makes this fail.
    """
    _draw(media_dir, 'deep_dedup/vertical.png', 'vertical')
    _draw(media_dir, 'deep_dedup/horizontal.png', 'horizontal')
    _seed_file('deep_dedup/vertical.png', 'fe00fe00fe000002')
    _seed_file('deep_dedup/horizontal.png', 'fe00fe00fe000002')

    payload = _find_duplicates(auth_client)

    assert {'deep_dedup/vertical.png', 'deep_dedup/horizontal.png'} not in _paths(payload)


def test_local_detail_splits_group(auth_client, media_dir):
    """A single local change must split the pair; a global mean would not.

    Base is a horizontal gradient, the copy has one 24x24 black patch (~1.4%
    of the frame). Measured: global MAD 0.58 and global RMS 4.61 (both under
    the 5.0 limit), worst 8x8 block 24.92 (over it). Replacing the block metric
    with a global mean/RMS makes this test fail while the pair is regrouped.
    """
    base = Image.new('RGB', (200, 200))
    draw = ImageDraw.Draw(base)
    for x in range(200):
        draw.line([(x, 0), (x, 200)], fill=(x * 255 // 199,) * 3)
    os.makedirs(os.path.join(str(media_dir), 'deep_dedup'), exist_ok=True)
    base.save(os.path.join(str(media_dir), 'deep_dedup/gradient.png'))
    edited = base.copy()
    ImageDraw.Draw(edited).rectangle([20, 20, 43, 43], fill=(0, 0, 0))
    edited.save(os.path.join(str(media_dir), 'deep_dedup/gradient_patched.png'))
    _seed_file('deep_dedup/gradient.png', 'fe00fe00fe000005')
    _seed_file('deep_dedup/gradient_patched.png', 'fe00fe00fe000005')

    payload = _find_duplicates(auth_client)

    assert {'deep_dedup/gradient.png', 'deep_dedup/gradient_patched.png'} not in _paths(payload)


def test_identical_copies_are_still_grouped(auth_client, media_dir):
    """Confirmation must not split genuine duplicates (guard against overreach)."""
    _draw(media_dir, 'deep_dedup/orig.png', 'circle')
    shutil.copyfile(
        os.path.join(str(media_dir), 'deep_dedup/orig.png'),
        os.path.join(str(media_dir), 'deep_dedup/copy.png'),
    )
    _seed_file('deep_dedup/orig.png', 'fe00fe00fe000003')
    _seed_file('deep_dedup/copy.png', 'fe00fe00fe000003')

    payload = _find_duplicates(auth_client)
    groups = [g for g in _paths(payload) if 'deep_dedup/orig.png' in g]

    assert len(groups) == 1
    assert groups[0] == {'deep_dedup/orig.png', 'deep_dedup/copy.png'}


def test_blank_pages_are_not_offered(auth_client, media_dir):
    """Degenerate (flat) images carry nothing to confirm, so they are dropped.

    Decision recorded: flat white/black files are never grouped, not even as a
    separate class — there is no pixel evidence that they are the same picture.
    """
    _draw(media_dir, 'deep_dedup/blank_a.png', 'blank', size=(160, 120))
    _draw(media_dir, 'deep_dedup/blank_b.png', 'blank', size=(100, 200))
    _seed_file('deep_dedup/blank_a.png', 'fe00fe00fe000004', width=160, height=120)
    _seed_file('deep_dedup/blank_b.png', 'fe00fe00fe000004', width=100, height=200)

    payload = _find_duplicates(auth_client)
    paths = _paths(payload)

    assert all('deep_dedup/blank_a.png' not in g for g in paths)
    assert all('deep_dedup/blank_b.png' not in g for g in paths)


@pytest.mark.skipif(
    not all(os.path.exists(os.path.join(LIVE_MEDIA_DIR, p)) for p in LIVE_PAIR),
    reason='live Cryptomator vault is locked or the two files are gone',
)
def test_live_rule34_pair_is_split(auth_client, media_dir):
    """The exact live pair from the owner's report stays in two groups.

    Both are 1553x2048 and share dhash b2b27071716168e8 yet differ by one
    local element (the dress over the buttock). The block metric must separate
    them: measured worst-block error is 25.92 against the 5.0 limit.
    """
    for rel in LIVE_PAIR:
        dest = os.path.join(str(media_dir), 'deep_dedup', os.path.basename(rel))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(LIVE_MEDIA_DIR, rel), dest)
        _seed_file('deep_dedup/' + os.path.basename(rel), 'b2b27071716168e8', width=1553, height=2048)

    payload = _find_duplicates(auth_client)
    live_paths = {'deep_dedup/' + os.path.basename(p) for p in LIVE_PAIR}

    assert live_paths not in _paths(payload)
