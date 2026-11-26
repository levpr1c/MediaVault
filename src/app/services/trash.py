"""Корзина для медиафайлов — единственный модуль, который УБИРАЕТ файл из библиотеки.

Почему так, а не `os.remove`. Медиатека лежит на FUSE-монтировании
Cryptomator, у которого нет своей корзины: удаление там необратимо, а
`gio trash` отправляет файл в `.Trash-1000` внутри vault'а, откуда он
никогда не удаляется и не виден приложению. Поэтому «удалить» здесь значит
«переложить внутрь `<media_dir>/.mv-trash/`»: сканеры и так пропускают
каталоги, начинающиеся с точки (`tasks/scan_helpers.py`), значит переехавший
файл перестаёт быть частью библиотеки, но байты остаются на месте.

Границы, которые нельзя ослаблять:
  * источник обязан лежать СТРОГО внутри media_dir (тот же барьер, что у
    `config._safe_media_path`, но проверенный по уже разрешённому пути);
  * переезд — только `os.replace` в пределах одной ФС. `OSError` (в том числе
    EXDEV) означает отказ: файл остаётся где лежал, никакого copy+delete;
  * удаление файлов существует ровно в одном месте — `purge_expired`, и оно
    дополнительно проверяет, что путь разрешается внутрь `.mv-trash/`.

Экспорт: TrashEntry, trash_file, restore, list_entries, get_entry, purge_expired
"""

import asyncio
import contextlib
import datetime
import hashlib
import os
from dataclasses import dataclass, replace

from sqlalchemy import text

from ..config import _norm_path, load_settings
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

TRASH_DIRNAME = '.mv-trash'
DEFAULT_RETENTION_DAYS = 30

_SHA256_CHUNK = 1 << 20
_LIST_LIMIT = 1000

_COLUMNS = 'id, path, original_path, size, sha256, deleted_at, restored_at, reason'


@dataclass(frozen=True)
class TrashEntry:
    """Строка таблицы `trash` (пути относительны media_dir)."""

    id: int
    path: str
    original_path: str
    size: int | None
    sha256: str | None
    deleted_at: str
    restored_at: str | None
    reason: str | None


# ── Внутренние хелперы (все синхронные) ──


def _utcnow_iso() -> str:
    return datetime.datetime.now(datetime.UTC).isoformat(timespec='seconds')


def _is_inside(path: str, root: str) -> bool:
    """Строгое вхождение пути в каталог (обе стороны уже разрешены)."""
    return path.startswith(root.rstrip(os.sep) + os.sep)


def _media_root(settings: dict) -> str | None:
    """Разрешённый media_dir или None, если библиотека не настроена/недоступна."""
    media_dir = str(settings.get('media_dir', '') or '')
    if not media_dir:
        return None
    root = _norm_path(media_dir)
    if not os.path.isdir(root):
        return None
    return root


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(_SHA256_CHUNK), b''):
            h.update(chunk)
    return h.hexdigest()


def _unique_destination(dest: str) -> str:
    """`a.jpg` → `a-1.jpg`, если цель уже занята (никогда не перезаписываем)."""
    if not os.path.exists(dest):
        return dest
    stem, ext = os.path.splitext(dest)
    n = 1
    while os.path.exists(f'{stem}-{n}{ext}'):
        n += 1
    return f'{stem}-{n}{ext}'


def _row_to_entry(row) -> TrashEntry:
    return TrashEntry(
        id=row[0],
        path=row[1],
        original_path=row[2],
        size=row[3],
        sha256=row[4],
        deleted_at=row[5],
        restored_at=row[6],
        reason=row[7],
    )


def _prune_empty_trash_dirs(trash_root: str) -> None:
    """Убирает опустевшие каталоги внутри корзины (best-effort, только внутри неё)."""
    if not os.path.isdir(trash_root):
        return
    for dirpath, _dirnames, _filenames in os.walk(trash_root, topdown=False):
        if _norm_path(dirpath) == trash_root:
            continue
        # не пусто или ФС не даёт — не ошибка уборки
        with contextlib.suppress(OSError):
            os.rmdir(dirpath)


# ── Публичный API ──


