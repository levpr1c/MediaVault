"""Пайплайн библиотеки: какая стадия в каком состоянии и что запускается само.

Постановка владельца (2026-11-14), дословно по пунктам:

1. **Первый запуск** — найти папку, просканировать всё, затем восстановить
   комиксы из галерей `metadata.json`. Это автоматом.
2. **Теги НИКОГДА не автоматом.** Tagfetch — только кнопкой.
3. Файлы, у которых так и нет настоящих тегов, получают теги от модели — тоже
   отдельной кнопкой, никогда автоматом.
4. SFW + art/real — отдельные модели, и на ПОЗДНЕМ старте эти две ДОзапускаются,
   если не были закончены. Поздний старт также выполняет быстрый инкрементальный
   скан (`quick_scan`): устаревшие строки удалённых файлов уходят из индекса,
   новые файлы добираются, без пересчёта метаданных существующих строк.
5. Файл, чей пост нигде не нашёлся, получает `source_site = 'manual'` (пишется
   не здесь — см. `tasks/scan_markers.mark_tags_not_found`).

МАТРИЦА (она же единственный источник правды о том, что можно автоматом):

| стадия      | 1-й запуск | поздний запуск | кнопка |
|-------------|-----------|----------------|--------|
| `scan`      | авто (полный) | быстрый скан (сверка индекса) | да |
| `comics`    | авто      | —              | да     |
| `classify`  | —         | авто, если не закончена | да |
| `tagfetch`  | никогда   | никогда        | да     |
| `model_tags`| никогда   | никогда        | да     |

«Не закончена» для `classify` — живой счётчик `COALESCE(content_rating,'')=''` /
`content_kind IS NULL` по тем же предикатам, что берут сами задачи
(`tasks/sfw_classify.count_pending` / `tasks/content_kind_job.count_pending`),
а не флаг, который кто-то забыл выставить.

ПОЧЕМУ ТАБЛИЦА, А НЕ ДЕТЕКТ ПО ДАННЫМ. Четыре стадии из пяти детектируются
честно («есть строки в `files`», «есть строки в `comics`», «есть вердикты
источников в `scan_results`», «есть строки в `file_model_tags`»). Пятая —
импорт комиксов — отвечает «нечего импортировать» на библиотеке без комиксов, и
это ОТВЕТ, а не отсутствие ответа: повторять обход на каждом старте значило бы
ходить по дереву вечно. Поэтому `pipeline_state` хранит, что стадия
отработала (успешно или с отказом), и detection читает её поверх своих данных.

Второй запуск НЕ повторяет законченную стадию — это проверяется тестом
(`tests/test_pipeline.py::test_second_launch_does_not_rerun_finished_stage`).

Экспорт: STAGES, AUTO_STAGES, MANUAL_STAGES, status, startup, run_stage,
         detect, comics_import, SETTING_AUTO
"""

from __future__ import annotations

import json
import os
import re
import secrets
import time

from sqlalchemy import text

from .. import state as _state
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)

STAGE_SCAN = 'scan'
STAGE_COMICS = 'comics'
STAGE_TAGFETCH = 'tagfetch'
STAGE_MODEL_TAGS = 'model_tags'
STAGE_CLASSIFY = 'classify'

#: Порядок в статусе/UI: сначала то, что делает библиотеку библиотекой.
STAGES: tuple[str, ...] = (STAGE_SCAN, STAGE_COMICS, STAGE_CLASSIFY, STAGE_TAGFETCH, STAGE_MODEL_TAGS)
#: Авто-стадии первого запуска.
AUTO_STAGES: tuple[str, ...] = (STAGE_SCAN, STAGE_COMICS)
#: Стадии-кнопки. `tagfetch` и `model_tags` не имеют авто-пути вообще.
MANUAL_STAGES: tuple[str, ...] = (STAGE_CLASSIFY, STAGE_TAGFETCH, STAGE_MODEL_TAGS)

