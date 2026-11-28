"""DB management routes: 14 routes for DB and cache management.

Экспорт: db_mgmt_router
"""

import asyncio
import contextlib
import json
import os
import secrets
import shutil
import sqlite3
import tempfile
import time
from typing import cast

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import text
from sqlalchemy.engine import CursorResult
from sqlalchemy.pool import QueuePool
from starlette.background import BackgroundTask
from starlette.responses import FileResponse

from .. import state as _state
from ..auth import _invalidate_users_cache, require_admin, require_auth
from ..config import _DB_PATH, _ensure_db_dir
from ..config import load_settings as _load_settings
from ..config import save_settings as _save_settings
from ..database import _db_gate, async_engine, get_async_session
from ..logging_setup import get_logger
from ..schemas import CacheBusterResult, ImportDbResult, OkResult
from ..services.backup import create_import_backup
from ..services.cache import invalidate_tag_read_caches
from ..services.db_index import meta_only_tags
from ..services.thumbnail import _get_thumbnail, _regen_all_thumbnails
from ..tasks.scan import quick_scan as _quick_scan

log = get_logger(__name__)

db_mgmt_router = APIRouter()


# ── Гейт GOD (codex-security HIGH, 2026-11-29) ────────────────────────────
#
# `require_admin` принимает И `admin`, И `god`. Для большинства роутов это
# правильно, но экспорт/импорт БД — не операция над данными, а операция над
# УЧЁТНЫМИ записями:
#   * экспорт отдаёт файл, в котором лежит таблица `users` (хеши паролей,
#     TOTP-секреты, recovery-коды) и таблица `sessions` (готовые токены);
#   * импорт УСТАНАВЛИВАЕТ этот файл как живой, и `_invalidate_users_cache()`
#     делает привезённую `users` авторитетной — роли, права и хеши.
#
# То есть `admin` мог экспортировать credential-таблицу, а импортом сделать
# себя god. Ровно эту границу и держит роль `god`, поэтому оба роута теперь
# за ЯВНОЙ проверкой роли, а не за `require_admin`.
#
# Деталь — СТРОКА, не dict: глобальный обработчик делает `str(exc.detail)`
# (`app/__init__.py:508`), поэтому dict-деталь уехала бы клиенту как
# `{"error": "{'error': 'forbidden', ...}"}`. Со строкой тело — документированная
# форма проекта `{"error": "forbidden"}`.
async def require_god(request: Request) -> dict[str, str | bool]:
    """Depends: require_auth + роль РОВНО 'god'.

    `god` проходит (роль выдаётся только миграцией/первым аккаунтом), все
    остальные роли — 403. Ноль пользователей (открытый доступ на личной
    установке) синтезирует роль `admin`, поэтому экспорт/импорт до
    `/setup` недоступны — и это правильно: экспортировать нечего, а импортом
    можно было бы завести себе учётную запись.
    """
    user = await require_auth(request)
    if not user.get('authenticated'):
        raise HTTPException(status_code=401, detail={'error': 'auth_required'})
    if user.get('role') != 'god':
        log.debug(
            '[Auth] require_god: FORBIDDEN',
            user=user.get('username'),
            role=user.get('role'),
            path=request.url.path,
        )
        raise HTTPException(status_code=403, detail='forbidden')
    return user


# ── Routes ────────────────────────────────────────────────────────────────


def _vacuum_into(target: str) -> None:
    """Snapshot the live DB into ``target`` (sync; run via asyncio.to_thread).

    VACUUM INTO refuses an existing path, hence mkdtemp + a fixed name.
    """
    conn = sqlite3.connect(_DB_PATH, timeout=30)
    try:
        conn.execute(f"VACUUM INTO '{target.replace(chr(39), chr(39) * 2)}'")
    finally:
        conn.close()


@db_mgmt_router.get('/api/export_db')
async def api_export_db(request: Request, user: dict = Depends(require_god)):
    """Send a consistent snapshot of the DB file as a download.

    WAL mode is set on every connection (``database._set_sqlite_pragma``), so the
    main file alone is NOT a complete snapshot: any transaction committed since
    the last checkpoint lives in ``-wal`` and would be missing from a plain
    ``FileResponse(_DB_PATH)``. Snapshot through ``VACUUM INTO`` — the same
    mechanism ``services/backup.py`` uses, and the reason its docstring warns
    about exactly this — and stream the snapshot.

    ГЕЙТ: только ``god`` (``require_god``). Снимок содержит таблицу ``users``
    (хеши паролей, TOTP-секреты) и ``sessions`` (готовые токены), поэтому
    это credential-экспорт, а не «скачать базу».
    """
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=400, content={'error': 'no database'})
    snap_dir = tempfile.mkdtemp(prefix='mediavault-export-')
    snapshot = os.path.join(snap_dir, 'mediavault.db')
    try:
        await asyncio.to_thread(_vacuum_into, snapshot)
    except BaseException:
        with contextlib.suppress(OSError):
            shutil.rmtree(snap_dir, ignore_errors=True)
        raise
    return FileResponse(
        snapshot,
        media_type='application/octet-stream',
        filename='mediavault.db',
        background=BackgroundTask(shutil.rmtree, snap_dir, True),
    )


