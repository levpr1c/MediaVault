"""Artist feeds — «Что нового» как список лент артистов.

Ни сети, ни живых данных: тесты работают на temp-БД conftest (она уже
мигрирована до head, значит `artist_feeds` существует) и убирают за собой каждую
вставленную строку. Все синтетические теги начинаются на `zzfeed`, а пути — на
`Tests/artistfeeds/`, поэтому `_purge()` может удалить ровно своё, не задев
данные других тестов.

Что проверяется:
  1. Граница: MAX(post_date), dated_count, local_count, тег без файлов.
  2. Порядок: ручные первыми, затем по количеству файлов (5 самых частых — голова).
  3. Дедуп: ручная строка для вычисляемого артиста не даёт второй записи.
  4. Мутации add/remove/up/down и их гейты.
  5. Миграция: таблица создаётся на upgrade и снимается на downgrade.

Run: uv run pytest tests/test_artist_feeds.py -v
"""

from __future__ import annotations

import sqlite3
import uuid
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import text

from alembic import command
from app.database import get_async_session
from app.services import artist_feeds as af

_HERE = Path(__file__).resolve().parent.parent

#: Ревизия, на которую накатывается artist_feeds. Резолвится по id, а не шагом:
#: на этом head появятся новые ревизии, а тест миграции этой таблицы должен
#: продолжать проверять именно её.
PREV_REV = 'd4f1a8c93b57'

TAG = 'zzfeedartist'
PREFIX = 'Tests/artistfeeds/'


# ── helpers ─────────────────────────────────────────────────────────────


async def _purge() -> None:
    """Удалить всё, что могли создать тесты этого файла."""
    async with get_async_session() as session:
        await session.execute(
            text('DELETE FROM files WHERE path LIKE :prefix'), {'prefix': f'{PREFIX}%'}
        )
        await session.execute(
            text("DELETE FROM tag_category_members WHERE tag_name LIKE 'zzfeed%'")
        )
        await session.execute(text("DELETE FROM artist_feeds WHERE tag LIKE 'zzfeed%'"))
        await session.commit()


async def _artist(tag: str) -> None:
    """Отметить тег артистом — ровно так это определяет владелец."""
    async with get_async_session() as session:
        await session.execute(
            text(
                "INSERT OR REPLACE INTO tag_category_members (tag_name, category, source) "
                "VALUES (:tag, 'artist', 'auto')"
            ),
            {'tag': tag},
        )
        await session.commit()


async def _file(tags: str, *, post_date=None, mtime: int = 1_700_000_000) -> str:
    """Одна строка `files` с уникальным путём; возвращает путь."""
    path = f'{PREFIX}{uuid.uuid4().hex}.jpg'
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, '
                'created_at, folder_type, phash, source_site, post_date, post_id) '
                "VALUES (:path, 'f.jpg', 'image', 0, :mtime, :tags, 0, 0, :mtime, "
                "'downloads', '', 'rule34', :post_date, :post_id)"
            ),
            {
                'path': path, 'mtime': mtime, 'tags': tags,
                'post_date': post_date,
                'post_id': str(post_date) if post_date else None,
            },
        )
        await session.commit()
    return path


async def _feeds() -> list[dict]:
    return (await af.list_feeds())['feeds']


async def _mine() -> list[dict]:
    """Только ленты этого файла — чужие строки (если протекли) не мешают."""
    return [feed for feed in await _feeds() if feed['tag'].startswith('zzfeed')]


# ── boundary payload (pure) ─────────────────────────────────────────────


def test_boundary_payload_library():
    assert af.boundary_payload(1_700_000_000) == {
        'post_date': 1_700_000_000, 'source': 'library',
    }


@pytest.mark.parametrize('value', [None, 0, '', 'garbage'])
def test_boundary_payload_never_invents_a_date(value):
    """Null/0/мусор — это «даты нет», а не дата 0: подставлять mtime нельзя."""
    assert af.boundary_payload(value) == {'post_date': None, 'source': 'none'}


def test_display_label_humanizes_booru_tag():
    assert af.display_label('geulimykun_(skbyunea413)') == 'geulimykun (skbyunea413)'
    assert af.display_label('shexyo') == 'shexyo'


# ── assembly (pure): order + dedup ──────────────────────────────────────