STATUS_PENDING = 'pending'
STATUS_RUNNING = 'running'
STATUS_DONE = 'done'
STATUS_FAILED = 'failed'
#: Импорт комиксов, которому нечего импортировать. Это РЕЗУЛЬТАТ (стадия
#: отработала), а не отказ — иначе «нет комиксов» считалось бы вечным долгом.
STATUS_EMPTY = 'empty'

#: Настройка первого запуска. Дефолт True — владелец просил именно автомат.
#: Ложь имеет смысл ровно как у `sfw_auto_classify`: тесты поднимают lifespan на
#: каждый тест, и полный скан общего temp-каталога внутри чужого теста — это не
#: «авто», это порча данных.
SETTING_AUTO = 'pipeline_auto'

#: Кто сейчас работает. Одна стадия за раз: скан и импорт ходят по одному дереву,
#: а tagfetch/классификация делят дисковый и сетевой канал с ним же.
_active = ''


# ── Персистентное состояние стадий ──────────────────────────────────────────


async def _read_state() -> dict[str, dict]:
    """`{stage: {'status', 'detail', 'updated_at'}}`. Нет таблицы — пусто.

    Отсутствие таблицы не ошибка чтения статуса: живая БД, застампованная до
    миграции `b5f7c2d8a130`, должна показывать панель, а не 500.
    """
    try:
        async with get_async_session() as session:
            rows = (await session.execute(
                text('SELECT stage, status, detail, updated_at FROM pipeline_state'),
            )).fetchall()
    except Exception as e:
        log.debug('pipeline: state read failed', error=e)
        return {}
    return {
        str(row[0]): {'status': row[1], 'detail': row[2] or '', 'updated_at': row[3]}
        for row in rows
    }


async def _write_state(stage: str, status: str, detail: str = '') -> None:
    """Записать состояние стадии. Отказ записи не имеет права уронить прогон."""
    try:
        async with get_async_session() as session:
            await session.execute(
                text('INSERT INTO pipeline_state (stage, status, detail, updated_at) '
                     'VALUES (:stage, :status, :detail, :updated_at) '
                     'ON CONFLICT(stage) DO UPDATE SET status = excluded.status, '
                     'detail = excluded.detail, updated_at = excluded.updated_at'),
                {'stage': stage, 'status': status, 'detail': detail,
                 'updated_at': int(time.time())},
            )
            await session.commit()
    except Exception as e:
        log.warning('pipeline: state write failed', stage=stage, status=status, error=e)


# ── Детект по данным ────────────────────────────────────────────────────────


async def _files_total() -> int:
    try:
        async with get_async_session() as session:
            return int((await session.execute(text('SELECT COUNT(*) FROM files'))).scalar_one())
    except Exception as e:
        log.debug('pipeline: files count failed', error=e)
        return 0


async def _comics_total() -> int:
    try:
        async with get_async_session() as session:
            return int((await session.execute(text('SELECT COUNT(*) FROM comics'))).scalar_one())
    except Exception as e:
        log.debug('pipeline: comics count failed', error=e)
        return 0


async def _tags_fetched_total() -> int:
    """Строки с ПОЛОЖИТЕЛЬНЫМ вердиктом источников (`scan_results.tags_found = 1`).

    Это честный след tagfetch: `files.tags` пишут ещё скан и ручная правка, а
    `tags_found=1` ставит только «источник ответил и теги были».
    """
    try:
        async with get_async_session() as session:
            return int((await session.execute(
                text('SELECT COUNT(*) FROM scan_results WHERE tags_found = 1'),
            )).scalar_one())
    except Exception as e:
        # Таблицы может не быть: её создаёт первый tagfetch (`ensure_scan_results_table`).
        log.debug('pipeline: scan_results count failed', error=e)
        return 0


async def _model_tagged_total() -> int:
    try:
        async with get_async_session() as session:
            return int((await session.execute(
                text('SELECT COUNT(*) FROM file_model_tags'),
            )).scalar_one())
    except Exception as e:
        log.debug('pipeline: file_model_tags count failed', error=e)
        return 0


