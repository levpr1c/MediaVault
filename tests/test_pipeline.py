"""Пайплайн библиотеки: стадии, матрица авто/ручная, `manual`-источник, эндпоинты.

Матрица владельца (2026-11-14):
  первый запуск  → scan + comics, автоматом;
  поздний запуск → classify (SFW + art/real), если не закончена;
  никогда        → tagfetch и model_tags (только кнопкой).
"""

import sqlite3

import pytest

from app.config import _DB_PATH
from app.database import get_async_session
from app.state import settings as live_settings
from app.tasks import pipeline

_PREFIX = 'pipeline_dir/'


# ── Помощники ──────────────────────────────────────────────────────────────


def _detected(*, files: int = 0, comics: int = 0, tagged: int = 0, model_tagged: int = 0,
              sfw_pending: int = 0, kind_pending: int = 0, state: dict | None = None) -> dict:
    """Синтетический результат `detect()` — чтобы матрица проверялась без БД."""
    state = state or {}

    def _entry(stage: str, by_data: bool, detail: str, count: int) -> dict:
        stored = state.get(stage) or {}
        done = by_data or stored.get('status') in ('done', 'empty')
        return {'done': done, 'detail': detail, 'count': count,
                'status': stored.get('status') or ('done' if done else 'pending'),
                'stored_detail': stored.get('detail') or ''}

    return {
        pipeline.STAGE_SCAN: _entry(pipeline.STAGE_SCAN, files > 0, f'files={files}', files),
        pipeline.STAGE_COMICS: _entry(pipeline.STAGE_COMICS, comics > 0, f'comics={comics}', comics),
        pipeline.STAGE_TAGFETCH: _entry(pipeline.STAGE_TAGFETCH, tagged > 0, f'tagged={tagged}', tagged),
        pipeline.STAGE_MODEL_TAGS: _entry(pipeline.STAGE_MODEL_TAGS, model_tagged > 0,
                                          f'model_tagged={model_tagged}', model_tagged),
        pipeline.STAGE_CLASSIFY: _entry(
            pipeline.STAGE_CLASSIFY,
            files > 0 and sfw_pending == 0 and kind_pending == 0,
            f'sfw_pending={sfw_pending} kind_pending={kind_pending}',
            sfw_pending + kind_pending,
        ),
    }


def _const(value):
    async def _fake() -> int:
        return value

    return _fake


def _pair(sfw: int, kind: int):
    async def _fake() -> tuple[int, int]:
        return sfw, kind

    return _fake


def _detect(detected: dict):
    async def _fake() -> dict:
        return detected

    return _fake


@pytest.fixture
def no_spawn(monkeypatch):
    """Перехватить всё, что пайплайн пытается запустить: матрица, а не работа."""
    spawned: list[tuple[str, object]] = []
    monkeypatch.setattr(pipeline._state, 'spawn_task',
                        lambda name, coro: spawned.append((name, coro)) or None)
    yield spawned
    for _name, coro in spawned:
        close = getattr(coro, 'close', None)
        if close is not None:
            close()


@pytest.fixture
def manual_only(monkeypatch):
    """Авто-пуска у ручных стадий НЕТ: любой вызов — провал теста."""
    def _forbidden(*_args, **_kwargs):
        raise AssertionError('ручная стадия не имеет права стартовать сама')

    monkeypatch.setattr(pipeline, '_start_tagfetch', _forbidden)
    monkeypatch.setattr(pipeline, '_start_model_tags', _forbidden)


# ── Детект стадий ──────────────────────────────────────────────────────────