async def trash_file(
    abs_path: str,
    *,
    reason: str,
    settings: dict | None = None,
) -> TrashEntry | None:
    """Перекладывает файл в `.mv-trash/<дата>/…` и пишет строку в `trash`.

    Returns:
        TrashEntry при успехе, None при любом отказе (файл остаётся на месте,
        причина логируется). Никаких исключений наружу для «файла нет»,
        «путь вне библиотеки», «не удалось переименовать».
    """
    if settings is None:
        settings = load_settings()

    root = _media_root(settings)
    if root is None:
        log.warning('trash: refused — media_dir not configured', abs_path=abs_path)
        return None

    source = _norm_path(abs_path)
    if not _is_inside(source, root):
        log.warning('trash: refused — outside media root', abs_path=abs_path, root=root)
        return None

    # Разрешённый путь корзины: если `.mv-trash` окажется симлинком за пределы
    # библиотеки, переезд «наружу» состояться не должен.
    trash_root = _norm_path(os.path.join(root, TRASH_DIRNAME))
    if not _is_inside(trash_root, root):
        log.error('trash: refused — trash dir resolves outside media root', abs_path=abs_path)
        return None
    if _is_inside(source, trash_root):
        log.warning('trash: refused — already inside trash', abs_path=abs_path)
        return None
    if not os.path.isfile(source):
        log.warning('trash: refused — not a regular file', abs_path=abs_path)
        return None

    rel = os.path.relpath(source, root)
    if rel.startswith('..') or os.path.isabs(rel):
        log.warning(
            'trash: refused — cannot express path relative to media root',
            abs_path=abs_path,
        )
        return None

    day = datetime.datetime.now(datetime.UTC).strftime('%Y-%m-%d')
    dest = _unique_destination(os.path.join(trash_root, day, rel))
    stored_path = os.path.relpath(dest, root)

    try:
        size = os.path.getsize(source)
        digest = await asyncio.to_thread(_sha256_file, source)
    except OSError as e:
        log.error('trash: could not read', source=source, error=e)
        return None

    try:
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if not _is_inside(_norm_path(os.path.dirname(dest)), trash_root):
            log.error('trash: refused — destination resolves outside trash', abs_path=abs_path)
            return None
        os.replace(source, dest)
    except OSError as e:
        # EXDEV/ROFS/etc: файл обязан остаться на месте. Никакого copy+delete.
        log.error('trash: could not move →', source=source, dest=dest, error=e)
        return None

    deleted_at = _utcnow_iso()
    try:
        async with get_async_session() as session:
            await session.execute(
                text(
                    'INSERT INTO trash (path, original_path, size, sha256, deleted_at, reason) '
                    'VALUES (:path, :original_path, :size, :sha256, :deleted_at, :reason)'
                ),
                {
                    'path': stored_path,
                    'original_path': rel,
                    'size': size,
                    'sha256': digest,
                    'deleted_at': deleted_at,
                    'reason': reason,
                },
            )
            entry_id = int((await session.execute(text('SELECT last_insert_rowid()'))).scalar_one())
            await session.commit()
    except Exception as e:
        # Без строки в БД файл стал бы невидимым для restore(). Возвращаем его
        # на место: лучше не тронуть, чем потерять.
        log.error('trash: DB insert failed for', source=source, error=e)
        try:
            os.replace(dest, source)
        except OSError as move_back_error:
            log.error(
                'trash: could not move back after DB failure',
                dest=dest,
                move_back_error=move_back_error,
            )
        return None

    log.info('trash: moved →', rel=rel, stored_path=stored_path, entry_id=entry_id)
    return TrashEntry(
        id=entry_id,
        path=stored_path,
        original_path=rel,
        size=size,
        sha256=digest,
        deleted_at=deleted_at,
        restored_at=None,
        reason=reason,
    )


async def get_entry(trash_id: int) -> TrashEntry | None:
    """Одна запись по id, или None (в том числе когда такой нет)."""
    try:
        async with get_async_session() as session:
            row = (
                await session.execute(
                    text(f'SELECT {_COLUMNS} FROM trash WHERE id = :id'), {'id': trash_id}  # nosec B608  # column list is the module constant _COLUMNS (trash.py:43); the id is bound
                )
            ).fetchone()
    except Exception as e:
        log.error('trash: could not read entry', trash_id=trash_id, error=e)
        return None
    return _row_to_entry(row) if row is not None else None


async def list_entries(limit: int = _LIST_LIMIT) -> list[TrashEntry]:
    """Записи, которые ещё лежат в корзине, свежие сверху. Ошибка → []."""
    try:
        capped = max(1, min(int(limit), _LIST_LIMIT))
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text(
                        f'SELECT {_COLUMNS} FROM trash '  # nosec B608  # column list is the module constant _COLUMNS (trash.py:43)
                        'WHERE restored_at IS NULL ORDER BY deleted_at DESC, id DESC LIMIT :limit'
                    ),
                    {'limit': capped},
                )
            ).fetchall()
    except Exception as e:
        log.error('trash: could not list entries', error=e)
        return []
    return [_row_to_entry(r) for r in rows]