async def _classify_pending() -> tuple[int, int]:
    """(SFW не размечено, art/real не размечено) — счётчики самих задач."""
    from . import content_kind_job, sfw_classify

    try:
        sfw = await sfw_classify.count_pending(force=False)
    except Exception as e:
        log.debug('pipeline: sfw pending failed', error=e)
        sfw = -1
    try:
        kind = await content_kind_job.count_pending(force=False)
    except Exception as e:
        log.debug('pipeline: kind pending failed', error=e)
        kind = -1
    return sfw, kind


async def detect() -> dict[str, dict]:
    """Состояние каждой стадии по данным + памяти стадий.

    Возвращает `{stage: {'done', 'detail', 'count', 'state'}}`, где `state` —
    последняя записанная строка (`''`, если стадию никогда не запускали).
    """
    state = await _read_state()
    files_total = await _files_total()
    comics_total = await _comics_total()
    tagged = await _tags_fetched_total()
    model_tagged = await _model_tagged_total()
    sfw_pending, kind_pending = await _classify_pending()

    def _recorded(stage: str) -> tuple[str, str]:
        entry = state.get(stage) or {}
        status = str(entry.get('status') or '')
        detail = str(entry.get('detail') or '')
        return status, detail

    def _done(stage: str, by_data: bool, detail: str) -> dict:
        status, stored_detail = _recorded(stage)
        done = by_data or status in (STATUS_DONE, STATUS_EMPTY)
        return {
            'done': done,
            'detail': detail or stored_detail,
            'status': status or (STATUS_DONE if done else STATUS_PENDING),
            'stored_detail': stored_detail,
        }

    scan = _done(STAGE_SCAN, files_total > 0, f'files={files_total}')
    scan['count'] = files_total
    comics = _done(STAGE_COMICS, comics_total > 0, f'comics={comics_total}')
    comics['count'] = comics_total
    tagfetch = _done(STAGE_TAGFETCH, tagged > 0, f'tagged={tagged}')
    tagfetch['count'] = tagged
    model_tags = _done(STAGE_MODEL_TAGS, model_tagged > 0, f'model_tagged={model_tagged}')
    model_tags['count'] = model_tagged
    classify_done = files_total > 0 and sfw_pending == 0 and kind_pending == 0
    classify = _done(STAGE_CLASSIFY, classify_done,
                     f'sfw_pending={sfw_pending} kind_pending={kind_pending}')
    classify['count'] = max(0, sfw_pending) + max(0, kind_pending)
    return {
        STAGE_SCAN: scan,
        STAGE_COMICS: comics,
        STAGE_CLASSIFY: classify,
        STAGE_TAGFETCH: tagfetch,
        STAGE_MODEL_TAGS: model_tags,
    }


def is_first_launch(detected: dict[str, dict]) -> bool:
    """«Первый запуск» = библиотека ещё не сканирована.

    Не «в таблице нет строк»: база, застампованная до этой миграции, имеет 2832
    файла и пустой `pipeline_state`, и назвать её первым запуском значило бы
    затеять полный скан на каждом старте после обновления. Скан — единственная
    стадия, которая создаёт библиотеку, поэтому его отсутствие и есть «первый».
    """
    return not bool((detected.get(STAGE_SCAN) or {}).get('done'))


# ── Импорт комиксов из галерей `metadata.json` ──────────────────────────────

#: Насколько глубоко искать `<папка>/metadata.json`. Галерея комикса лежит на
#: один уровень ниже `comics_dir`; четыре — запас на `Comics/<автор>/<серия>/`.
_COMICS_MAX_DEPTH = 4


def _natural_key(name: str) -> list:
    """Естественный порядок имён: `2.jpg` раньше `10.jpg`."""
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r'(\d+)', name)]


def _metadata_folders(root: str) -> list[str]:
    """Папки под `root`, в которых лежит `metadata.json` (dot-каталоги и trash — нет)."""
    found: list[str] = []
    root_depth = root.rstrip(os.sep).count(os.sep)
    for dirpath, dirnames, filenames in os.walk(root):
        if dirpath.count(os.sep) - root_depth >= _COMICS_MAX_DEPTH:
            dirnames[:] = []
        else:
            dirnames[:] = sorted(
                d for d in dirnames if not d.startswith('.') and d != '.mv-trash'
            )
        if 'metadata.json' in filenames:
            found.append(dirpath)
            # Вложенных галерей внутри галереи не бывает: страницы уже собраны.
            dirnames[:] = []
    return found


