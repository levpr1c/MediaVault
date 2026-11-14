"""Теги ОТ МОДЕЛИ: путь записи (таблица `file_model_tags`, не `files.tags`).

Владелец (2026-11-14): «Files that still have no real tags get tags from the
model — also a separate button, never automatic». Что проверяется:

1. теги ПИШУТСЯ и читаются обратно;
2. `files.tags` при этом не меняется — иначе флаг `fetched` и фильтры
   tagged/untagged начали бы врать для каждой тронутой строки;
3. пустой ответ модели не пишется («не нашли» — не результат);
4. повторный прогон не берёт уже размеченные строки;
5. авто-пуска у задачи НЕТ вообще.
"""

import os
import sqlite3

import pytest

from app.config import _DB_PATH
from app.services import model_tagger
from app.tasks import model_tagger as job

_PREFIX = 'model_tags_dir/'


def _seed(rows: list[tuple[str, str]]) -> None:
    """rows: (имя, теги в `files.tags`)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.execute('DELETE FROM file_model_tags WHERE path LIKE ?', (f'{_PREFIX}%',))
        for name, tags in rows:
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags) '
                'VALUES (?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', f'model-tags-{name}', 'image', 10, 1_700_000_000, tags),
            )
        conn.commit()
    finally:
        conn.close()


def _cleanup() -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.execute('DELETE FROM file_model_tags WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.commit()
    finally:
        conn.close()


def _model_rows() -> dict[str, str]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return dict(conn.execute(
            'SELECT path, tags FROM file_model_tags WHERE path LIKE ?', (f'{_PREFIX}%',),
        ).fetchall())
    finally:
        conn.close()


def _file_tags() -> dict[str, str]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return dict(conn.execute(
            "SELECT path, COALESCE(tags, '') FROM files WHERE path LIKE ?", (f'{_PREFIX}%',),
        ).fetchall())
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _isolate():
    _cleanup()
    job._progress.clear()
    job._progress.update(job._fresh_progress())
    job._cancel = False
    job._cancel_happened = False
    job._task = None
    yield
    _cleanup()


@pytest.fixture
def pending(monkeypatch, tmp_path):
    """Один файл на диске + подменённые пути/контейнер."""
    (tmp_path / 'a.jpg').write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(job, '_safe_media_path',
                        lambda rel_path, _settings=None, **_kw: str(tmp_path / os.path.basename(rel_path)))
    monkeypatch.setattr(job, '_pending_paths', _paths_of([f'{_PREFIX}a.jpg']))
    return tmp_path


def _paths_of(paths: list[str]):
    async def _fake(force: bool = False) -> list[str]:
        return list(paths)

    return _fake


def test_task_has_no_autostart_hook():
    """«Никогда автоматически» — у модуля нет стартовой функции, и вызывать нечего."""
    assert not hasattr(job, 'maybe_autostart')


async def test_tags_are_persisted_and_files_tags_are_untouched(pending, monkeypatch):
    _seed([('a.jpg', '')])
    monkeypatch.setattr(model_tagger, 'status', lambda: {
        'available': True, 'extra': True, 'model_present': True, 'model_dir': '/x',
        'model': 'wd', 'hint': '', 'reason': '', 'threshold': 0.35, 'max_tags': 32,
    })
    monkeypatch.setattr(model_tagger, 'suggest_tags',
                        lambda _path, limit=32: {'tags': ['1girl', 'solo'], 'reason': ''})

    result = await job.start(trigger='manual')
    assert result['ok'] is True
    assert result['total'] == 1
    assert await job.wait_completion() == job.STATUS_DONE

    assert _model_rows() == {f'{_PREFIX}a.jpg': '1girl,solo'}
    # Главное: колонка, по которой считаются `fetched` и tagged/untagged, цела.
    assert _file_tags() == {f'{_PREFIX}a.jpg': ''}
    assert await job.get_tags(f'{_PREFIX}a.jpg') == ['1girl', 'solo']


async def test_empty_result_is_not_persisted(pending, monkeypatch):
    """«Модель посмотрела и тегов не нашла» — не результат: строка остаётся в очереди."""
    _seed([('a.jpg', '')])
    monkeypatch.setattr(model_tagger, 'status', lambda: {
        'available': True, 'extra': True, 'model_present': True, 'model_dir': '/x',
        'model': 'wd', 'hint': '', 'reason': '', 'threshold': 0.35, 'max_tags': 32,
    })
    monkeypatch.setattr(model_tagger, 'suggest_tags',
                        lambda _path, limit=32: {'tags': [], 'reason': 'too_large'})

    await job.start(trigger='manual')
    assert await job.wait_completion() == job.STATUS_DONE
    assert _model_rows() == {}
    assert job.get_status()['skipped'] == 1
    assert job.get_status()['tagged'] == 0


async def test_repeated_run_skips_already_tagged_rows(monkeypatch):
    """Второй прогон берёт только строки, которых нет в `file_model_tags`."""
    _seed([('a.jpg', ''), ('b.jpg', '')])
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT INTO file_model_tags (path, tags, model, updated_at) VALUES (?, ?, ?, ?)',
            (f'{_PREFIX}a.jpg', '1girl', 'wd', 1_700_000_000),
        )
        conn.commit()
    finally:
        conn.close()

    listing = {
        'items': [{'path': f'{_PREFIX}a.jpg'}, {'path': f'{_PREFIX}b.jpg'}],
    }

    async def fake_list_untagged(**_kwargs):
        return listing

    monkeypatch.setattr('app.services.tagfetch_ops.list_untagged', fake_list_untagged)

    paths = await job._pending_paths(force=False)
    assert paths == [f'{_PREFIX}b.jpg']
    # `force` перезаписывает и уже размеченные — это осознанный рычаг.
    assert await job._pending_paths(force=True) == [f'{_PREFIX}a.jpg', f'{_PREFIX}b.jpg']