def test_assemble_pins_first_then_orders_by_count():
    pinned = [{'tag': 'manual_b', 'position': 1}, {'tag': 'manual_a', 'position': 0}]
    counted = [
        {'tag': 'small', 'local_count': 1, 'dated_count': 0, 'post_date': None},
        {'tag': 'big', 'local_count': 9, 'dated_count': 2, 'post_date': 500},
        {'tag': 'mid', 'local_count': 4, 'dated_count': 0, 'post_date': None},
    ]

    feeds = af.assemble_feeds(pinned, counted)

    assert [feed['tag'] for feed in feeds] == ['manual_a', 'manual_b', 'big', 'mid', 'small']
    assert [feed['pinned'] for feed in feeds] == [True, True, False, False, False]
    # position у ручных — их собственное число, у вычисляемых — индекс блока
    assert [feed['position'] for feed in feeds] == [0, 1, 0, 1, 2]
    assert feeds[2]['local_count'] == 9
    assert feeds[2]['boundary'] == {'post_date': 500, 'source': 'library'}


def test_assemble_never_duplicates_a_pinned_tag():
    pinned = [{'tag': 'shexyo', 'position': 0}]
    counted = [{'tag': 'shexyo', 'local_count': 55, 'dated_count': 0, 'post_date': None}]

    feeds = af.assemble_feeds(pinned, counted)

    assert [feed['tag'] for feed in feeds] == ['shexyo']
    assert feeds[0]['pinned'] is True
    # счётчики приходят из вычисления даже для ручной строки
    assert feeds[0]['local_count'] == 55


def test_assemble_keeps_pinned_tag_without_local_files():
    feeds = af.assemble_feeds([{'tag': 'ghost', 'position': 0}], [])
    assert feeds == [{
        'tag': 'ghost',
        'label': 'ghost',
        'kind': 'artist',
        'pinned': True,
        'position': 0,
        'local_count': 0,
        'dated_count': 0,
        'boundary': {'post_date': None, 'source': 'none'},
    }]


def test_tag_of_a_manual_row_is_normalized():
    """Пробелы/регистр схлопываются в канон: иначе UNIQUE не защитил бы от дубля."""
    feeds = af.assemble_feeds([{'tag': '  FeedArtist ', 'position': 0}], [])
    assert feeds[0]['tag'] == 'feedartist'
    assert feeds[0]['label'] == 'feedartist'


# ── boundary pass (DB) ──────────────────────────────────────────────────


async def test_boundary_is_max_post_date_with_counts():
    """MAX(post_date) по файлам тега + сколько из них датированы."""
    await _purge()
    try:
        await _artist(TAG)
        await _artist('zzfeedartistx')
        await _file(f'photo,{TAG},general_x', post_date=1_700_000_100)
        await _file(f'{TAG},blue_eyes', post_date=1_700_000_900)
        await _file(f'photo,{TAG}', post_date=None)
        # Тот же префикс, но ДРУГОЙ тег: substring-совпадение считалось бы ошибкой.
        await _file('photo,zzfeedartistx', post_date=1_800_000_000)

        mine = {feed['tag']: feed for feed in await _mine()}

        assert mine[TAG]['local_count'] == 3
        assert mine[TAG]['dated_count'] == 2
        assert mine[TAG]['boundary'] == {'post_date': 1_700_000_900, 'source': 'library'}
        assert mine['zzfeedartistx']['local_count'] == 1
        assert mine['zzfeedartistx']['boundary']['post_date'] == 1_800_000_000
    finally:
        await _purge()


async def test_boundary_is_none_when_no_local_file_has_a_date():
    """arтист есть локально, но ни одна строка не несёт post_date → 'none'."""
    await _purge()
    try:
        await _artist(TAG)
        await _file(f'photo,{TAG}', post_date=None)
        await _file(f'{TAG},solo', post_date=None)

        feed = next(feed for feed in await _mine() if feed['tag'] == TAG)

        assert feed['local_count'] == 2
        assert feed['dated_count'] == 0
        assert feed['boundary'] == {'post_date': None, 'source': 'none'}
    finally:
        await _purge()


async def test_boundary_for_pinned_artist_without_any_file():
    """Ручная строка не обязана иметь файлы: ответ честно говорит нулями и 'none'."""
    await _purge()
    try:
        await af.mutate_feed(TAG, 'add')

        feed = next(feed for feed in await _mine() if feed['tag'] == TAG)

        assert feed['pinned'] is True
        assert feed['local_count'] == 0
        assert feed['dated_count'] == 0
        assert feed['boundary'] == {'post_date': None, 'source': 'none'}
    finally:
        await _purge()