def _page_paths(folder: str, media_dir: str, meta: dict) -> list[str]:
    """Пути страниц: из `metadata.json` (в его порядке), иначе — файлы папки.

    Порядок страниц — это ЕДИНСТВЕННОЕ, что `metadata.json` знает лучше диска
    (переупорядочивание в редакторе), поэтому сначала берём `pages`, и только
    если ни одна из них не существует — естественная сортировка файлов.
    """
    pages: list[str] = []
    for raw in meta.get('pages') or []:
        name = os.path.basename(str(raw).replace('\\', '/'))
        if not name:
            continue
        candidate = os.path.join(folder, name)
        if os.path.isfile(candidate):
            pages.append(os.path.relpath(candidate, media_dir).replace(os.sep, '/'))
    if pages:
        return pages
    try:
        names = sorted(os.listdir(folder), key=_natural_key)
    except OSError:
        return []
    for name in names:
        ext = os.path.splitext(name)[1].lower()
        if ext not in _IMAGE_EXTENSIONS:
            continue
        candidate = os.path.join(folder, name)
        if os.path.isfile(candidate):
            pages.append(os.path.relpath(candidate, media_dir).replace(os.sep, '/'))
    return pages


def _image_extensions() -> set[str]:
    from ..config import _IMAGE_EXTS

    return {ext if str(ext).startswith('.') else f'.{ext}' for ext in _IMAGE_EXTS}


_IMAGE_EXTENSIONS: set[str] = _image_extensions()


async def comics_import() -> dict:
    """Восстановить комиксы из `metadata.json`, которых нет в каталоге.

    Идемпотентно: строка считается уже импортированной, если её первая страница
    (или `cover_path`) уже лежит в `comic_pages`/`comics`. Ничего не удаляет и не
    перезаписывает — это восстановление, а не синхронизация: у комикса,
    отредактированного в приложении, `metadata.json` может быть старше.

    Возвращает статистику `{folders, imported, skipped, errors, reason}`.
    """
    settings = _state.settings
    media_dir = str(settings.get('media_dir') or '')
    comics_dir = str(settings.get('comics_dir') or 'Comics')
    stats = {'folders': 0, 'imported': 0, 'skipped': 0, 'errors': 0, 'reason': ''}
    if not media_dir:
        stats['reason'] = 'no_media_dir'
        return stats
    root = comics_dir if os.path.isabs(comics_dir) else os.path.join(media_dir, comics_dir)
    if not os.path.isdir(root):
        stats['reason'] = 'no_comics_dir'
        return stats

    folders = _metadata_folders(root)
    stats['folders'] = len(folders)
    if not folders:
        stats['reason'] = 'no_metadata'
        return stats

    async with get_async_session() as session:
        for folder in folders:
            meta_path = os.path.join(folder, 'metadata.json')
            try:
                with open(meta_path, encoding='utf-8') as fh:
                    meta = json.load(fh)
                if not isinstance(meta, dict):
                    raise ValueError('metadata is not an object')
            except Exception as e:
                stats['errors'] += 1
                log.warning('pipeline: metadata.json unreadable', folder=folder, error=e)
                continue
            pages = _page_paths(folder, media_dir, meta)
            if not pages:
                stats['skipped'] += 1
                log.info('pipeline: gallery has no pages', folder=folder)
                continue
            first_page = pages[0]
            try:
                exists = (await session.execute(
                    text('SELECT 1 FROM comic_pages WHERE file_path = :p LIMIT 1'),
                    {'p': first_page},
                )).fetchone() or (await session.execute(
                    text('SELECT 1 FROM comics WHERE cover_path = :p LIMIT 1'),
                    {'p': first_page},
                )).fetchone()
                if exists:
                    stats['skipped'] += 1
                    continue
                title = str(meta.get('title') or os.path.basename(folder)).strip()
                tags = ','.join(
                    str(tag).strip() for tag in (meta.get('tags') or []) if str(tag).strip()
                )
                cover = os.path.basename(str(meta.get('cover') or '')) or os.path.basename(first_page)
                cover_rel = os.path.relpath(os.path.join(folder, cover), media_dir).replace(os.sep, '/')
                if not os.path.isfile(os.path.join(media_dir, cover_rel)):
                    cover_rel = first_page
                inserted = await session.execute(
                    text('INSERT INTO comics (title, cover_path, source, source_id, tags) '
                         'VALUES (:title, :cover, :source, :source_id, :tags)'),
                    {'title': title, 'cover': cover_rel,
                     'source': str(meta.get('source') or ''),
                     'source_id': str(meta.get('source_id') or ''),
                     'tags': tags},
                )
                comic_id = int(inserted.lastrowid or 0)
                for number, page in enumerate(pages, 1):
                    await session.execute(
                        text('INSERT INTO comic_pages (comic_id, page_number, file_path) '
                             'VALUES (:comic_id, :page_number, :file_path)'),
                        {'comic_id': comic_id, 'page_number': number, 'file_path': page},
                    )
                await session.commit()
                stats['imported'] += 1
                log.info('pipeline: comic restored', title=title, pages=len(pages), folder=folder)
            except Exception as e:
                stats['errors'] += 1
                log.warning('pipeline: comic import failed', folder=folder, error=e)
    return stats


