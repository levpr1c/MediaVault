"""Trash (pass 3a): медиафайлы не удаляются, а переезжают в `<media_dir>/.mv-trash/`.

Границы, которые проверяются здесь же:
  * источник вне media_dir → отказ, файл не тронут;
  * `restore` не перезаписывает существующий файл;
  * `purge_expired` удаляет только истёкшие записи и только внутри `.mv-trash/`;
  * size/sha256 фиксируются на момент переезда;
  * API list/restore/purge и его auth-гейт.

Тесты идут против общей тестовой БД (conftest поднимает её Alembic'ом),
поэтому строки, созданные тестом, удаляются в `finally`.
"""

import hashlib
import os

import pytest
from sqlalchemy import text

from app.database import get_async_session
from app.services import trash as trash_module
from app.services.trash import (
    get_entry,
    purge_expired,
    restore,
    trash_file,
)


async def _delete_rows(*ids: int) -> None:
    """Убирает за собой строки `trash`, чтобы общая тестовая БД не росла."""
    ids = tuple(i for i in ids if i)
    if not ids:
        return
    async with get_async_session() as session:
        for entry_id in ids:
            await session.execute(text('DELETE FROM trash WHERE id = :id'), {'id': entry_id})
        await session.commit()


async def _backdate(entry_id: int) -> None:
    """Сдвигает deleted_at назад, чтобы запись считалась истёкшей."""
    async with get_async_session() as session:
        await session.execute(
            text("UPDATE trash SET deleted_at = '2000-01-01T00:00:00+00:00' WHERE id = :id"),
            {'id': entry_id},
        )
        await session.commit()


def _media_dir(tmp_path) -> str:
    media = tmp_path / 'media'
    (media / 'Downloads').mkdir(parents=True)
    (media / '.mv-trash').mkdir()
    return str(media)


