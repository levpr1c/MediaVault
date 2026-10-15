"""Contract tests: server-side ``tagged`` filter for GET /api/gallery.

Inverse of the ``untagged`` filter (``tests/test_gallery_pagination.py``), locked
red-first. «Показывать только с тегами» = только файлы с РЕАЛЬНЫМИ, добавленными
человеком тегами: мета-теги (photo/video/gif/animated/sound) и авто-аспекты
(``N:N``) не считаются. Предикат — тот же самый, что у ``fetched`` в payload
строки (``media_gallery.py:153``) и у ``untagged``, поэтому ответ не может
разойтись ни с одним из них.

Фильтр СЕРВЕРНЫЙ намеренно: клиентский ``fetched`` пишет ``fetched=1`` в URL, но
``fetchPage`` его не отправляет, из-за чего ``total``/``pages`` описывают
НЕОТФИЛЬТРОВАННОЕ множество. Здесь ``total`` и ``pages`` обязаны совпадать с
отфильтрованным набором — иначе это тот же самый баг.

Seed rows use the unique 'tgseed-' name prefix so assertions stay deterministic
even though conftest shares one temp DB across the whole pytest run.
"""

import math
import sqlite3

import pytest

from app.config import _DB_PATH
from app.database import _has_non_meta_tags

_PREFIX = 'tgseed_dir/'

# (file name, tags). Мета-теги и N:N аспекты пишем строчными — так же, как в
# test_gallery_pagination.py: SQL-предикат сравнивает LOWER(токен), а
# _has_non_meta_tags сравнивает как есть, и расхождение регистра не относится
# к этому контракту.
# Реальные теги: eta_*, theta_*. Только мета/аспект: alpha, beta, gamma, delta.
_SEED_ROWS = [
    ('alpha.jpg', ''),
    ('beta.png', 'photo'),
    ('gamma.jpg', '16:9'),
    ('delta.webm', 'video,sound,21:9'),
    ('eta_a.jpg', 'cat'),
    ('eta_b.jpg', '  dog ,  bird '),
    ('eta_c.jpg', 'CAT'),
    ('theta.jpg', 'photo,fox,3:4'),
]

_SEED_NAMES = [f'tgseed-{name}' for name, _ in _SEED_ROWS]

# Множества, выведенные из _has_non_meta_tags (см. ассерты в тестах ниже).
_TAGGED_NAMES = [
    'tgseed-eta_a.jpg',
    'tgseed-eta_b.jpg',
    'tgseed-eta_c.jpg',
    'tgseed-theta.jpg',
]
_UNTAGGED_NAMES = [
    'tgseed-alpha.jpg',
    'tgseed-beta.png',
    'tgseed-delta.webm',
    'tgseed-gamma.jpg',
]


@pytest.fixture
def tagged_seed():
    """Insert tgseed- rows into the shared temp DB; delete them on teardown."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        for idx, (name, tags) in enumerate(_SEED_ROWS):
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', f'tgseed-{name}', 'image', 200 + idx, 1_710_000_000 + idx, tags),
            )
        conn.commit()
    finally:
        conn.close()
    yield _SEED_ROWS
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.commit()
    finally:
        conn.close()


def _seed_names(payload: dict) -> list[str]:
    return sorted(f['name'] for f in payload['files'] if f['path'].startswith(_PREFIX))


# ── Основной контракт ────────────────────────────────────────────────────


def test_tagged_filter_returns_only_rows_with_real_tags(auth_client, tagged_seed):  # noqa: ARG001
    """Given: смешанные сиды. When: tagged=1. Then: ровно строки с реальными тегами."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1'})
    assert resp.status_code == 200
    body = resp.json()
    assert _seed_names(body) == _TAGGED_NAMES
    assert body['total'] == 4


def test_tagged_excludes_meta_and_aspect_only_rows(auth_client, tagged_seed):  # noqa: ARG001
    """Given: строки только с мета-тегом, только с аспектом и с их смесью. When: tagged=1. Then: все исключены."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1'})
    assert resp.status_code == 200
    names = _seed_names(resp.json())
    # Пустой CSV, чистый мета-тег, чистый аспект, мета+аспект.
    for excluded in ('tgseed-alpha.jpg', 'tgseed-beta.png', 'tgseed-gamma.jpg', 'tgseed-delta.webm'):
        assert excluded not in names
    # Смешанная строка остаётся: реальный тег перевешивает мета-тег рядом.
    assert 'tgseed-theta.jpg' in names


def test_tagged_parity_with_has_non_meta_tags(auth_client, tagged_seed):  # noqa: ARG001
    """Given: seeds. When: tagged=1. Then: набор равен выводу _has_non_meta_tags по каждой строке."""
    expected_by_helper = sorted(
        f'tgseed-{name}' for name, tags in _SEED_ROWS if _has_non_meta_tags(tags)
    )
    assert expected_by_helper == _TAGGED_NAMES

    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1'})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == expected_by_helper


def test_tagged_rows_all_carry_fetched_true(auth_client, tagged_seed):  # noqa: ARG001
    """Given: tagged=1. When: ответ. Then: payload-флаг fetched (тот же предикат) True у каждой строки."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1'})
    assert resp.status_code == 200
    seeded = [f for f in resp.json()['files'] if f['path'].startswith(_PREFIX)]
    assert seeded
    assert all(f['fetched'] is True for f in seeded)