# ── Запуск стадий ───────────────────────────────────────────────────────────


async def _run_comics_stage() -> None:
    """Тело стадии `comics`."""
    global _active
    _active = STAGE_COMICS
    await _write_state(STAGE_COMICS, STATUS_RUNNING)
    try:
        stats = await comics_import()
    except Exception as e:
        log.error('pipeline: comics import failed', error=e)
        await _write_state(STAGE_COMICS, STATUS_FAILED, str(e))
        return
    finally:
        _active = ''
    status = STATUS_DONE if stats['imported'] or stats['skipped'] or not stats['errors'] else STATUS_FAILED
    if stats['reason'] in ('no_comics_dir', 'no_metadata') and not stats['imported']:
        # «Нечего импортировать» — результат: второй проход по дереву не нужен.
        status = STATUS_EMPTY
    await _write_state(
        STAGE_COMICS, status,
        f"folders={stats['folders']} imported={stats['imported']} "
        f"skipped={stats['skipped']} errors={stats['errors']} {stats['reason']}".strip(),
    )


async def _run_scan_stage() -> None:
    """Тело стадии `scan`: полный скан, затем импорт комиксов (порядок владельца).

    Скан берётся ИЗ СУЩЕСТВУЮЩЕЙ задачи (`tasks/scan.full_scan`), а не
    переписывается: у неё гард размонтирования, phash-перемещения, обновление
    существующих строк и три `TODO(db_index)` — второй скан-путь разошёлся бы с
    ней на первой же правке.
    """
    global _active
    _active = STAGE_SCAN
    await _write_state(STAGE_SCAN, STATUS_RUNNING)
    try:
        from . import scan as scan_module

        if scan_module._scan_in_progress:
            log.info('pipeline: scan already running — joining nothing, stage left pending')
            await _write_state(STAGE_SCAN, STATUS_PENDING, 'scan_in_progress')
            return
        added, updated, moved, deleted = await scan_module.full_scan()
        await _write_state(
            STAGE_SCAN, STATUS_DONE,
            f'added={added} updated={updated} moved={moved} deleted={deleted}',
        )
        log.info('pipeline: scan done', added=added, updated=updated, moved=moved, deleted=deleted)
    except Exception as e:
        log.error('pipeline: scan failed', error=e)
        await _write_state(STAGE_SCAN, STATUS_FAILED, str(e))
        return
    finally:
        _active = ''
    # Порядок владельца: сначала скан, ПОТОМ комиксы. Свой `_active` ставит
    # сама `_run_comics_stage` — так он снимается в одном месте.
    await _run_comics_stage()