async def restore(trash_id: int, settings: dict | None = None) -> TrashEntry | None:
    """Возвращает файл на original_path. Отказ → None (причина в логе).

    Отказывает, когда: записи нет, она уже восстановлена, файла в корзине нет,
    путь не разрешается внутрь корзины, или по original_path уже что-то есть —
    перезаписывать чужой файл восстановлением нельзя.
    """
    if settings is None:
        settings = load_settings()

    root = _media_root(settings)
    if root is None:
        log.warning('trash: restore refused — media_dir not configured', trash_id=trash_id)
        return None

    trash_root = _norm_path(os.path.join(root, TRASH_DIRNAME))

    async with get_async_session() as session:
        row = (
            await session.execute(
                text(f'SELECT {_COLUMNS} FROM trash WHERE id = :id'), {'id': trash_id}  # nosec B608  # column list is the module constant _COLUMNS (trash.py:43); the id is bound
            )
        ).fetchone()
        if row is None:
            log.warning('trash: restore refused — entry not found', trash_id=trash_id)
            return None

        entry = _row_to_entry(row)
        if entry.restored_at:
            log.warning(
                'trash: restore refused — already restored at',
                trash_id=trash_id,
                restored_at=entry.restored_at,
            )
            return None

        source = _norm_path(os.path.join(root, entry.path))
        if not _is_inside(source, trash_root):
            log.error(
                'trash: restore refused — recorded path escapes trash',
                trash_id=trash_id,
                path=entry.path,
            )
            return None

        destination = _norm_path(os.path.join(root, entry.original_path))
        if not _is_inside(destination, root) or _is_inside(destination, trash_root):
            log.error(
                'trash: restore refused — original_path escapes media root',
                trash_id=trash_id,
                original_path=entry.original_path,
            )
            return None

        if not os.path.isfile(source):
            log.warning(
                'trash: restore refused — file missing in trash',
                trash_id=trash_id,
                source=source,
            )
            return None
        if os.path.exists(destination):
            log.warning(
                'trash: restore refused — destination already exists',
                trash_id=trash_id,
                destination=destination,
            )
            return None

        try:
            os.makedirs(os.path.dirname(destination), exist_ok=True)
            os.replace(source, destination)
        except OSError as e:
            log.error(
                'trash: restore failed moving →',
                trash_id=trash_id,
                source=source,
                destination=destination,
                error=e,
            )
            return None

        restored_at = _utcnow_iso()
        await session.execute(
            text('UPDATE trash SET restored_at = :ts WHERE id = :id'),
            {'ts': restored_at, 'id': trash_id},
        )
        await session.commit()

    log.info(
        'trash: restored →',
        path=entry.path,
        original_path=entry.original_path,
        trash_id=trash_id,
    )
    return replace(entry, restored_at=restored_at)


async def purge_expired(
    days: int = DEFAULT_RETENTION_DAYS,
    *,
    settings: dict | None = None,
) -> int:
    """Удаляет записи старше retention и их файлы. Возвращает число записей.

    Идемпотентно: повторный вызов на тех же данных вернёт 0. Файл удаляется,
    только если он разрешается СТРОГО внутрь `.mv-trash/`; запись, чей путь
    выходит за эту границу, остаётся в таблице и логируется как ошибка.
    """
    if settings is None:
        settings = load_settings()

    root = _media_root(settings)
    if root is None:
        log.warning('trash: purge skipped — media_dir not configured')
        return 0

    try:
        retention = max(0, int(days))
    except (TypeError, ValueError):
        retention = DEFAULT_RETENTION_DAYS

    cutoff = (
        datetime.datetime.now(datetime.UTC) - datetime.timedelta(days=retention)
    ).isoformat(timespec='seconds')

    trash_root = _norm_path(os.path.join(root, TRASH_DIRNAME))

    async with get_async_session() as session:
        rows = (
            await session.execute(
                text('SELECT id, path FROM trash WHERE deleted_at < :cutoff'),
                {'cutoff': cutoff},
            )
        ).fetchall()
        if not rows:
            return 0

        purged = 0
        for entry_id, stored_path in rows:
            target = _norm_path(os.path.join(root, stored_path or ''))
            if not _is_inside(target, trash_root):
                log.error(
                    'trash: purge skipped — path outside trash',
                    id=entry_id,
                    stored_path=stored_path,
                )
                continue
            if os.path.isfile(target):
                try:
                    os.remove(target)
                except OSError as e:
                    log.error('trash: purge could not remove', target=target, error=e)
                    continue
            await session.execute(text('DELETE FROM trash WHERE id = :id'), {'id': entry_id})
            purged += 1
        await session.commit()

    if purged:
        _prune_empty_trash_dirs(trash_root)
        log.info(
            'trash: purged expired entr(y/ies) older than day(s)',
            purged=purged,
            retention=retention,
        )
    return purged