async def test_detect_reads_counts_and_state(monkeypatch):
    """Detection говорит по данным, а `pipeline_state` только добавляет «уже было»."""
    async def _state() -> dict:
        return {pipeline.STAGE_COMICS: {'status': 'empty', 'detail': 'no_comics_dir'}}

    monkeypatch.setattr(pipeline, '_read_state', _state)
    monkeypatch.setattr(pipeline, '_files_total', _const(10))
    monkeypatch.setattr(pipeline, '_comics_total', _const(0))
    monkeypatch.setattr(pipeline, '_tags_fetched_total', _const(0))
    monkeypatch.setattr(pipeline, '_model_tagged_total', _const(0))
    monkeypatch.setattr(pipeline, '_classify_pending', _pair(0, 2))

    detected = await pipeline.detect()
    assert detected[pipeline.STAGE_SCAN]['done'] is True
    # Комиксов нет, но стадия ОТРАБОТАЛА и сказала «нечего импортировать».
    assert detected[pipeline.STAGE_COMICS]['done'] is True
    assert detected[pipeline.STAGE_TAGFETCH]['done'] is False
    assert detected[pipeline.STAGE_MODEL_TAGS]['done'] is False
    assert detected[pipeline.STAGE_CLASSIFY]['done'] is False
    assert detected[pipeline.STAGE_CLASSIFY]['count'] == 2


async def test_first_launch_is_missing_scan_not_empty_state(monkeypatch):
    """База с файлами и пустым `pipeline_state` — НЕ первый запуск (апгрейд, не скан)."""
    monkeypatch.setattr(pipeline, '_read_state', _const({}))
    monkeypatch.setattr(pipeline, '_files_total', _const(2832))
    monkeypatch.setattr(pipeline, '_comics_total', _const(4))
    monkeypatch.setattr(pipeline, '_tags_fetched_total', _const(100))
    monkeypatch.setattr(pipeline, '_model_tagged_total', _const(0))
    monkeypatch.setattr(pipeline, '_classify_pending', _pair(0, 0))
    detected = await pipeline.detect()
    assert pipeline.is_first_launch(detected) is False


async def test_classify_done_needs_rows_and_empty_queues(monkeypatch):
    monkeypatch.setattr(pipeline, '_read_state', _const({}))
    monkeypatch.setattr(pipeline, '_files_total', _const(0))
    monkeypatch.setattr(pipeline, '_comics_total', _const(0))
    monkeypatch.setattr(pipeline, '_tags_fetched_total', _const(0))
    monkeypatch.setattr(pipeline, '_model_tagged_total', _const(0))
    monkeypatch.setattr(pipeline, '_classify_pending', _pair(0, 0))
    detected = await pipeline.detect()
    # Пустая библиотека «проклассифицирована» не бывает.
    assert detected[pipeline.STAGE_CLASSIFY]['done'] is False


# ── Матрица авто/ручная ────────────────────────────────────────────────────


async def test_first_launch_schedules_scan_and_comics_only(monkeypatch, no_spawn, manual_only):
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, True)
    monkeypatch.setitem(live_settings, 'media_dir', '/tmp/media')
    monkeypatch.setattr(pipeline, 'detect', _detect(_detected(files=0)))

    async def _forbidden() -> dict:
        raise AssertionError('на ПЕРВОМ запуске классификация не запускается')

    monkeypatch.setattr(pipeline, '_maybe_classify_autostart', _forbidden)

    outcome = await pipeline.startup()
    assert outcome['first_launch'] is True
    assert outcome['scheduled'] == [pipeline.STAGE_SCAN, pipeline.STAGE_COMICS]
    assert [name for name, _coro in no_spawn] == ['pipeline-first-launch']


async def test_first_launch_without_media_dir_schedules_nothing(monkeypatch, no_spawn):
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, True)
    monkeypatch.setitem(live_settings, 'media_dir', '')
    monkeypatch.setattr(pipeline, 'detect', _detect(_detected(files=0)))

    outcome = await pipeline.startup()
    assert outcome['scheduled'] == []
    assert 'scan:no_media_dir' in outcome['skipped']
    assert no_spawn == []


async def test_auto_can_be_switched_off(monkeypatch, no_spawn):
    """`pipeline_auto: False` — как в conftest: ни скана, ни импорта комиксов."""
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, False)
    monkeypatch.setitem(live_settings, 'media_dir', '/tmp/media')
    monkeypatch.setattr(pipeline, 'detect', _detect(_detected(files=0)))

    outcome = await pipeline.startup()
    assert outcome['scheduled'] == []
    assert 'auto:disabled' in outcome['skipped']
    assert no_spawn == []


