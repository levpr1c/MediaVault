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

3. A later codex-security finding (MEDIUM): the async route did unbounded-cost
   image work on the event loop with only an item-count budget. Pinned at the
   bottom: the header-only pixel cap (64 MP, refused before `load()`), the
   wall-clock budget, the phash-bucket cap for the all-pairs comparison, and
   the `confirm` report that makes "not checked" distinguishable from "no
   duplicates".
"""

import os
import shutil
import sqlite3
import struct
import time
import zlib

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


# ── Внешние границы пиксельной фазы (codex-security MEDIUM, 2026-11-28) ─────
#
# Бюджета «по штукам» не хватало: маленький сжатый файл может объявить в
# заголовке сотни мегапикселей, а all-pairs внутри бакета — это n² сравнений по
# 4096 байт. Три независимые границы, и на каждую — свой тест; каждая мутация
# проверена запуском, а не предположением:
#
#   • убрать проверку заголовка (`_CONFIRM_MAX_PIXELS`) → оба oversized-теста
#     краснеют: 120 МП кандидат декодируется (медленно и на мегабайты памяти);
#   • убрать потолок бакета (`_CONFIRM_MAX_BUCKET`) → 40-файловый бакет
#     подтверждается, `buckets_skipped` остаётся 0;
#   • убрать бюджет по часам (`_CONFIRM_TIME_BUDGET`) → timeout-тест ждёт все
#     шесть медленных декодирований, `timed_out` остаётся False.


def _fake_png(path, width, height):
    """PNG-контейнер с ЗАГОЛОВКОМ width x height и одной строкой пикселей.

    `Image.open` читает IHDR и отдаёт `size`, не декодируя кадр целиком, —
    ровно то, на чём держится отказ до декодирования. Высота в заголовке
    намеренно больше, чем данных в IDAT.
    """
    os.makedirs(os.path.dirname(path), exist_ok=True)

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    ihdr = struct.pack('>IIBBBBB', width, height, 8, 0, 0, 0, 0)
    raw = b'\x00' + b'\x80' * width
    payload = (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', ihdr)
        + chunk(b'IDAT', zlib.compress(raw))
        + chunk(b'IEND', b'')
    )
    with open(path, 'wb') as fh:
        fh.write(payload)


@pytest.mark.filterwarnings('ignore::PIL.Image.DecompressionBombWarning')
def test_oversized_header_is_refused_before_decode(tmp_path, monkeypatch):
    """120 МП кандидат отвергается ПО ЗАГОЛОВКУ: `load()` не зовётся ни разу.

    Мутация: снять проверку `_CONFIRM_MAX_PIXELS` → spy фиксирует декодирование
    и тест краснеет.
    """
    big = str(tmp_path / 'huge.png')
    _fake_png(big, 12000, 10000)  # 120 000 000 px

    loads = []
    real_load = Image.Image.load

    def spy(self, *args, **kwargs):
        loads.append(self.size)
        return real_load(self, *args, **kwargs)

    monkeypatch.setattr(Image.Image, 'load', spy)

    assert dedup_route._confirm_signature(big) == (None, 'oversized')
    assert loads == [], 'кандидат выше пиксельного потолка всё-таки декодировался'


@pytest.mark.filterwarnings('ignore::PIL.Image.DecompressionBombWarning')
def test_oversized_group_is_not_confirmed_and_is_reported(auth_client, media_dir):
    """Группа из двух 120 МП файлов не подтверждается и считается в отчёте."""
    for name in ('huge_a.png', 'huge_b.png'):
        _fake_png(os.path.join(str(media_dir), 'deep_dedup', name), 12000, 10000)
        _seed_file(f'deep_dedup/{name}', 'fe00fe00fe0000c1')

    payload = _find_duplicates(auth_client)

    assert all('deep_dedup/huge_a.png' not in g for g in _paths(payload))
    assert payload['confirm']['oversized'] >= 2
    assert payload['confirm']['timed_out'] is False


def test_bucket_above_cap_is_skipped_and_reported(auth_client, media_dir):
    """Бакет больше потолка НЕ обрезается молча: он не подтверждается и считается.

    40 файлов с одним phash > `_CONFIRM_MAX_BUCKET` (32). Ответ обязан прийти
    быстро, `buckets_skipped` — вырасти, а участники — не появиться ни в одной
    группе: частичная группа означала бы предложение удалить файл, который
    ни с кем не сравнивали.

    Мутация: снять потолок → `buckets_skipped` = 0 и группа подтверждается.
    """
    src = _draw(media_dir, 'deep_dedup/bucket_src.png', 'circle')
    names = []
    for i in range(40):
        rel = f'deep_dedup/bucket_{i:02d}.png'
        shutil.copyfile(src, os.path.join(str(media_dir), rel))
        _seed_file(rel, 'fe00fe00fe0000c2')
        names.append(rel)

    started = time.monotonic()
    payload = _find_duplicates(auth_client)
    elapsed = time.monotonic() - started

    assert elapsed < 5.0, f'ответ занял {elapsed:.1f} с — бакет сравнивался попарно'
    assert payload['confirm']['buckets_skipped'] >= 1
    assert payload['confirm']['max_bucket'] == dedup_route._CONFIRM_MAX_BUCKET
    grouped = set().union(*_paths(payload)) if payload['groups'] else set()
    assert not grouped & set(names), 'обрезанная группа всё-таки предложена к удалению'


def test_time_budget_stops_confirmation_and_is_reported(auth_client, media_dir, monkeypatch):
    """Медленные декодирования упираются в бюджет по часам, и это видно в ответе.

    Мутация: снять проверку часов → все шесть декодирований выполняются,
    `timed_out` остаётся False.
    """
    monkeypatch.setattr(dedup_route, '_CONFIRM_TIME_BUDGET', 0.05)

    signature = bytes((i * 7) % 256 for i in range(64 * 64))
    calls = []

    def slow_signature(full_path):
        calls.append(full_path)
        time.sleep(0.05)
        return signature, None

    monkeypatch.setattr(dedup_route, '_confirm_signature', slow_signature)

    for i in range(6):
        rel = f'deep_dedup/slow_{i}.png'
        _draw(media_dir, rel, 'circle')
        _seed_file(rel, 'fe00fe00fe0000c3')

    started = time.monotonic()
    payload = _find_duplicates(auth_client)
    elapsed = time.monotonic() - started

    assert elapsed < 5.0
    assert payload['confirm']['timed_out'] is True
    assert len(calls) < 6, 'бюджет по часам не остановил проход'
    assert all('deep_dedup/slow_0.png' not in g for g in _paths(payload))


def test_confirm_report_names_its_limits(auth_client, media_dir):
    """Отчёт называет те же границы, что объявлены константами, и не врёт о них."""
    src = _draw(media_dir, 'deep_dedup/limits_src.png', 'circle')
    shutil.copyfile(src, os.path.join(str(media_dir), 'deep_dedup/limits_copy.png'))
    _seed_file('deep_dedup/limits_src.png', 'fe00fe00fe0000c4')
    _seed_file('deep_dedup/limits_copy.png', 'fe00fe00fe0000c4')

    payload = _find_duplicates(auth_client)
    confirm = payload['confirm']

    assert confirm['max_pixels'] == dedup_route._CONFIRM_MAX_PIXELS
    assert confirm['max_bucket'] == dedup_route._CONFIRM_MAX_BUCKET
    assert confirm['time_budget_s'] == dedup_route._CONFIRM_TIME_BUDGET
    assert confirm['budget'] == dedup_route._CONFIRM_MAX_DECODES
    assert confirm['budget_left'] == confirm['budget'] - confirm['decodes']
    assert confirm['timed_out'] is False
    assert confirm['decodes'] >= 2
    assert confirm['elapsed_s'] >= 0.0