# ── Import DB (hardened) ──────────────────────────────────────────────

_MAX_IMPORT_BYTES = 1 << 30
_STREAM_CHUNK = 1 << 20
_SQLITE_MAGIC = b'SQLite format 3\x00'
_INTEGRITY_CHECK_LIMIT = 512 << 20  # 512 MiB
_SWAP_DRAIN_TIMEOUT = 60  # секунд


def _validate_db_file(path: str, size: int) -> tuple[bool, str]:
    """Проверяет SQLite-файл: magic-заголовок, целостность, обязательные таблицы."""
    try:
        with open(path, 'rb') as f:
            if f.read(16) != _SQLITE_MAGIC:
                return False, 'not a SQLite database (bad magic header)'
        conn = sqlite3.connect(path, timeout=30)
        try:
            check = 'quick_check' if size > _INTEGRITY_CHECK_LIMIT else 'integrity_check'
            rows = conn.execute(f'PRAGMA {check}').fetchall()
            if rows and rows[0][0] != 'ok':
                return False, f'{check} failed: {rows[0][0]}'
            missing = []
            for table in ('files', 'alembic_version'):
                r = conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
                    (table,),
                ).fetchone()
                if not r:
                    missing.append(table)
            if missing:
                return False, 'missing required table(s): ' + ','.join(missing)
            return True, ''
        finally:
            conn.close()
    except Exception as e:
        return False, str(e)


async def _run_alembic_upgrade_on(db_path: str) -> None:
    """Запускает alembic upgrade head против конкретного файла.

    env.py читает MEDIAVAULT_ALEMBIC_DB_PATH override → живой движок не
    затрагивается; миграция в потоке (asyncio.run внутри env.py легален
    только вне event loop).
    """
    from pathlib import Path

    from alembic.config import Config

    from alembic import command

    cfg = Config(str(Path(__file__).parent.parent.parent / 'alembic.ini'))
    cfg.get_main_option('script_location')
    cfg.config_file_name = None
    os.environ['MEDIAVAULT_ALEMBIC_DB_PATH'] = db_path
    try:
        await asyncio.to_thread(command.upgrade, cfg, 'head')
    finally:
        os.environ.pop('MEDIAVAULT_ALEMBIC_DB_PATH', None)


def _remove_db_sidecars() -> None:
    """Удаляет -wal/-shm рядом с БД (подавляет FileNotFoundError)."""
    for side in ('-wal', '-shm'):
        with contextlib.suppress(FileNotFoundError):
            os.remove(_DB_PATH + side)


# ── Аутентификационное состояние: импорт = ДАННЫЕ, а не доступ ────────────
#
# (codex-security HIGH, 2026-11-29)
#
# Что было: `_validate_db_file` проверяла только magic-заголовок SQLite и
# наличие `files`/`alembic_version`, а `_swap_db_file` устанавливала
# привезённый файл как живой. Таблица `users` приезжала вместе с файлом и
# становилась АВТОРИТЕТНОЙ: `_invalidate_users_cache()` после свопа делал её
# источником ролей, прав и хешей паролей. `admin` (не god) мог экспортировать
# эту таблицу и импортом сделать себя god — то есть обойти границу, ради
# которой роль `god` и существует.
#
# Что теперь — две НЕЗАВИСИМЫЕ меры (и это важно: гейт по роли и проверка
# содержимого — разные вещи, гейт можно обойти правкой файла, проверку — нет):
#
#   1. ОТКАЗ (400) — привезённый файл не может изменить множество богов и не
#      может добавить аккаунты. Проверяется ДО свопа, файл не трогается.
#   2. СОХРАНЕНИЕ — после свопа живые `users`/`sessions` возвращаются в файл
#      БД целиком (схема + индексы + строки). Привезённые учётные данные,
#      TOTP-секреты, recovery-коды и сессии не становятся авторитетными НИКОГДА:
#      импортируются данные библиотеки, а не доступ к ней.
#
# Правило (1) сформулировано как «сравнение с живым», а не как «сравнение с
# файлом»: экспорт→импорт одного и того же файла обязан проходить (это
# штатный round-trip), поэтому сверяются МНОЖЕСТВА, а не строки.
_AUTH_TABLES = ('users', 'sessions')


def _read_auth_state(db_path: str) -> dict:
    """Снимок таблиц `users`/`sessions` из файла БД: схема, индексы, строки.

    Пустой словарь — если файла нет: тогда и сохранять нечего.
    """
    if not os.path.exists(db_path):
        return {}
    state: dict = {}
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        for table in _AUTH_TABLES:
            row = conn.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
                (table,),
            ).fetchone()
            if not row or not row[0]:
                state[table] = None
                continue
            cur = conn.execute(f'SELECT * FROM "{table}"')
            columns = [d[0] for d in cur.description]
            indexes = [
                r[0]
                for r in conn.execute(
                    "SELECT sql FROM sqlite_master WHERE type='index' "
                    "AND tbl_name=? AND sql IS NOT NULL",
                    (table,),
                ).fetchall()
            ]
            state[table] = {
                'sql': row[0],
                'columns': columns,
                'rows': cur.fetchall(),
                'indexes': indexes,
            }
    finally:
        conn.close()
    return state