async def test_later_launch_with_auto_off_does_not_quick_scan(monkeypatch, no_spawn):
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, False)
    monkeypatch.setitem(live_settings, 'media_dir', '/tmp/media')
    monkeypatch.setattr(pipeline, 'detect',
                        _detect(_detected(files=100, comics=3, sfw_pending=0, kind_pending=0)))

    async def _scheduled() -> dict:
        return {'sfw': 'skipped_disabled', 'content_kind': 'skipped_disabled'}

    monkeypatch.setattr(pipeline, '_maybe_classify_autostart', _scheduled)

    outcome = await pipeline.startup()
    assert outcome['scheduled'] == []
    assert 'scan:auto:disabled' in outcome['skipped']
    assert no_spawn == []


async def test_later_launch_runs_only_unfinished_classification(monkeypatch, no_spawn, manual_only):
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, True)
    monkeypatch.setattr(pipeline, 'detect',
                        _detect(_detected(files=100, comics=3, sfw_pending=7, kind_pending=4)))

    async def _scheduled() -> dict:
        return {'sfw': 'scheduled', 'content_kind': 'skipped_nothing_to_classify'}

    monkeypatch.setattr(pipeline, '_maybe_classify_autostart', _scheduled)

    outcome = await pipeline.startup()
    assert outcome['first_launch'] is False
    assert 'classify:sfw' in outcome['scheduled']
    assert 'classify:content_kind:skipped_nothing_to_classify' in outcome['skipped']
    # Ручные стадии в `scheduled` не попадают ни на одном запуске.
    assert pipeline.STAGE_TAGFETCH not in outcome['scheduled']
    assert pipeline.STAGE_MODEL_TAGS not in outcome['scheduled']


async def test_later_launch_skips_finished_classification(monkeypatch, no_spawn, manual_only):
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, True)
    monkeypatch.setitem(live_settings, 'media_dir', '/tmp/media')
    monkeypatch.setattr(pipeline, 'detect',
                        _detect(_detected(files=100, comics=3, sfw_pending=0, kind_pending=0)))

    async def _forbidden() -> dict:
        raise AssertionError('законченная стадия не перезапускается')

    monkeypatch.setattr(pipeline, '_maybe_classify_autostart', _forbidden)

    outcome = await pipeline.startup()
    # A late launch still reconciles the index with disk via the cheap quick scan.
    assert outcome['scheduled'] == ['scan:quick']
    assert 'classify:done' in outcome['skipped']
    assert [name for name, _coro in no_spawn] == ['startup-quick-scan']


async def test_second_launch_does_not_rerun_finished_comics(monkeypatch, no_spawn):
    """Стадия, отработавшая на ПЕРВОМ запуске, не повторяется на втором."""
    state = {pipeline.STAGE_COMICS: {'status': 'empty', 'detail': 'no_comics_dir'},
             pipeline.STAGE_SCAN: {'status': 'done', 'detail': 'added=10'}}
    monkeypatch.setitem(live_settings, pipeline.SETTING_AUTO, True)
    monkeypatch.setitem(live_settings, 'media_dir', '/tmp/media')
    monkeypatch.setattr(pipeline, 'detect',
                        _detect(_detected(files=10, comics=0, sfw_pending=0, kind_pending=0,
                                          state=state)))
    outcome = await pipeline.startup()
    assert outcome['first_launch'] is False
    assert pipeline.STAGE_COMICS not in outcome['scheduled']
    # Only the fast index reconciliation runs on a late launch — never full scan/comics.
    assert outcome['scheduled'] == ['scan:quick']
    assert [name for name, _coro in no_spawn] == ['startup-quick-scan']