async def test_non_artist_tag_never_becomes_a_computed_feed():
    """Лента = тег категории artist. general-тег с файлами в список не попадает."""
    await _purge()
    try:
        await _file('photo,zzfeedgeneral,landscape', post_date=1_700_000_500)
        assert await _mine() == []
    finally:
        await _purge()


# ── per-tag wall boundaries (DB) ─────────────────────────────────────────


async def test_tag_stats_returns_a_separate_boundary_per_selected_tag():
    """Два тега — две границы, и ни один не может украсть дату у другого.

    Это ядро стены: «each selected tag keeps its OWN newness boundary».
    """
    second = 'zzfeedcopyright'
    await _purge()
    try:
        # Один файл несёт ОБА тега: у каждого счётчик свой, границы независимы.
        await _file(f'photo,{TAG}', post_date=1_766_300_000)   # 2025-12-16
        await _file(f'photo,{second}', post_date=1_761_000_000)  # 2025-10-21
        await _file(f'photo,{second}', post_date=None)

        stats = await af.tag_stats([TAG, second, 'zzfeednodate'])

        assert stats[TAG]['local_count'] == 1
        assert stats[TAG]['post_date'] == 1_766_300_000
        assert stats[second]['local_count'] == 2
        assert stats[second]['dated_count'] == 1
        assert stats[second]['post_date'] == 1_761_000_000
        # Тег без файлов всё равно получает запись — нулями, а не исключением.
        assert stats['zzfeednodate'] == {
            'tag': 'zzfeednodate', 'local_count': 0, 'dated_count': 0, 'post_date': None,
        }
    finally:
        await _purge()


async def test_tag_stats_drops_the_boundary_when_no_file_is_dated():
    """Файлы есть, но ни один не датирован → post_date=None (wall его выбросит)."""
    await _purge()
    try:
        await _file(f'photo,{TAG}', post_date=None)

        stats = await af.tag_stats([TAG])

        assert stats[TAG]['local_count'] == 1
        assert stats[TAG]['post_date'] is None
        assert af.boundary_payload(stats[TAG]['post_date']) == {
            'post_date': None, 'source': 'none',
        }
    finally:
        await _purge()


async def test_tag_kinds_prefers_the_category_and_falls_back_to_the_saved_row():
    """kind = категория тега, иначе сохранённая закладка, иначе artist."""
    await _purge()
    try:
        await _artist(TAG)
        async with get_async_session() as session:
            await session.execute(
                text(
                    "INSERT OR REPLACE INTO tag_category_members (tag_name, category, source) "
                    "VALUES ('zzfeedcopykind', 'copyright', 'auto')"
                )
            )
            await session.commit()
        await af.add_feed('zzfeedsavedkind', 'character')

        kinds = await af.tag_kinds([TAG, 'zzfeedcopykind', 'zzfeedsavedkind', 'zzfeedunknown'])

        assert kinds[TAG] == 'artist'
        assert kinds['zzfeedcopykind'] == 'copyright'
        assert kinds['zzfeedsavedkind'] == 'character'
        assert kinds['zzfeedunknown'] == 'artist'
    finally:
        await _purge()


async def test_kind_round_trips_through_the_saved_row():
    """add(kind) сохраняет тип, list_feeds его возвращает, повторный add не меняет."""
    await _purge()
    try:
        await af.mutate_feed('zzfeedkindrow', 'add', 'copyright')
        feed = next(feed for feed in await _feeds() if feed['tag'] == 'zzfeedkindrow')
        assert feed['kind'] == 'copyright'

        # Идемпотентность: INSERT OR IGNORE не перезаписывает выбранный тип.
        await af.mutate_feed('zzfeedkindrow', 'add', 'artist')
        feed = next(feed for feed in await _feeds() if feed['tag'] == 'zzfeedkindrow')
        assert feed['kind'] == 'copyright'
    finally:
        await _purge()


# ── ordering (DB) ───────────────────────────────────────────────────────