def _column_index(columns: list[str], name: str) -> int | None:
    try:
        return columns.index(name)
    except ValueError:
        return None


def _usernames(state: dict) -> set[str]:
    users = state.get('users')
    if not users:
        return set()
    idx = _column_index(users['columns'], 'username')
    if idx is None:
        return set()
    return {row[idx] for row in users['rows'] if row[idx]}


def _god_usernames(state: dict) -> set[str]:
    """Имена аккаунтов с ролью `god`."""
    users = state.get('users')
    if not users:
        return set()
    role_idx = _column_index(users['columns'], 'role')
    name_idx = _column_index(users['columns'], 'username')
    if role_idx is None or name_idx is None:
        return set()
    return {row[name_idx] for row in users['rows'] if (row[role_idx] or '') == 'god'}


def _demoted_gods(state: dict, live: dict) -> set[str]:
    """Живые боги, которых привезённый файл понижает до другой роли.

    Обратная сторона «множество богов не изменилось»: файл, где `alice` —
    уже не god, тоже менял бы идентичность бога, если бы его принимали.
    """
    imported_users = state.get('users')
    live_users = live.get('users')
    if not imported_users or not live_users:
        return set()
    imported_role = _column_index(imported_users['columns'], 'role')
    imported_name = _column_index(imported_users['columns'], 'username')
    live_role = _column_index(live_users['columns'], 'role')
    live_name = _column_index(live_users['columns'], 'username')
    if None in (imported_role, imported_name, live_role, live_name):
        return set()
    live_gods = {
        row[live_name]
        for row in live_users['rows']
        if (row[live_role] or '') == 'god'
    }
    demoted = set()
    for row in imported_users['rows']:
        if row[imported_name] in live_gods and (row[imported_role] or '') != 'god':
            demoted.add(row[imported_name])
    return demoted


def _god_user_ids(state: dict) -> set[int]:
    users = state.get('users')
    if not users:
        return set()
    id_idx = _column_index(users['columns'], 'id')
    role_idx = _column_index(users['columns'], 'role')
    if id_idx is None or role_idx is None:
        return set()
    return {row[id_idx] for row in users['rows'] if (row[role_idx] or '') == 'god'}


def _session_claims_foreign_god(state: dict, live: dict) -> bool:
    """True, если привезённая сессия заявляет роль `god` не для живого бога.

    Сессионная строка — это готовый токен с payload'ом (`data`), и в payload'е
    лежит `role`. Приезжающая сессия с `role='god'` — это manufactured-сессия,
    и она тем более неприемлема, что её `user_id` указывает не на бога.

    Свои сессии (те, чей id есть в ЖИВОЙ таблице `sessions`) пропускаются:
    строка сессии обязана пережить удаление пользователя (на это и сделан
    `sessions.user_id` без FK), поэтому в живой базе честно лежат сессии
    удалённых аккаунтов — и их повторный приезд в экспорте это норма, а не
    нарушение. Кроме того, привезённые сессии НЕ ПРИНИМАЮТСЯ в любом случае
    (после свопа возвращаются живые) — этот отказ ловит именно
    manufactured-сессию, которой в живой базе нет.
    """
    sessions = state.get('sessions')
    if not sessions:
        return False
    data_idx = _column_index(sessions['columns'], 'data')
    id_idx = _column_index(sessions['columns'], 'id')
    uid_idx = _column_index(sessions['columns'], 'user_id')
    if data_idx is None:
        return False
    live_sessions = live.get('sessions')
    live_ids: set[str] = set()
    if live_sessions:
        live_id_idx = _column_index(live_sessions['columns'], 'id')
        if live_id_idx is not None:
            live_ids = {row[live_id_idx] for row in live_sessions['rows']}
    god_ids = _god_user_ids(live)
    for row in sessions['rows']:
        if id_idx is not None and row[id_idx] in live_ids:
            continue  # это одна из наших сессий
        try:
            data = json.loads(row[data_idx] or '{}')
        except (TypeError, ValueError):
            continue
        if not isinstance(data, dict) or data.get('role') != 'god':
            continue
        uid = row[uid_idx] if uid_idx is not None else None
        if uid is None:
            uid = data.get('user_id')
        try:
            uid = int(uid)
        except (TypeError, ValueError):
            return True
        if uid not in god_ids:
            return True
    return False