async def _run_tagfetch_stage(paths: list[str], task_id: str) -> None:
    """Тело стадии `tagfetch`: существующий retry-job, без своей сетевой логики."""
    global _active
    _active = STAGE_TAGFETCH
    await _write_state(STAGE_TAGFETCH, STATUS_RUNNING, f'total={len(paths)}')
    try:
        from .tagfetch_retry import retry_jobs, retry_untagged_job

        await retry_untagged_job(task_id, paths)
        job = retry_jobs.get(task_id) or {}
        counts = job.get('counts') or {}
        detail = ' '.join(f'{key}={counts[key]}' for key in sorted(counts)) or f'total={len(paths)}'
        status = STATUS_DONE if job.get('status') == 'done' else STATUS_FAILED
        await _write_state(STAGE_TAGFETCH, status, detail)
    except Exception as e:
        log.error('pipeline: tagfetch failed', error=e)
        await _write_state(STAGE_TAGFETCH, STATUS_FAILED, str(e))
    finally:
        _active = ''


async def _watch_job(stage: str, wait) -> None:
    """Дождаться конца чужой задачи и записать стадию (классификация и model_tags)."""
    global _active
    _active = stage
    await _write_state(stage, STATUS_RUNNING)
    try:
        final = await wait()
        status = STATUS_DONE if final == 'done' else (
            STATUS_FAILED if final == 'error' else STATUS_PENDING
        )
        await _write_state(stage, status, f'job={final or "unknown"}')
    except Exception as e:
        log.warning('pipeline: stage watch failed', stage=stage, error=e)
        await _write_state(stage, STATUS_FAILED, str(e))
    finally:
        _active = ''


async def _start_tagfetch() -> dict:
    """Разослать существующий retry-job по строкам без настоящих тегов."""
    from ..services.tagfetch_ops import list_untagged
    from .tagfetch_retry import active_retry_job, register_retry_job

    running = active_retry_job()
    if running is not None:
        return {'ok': False, 'error': 'already_running', 'task_id': running.get('task_id')}
    listing = await list_untagged(state='all', folder=None, per_page=0, include_comics=False)
    paths = [str(item['path']) for item in listing.get('items', []) if item.get('path')]
    if not paths:
        return {'ok': False, 'error': 'nothing_to_tag'}
    task_id = secrets.token_hex(8)
    register_retry_job(task_id, len(paths), scope='pipeline')
    _state.spawn_task(f'pipeline-tagfetch:{task_id}', _run_tagfetch_stage(paths, task_id))
    return {'ok': True, 'stage': STAGE_TAGFETCH, 'scheduled': True,
            'task_id': task_id, 'total': len(paths)}


async def _start_classify() -> dict:
    """Запустить обе модели классификации. Возвращает что запланировано, что нет."""
    from . import content_kind_job, sfw_classify

    scheduled: list[str] = []
    skipped: list[str] = []
    sfw = await sfw_classify.start(limit=0, mode='auto', force=False, trigger='pipeline')
    if sfw.get('ok') and not sfw.get('already_running'):
        scheduled.append('sfw')
    else:
        skipped.append(f"sfw:{(sfw.get('reason') or sfw.get('error') or 'already_running')}")
    kind = await content_kind_job.start(limit=0, force=False, trigger='pipeline')
    if kind.get('ok') and not kind.get('already_running'):
        scheduled.append('content_kind')
    else:
        skipped.append(f"content_kind:{(kind.get('reason') or kind.get('error') or 'already_running')}")
    if scheduled:
        _state.spawn_task('pipeline-watch-classify', _watch_classify())
    return {'ok': bool(scheduled), 'stage': STAGE_CLASSIFY, 'scheduled': scheduled,
            'skipped': skipped,
            **({} if scheduled else {'error': ('; '.join(skipped) or 'nothing_scheduled')})}