async def test_manual_stages_are_refused_while_a_stage_runs(monkeypatch):
    """Одна стадия за раз: второй запуск получает отказ, а не две работы по диску."""
    monkeypatch.setattr(pipeline, '_active', 'scan')
    result = await pipeline.run_stage(pipeline.STAGE_TAGFETCH)
    assert result == {'ok': False, 'error': 'already_running', 'running': 'scan'}


async def test_unknown_stage_is_refused():
    result = await pipeline.run_stage('nonsense')
    assert result['ok'] is False
    assert result['error'] == 'unknown_stage'
    assert set(result['stages']) == set(pipeline.STAGES)


async def test_scan_stage_requires_media_dir(monkeypatch):
    monkeypatch.setattr(pipeline, '_active', '')
    monkeypatch.setitem(live_settings, 'media_dir', '')
    result = await pipeline.run_stage(pipeline.STAGE_SCAN)
    assert result == {'ok': False, 'error': 'no_media_dir'}


# ── Импорт комиксов из `metadata.json` ─────────────────────────────────────


def _comic_rows(title: str) -> list[tuple[int, str]]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return conn.execute(
            'SELECT p.page_number, p.file_path FROM comic_pages p '
            'JOIN comics c ON c.id = p.comic_id WHERE c.title = ? ORDER BY p.page_number',
            (title,),
        ).fetchall()
    finally:
        conn.close()


def _drop_comic(title: str) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        ids = [row[0] for row in conn.execute('SELECT id FROM comics WHERE title = ?', (title,))]
        for comic_id in ids:
            conn.execute('DELETE FROM comic_pages WHERE comic_id = ?', (comic_id,))
            conn.execute('DELETE FROM comics WHERE id = ?', (comic_id,))
        conn.commit()
    finally:
        conn.close()


async def test_comics_import_restores_a_metadata_gallery(tmp_path, monkeypatch):
    """Галерея с `metadata.json` восстанавливается: заголовок, теги и ПОРЯДОК страниц."""
    import json

    title = 'pipeline-demo-comic'
    _drop_comic(title)
    gallery = tmp_path / 'Comics' / 'demo'
    gallery.mkdir(parents=True)
    for name in ('001.jpg', '002.jpg'):
        (gallery / name).write_bytes(b'\xff\xd8\xff\xd9')
    (gallery / 'metadata.json').write_text(
        json.dumps({'title': title, 'source': 'nhentai', 'source_id': '42',
                    'tags': ['tag_a', 'tag_b'], 'pages': ['002.jpg', '001.jpg']}),
        encoding='utf-8',
    )
    monkeypatch.setitem(live_settings, 'media_dir', str(tmp_path))
    monkeypatch.setitem(live_settings, 'comics_dir', 'Comics')
    try:
        stats = await pipeline.comics_import()
        assert stats['imported'] == 1, stats
        # `metadata.json` — единственное, что знает порядок страниц лучше диска.
        assert _comic_rows(title) == [(1, 'Comics/demo/002.jpg'), (2, 'Comics/demo/001.jpg')]

        # Идемпотентность: второй проход ничего не дублирует.
        again = await pipeline.comics_import()
        assert again['imported'] == 0
        assert again['skipped'] == 1
        assert len(_comic_rows(title)) == 2
    finally:
        _drop_comic(title)


# ── `source_site = 'manual'` ───────────────────────────────────────────────


def _seed_file(path: str, source_site: str | None) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path = ?', (path,))
        conn.execute(
            'INSERT INTO files (path, name, type, size, mtime, tags, source_site) '
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
            (path, path.split('/')[-1], 'image', 10, 1_700_000_000, '', source_site),
        )
        conn.commit()
    finally:
        conn.close()


def _source_of(path: str) -> str:
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute("SELECT COALESCE(source_site, '') FROM files WHERE path = ?",
                           (path,)).fetchone()
        return row[0] if row else ''
    finally:
        conn.close()