def _check_imported_auth_state(imported: dict, live: dict) -> tuple[bool, str]:
    """Отказывает импорту, который изменил бы богов или добавил аккаунты.

    Возвращает ``(ok, error_code)``; ``error_code`` — snake_case код, который
    уходит клиенту в ``{'error': <code>}`` (форма проекта).

    Правило про богов — «привезённый файл НЕ ВЫДАЁТ бога и НЕ СНИМАЕТ его»,
    а не «множества совпадают»: экспорт недельной давности (где бога ещё не
    было) — законный импорт библиотеки, и живой бог всё равно остаётся богом
    (живые `users` возвращаются после свопа). Совпадение множеств было бы
    строже не по делу и ломало бы круговую выгрузку/загрузку одного файла.
    """
    imported_users = imported.get('users')
    if imported_users and imported_users['rows']:
        # 1. Новый бог (второй бог или повышение обычного аккаунта) — отказ.
        if _god_usernames(imported) - _god_usernames(live):
            return False, 'import_changes_god_accounts'
        # 2. Понижение живого бога — тоже смена идентичности бога.
        if _demoted_gods(imported, live):
            return False, 'import_changes_god_accounts'
        # 3. Новых аккаунтов быть не должно: учётные записи — не данные.
        extra = _usernames(imported) - _usernames(live)
        if extra:
            return False, 'import_adds_accounts'
    # 4. Сессия, заявляющая бога, которого нет среди живых богов, — отказ.
    if _session_claims_foreign_god(imported, live):
        return False, 'import_changes_god_accounts'
    return True, ''


def _restore_auth_state(db_path: str, state: dict) -> None:
    """Возвращает живые `users`/`sessions` в файл БД (схема + индексы + строки).

    Приведённый файл может содержать СВОЮ `users` — она выбрасывается целиком,
    вместе с её схемой: живая схема authoritative (в ней, например, TOTP-колонки,
    которых в старом файле может не быть). Восстановление идёт под тем же
    `_db_gate.write()`, что и своп, поэтому читатель никогда не увидит файл
    без таблицы `users`.
    """
    if not state:
        return
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        for table in _AUTH_TABLES:
            snap = state.get(table)
            if not snap:
                continue
            conn.execute(f'DROP TABLE IF EXISTS "{table}"')
            conn.execute(snap['sql'])
            for index_sql in snap['indexes']:
                conn.execute(index_sql)
            if snap['rows']:
                marks = ','.join('?' * len(snap['columns']))
                quoted = ','.join(f'"{c}"' for c in snap['columns'])
                conn.executemany(
                    f'INSERT INTO "{table}" ({quoted}) VALUES ({marks})',
                    snap['rows'],
                )
        conn.commit()
    finally:
        conn.close()


async def _swap_db_file(tmp: str, backup_path: str, auth_state: dict | None = None) -> None:
    """Quiesce БД, меняет файлы, валидирует, откатывается при failure.

    ``auth_state`` — снимок живых `users`/`sessions`: после свопа они
    возвращаются в файл (см. ``_restore_auth_state``). Откат при ошибке
    восстанавливает и файл, и (через backup) учётные записи.
    """
    async with _db_gate.write():
        await async_engine.dispose()
        # belt: при gate reader'ы уже 0, но ловим in-flight checkedout-сессии
        deadline = time.monotonic() + _SWAP_DRAIN_TIMEOUT
        while cast(QueuePool, async_engine.sync_engine.pool).checkedout() > 0:
            if time.monotonic() > deadline:
                raise RuntimeError('timeout waiting for in-flight DB sessions')
            await asyncio.sleep(0.05)

        _remove_db_sidecars()
        try:
            os.replace(tmp, _DB_PATH)
            ok, err = await asyncio.to_thread(_validate_db_file, _DB_PATH, os.path.getsize(_DB_PATH))
            if not ok:
                raise RuntimeError(f'post-swap validation failed: {err}')
            if auth_state:
                await asyncio.to_thread(_restore_auth_state, _DB_PATH, auth_state)
        except asyncio.CancelledError:
            _remove_db_sidecars()
            os.replace(backup_path, _DB_PATH)
            _remove_db_sidecars()
            await async_engine.dispose()
            raise
        except BaseException:
            _remove_db_sidecars()
            os.replace(backup_path, _DB_PATH)
            _remove_db_sidecars()
            await async_engine.dispose()
            log.error('import_db: swap failed, restored pre-import backup', backup_path=backup_path)
            raise


