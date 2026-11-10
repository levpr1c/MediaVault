"""Backfill ``files.post_date`` / ``post_id`` — выборка, lookup, COALESCE, отмена.

Ни одного настоящего HTTP-запроса: ``ApiRawBackend.fetch`` подменяется
async-функцией на классе, а ``_run`` получает готовый список строк. Живая БД
тоже не нужна — тесты работают на temp-БД conftest и убирают за собой каждую
вставленную строку (``Tests/backfill/`` + теги ``zzbf``).

Что заморожено:
  1. Выборка: артисты лент первыми, по убыванию локального количества файлов.
  2. Первый датированный хит останавливает перебор источников.
  3. Промах по всем источникам НЕ трогает строку и НЕ подставляет mtime.
  4. COALESCE не перезаписывает уже записанную дату (повторный прогон безопасен).
  5. Отмена сохраняет уже записанное.
  6. Стартовый эндпоинт закрыт admin-гейтом.

Run: uv run pytest tests/test_backfill_post_dates.py -v
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text

from app.database import get_async_session
from app.tasks import backfill_post_dates as job

PREFIX = 'Tests/backfill/'

STATUS_IDLE = 'idle'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_CANCELLED = 'cancelled'


# ── seeding / cleanup ───────────────────────────────────────────────────────


async def _purge() -> None:
    async with get_async_session() as session:
        await session.execute(
            text('DELETE FROM files WHERE path LIKE :prefix'), {'prefix': f'{PREFIX}%'}
        )
        await session.execute(
            text("DELETE FROM tag_category_members WHERE tag_name LIKE 'zzbf%'")
        )
        await session.commit()


async def _artist(tag: str) -> None:
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT OR REPLACE INTO tag_category_members (tag_name, category, source) '
                "VALUES (:tag, 'artist', 'auto')"
            ),
            {'tag': tag},
        )
        await session.commit()


async def _file(*, tags: str = '', source_site: str = '', post_date=None,
                post_id=None, mtime: int = 1_700_000_000) -> str:
    """Одна строка ``files`` с 32-hex именем (md5 восстановим из filename)."""
    path = f'{PREFIX}{uuid.uuid4().hex}.jpg'
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, '
                'created_at, folder_type, phash, source_site, post_date, post_id) '
                'VALUES (:path, :name, :type, 0, :mtime, :tags, 0, 0, :mtime, '
                "'downloads', '', :source_site, :post_date, :post_id)"
            ),
            {
                'path': path, 'name': path.rsplit('/', 1)[-1], 'type': 'image',
                'mtime': mtime, 'tags': tags, 'source_site': source_site,
                'post_date': post_date, 'post_id': post_id,
            },
        )
        await session.commit()
    return path


async def _stamp(path: str):
    async with get_async_session() as session:
        return (
            await session.execute(
                text('SELECT post_date, post_id, mtime FROM files WHERE path = :path'),
                {'path': path},
            )
        ).fetchone()


def _reset() -> None:
    job._progress.clear()
    job._progress.update(job._fresh_progress())
    job._cancel = False
    job._cancel_happened = False
    job._task = None
    job._last_decision = ''


def _running(total: int) -> None:
    job._progress.clear()
    job._progress.update(job._fresh_progress())
    job._progress.update({'status': STATUS_RUNNING, 'total': total, 'task_id': 'test'})


@pytest.fixture(autouse=True)
async def clean_job():
    await _purge()
    _reset()
    yield
    await _purge()
    _reset()


def _row(path: str, *, source_site: str = '', tags: str = '') -> dict:
    return {
        'path': path,
        'name': path.rsplit('/', 1)[-1],
        'tags': tags,
        'source_site': source_site,
        'md5': path.rsplit('/', 1)[-1].split('.')[0],
    }


# ── 1. Порядок выборки: артисты лент первыми ────────────────────────────────


async def test_selection_puts_feed_artists_first_by_local_count():
    """Файл артиста с 3 локальными работами идёт раньше артиста с одной."""
    await _artist('zzbf_artist_a')
    await _artist('zzbf_artist_b')
    # Две УЖЕ датированные работы A: они не в выборке, но поднимают его счёт.
    await _file(tags='zzbf_artist_a,photo', post_date=100)
    await _file(tags='zzbf_artist_a,photo', post_date=101)
    most = await _file(tags='zzbf_artist_a,photo')
    some = await _file(tags='zzbf_artist_b')
    none = await _file(tags='photo')

    rows, _missing = await job._load_rows(10_000)
    mine = [row['path'] for row in rows if row['path'].startswith(PREFIX)]
    assert mine == [most, some, none]


async def test_site_order_prefers_row_source_then_rule34_then_danbooru():
    assert job.site_order('danbooru') == ['danbooru', 'rule34']
    assert job.site_order('rule34') == ['rule34', 'danbooru']
    assert job.site_order('') == ['rule34', 'danbooru']
    # nhentai не умеет md5-lookup — не тратим на него запрос.
    assert job.site_order('nhentai') == ['rule34', 'danbooru']


# ── 2. Первый датированный хит останавливает перебор ────────────────────────


async def test_hit_on_first_site_stops_further_lookups(monkeypatch):
    path = await _file(source_site='rule34')
    calls: list[str] = []

    async def fake_fetch(self, site, md5, settings):
        calls.append(site)
        return {'tags': ['x'], 'post_id': '42', 'changed_at': 1_700_000_000, 'created_at': ''}

    monkeypatch.setattr('backends.api_raw.ApiRawBackend.fetch', fake_fetch)

    _running(1)
    await job._run([_row(path, source_site='rule34')], 0.0)

    assert calls == ['rule34']
    stamp = await _stamp(path)
    assert stamp[0] == 1_700_000_000
    assert stamp[1] == '42'
    assert job._progress['status'] == STATUS_DONE
    assert job._progress['updated'] == 1


async def test_danbooru_created_at_is_the_date(monkeypatch):
    path = await _file(source_site='danbooru')

    async def fake_fetch(self, site, md5, settings):
        return {'tags': ['x'], 'post_id': '77', 'created_at': '2023-11-14T22:13:20Z'}

    monkeypatch.setattr('backends.api_raw.ApiRawBackend.fetch', fake_fetch)

    _running(1)
    await job._run([_row(path, source_site='danbooru')], 0.0)

    stamp = await _stamp(path)
    assert stamp[0] == 1_700_000_000
    assert stamp[1] == '77'


# ── 3. Промах не трогает строку и не подставляет mtime ──────────────────────


async def test_miss_on_all_sites_leaves_row_untouched(monkeypatch):
    path = await _file(source_site='rule34', mtime=1_711_111_111)

    async def fake_fetch(self, site, md5, settings):
        return {'tags': [], 'post_id': '', 'created_at': ''}

    monkeypatch.setattr('backends.api_raw.ApiRawBackend.fetch', fake_fetch)

    _running(1)
    await job._run([_row(path, source_site='rule34')], 0.0)

    stamp = await _stamp(path)
    assert stamp[0] is None, 'mtime попал в post_date — так нельзя'
    assert stamp[1] is None
    assert stamp[2] == 1_711_111_111, 'mtime должен остаться только в mtime'
    assert job._progress['unmatched'] == 1
    assert job._progress['updated'] == 0


# ── 4. COALESCE не перезаписывает существующую дату ─────────────────────────


async def test_existing_date_is_never_overwritten(monkeypatch):
    path = await _file(source_site='rule34', post_date=111, post_id='old')

    async def fake_fetch(self, site, md5, settings):
        return {'tags': ['x'], 'post_id': 'new', 'changed_at': 222, 'created_at': ''}

    monkeypatch.setattr('backends.api_raw.ApiRawBackend.fetch', fake_fetch)

    _running(1)
    await job._run([_row(path, source_site='rule34')], 0.0)

    stamp = await _stamp(path)
    assert stamp[0] == 111
    assert stamp[1] == 'old'


# ── 5. Отмена сохраняет уже записанное ──────────────────────────────────────


async def test_cancel_keeps_completed_rows(monkeypatch):
    first = await _file(source_site='rule34')
    skipped = await _file(source_site='rule34')
    calls: list[str] = []

    async def fake_fetch(self, site, md5, settings):
        calls.append(md5)
        if len(calls) == 1:
            return {'tags': ['x'], 'post_id': '1', 'changed_at': 1_700_000_001, 'created_at': ''}
        job._cancel = True  # отмена «пользователем» посреди прогона
        return {'tags': [], 'post_id': '', 'created_at': ''}

    monkeypatch.setattr('backends.api_raw.ApiRawBackend.fetch', fake_fetch)

    _running(3)
    await job._run([_row(first, source_site='rule34'),
                    _row(skipped, source_site='rule34'),
                    _row(await _file(source_site='rule34'), source_site='rule34')], 0.0)

    assert job._progress['status'] == STATUS_CANCELLED
    assert job._progress['updated'] == 1
    assert (await _stamp(first))[0] == 1_700_000_001
    assert (await _stamp(skipped))[0] is None


# ── 6. Статус и гейт ────────────────────────────────────────────────────────


def test_status_has_the_keys_the_panel_reads():
    status = job.get_status()
    for key in ('status', 'task_id', 'index', 'total', 'updated', 'unmatched',
                'missing_md5', 'errors', 'ms_per_file', 'eta_seconds',
                'elapsed_seconds', 'last_path', 'last_site', 'limit',
                'delay_seconds', 'started_at', 'finished_at'):
        assert key in status, key
    assert status['status'] == STATUS_IDLE


def test_start_endpoint_requires_admin(client):
    response = client.post('/api/admin/backfill-dates')
    assert response.status_code == 401


def test_status_and_cancel_endpoints_require_admin(client):
    assert client.get('/api/admin/backfill-dates/status').status_code == 401
    assert client.post('/api/admin/backfill-dates/cancel').status_code == 401