def _write(media: str, rel: str, payload: bytes) -> str:
    path = os.path.join(media, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(payload)
    return path


async def test_trash_moves_file_and_records_size_and_sha256(tmp_path):
    """Файл уезжает в .mv-trash/, источника больше нет, size+sha256 записаны."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    payload = b'trash-me-please' * 10
    source = _write(media, 'Downloads/cat.jpg', payload)
    expected_sha = hashlib.sha256(payload).hexdigest()

    entry = await trash_file(source, reason='remove_duplicates', settings=settings)

    assert entry is not None
    try:
        assert not os.path.exists(source), 'source must be gone after trash'
        assert entry.path.startswith('.mv-trash/'), entry.path
        assert entry.original_path == os.path.join('Downloads', 'cat.jpg')
        assert entry.size == len(payload)
        assert entry.sha256 == expected_sha
        assert entry.reason == 'remove_duplicates'
        assert entry.restored_at is None

        trashed = os.path.join(media, entry.path)
        assert os.path.isfile(trashed)
        with open(trashed, 'rb') as f:
            assert f.read() == payload

        # строка действительно в БД, а не только в возвращённом объекте
        stored = await get_entry(entry.id)
        assert stored is not None and stored.sha256 == expected_sha
    finally:
        await _delete_rows(entry.id)


async def test_restore_returns_byte_identical_file(tmp_path):
    """restore кладёт файл обратно на original_path байт-в-байт и ставит restored_at."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    payload = bytes(range(256)) * 4
    source = _write(media, 'Gallery/pic.png', payload)

    entry = await trash_file(source, reason='remove_duplicates', settings=settings)
    assert entry is not None
    try:
        restored = await restore(entry.id, settings=settings)

        assert restored is not None
        assert restored.restored_at is not None
        assert os.path.isfile(source), 'restore must put the file back'
        with open(source, 'rb') as f:
            assert f.read() == payload
        assert not os.path.exists(os.path.join(media, entry.path))

        reloaded = await get_entry(entry.id)
        assert reloaded is not None and reloaded.restored_at is not None
    finally:
        await _delete_rows(entry.id)


async def test_restore_refuses_when_destination_exists(tmp_path):
    """Если по original_path уже что-то есть — восстановление не перезаписывает."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    source = _write(media, 'Downloads/same.jpg', b'original-bytes')

    entry = await trash_file(source, reason='remove_duplicates', settings=settings)
    assert entry is not None
    try:
        _write(media, 'Downloads/same.jpg', b'new-occupant')

        restored = await restore(entry.id, settings=settings)

        assert restored is None
        with open(source, 'rb') as f:
            assert f.read() == b'new-occupant', 'occupant must not be overwritten'
        assert os.path.isfile(os.path.join(media, entry.path)), 'trashed copy must stay'
        reloaded = await get_entry(entry.id)
        assert reloaded is not None and reloaded.restored_at is None
    finally:
        await _delete_rows(entry.id)


async def test_purge_removes_only_expired_and_only_inside_trash(tmp_path):
    """Истёкшая запись удаляется; свежая остаётся; путь вне .mv-trash не трогается."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}

    expired = await trash_file(
        _write(media, 'Downloads/old.jpg', b'old'), reason='remove_duplicates', settings=settings
    )
    fresh = await trash_file(
        _write(media, 'Downloads/new.jpg', b'new'), reason='remove_duplicates', settings=settings
    )
    assert expired is not None and fresh is not None

    # «Чужая» строка: путь внутри media_dir, но ВНЕ .mv-trash/
    rogue_file = _write(media, 'Downloads/keep.jpg', b'keep-me')
    async with get_async_session() as session:
        await session.execute(
            text(
                'INSERT INTO trash (path, original_path, size, sha256, deleted_at, restored_at, reason) '
                "VALUES (:path, :original, 7, 'x', '2000-01-01T00:00:00+00:00', NULL, 'test_rogue')"
            ),
            {'path': os.path.join('Downloads', 'keep.jpg'), 'original': os.path.join('Downloads', 'keep.jpg')},
        )
        rogue_id = int((await session.execute(text('SELECT last_insert_rowid()'))).scalar_one())
        await session.commit()

    try:
        await _backdate(expired.id)

        removed = await purge_expired(30, settings=settings)

        assert removed >= 1
        assert await get_entry(expired.id) is None, 'expired row must be deleted'
        assert not os.path.exists(os.path.join(media, expired.path)), 'expired file must be gone'
        assert await get_entry(fresh.id) is not None, 'fresh row must survive'
        assert os.path.isfile(os.path.join(media, fresh.path)), 'fresh file must survive'

        # граница: файл вне .mv-trash/ не удаляется, строка остаётся
        assert os.path.isfile(rogue_file), 'file outside .mv-trash must never be removed'
        assert await get_entry(rogue_id) is not None, 'rogue row stays for a human to inspect'

        # идемпотентность
        assert await purge_expired(30, settings=settings) == 0
    finally:
        await _delete_rows(expired.id, fresh.id, rogue_id)


async def test_trash_refuses_path_outside_media_root(tmp_path):
    """Путь вне media_dir — отказ, файл остаётся на месте."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    outside = tmp_path / 'outside.jpg'
    outside.write_bytes(b'nope')

    entry = await trash_file(str(outside), reason='remove_duplicates', settings=settings)

    assert entry is None
    assert outside.is_file(), 'refused file must not be touched'


async def test_trash_refuses_path_already_inside_trash(tmp_path):
    """Повторное «удаление» уже уехавшего файла не создаёт вторую копию."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    source = _write(media, 'Downloads/twice.jpg', b'twice')

    first = await trash_file(source, reason='remove_duplicates', settings=settings)
    assert first is not None
    try:
        second = await trash_file(
            os.path.join(media, first.path), reason='remove_duplicates', settings=settings
        )
        assert second is None
        assert os.path.isfile(os.path.join(media, first.path))
    finally:
        await _delete_rows(first.id)


# ── API ──


@pytest.fixture
def trash_settings(tmp_path, monkeypatch):
    """Route-level load_settings() в тестах пуст, поэтому патчим шов модуля."""
    media = _media_dir(tmp_path)
    settings = {'media_dir': media}
    monkeypatch.setattr(trash_module, 'load_settings', lambda: settings)
    return settings


def test_api_trash_list_restore_and_purge(auth_client, trash_settings):
    """GET список → POST restore → повторный restore 409 → неизвестный id 404 → purge 200.

    Строка засевается raw sqlite3 + os.replace (как это делает trash_file), а не
    asyncio.run: TestClient держит свой event loop, и второй loop на том же
    async-движке — лишний риск, не имеющий отношения к предмету теста.
    """
    import sqlite3

    from app.database import _DB_PATH

    media = trash_settings['media_dir']
    source = _write(media, 'Downloads/api.jpg', b'api-bytes')
    trashed_rel = os.path.join('.mv-trash', '2026-11-04', 'Downloads', 'api.jpg')
    trashed_abs = os.path.join(media, trashed_rel)
    os.makedirs(os.path.dirname(trashed_abs), exist_ok=True)
    os.replace(source, trashed_abs)

    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'INSERT INTO trash (path, original_path, size, sha256, deleted_at, restored_at, reason) '
            "VALUES (?, ?, 9, 'seed', '2026-11-04T00:00:00+00:00', NULL, 'test_api')",
            (trashed_rel, os.path.join('Downloads', 'api.jpg')),
        )
        conn.commit()
        entry_id = conn.execute('SELECT last_insert_rowid()').fetchone()[0]
    finally:
        conn.close()

    try:
        listed = auth_client.get('/api/trash')
        assert listed.status_code == 200, listed.text
        body = listed.json()
        assert body['ok'] is True
        assert any(e['id'] == entry_id for e in body['entries'])
        assert body['total'] == len(body['entries'])

        restored = auth_client.post(f'/api/trash/{entry_id}/restore')
        assert restored.status_code == 200, restored.text
        assert restored.json()['ok'] is True
        assert os.path.isfile(os.path.join(media, 'Downloads', 'api.jpg'))

        again = auth_client.post(f'/api/trash/{entry_id}/restore')
        assert again.status_code == 409
        assert again.json() == {'error': 'restore_refused'}

        missing = auth_client.post('/api/trash/999999999/restore')
        assert missing.status_code == 404
        assert missing.json() == {'error': 'trash_entry_not_found'}

        purged = auth_client.post('/api/trash/purge')
        assert purged.status_code == 200, purged.text
        assert purged.json()['ok'] is True
        assert isinstance(purged.json()['removed'], int)
    finally:
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute('DELETE FROM trash WHERE id = ?', (entry_id,))
            conn.commit()
        finally:
            conn.close()


def test_api_trash_requires_admin(client):
    """Без сессии все три эндпоинта закрыты."""
    assert client.get('/api/trash').status_code in (401, 403)
    assert client.post('/api/trash/1/restore').status_code in (401, 403)
    assert client.post('/api/trash/purge').status_code in (401, 403)