@db_mgmt_router.post('/api/import_db', response_model=ImportDbResult)
async def api_import_db(file: UploadFile = File(...), user: dict = Depends(require_god)):
    """Replace the DB with an uploaded file (validated, backed up, swap-safe).

    ГЕЙТ: только ``god`` (``require_god``) — импорт устанавливает файл, в
    котором может лежать таблица ``users``, то есть это операция над доступом,
    а не над данными.

    АУТЕНТИФИКАЦИОННОЕ СОСТОЯНИЕ НЕ ИМПОРТИРУЕТСЯ (независимо от гейта):
      * привезённый файл, который объявляет другое множество богов, добавляет
        аккаунты или заявляет сессию с ролью ``god`` — ОТКАЗ (400), файл не
        трогается;
      * живые ``users``/``sessions`` возвращаются в файл БД после свопа, так
        что привезённые хеши паролей, TOTP-секреты и сессии не становятся
        авторитетными никогда.
    """
    if not file.filename:
        return JSONResponse(status_code=400, content={'error': 'empty filename'})
    if _state.db_import_in_progress:
        return JSONResponse(status_code=409, content={'error': 'import already in progress'})
    _state.db_import_in_progress = True
    tmp = None
    try:
        _ensure_db_dir()
        tmp = _DB_PATH + '.import_tmp'

        # стриминг аплоада с жёстким лимитом (не читаем всё в RAM)
        written = 0
        with open(tmp, 'wb') as f:
            while True:
                chunk = await file.read(_STREAM_CHUNK)
                if not chunk:
                    break
                written += len(chunk)
                if written > _MAX_IMPORT_BYTES:
                    raise ValueError(f'file too large (> {_MAX_IMPORT_BYTES >> 20} MiB)')
                f.write(chunk)
        if written == 0:
            raise ValueError('empty file')
        log.info('import_db: received bytes', written=written)

        ok, err = await asyncio.to_thread(_validate_db_file, tmp, written)
        if not ok:
            raise ValueError(f'invalid database: {err}')

        await _run_alembic_upgrade_on(tmp)

        # ── Проверка привезённого аутентификационного состояния (ДО свопа) ──
        live_auth = await asyncio.to_thread(_read_auth_state, _DB_PATH)
        imported_auth = await asyncio.to_thread(_read_auth_state, tmp)
        ok, err = _check_imported_auth_state(imported_auth, live_auth)
        if not ok:
            log.warning(
                'import_db rejected: auth state would change',
                reason=err,
                user=user.get('username', ''),
            )
            raise ValueError(err)

        backup_path = await asyncio.to_thread(create_import_backup)
        if not backup_path:
            raise RuntimeError('failed to create pre-import backup')

        await _swap_db_file(tmp, backup_path, live_auth)
        tmp = None  # consumed by swap

        _invalidate_users_cache()
        _state.api_cache.clear()
        _state.md5_cache.clear()
        invalidate_tag_read_caches(reason='import_db')
        log.info('import_db: swap OK', backup=os.path.basename(backup_path))
        return {'ok': True, 'backup': os.path.basename(backup_path)}
    except ValueError as e:
        log.error('import_db rejected', error=e)
        return JSONResponse(status_code=400, content={'error': str(e)})
    finally:
        _state.db_import_in_progress = False
        if tmp and os.path.exists(tmp):
            with contextlib.suppress(OSError):
                os.remove(tmp)


@db_mgmt_router.post('/api/clear_thumb_cache', response_model=OkResult)
async def api_clear_thumb_cache(request: Request, user: dict = Depends(require_admin)):
    log.debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            result = await session.execute(text('DELETE FROM thumbnail_cache'))
            count = cast(CursorResult, result).rowcount
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log.info('clear_thumb_cache removed entries + checkpoint', count=count)
    return {'ok': True}


@db_mgmt_router.post('/api/regenerate_thumbnails', response_model=OkResult)
async def api_regenerate_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Regenerate all thumbnails in background thread."""
    log.info('regenerate_thumbnails')
    if _state.thumb_regen_progress['running']:
        started_at = _state.thumb_regen_progress.get('_started_at')
        if started_at is not None and (time.time() - started_at) > 1800:
            log.info(
                'regenerate_thumbnails: stale lock auto-cleared',
                duration=time.time() - started_at,
            )
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_progress['_started_at'] = None
        else:
            return JSONResponse(status_code=409, content={'error': 'already running'})
    _state.spawn_task('regen-thumbs', asyncio.to_thread(_regen_all_thumbnails))
    from ..services import metrics
    metrics.thumb_regens_total.labels(kind='all').inc()
    return {'ok': True}


@db_mgmt_router.get('/api/regenerate_thumbnails_status', response_model=dict)
async def api_regenerate_thumbnails_status(request: Request, user: dict = Depends(require_admin)):
    """Progress of the running thumbnail regeneration.

    Was the one endpoint in the whole router without an auth dependency (the
    routes KB flagged it as "the existing unauthenticated leak"). It leaked the
    media_dir-derived total file count to anyone. Now gated like every sibling;
    both callers (``static/vue/src/admin/composables/useRegenThumbnails.ts``
    and ``static/legacy/tagfetch/api.js``) already ride the admin session.
    """
    return _state.thumb_regen_progress


async def _regen_missing_thumbnails():
    try:
        s = _load_settings()
        media_dir = s.get('media_dir', '')
        async with get_async_session() as session:
            result = await session.execute(text('SELECT path FROM files WHERE type IN ("image", "video")'))
            files = result.fetchall()
        total = len(files)
        generated = 0
        skipped = 0
        _state.thumb_regen_progress.clear()
        _state.thumb_regen_progress.update({'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'missing'})
        log.debug('_regen_missing_thumbnails: checking files', total=total)
        for i, row in enumerate(files):
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            if os.path.exists(full):
                data = await asyncio.to_thread(_get_thumbnail, full)
                if data:
                    generated += 1
                else:
                    skipped += 1
            else:
                skipped += 1
            _state.thumb_regen_progress['current'] = i + 1
            _state.thumb_regen_progress['skipped'] = skipped
        log.debug(
            '_regen_missing_thumbnails: generated, skipped total',
            generated=generated,
            skipped=skipped,
            total=total,
        )
    except Exception as e:
        log.error('_regen_missing_thumbnails error', error=e)
    finally:
        _state.thumb_regen_progress['running'] = False


@db_mgmt_router.post('/api/generate_missing_thumbnails', response_model=OkResult)
async def api_generate_missing_thumbnails(request: Request, user: dict = Depends(require_admin)):
    """Generate thumbnails for files that don't have one yet (async)."""
    log.info('generate_missing_thumbnails')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})
    _state.spawn_task('regen-missing', _regen_missing_thumbnails())
    from ..services import metrics
    metrics.thumb_regens_total.labels(kind='missing').inc()
    return {'ok': True}