async def _watch_classify() -> None:
    """Дождаться ОБЕИХ задач классификации (они идут параллельно как фоновые)."""
    import asyncio

    from . import content_kind_job, sfw_classify

    async def _both() -> str:
        results = await asyncio.gather(
            sfw_classify.wait_completion(),
            content_kind_job.wait_completion(),
            return_exceptions=True,
        )
        return 'done' if all(result == 'done' for result in results) else 'error'

    await _watch_job(STAGE_CLASSIFY, _both)


async def _start_model_tags() -> dict:
    from . import model_tagger

    result = await model_tagger.start(limit=0, force=False, trigger='pipeline')
    if result.get('ok') and not result.get('already_running'):
        _state.spawn_task('pipeline-watch-model-tags',
                          _watch_job(STAGE_MODEL_TAGS, model_tagger.wait_completion))
    result.setdefault('stage', STAGE_MODEL_TAGS)
    return result


async def run_stage(stage: str) -> dict:
    """Запустить стадию вручную. Форма ответа: `{'ok', 'stage', …}` либо `{'ok': False, 'error'}`.

    Ошибки — snake-строки (`unknown_stage`, `already_running`, `no_media_dir`,
    `scan_in_progress`, `nothing_to_tag`, `tagger_not_installed`); роутер
    превращает их в 400/409, сам этот модуль ничего не бросает.
    """
    global _active
    stage = str(stage or '').strip().lower()
    if stage not in STAGES:
        return {'ok': False, 'error': 'unknown_stage', 'stages': list(STAGES)}
    if _active:
        return {'ok': False, 'error': 'already_running', 'running': _active}
    if stage == STAGE_SCAN:
        from . import scan as scan_module

        if not str(_state.settings.get('media_dir') or ''):
            return {'ok': False, 'error': 'no_media_dir'}
        if scan_module._scan_in_progress:
            return {'ok': False, 'error': 'scan_in_progress'}
        if scan_module._scan_lock.locked():
            return {'ok': False, 'error': 'scan_in_progress'}
        _active = STAGE_SCAN
        _state.spawn_task('pipeline-scan', _run_scan_stage())
        return {'ok': True, 'stage': stage, 'scheduled': True}
    if stage == STAGE_COMICS:
        _active = STAGE_COMICS
        _state.spawn_task('pipeline-comics', _run_comics_stage())
        return {'ok': True, 'stage': stage, 'scheduled': True}
    if stage == STAGE_TAGFETCH:
        return await _start_tagfetch()
    if stage == STAGE_MODEL_TAGS:
        return await _start_model_tags()
    return await _start_classify()


# ── Статус и стартовая матрица ──────────────────────────────────────────────


async def status() -> dict:
    """Полное состояние пайплайна — единственное, что читает UI.

    Форма::

        {
          'first_launch': bool,          # библиотека ещё не сканирована
          'auto': bool,                  # настройка pipeline_auto
          'running': 'scan' | '',        # одна стадия за раз
          'stages': {
            'scan':       {'done','status','detail','count','auto'},
            'comics':     {...}, 'classify': {...},
            'tagfetch':   {...}, 'model_tags': {...}
          },
          'jobs': {'classify': {...}, 'tagfetch': {...}, 'model_tags': {...}}
        }

    `stages[*].auto` — «эта стадия вообще бывает автоматической» (scan/comics
    на первом запуске, classify на позднем). `tagfetch`/`model_tags` всегда
    `false`: кнопка, и ничего кроме кнопки.
    """
    from . import content_kind_job, model_tagger, sfw_classify, tagfetch_retry

    detected = await detect()
    stages: dict[str, dict] = {}
    auto_capable = {STAGE_SCAN: True, STAGE_COMICS: True, STAGE_CLASSIFY: True,
                    STAGE_TAGFETCH: False, STAGE_MODEL_TAGS: False}
    for stage in STAGES:
        entry = detected.get(stage) or {}
        stages[stage] = {
            'done': bool(entry.get('done')),
            'status': entry.get('status') or STATUS_PENDING,
            'detail': entry.get('detail') or '',
            'count': entry.get('count', 0),
            'auto': auto_capable.get(stage, False),
        }
    jobs: dict[str, dict] = {
        'classify': {
            'sfw': sfw_classify.get_status(),
            'content_kind': content_kind_job.get_status(),
        },
        'model_tags': model_tagger.get_status(),
        'tagfetch': {'active': tagfetch_retry.active_retry_job()},
    }
    return {
        'first_launch': is_first_launch(detected),
        'auto': bool(_state.settings.get(SETTING_AUTO, True)),
        'running': _active,
        'stages': stages,
        'jobs': jobs,
    }