async def test_list_orders_manual_first_then_by_local_count():
    await _purge()
    try:
        for tag, count in (('zzfeedsmall', 1), ('zzfeedbig', 5), ('zzfeedmid', 3)):
            await _artist(tag)
            for _ in range(count):
                await _file(f'photo,{tag}', post_date=1_700_000_000 + count)
        await af.mutate_feed('zzfeedmanual', 'add')

        feeds = await _feeds()
        manual_tags = [feed['tag'] for feed in feeds if feed['pinned']]
        computed_tags = [feed['tag'] for feed in feeds if not feed['pinned']]

        # ручная строка первая во всём списке, даже без единого файла
        assert feeds[0]['tag'] == 'zzfeedmanual'
        assert manual_tags == ['zzfeedmanual']
        # и только ПОСЛЕ неё начинается вычисляемый блок
        assert computed_tags.index('zzfeedbig') < computed_tags.index('zzfeedmid')
        assert computed_tags.index('zzfeedmid') < computed_tags.index('zzfeedsmall')
        # вычисляемый блок невозрастающий по количеству файлов
        counts = [feed['local_count'] for feed in feeds if not feed['pinned']]
        assert counts == sorted(counts, reverse=True)
        # пять самых частых — голова этого блока, размер её называет default_count
        assert (await af.list_feeds())['default_count'] == af.DEFAULT_TOP_FEEDS == 5
        assert computed_tags[:3] == ['zzfeedbig', 'zzfeedmid', 'zzfeedsmall']
    finally:
        await _purge()


async def test_top5_head_is_the_five_frequent_artists():
    """6 артистов с разным количеством файлов → первые 5 идут строго по убыванию."""
    await _purge()
    try:
        for index in range(1, 7):
            tag = f'zzfeedtop{index}'
            await _artist(tag)
            for _ in range(index):
                await _file(f'photo,{tag}')

        mine = await _mine()

        assert [feed['tag'] for feed in mine[:5]] == [
            'zzfeedtop6', 'zzfeedtop5', 'zzfeedtop4', 'zzfeedtop3', 'zzfeedtop2',
        ]
        assert [feed['local_count'] for feed in mine[:5]] == [6, 5, 4, 3, 2]
        assert all(feed['pinned'] is False for feed in mine)
    finally:
        await _purge()


async def test_manual_row_for_computed_artist_is_not_duplicated():
    await _purge()
    try:
        await _artist(TAG)
        await _file(f'photo,{TAG}', post_date=1_700_000_700)
        await af.mutate_feed(TAG, 'add')

        feeds = await _feeds()

        assert [feed['tag'] for feed in feeds].count(TAG) == 1
        feed = next(feed for feed in feeds if feed['tag'] == TAG)
        assert feed['pinned'] is True
        assert feed['local_count'] == 1
        assert feed['boundary'] == {'post_date': 1_700_000_700, 'source': 'library'}
    finally:
        await _purge()


# ── mutations (service) ─────────────────────────────────────────────────


async def test_add_is_idempotent_and_appends():
    await _purge()
    try:
        await af.mutate_feed('zzfeedone', 'add')
        await af.mutate_feed('zzfeedone', 'add')
        await af.mutate_feed('zzfeedtwo', 'add')

        pinned = [feed for feed in await _mine() if feed['pinned']]

        assert [feed['tag'] for feed in pinned] == ['zzfeedone', 'zzfeedtwo']
        assert [feed['position'] for feed in pinned] == [0, 1]
    finally:
        await _purge()


async def test_move_reorders_and_renumbers():
    await _purge()
    try:
        for tag in ('zzfeeda', 'zzfeedb', 'zzfeedc'):
            await af.mutate_feed(tag, 'add')

        assert await af.mutate_feed('zzfeedc', 'up') is True
        assert [f['tag'] for f in await _mine()] == ['zzfeeda', 'zzfeedc', 'zzfeedb']
        assert await af.mutate_feed('zzfeeda', 'down') is True
        assert [f['tag'] for f in await _mine()] == ['zzfeedc', 'zzfeeda', 'zzfeedb']
        # повторная нумерация: позиции всегда 0..n-1 и уникальны
        assert [f['position'] for f in await _mine()] == [0, 1, 2]
        # край блока — валидная операция без изменений
        assert await af.mutate_feed('zzfeedc', 'up') is True
        assert [f['tag'] for f in await _mine()] == ['zzfeedc', 'zzfeeda', 'zzfeedb']
    finally:
        await _purge()


async def test_remove_and_missing_rows():
    await _purge()
    try:
        await af.mutate_feed('zzfeedone', 'add')
        assert await af.mutate_feed('zzfeedone', 'remove') is True
        assert [feed for feed in await _mine() if feed['pinned']] == []
        # второй remove / move по несуществующей ручной строке — False, не ошибка
        assert await af.mutate_feed('zzfeedone', 'remove') is False
        assert await af.mutate_feed('zzfeedone', 'up') is False
    finally:
        await _purge()


# ── endpoint ────────────────────────────────────────────────────────────


def test_get_requires_authentication(client):
    assert client.get('/api/new/feeds').status_code == 401