# ── POST-start + GET-observe split for the thumbnail-regeneration SSE ──────
#
# The stream used to be a bare GET that regenerated every thumbnail (and
# ``DELETE FROM thumbnail_cache``). A GET that writes is reachable by a
# cross-site top-level navigation — the session cookie rides it — and
# ``EventSource`` cannot POST, so the write moved behind a POST that hands out a
# one-time token the stream must present. TTL is 60 s: the client opens the
# EventSource in the same tick as the POST resolves, so the token only has to
# survive one round trip; keeping it far below a page lifetime means a URL that
# escapes into history/logs is dead before anyone can replay it. It is single
# use regardless of the clock — consumed on the first connect.
REGEN_STREAM_TOKEN_TTL = 60
_regen_stream_tokens: dict[str, tuple[float, int | None]] = {}


def _mint_regen_stream_token(owner: int | None) -> str:
    now = time.time()
    for stale in [t for t, (expires, _) in _regen_stream_tokens.items() if expires <= now]:
        _regen_stream_tokens.pop(stale, None)
    token = secrets.token_urlsafe(32)
    _regen_stream_tokens[token] = (now + REGEN_STREAM_TOKEN_TTL, owner)
    return token


def _consume_regen_stream_token(token: str, owner: int | None) -> bool:
    entry = _regen_stream_tokens.get(token) if token else None
    if entry is None:
        return False
    expires, minted_for = entry
    if expires <= time.time():
        _regen_stream_tokens.pop(token, None)
        return False
    if minted_for != owner:
        return False
    _regen_stream_tokens.pop(token, None)
    return True


@db_mgmt_router.post('/api/regenerate_thumbnails/start', response_model=dict)
async def api_regenerate_thumbnails_start(request: Request, user: dict = Depends(require_admin)):
    """Clear the thumbnail cache and prepare a regeneration; returns the token.

    The destructive part lives HERE, not in the stream, so the only request that
    can wipe ``thumbnail_cache`` is one the admin actually POSTed. The heavy
    lifting still happens in the stream, which the caller opens immediately.
    """
    log.info('regenerate_thumbnails/start')
    if _state.thumb_regen_progress['running']:
        started_at = _state.thumb_regen_progress.get('_started_at')
        if started_at is not None and (time.time() - started_at) > 1800:
            log.info(
                'regenerate_thumbnails/start: stale lock auto-cleared',
                duration=time.time() - started_at,
            )
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_progress['_started_at'] = None
        else:
            return JSONResponse(status_code=409, content={'error': 'already running'})
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM thumbnail_cache'))
        await session.commit()
    token = _mint_regen_stream_token(request.session.get('user_id'))
    return {'ok': True, 'token': token, 'expires_in': REGEN_STREAM_TOKEN_TTL}