# ── total / pages описывают ОТФИЛЬТРОВАННОЕ множество ─────────────────────


def test_tagged_total_and_pages_describe_the_filtered_set(auth_client, tagged_seed):  # noqa: ARG001
    """Given: 4 отфильтрованных строки. When: per_page=1. Then: total=4, pages=4, а не total=8."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1', 'per_page': 1})
    assert resp.status_code == 200
    body = resp.json()
    assert body['total'] == 4
    assert body['pages'] == math.ceil(4 / 1) == 4
    assert len(body['files']) == 1

    pages = [
        auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1', 'per_page': 1, 'page': p})
        for p in (1, 2, 3, 4)
    ]
    assert [p.status_code for p in pages] == [200, 200, 200, 200]
    walked = sorted(f['name'] for p in pages for f in p.json()['files'] if f['path'].startswith(_PREFIX))
    assert walked == _TAGGED_NAMES


# ── Спеллинги, регистр, пробелы ──────────────────────────────────────────


@pytest.mark.parametrize('value', ['1', 'true', 'yes'])
def test_tagged_accepts_all_three_spellings(auth_client, tagged_seed, value):  # noqa: ARG001
    """Given: 1/true/yes. When: tagged=<значение>. Then: одинаковый отфильтрованный набор."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': value})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == _TAGGED_NAMES


@pytest.mark.parametrize('value', ['  TrUe  ', 'YES', ' 1 ', 'Yes\n'])
def test_tagged_tolerates_case_and_whitespace(auth_client, tagged_seed, value):  # noqa: ARG001
    """Given: паддинг и произвольный регистр. When: tagged=<значение>. Then: фильтр всё равно включён."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': value})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == _TAGGED_NAMES


# ── Отсутствие/мусор значения = отсутствие фильтра ───────────────────────


def test_tagged_absent_returns_everything(auth_client, tagged_seed):  # noqa: ARG001
    """Given: без параметра. When: GET. Then: все 8 сидов — поведение как у отсутствующего untagged."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed'})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == sorted(_SEED_NAMES)


@pytest.mark.parametrize('value', ['', '0', 'false', 'no', 'banana', '2', 'yess'])
def test_tagged_unrecognized_value_does_not_filter(auth_client, tagged_seed, value):  # noqa: ARG001
    """Given: пустое/ложное/неизвестное значение. When: tagged=<значение>. Then: фильтр выключен, все строки."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': value})
    assert resp.status_code == 200
    assert _seed_names(resp.json()) == sorted(_SEED_NAMES)


# ── untagged не сломан ───────────────────────────────────────────────────


def test_untagged_still_works_and_is_complementary(auth_client, tagged_seed):  # noqa: ARG001
    """Given: те же сиды. When: untagged=1. Then: ровно 4 строки БЕЗ тегов, дополнение tagged-набора."""
    resp = auth_client.get('/api/gallery', params={'q': 'tgseed', 'untagged': '1'})
    assert resp.status_code == 200
    body = resp.json()
    assert _seed_names(body) == _UNTAGGED_NAMES
    assert body['total'] == 4
    assert not set(_seed_names(body)) & set(_TAGGED_NAMES)


def test_untagged_and_tagged_split_the_whole_set(auth_client, tagged_seed):  # noqa: ARG001
    """Given: все 8 сидов. When: untagged=1 и tagged=1. Then: объединение = полный набор, без пересечения."""
    with_tags = auth_client.get('/api/gallery', params={'q': 'tgseed', 'tagged': '1'})
    without = auth_client.get('/api/gallery', params={'q': 'tgseed', 'untagged': '1'})
    assert with_tags.status_code == without.status_code == 200
    a = set(_seed_names(with_tags.json()))
    b = set(_seed_names(without.json()))
    assert a & b == set()
    assert a | b == set(_SEED_NAMES)