def test_get_allows_user_with_search_permission(auth_client):
    """Та же роль, что у страницы «Что нового» (routes/pages.py:222)."""
    auth_client.post('/api/new/feeds', json={'tag': 'zzfeedshape', 'action': 'add'})
    try:
        resp = auth_client.get('/api/new/feeds')
        assert resp.status_code == 200
        data = resp.json()
        assert isinstance(data['feeds'], list)
        assert data['default_count'] == af.DEFAULT_TOP_FEEDS == 5
        assert set(data['feeds'][0]) == {
            'tag', 'label', 'kind', 'pinned', 'position', 'local_count', 'dated_count',
            'boundary',
        }
        assert data['feeds'][0]['tag'] == 'zzfeedshape'
    finally:
        auth_client.post('/api/new/feeds', json={'tag': 'zzfeedshape', 'action': 'remove'})


def test_get_allowed_for_regular_user(user_client):
    assert user_client.get('/api/new/feeds').status_code == 200


def test_post_denied_for_anonymous(client):
    assert client.post(
        '/api/new/feeds', json={'tag': 'zzfeedx', 'action': 'add'}
    ).status_code == 401


def test_post_denied_for_regular_user(user_client):
    """Мутация — админская: читатель (роль user) получает 403."""
    assert user_client.post(
        '/api/new/feeds', json={'tag': 'zzfeedx', 'action': 'add'}
    ).status_code == 403


def test_post_round_trips_kind_and_rejects_an_unknown_one(auth_client):
    tag = 'zzfeedkindapi'
    try:
        resp = auth_client.post(
            '/api/new/feeds', json={'tag': tag, 'action': 'add', 'kind': 'character'}
        )
        assert resp.status_code == 200

        data = auth_client.get('/api/new/feeds').json()
        row = next(feed for feed in data['feeds'] if feed['tag'] == tag)
        assert row['kind'] == 'character'

        bad = auth_client.post(
            '/api/new/feeds', json={'tag': tag, 'action': 'add', 'kind': 'copyrightt'}
        )
        assert bad.status_code == 400
        assert bad.json() == {'error': 'invalid_kind'}
    finally:
        auth_client.post('/api/new/feeds', json={'tag': tag, 'action': 'remove'})


def test_post_add_remove_and_reorder(auth_client):
    tags = ['zzfeedapi1', 'zzfeedapi2', 'zzfeedapi3']
    try:
        for tag in tags:
            resp = auth_client.post('/api/new/feeds', json={'tag': tag, 'action': 'add'})
            assert resp.status_code == 200
            assert resp.json()['ok'] is True

        def pinned() -> list[str]:
            data = auth_client.get('/api/new/feeds').json()
            return [feed['tag'] for feed in data['feeds'] if feed['pinned']]

        assert pinned() == tags

        assert auth_client.post(
            '/api/new/feeds', json={'tag': tags[2], 'action': 'down'}
        ).status_code == 200
        assert pinned() == tags  # уже последний

        assert auth_client.post(
            '/api/new/feeds', json={'tag': tags[2], 'action': 'up'}
        ).status_code == 200
        assert pinned() == [tags[0], tags[2], tags[1]]

        resp = auth_client.post('/api/new/feeds', json={'tag': tags[2], 'action': 'remove'})
        assert resp.status_code == 200
        assert pinned() == [tags[0], tags[1]]
    finally:
        for tag in tags:
            auth_client.post('/api/new/feeds', json={'tag': tag, 'action': 'remove'})


def test_post_validation_errors(auth_client):
    assert auth_client.post('/api/new/feeds', json={}).json() == {'error': 'tag_required'}
    assert auth_client.post(
        '/api/new/feeds', json={'tag': 'x' * 201, 'action': 'add'}
    ).json() == {'error': 'tag_too_long'}
    assert auth_client.post(
        '/api/new/feeds', json={'tag': 'zzfeedx', 'action': 'nope'}
    ).json() == {'error': 'invalid_action'}
    # move/remove по артисту без ручной строки — 404, а не молчаливый 200
    assert auth_client.post(
        '/api/new/feeds', json={'tag': 'zzfeednever', 'action': 'up'}
    ).status_code == 404


def test_post_obeys_csrf(auth_client):
    """Без X-CSRF-Token мутирующий POST — 403 csrf_failed (app/csrf.py)."""
    token = auth_client.headers.pop('X-CSRF-Token')
    try:
        resp = auth_client.post('/api/new/feeds', json={'tag': 'zzfeedcsrf', 'action': 'add'})
        assert resp.status_code == 403
        assert resp.json() == {'error': 'csrf_failed'}
    finally:
        auth_client.headers['X-CSRF-Token'] = token