@db_mgmt_router.get('/api/regenerate_thumbnails/stream')
async def api_regen_thumbnails_stream(
    request: Request,
    token: str = '',
    user: dict = Depends(require_admin),
):
    """SSE observer of a thumbnail regeneration started by ``.../start``.

    This endpoint WRITES (it regenerates every thumbnail), so it may not be
    reachable by a bare cross-site GET: the session cookie rides top-level
    navigations and ``<img>``/``<a>`` alike. ``EventSource`` cannot POST, hence
    the split — ``POST /api/regenerate_thumbnails/start`` deletes the cache and
    mints a one-time token, and this stream refuses to run without it. The SSE
    payloads are byte-for-byte what they were before the split.
    """
    if not _consume_regen_stream_token(token, request.session.get('user_id')):
        return JSONResponse(status_code=403, content={'error': 'invalid_token'})
    log.info('regenerate_thumbnails/stream')
    if _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=409, content={'error': 'already running'})

    async def generate():
        try:
            s = _load_settings()
            media_dir = s.get('media_dir', '')
            async with get_async_session() as session:
                result = await session.execute(text('SELECT path FROM files WHERE type IN ("image", "video")'))
                files = result.fetchall()
            total = len(files)
            generated = 0
            skipped = 0
            failed = 0
            _state.thumb_regen_progress.clear()
            _state.thumb_regen_progress.update({'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'})
            _state.thumb_regen_cancel = False

            log.debug('regen_thumbnails/stream: regenerating thumbnails', total=total)
            yield f'data: {json.dumps({"type": "start", "total": total})}\n\n'

            for i, row in enumerate(files):
                if _state.thumb_regen_cancel:
                    yield f'data: {json.dumps({"type": "cancelled", "current": i, "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
                    log.debug('regen_thumbnails/stream: cancelled at', index=i, total=total)
                    return

                full = os.path.join(media_dir, row[0]) if media_dir else row[0]
                t0 = time.time()
                status = 'skipped'

                if os.path.exists(full):
                    try:
                        data = await asyncio.to_thread(_get_thumbnail, full)
                        elapsed = time.time() - t0
                        if data:
                            status = 'generated'
                            generated += 1
                            log.debug(
                                'regen_thumbnails GENERATED',
                                index=i + 1,
                                total=total,
                                elapsed=elapsed,
                                row=row[0],
                            )
                        else:
                            status = 'failed'
                            failed += 1
                            log.debug(
                                'regen_thumbnails FAILED',
                                index=i + 1,
                                total=total,
                                elapsed=elapsed,
                                row=row[0],
                            )
                    except Exception as e:
                        elapsed = time.time() - t0
                        status = 'failed'
                        failed += 1
                        log.debug(
                            'regen_thumbnails ERROR',
                            index=i + 1,
                            total=total,
                            elapsed=elapsed,
                            row=row[0],
                            error=e,
                        )
                else:
                    elapsed = time.time() - t0
                    skipped += 1
                    log.debug(
                        'regen_thumbnails SKIP (not found)',
                        index=i + 1,
                        total=total,
                        elapsed=elapsed,
                        row=row[0],
                    )

                _state.thumb_regen_progress['current'] = i + 1
                _state.thumb_regen_progress['skipped'] = skipped

                yield f'data: {json.dumps({"type": "progress", "current": i + 1, "total": total, "status": status, "path": row[0], "generated": generated, "skipped": skipped, "failed": failed})}\n\n'

            yield f'data: {json.dumps({"type": "done", "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
            log.debug(
                'regen_thumbnails/stream: generated, skipped, failed total',
                generated=generated,
                skipped=skipped,
                failed=failed,
                total=total,
            )
        except asyncio.CancelledError:
            raise
        except GeneratorExit:
            pass
        except Exception as e:
            log.error('regen_thumbnails/stream error', error=e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _state.thumb_regen_progress['running'] = False
            _state.thumb_regen_cancel = False

    return StreamingResponse(generate(), media_type='text/event-stream')


@db_mgmt_router.post('/api/cancel_regen', response_model=OkResult)
async def api_cancel_regen(request: Request, user: dict = Depends(require_admin)):
    """Cancel ongoing thumbnail regeneration."""
    if not _state.thumb_regen_progress['running']:
        return JSONResponse(status_code=400, content={'error': 'not running'})
    _state.thumb_regen_cancel = True
    log.info('cancel_regen: cancellation requested')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_browser_cache', response_model=CacheBusterResult)
async def api_clear_browser_cache(request: Request, user: dict = Depends(require_admin)):
    s = _load_settings()
    s['cache_buster'] = s.get('cache_buster', 0) + 1
    _save_settings(s)
    log.info('clear_browser_cache: busted to', s_cache_buster=s['cache_buster'])
    return {'ok': True, 'cache_buster': s['cache_buster']}


@db_mgmt_router.post('/api/clear_tag_cache', response_model=OkResult)
async def api_clear_tag_cache(request: Request, user: dict = Depends(require_admin)):
    """Clear API cache, MD5 cache, tag read caches, and scan_results table."""
    log.info('clear_tag_cache')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    invalidate_tag_read_caches(reason='clear_tag_cache')
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM scan_results'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log.info('clear_tag_cache: cleared api/md5/tag_read caches, scan_results + checkpoint')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_database', response_model=OkResult)
async def api_clear_database(request: Request, user: dict = Depends(require_admin)):
    """Clear files, file_tags, thumb_cache, scan_results, auto_scan. Start fresh scan.

    ``file_tags`` is deleted explicitly, before ``files``: its
    ``ON DELETE CASCADE`` (baseline migration) never fires because
    ``database._set_sqlite_pragma`` does not set ``PRAGMA foreign_keys = ON``
    and SQLite defaults it OFF per connection (measured: ``PRAGMA
    foreign_keys`` = 0 on the live DB). Deleting ``files`` alone orphans every
    ``file_tags`` row. This mirrors the 5 existing delete sites, which all do
    the same pair: dedup.py:77-78 / :239-240, media_helpers.py:99,
    database.py:435 and :484, scan_markers.py:149.
    """
    log.info('clear_database')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if not os.path.exists(_DB_PATH):
        return {'ok': True}
    async with get_async_session() as session:
        await session.execute(text('DELETE FROM file_tags'))
        await session.execute(text('DELETE FROM files'))
        await session.execute(text('DELETE FROM thumbnail_cache'))
        await session.execute(text('DELETE FROM scan_results'))
        await session.execute(text('DELETE FROM auto_scan'))
        await session.commit()
        # TRUNCATE checkpoint must run outside an open transaction
        await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    log.info('clear_database: cleared files, file_tags, thumb_cache, scan_results, auto_scan + checkpoint')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_all', response_model=OkResult)