def _cleanup_paths() -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.execute('DELETE FROM scan_results WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def clean_paths():
    _cleanup_paths()
    yield
    _cleanup_paths()


async def test_manual_source_is_written_after_a_failed_lookup(clean_paths):
    """Пост не нашёлся нигде и путь ничего не говорит → `manual`."""
    from app.tasks.scan_markers import mark_tags_not_found

    path = f'{_PREFIX}uploaded/IMG_0042.jpg'
    _seed_file(path, None)
    await mark_tags_not_found(path)
    assert _source_of(path) == 'manual'


async def test_manual_source_never_overwrites_an_existing_source(clean_paths):
    from app.tasks.scan_markers import mark_tags_not_found

    path = f'{_PREFIX}uploaded/already_known.jpg'
    _seed_file(path, 'rule34')
    await mark_tags_not_found(path)
    assert _source_of(path) == 'rule34'


async def test_manual_source_skips_paths_that_name_their_site(clean_paths):
    """`Downloads/Rule34/…` уже говорит «rule34»: штамповать `manual` — противоречие."""
    from app.tasks.scan_markers import _stamp_manual_source

    path = 'Downloads/Rule34/123456.jpg'
    _seed_file(path, None)
    try:
        async with get_async_session() as session:
            await _stamp_manual_source(session, path)
            await session.commit()
        assert _source_of(path) == ''
    finally:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM files WHERE path = ?', (path,))
            conn.commit()
        finally:
            conn.close()


# ── Эндпоинты ──────────────────────────────────────────────────────────────


def test_status_endpoint_shape(auth_client):
    response = auth_client.get('/api/admin/pipeline/status')
    assert response.status_code == 200
    payload = response.json()
    assert set(payload) >= {'first_launch', 'auto', 'running', 'stages', 'jobs'}
    assert set(payload['stages']) == set(pipeline.STAGES)
    for stage in pipeline.STAGES:
        assert set(payload['stages'][stage]) == {'done', 'status', 'detail', 'count', 'auto'}
    # Авто-путь бывает только у скана/комиксов/классификации.
    assert payload['stages'][pipeline.STAGE_SCAN]['auto'] is True
    assert payload['stages'][pipeline.STAGE_TAGFETCH]['auto'] is False
    assert payload['stages'][pipeline.STAGE_MODEL_TAGS]['auto'] is False


def test_status_requires_auth(client):
    assert client.get('/api/admin/pipeline/status').status_code in (401, 403)


def test_run_endpoint_dispatches_the_manual_stage(auth_client, monkeypatch):
    """`POST /run` доносит стадию до `run_stage` в нижнем регистре."""
    seen: list[str] = []

    async def _ok(stage: str) -> dict:
        seen.append(stage)
        return {'ok': True, 'stage': stage, 'scheduled': True}

    monkeypatch.setattr(pipeline, 'run_stage', _ok)
    response = auth_client.post('/api/admin/pipeline/run', json={'stage': 'Model_Tags'})
    assert response.status_code == 200
    assert response.json()['stage'] == 'model_tags'
    assert seen == ['model_tags']


def test_run_endpoint_maps_refusals(auth_client, monkeypatch):
    async def _unknown(stage: str) -> dict:
        return {'ok': False, 'error': 'unknown_stage', 'stages': list(pipeline.STAGES)}

    monkeypatch.setattr(pipeline, 'run_stage', _unknown)
    response = auth_client.post('/api/admin/pipeline/run', json={'stage': 'nope'})
    assert response.status_code == 400
    assert response.json()['error'] == 'unknown_stage'

    async def _busy(stage: str) -> dict:
        return {'ok': False, 'error': 'already_running', 'running': 'scan'}

    monkeypatch.setattr(pipeline, 'run_stage', _busy)
    response = auth_client.post('/api/admin/pipeline/run', json={'stage': 'tagfetch'})
    assert response.status_code == 409
    assert response.json()['running'] == 'scan'


def test_run_endpoint_rejects_a_missing_stage(auth_client):
    response = auth_client.post('/api/admin/pipeline/run', json={})
    assert response.status_code == 400
    assert response.json()['error'] == 'unknown_stage'