# ── migration ───────────────────────────────────────────────────────────


def _alembic_cfg(db_path: Path, monkeypatch: pytest.MonkeyPatch) -> Config:
    cfg = Config(str(_HERE / 'src' / 'alembic.ini'))
    cfg.get_main_option('script_location')  # memoise before nullifying
    cfg.config_file_name = None
    monkeypatch.setenv('MEDIAVAULT_ALEMBIC_DB_PATH', str(db_path))
    return cfg


def _tables(db_path: Path) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        return {row[0] for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).fetchall()}
    finally:
        conn.close()


def _columns(db_path: Path, table: str) -> set[str]:
    conn = sqlite3.connect(str(db_path))
    try:
        return {row[1] for row in conn.execute(f'PRAGMA table_info({table})').fetchall()}
    finally:
        conn.close()


def _version(db_path: Path) -> str:
    conn = sqlite3.connect(str(db_path))
    try:
        return conn.execute('SELECT version_num FROM alembic_version').fetchone()[0]
    finally:
        conn.close()


def test_migration_creates_and_drops_artist_feeds(tmp_path, monkeypatch):
    """upgrade head → таблица есть; downgrade на d4f1a8c93b57 → её нет; повтор → снова есть."""
    db_path = tmp_path / 'artist_feeds.db'
    cfg = _alembic_cfg(db_path, monkeypatch)

    command.upgrade(cfg, 'head')
    assert 'artist_feeds' in _tables(db_path)
    assert _columns(db_path, 'artist_feeds') == {
        'id', 'tag', 'position', 'enabled', 'created_at', 'kind',
    }
    # tag UNIQUE — на этом держится идемпотентность add
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            "INSERT INTO artist_feeds (tag, position, enabled, created_at) VALUES ('a', 0, 1, 0)"
        )
        # Строка без `kind` — это строка из прошлого, и она артист:
        # `DEFAULT 'artist'` в миграции c3e8a51d7b90 не украшение.
        assert conn.execute(
            "SELECT kind FROM artist_feeds WHERE tag = 'a'"
        ).fetchone() == ('artist',)
        conn.execute(
            "INSERT INTO artist_feeds (tag, position, enabled, created_at, kind) "
            "VALUES ('b', 1, 1, 0, 'copyright')"
        )
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO artist_feeds (tag, position, enabled, created_at) VALUES ('a', 1, 1, 0)"
            )
        conn.rollback()
    finally:
        conn.close()

    command.downgrade(cfg, PREV_REV)
    assert 'artist_feeds' not in _tables(db_path)
    assert _version(db_path) == PREV_REV
    # downgrade снял только свою таблицу: файлы и их колонки целы
    assert {'path', 'tags', 'post_date', 'post_id'} <= _columns(db_path, 'files')

    command.upgrade(cfg, 'head')
    assert 'artist_feeds' in _tables(db_path)


def test_migration_kind_column_drops_and_returns_alone(tmp_path, monkeypatch):
    """Шаг c3e8a51d7b90: downgrade снимает колонку, upgrade возвращает её с default.

    Закладки при этом не теряются: колонка — не таблица.
    """
    db_path = tmp_path / 'feed_kind.db'
    cfg = _alembic_cfg(db_path, monkeypatch)

    command.upgrade(cfg, 'head')
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            "INSERT INTO artist_feeds (tag, position, enabled, created_at, kind) "
            "VALUES ('keep_me', 0, 1, 0, 'character')"
        )
        conn.commit()
    finally:
        conn.close()

    command.downgrade(cfg, 'a83f5d1c9e70')
    assert _version(db_path) == 'a83f5d1c9e70'
    assert 'kind' not in _columns(db_path, 'artist_feeds')
    conn = sqlite3.connect(str(db_path))
    try:
        assert conn.execute(
            "SELECT tag FROM artist_feeds WHERE tag = 'keep_me'"
        ).fetchone() == ('keep_me',)
    finally:
        conn.close()

    command.upgrade(cfg, 'head')
    assert 'kind' in _columns(db_path, 'artist_feeds')
    conn = sqlite3.connect(str(db_path))
    try:
        # Старая строка не «переехала» в другую категорию: default — artist.
        assert conn.execute(
            "SELECT kind FROM artist_feeds WHERE tag = 'keep_me'"
        ).fetchone() == ('artist',)
    finally:
        conn.close()