async def api_clear_all(request: Request, user: dict = Depends(require_admin)):
    """Clear everything: tag cache, thumb cache, database — then rescan in background.

    Delegates to the three clear_* handlers instead of re-implementing their SQL.
    The previous inline copies had drifted (they never deleted ``file_tags``)
    and each swallowed its exception into a green 200 — the exact "button said
    OK and nothing was cleared" failure. A DB error now propagates.
    """
    log.info('clear_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    await api_clear_tag_cache(request=request, user=user)
    await api_clear_thumb_cache(request=request, user=user)
    await api_clear_database(request=request, user=user)
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log.info('clear_all: done, background scan started')
    return {'ok': True}


@db_mgmt_router.post('/api/clear_tags', response_model=OkResult)
async def api_clear_tags(request: Request, user: dict = Depends(require_admin)):
    """Clear every stored tag. Keep the tag_categories palette.

    Tags live in THREE places and all three are cleared here:
      1. ``files.tags``     — the CSV every gallery card and search reads.
      2. ``file_tags``      — the normalised N:N rows db_index writes.
      3. ``tag_category_members`` — the tag→category assignment.
    Plus scan_results/auto_scan, and the tag read caches.

    What survives on purpose: ``files.tags`` keeps its META tokens (``photo``,
    ``video,animated``, the ``16:9`` aspect auto-tag) — see
    ``db_index.meta_only_tags`` for why '' is the wrong reset value — and
    ``tag_categories`` keeps the name→colour palette, so the Categories page
    renders identically after a reset. tag_category_members IS deleted: the
    palette is the categories, not the assignments, which are the tags.
    """
    log.info('clear_tags: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            rows = (await session.execute(text('SELECT path, tags FROM files'))).fetchall()
            updates = [
                {'path': path, 'tags': meta} for path, tags in rows if (meta := meta_only_tags(tags)) != (tags or '')
            ]
            if updates:
                await session.execute(
                    text('UPDATE files SET tags = :tags WHERE path = :path'), updates
                )
            await session.execute(text('DELETE FROM file_tags'))
            await session.execute(text('DELETE FROM tag_category_members'))
            await session.execute(text('DELETE FROM scan_results'))
            await session.execute(text('DELETE FROM auto_scan'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log.info(
            'clear_tags: reset files.tags on rows, cleared file_tags, tag_category_members, scan_results, auto_scan + checkpoint',
            updated=len(updates),
            rows=len(rows),
        )
    invalidate_tag_read_caches(reason='clear_tags')
    return {'ok': True}


@db_mgmt_router.post('/api/delete_all', response_model=OkResult)
async def api_delete_all(request: Request, user: dict = Depends(require_admin)):
    """Delete everything except users, comics, comic_pages, tag_aliases. Rescan in background.

    ``tag_aliases`` is a legacy table with no writer and no reader since the
    alias feature was removed; it is still deliberately retained here because
    the schema rule is never to drop tables, and the SQL below only ever
    deletes media/tag-index data.

    ``file_tags`` is deleted explicitly before ``files`` because its
    ``ON DELETE CASCADE`` never fires — ``PRAGMA foreign_keys`` is OFF. See
    ``api_clear_database``.
    """
    log.info('delete_all: starting')
    _state.api_cache.clear()
    _state.md5_cache.clear()
    if os.path.exists(_DB_PATH):
        async with get_async_session() as session:
            await session.execute(text('PRAGMA busy_timeout=15000'))
            await session.execute(text('DELETE FROM file_tags'))
            await session.execute(text('DELETE FROM files'))
            await session.execute(text('DELETE FROM tag_categories'))
            await session.execute(text('DELETE FROM tag_category_members'))
            await session.execute(text('DELETE FROM scan_results'))
            await session.execute(text('DELETE FROM auto_scan'))
            await session.execute(text('DELETE FROM thumbnail_cache'))
            await session.commit()
            # TRUNCATE checkpoint must run outside an open transaction
            await session.execute(text('PRAGMA wal_checkpoint(TRUNCATE)'))
        log.info('delete_all: cleared files, file_tags, categories, scan data, thumbs + checkpoint')
    s = _load_settings()
    s['startup_scan_count'] = 0
    _save_settings(s)
    invalidate_tag_read_caches(reason='delete_all')
    if _state.settings.get('media_dir'):
        _state.spawn_task('scan-quick', _quick_scan())
    log.info('delete_all: done, background scan started')
    return {'ok': True}