async def _maybe_classify_autostart() -> dict:
    """Поздний запуск: SFW и art/real ДОзапускаются, если не закончены.

    Оба `maybe_autostart` уже умеют всё, что нужно: настройка → занятость →
    «отменяли в этом процессе» → дешёвый COUNT → наличие extra. Второй набор
    этих проверок здесь разошёлся бы с ними.
    """
    from .content_kind_job import maybe_autostart as kind_autostart
    from .sfw_classify import maybe_autostart as sfw_autostart

    return {
        'sfw': await sfw_autostart(),
        'content_kind': await kind_autostart(),
    }


async def startup() -> dict:
    """Стартовая матрица. Вызывается ОДИН раз из lifespan, после ответа сервера.

    Возвращает решение, а не только побочные эффекты: `{'first_launch', 'auto',
    'scheduled', 'skipped', 'decisions'}`. Это то, что читают тесты и лог.
    """
    detected = await detect()
    first = is_first_launch(detected)
    enabled = bool(_state.settings.get(SETTING_AUTO, True))
    outcome: dict = {
        'first_launch': first,
        'auto': enabled,
        'scheduled': [],
        'skipped': [],
        'decisions': {},
    }
    if first:
        if not enabled:
            outcome['skipped'].append('auto:disabled')
            return outcome
        if not str(_state.settings.get('media_dir') or ''):
            # Папку ещё не выбрали (/setup не пройден) — скан нечего сканировать.
            outcome['skipped'].append('scan:no_media_dir')
            return outcome
        from . import scan as scan_module

        if scan_module._scan_in_progress:
            outcome['skipped'].append('scan:scan_in_progress')
            return outcome
        _state.spawn_task('pipeline-first-launch', _run_scan_stage())
        outcome['scheduled'].extend([STAGE_SCAN, STAGE_COMICS])
        log.info('pipeline: first launch — scan scheduled (comics follow the scan)')
        return outcome

    # Поздний запуск: быстрый инкрементальный скан каждый старт (подтвердить,
    # что удалённые на диске файлы ушли и из индекса, и добрать новые), затем
    # до-классификация незаконченного.
    if enabled:
        media_dir = str(_state.settings.get('media_dir') or '')
        if not media_dir:
            outcome['skipped'].append('scan:no_media_dir')
        else:
            from . import scan as scan_module

            if scan_module._scan_in_progress:
                outcome['skipped'].append('scan:scan_in_progress')
            else:
                _state.spawn_task('startup-quick-scan', scan_module.quick_scan())
                outcome['scheduled'].append('scan:quick')
    else:
        outcome['skipped'].append('scan:auto:disabled')

    if detected.get(STAGE_CLASSIFY, {}).get('done'):
        outcome['skipped'].append('classify:done')
    else:
        # Классификация не гейтится `pipeline_auto`: у неё свои ключи
        # (`sfw_auto_classify` / `content_kind_auto`), и `maybe_autostart`
        # проверяет их сам. Иначе владелец, выключивший первый запуск, потерял
        # бы и до-классификацию, о которой просил отдельно.
        outcome['decisions'] = await _maybe_classify_autostart()
        for name, decision in outcome['decisions'].items():
            if decision == 'scheduled':
                outcome['scheduled'].append(f'classify:{name}')
            else:
                outcome['skipped'].append(f'classify:{name}:{decision}')
    outcome['skipped'].extend([f'{stage}:manual_only' for stage in (STAGE_TAGFETCH, STAGE_MODEL_TAGS)])
    log.info('pipeline: startup decision', first_launch=first,
             scheduled=','.join(outcome['scheduled']) or '-',
             skipped=','.join(outcome['skipped']) or '-')
    return outcome
