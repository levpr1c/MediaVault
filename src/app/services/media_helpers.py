"""Media helpers: path normalization, DB lookups, tag categories, scan_results.

Экспорт: _cache_control_header, _relocate_or_clean, _get_tag_categories,
_folder_sql_clause, _comics_sql_clause, _not_comics_sql_clause,
_comics_source_sql_clause, _not_comics_source_sql_clause,
_comic_pages_sql_clause, fetch_comic_page_paths, is_comic_row, find_file_in_db,
compute_md5, _md5_from_filename,
compute_dhash, get_image_dimensions, get_file_type, get_aspect_ratio_tag,
_video_has_audio_sync, video_has_audio, _video_dimensions_sync,
_ensure_scan_results_table, _mark_tags_found, _mark_tags_not_found, _list_dir_sync,
_UNTAGGED_SQL, _GALLERY_PER_PAGE_CAP, _GALLERY_PAGE_CAP, _GALLERY_SORT_ORDERS,
file_info, pick_folder
"""

import asyncio
import hashlib
import math
import os
import re
import shutil
import subprocess
import time

from PIL import Image
from sqlalchemy import text
from sources import comics_source_ids

from ..config import (
    _AUDIO_EXTS,
    _AUTO_TAG_MAP,
    _DB_PATH,
    _IMAGE_EXTS,
    _RESTRICTED_FOLDERS,
    _VIDEO_EXTS,
)
from ..database import get_async_session
from ..logging_setup import get_logger

log = get_logger(__name__)


def _cache_control_header(settings: dict) -> str:
    mode = settings.get('browser_cache', 'default')
    if mode == 'nocache':
        return 'no-cache'
    if mode == 'reduced':
        return 'public, max-age=3600'
    return 'public, max-age=86400, immutable'


# Negative-result memo: a missed full-tree walk is cached per (media_dir, basename) so
# repeated misses don't re-walk the whole tree — pathological on FUSE mounts.
_relocate_negative_cache: dict[tuple[str, str], float] = {}
_RELOCATE_NEGATIVE_TTL = 600.0


async def _relocate_or_clean(old_rel_path: str, settings: dict) -> str | None:
    md = settings.get('media_dir', '')
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    cache_key = (md, basename)
    if time.monotonic() - _relocate_negative_cache.get(cache_key, 0.0) < _RELOCATE_NEGATIVE_TTL:
        return None
    found = None

    def _walk_find():
        for root, _, files in os.walk(md):
            for f in files:
                if f == basename:
                    return os.path.join(root, f)
        return None

    found = await asyncio.to_thread(_walk_find)
    if found:
        _relocate_negative_cache.pop(cache_key, None)
        new_rel = os.path.relpath(found, md)
        if os.path.exists(_DB_PATH):
            try:
                async with get_async_session() as session:
                    await session.execute(
                        text('UPDATE files SET path = :new_path WHERE path = :old_path'),
                        {'new_path': new_rel, 'old_path': old_rel_path},
                    )
                    await session.commit()
                log.info('[Relocate] →', old_rel_path=old_rel_path, new_rel=new_rel)
            except Exception as e:
                log.error('[Relocate] DB update failed', error=e)
        return found
    try:
        entries = [e for e in os.listdir(md) if not e.startswith('.')]
        if not entries:
            log.warning(
                '[Relocate] media_dir empty/unmounted, skip delete for',
                old_rel_path=old_rel_path,
            )
            return None
    except Exception:
        return None
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': old_rel_path})
                await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': old_rel_path})
                await session.commit()
            log.info('[Relocate] Deleted stale DB record', old_rel_path=old_rel_path)
        except Exception as e:
            log.error('[Relocate] DB delete failed', error=e)
    if len(_relocate_negative_cache) > 512:
        _relocate_negative_cache.clear()
    _relocate_negative_cache[cache_key] = time.monotonic()
    return None


async def _get_tag_categories() -> tuple[dict, dict]:
    try:
        async with get_async_session() as session:
            rows = (
                await session.execute(
                    text(
                        'SELECT m.tag_name, m.category, c.color FROM tag_category_members m '
                        'JOIN tag_categories c ON m.category = c.name'
                    )
                )
            ).fetchall()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}


def _comics_source_sql_clause(prefix: str = 'comics') -> tuple[str, dict]:
    """Ось ИСТОЧНИКА: ``files.source_site`` принадлежит комикс-источникам.

    Это ОДНА из двух осей «строка — комикс» (вторая — ``_comic_pages_sql_clause``,
    членство в ``comic_pages``). Источник истины не здесь:
    ``sources.registry.comics_source_ids()`` (nhentai, hentaichan) — та же
    таблица, по которой решается, какой у сайта вьюер. Литералов имён сайтов в
    SQL нет: id-шники уходят СВЯЗАННЫМИ параметрами (``:comics0``, ``:comics1``),
    так что подстановки в текст запроса не происходит.

    NULL ``source_site`` сюда не попадает НИКОГДА (``NULL IN (...)`` → NULL, не
    TRUE), поэтому строки без сайта остаются не-комиксами по этой оси — см.
    ``_not_comics_source_sql_clause``, который именно на этом и построен.

    Пустой реестр даёт ``1 = 0``: «ни одна строка не комикс», а не «все строки
    комиксы» — иначе инверсия ниже опустошила бы всю галерею.
    """
    ids = sorted(comics_source_ids())
    if not ids:
        return ('1 = 0', {})
    placeholders = ', '.join(f':{prefix}{index}' for index in range(len(ids)))
    params = {f'{prefix}{index}': source_id for index, source_id in enumerate(ids)}
    return (f'LOWER(source_site) IN ({placeholders})', params)


def _comic_pages_sql_clause() -> str:
    """Ось СОДЕРЖИМОГО: путь строки записан в ``comic_pages.file_path``.

    Вторая половина определения «строка — комикс», и она нужна потому, что ось
    источника отвечает не на тот вопрос: 1251 живая комикс-страница лежит под
    ``Downloads/HentaiChan/…`` (1200 строк с NULL ``source_site``) и
    ``Downloads/JoyReactor/…`` (51 строка с ``joyreactor``), то есть страницы
    комиксов, которые по ``source_site`` комиксами не являются и текли в каждую
    «файловую» выдачу (вкладка «Файлы», список без тегов, скан галереи).

    Пути НЕ подставляются в текст: это ``IN (SELECT …)`` по таблице, которую
    ведёт сам редактор комиксов, так что подстановки пользовательских данных нет.
    ``file_path`` объявлен ``NOT NULL``, но фильтр выписан явно — иначе один
    NULL в подзапросе сделал бы ``NOT IN`` всегда NULL и опустошил бы выборку.
    """
    return 'path IN (SELECT file_path FROM comic_pages WHERE file_path IS NOT NULL)'


def _comics_sql_clause(prefix: str = 'comics') -> tuple[str, dict]:
    """«Строка — комикс ВООБЩЕ»: ось источника ИЛИ членство в ``comic_pages``.

    Каноническое определение для тех, кто спрашивает «это страница комикса?»
    (``comics_scope`` у ``/api/gallery`` и фильтр tagfetch), а не «с какого это
    сайта?». Чипы галереи (Gallery/Downloads/Comics/All) остаются на оси
    источника — см. ``_folder_sql_clause`` — потому что чип описывает
    ИДЕНТИЧНОСТЬ сайта, а не содержание файла; две оси сосуществуют осознанно.
    """
    source_clause, params = _comics_source_sql_clause(prefix)
    return (f'({source_clause} OR {_comic_pages_sql_clause()})', params)


def _not_comics_sql_clause(prefix: str = 'comics') -> tuple[str, dict]:
    """«Строка — НЕ комикс ВООБЩЕ»: точная инверсия ``_comics_sql_clause``.

    ``source_site IS NULL`` выписано ЯВНО, а не оставлено на ``NOT IN``: у NULL
    ``NOT (NULL IN (...))`` тоже NULL, то есть NULL-строки выпали бы из обоих
    наборов сразу — а они обязаны остаться видимыми (1810 из 2832 живых строк
    были NULL-строками, когда ось появилась). Именно на этой ловушке и держался
    баг: 1200 из 1251 протёкших страниц — NULL-строки.
    """
    source_clause, params = _comics_source_sql_clause(prefix)
    return (
        f'(source_site IS NULL OR NOT ({source_clause}))'  # nosec B608  # source_clause is a literal fragment with :comics*. placeholders (media_helpers.py:145-155)
        f' AND path NOT IN (SELECT file_path FROM comic_pages WHERE file_path IS NOT NULL)',
        params,
    )


def _not_comics_source_sql_clause(prefix: str = 'comics') -> tuple[str, dict]:
    """Ось источника, инвертированная: «не с комикс-сайта» (NULL сохраняется).

    Отдельная функция, а не флаг у ``_not_comics_sql_clause``: чипы галереи
    ПРИБИТЫ тестами к семантике ``source_site`` (488 живых строк), и новая
    DB-ось не должна менять их ответ по умолчанию.
    """
    clause, params = _comics_source_sql_clause(prefix)
    return (f'(source_site IS NULL OR NOT ({clause}))', params)


async def fetch_comic_page_paths() -> set[str]:
    """The ``comic_pages`` membership set, read once, for Python-side filters.

    ``tagfetch`` фильтрует пути, которые пришли из обхода ФС и ещё не имеют
    строки в ``files``, поэтому SQL-предикат там неприменим: набор читается
    ЦЕЛИКОМ один раз за запрос и дальше сравнивается как множество. Это та же
    ось, что и ``_comic_pages_sql_clause`` — не второй источник истины.
    """
    try:
        async with get_async_session() as session:
            rows = (await session.execute(text('SELECT file_path FROM comic_pages'))).fetchall()
        return {row[0] for row in rows if row[0]}
    except Exception as exc:
        log.error('fetch_comic_page_paths suppressed Exception', exception=exc)
        return set()


def is_comic_row(path: str, source_site: str | None, comic_page_paths: set[str]) -> bool:
    """Python-близнец ``_comics_sql_clause``: те же ДВЕ оси, одно определение.

    Нужен потому, что tagfetch решает по строкам, которые уже прочитаны из БД
    (или по путям из обхода ФС, где ``source_site`` ещё неизвестен), а не по SQL.
    Две реализации одной оси обязаны меняться вместе: SQL-версия —
    ``_comics_sql_clause``/``_not_comics_sql_clause``, Python-версия — эта
    функция. ``comic_page_paths`` вызывающий читает через
    ``fetch_comic_page_paths`` ОДИН раз на запрос, а не на строку.
    """
    return (source_site or '').strip().lower() in comics_source_ids() or path in comic_page_paths


def _folder_sql_clause(ft: str, settings: dict, prefix: str = 'folder') -> tuple[str, dict]:
    """Предикат ОДНОГО значения ``folder``/``folders``, с КОМИКС-ОСЬЮ ИСТОЧНИКА.

    Комикс-ось — не второй параметр, а часть этого предиката: ``comics`` —
    только комикс-источники, ``gallery``/``downloads`` — свои строки БЕЗ
    комикс-источников, ``all`` — «всё, кроме комиксов». Так у чипов нет
    пересечений, ни одна комикс-строка не просачивается в остальные наборы, и
    объединение ``gallery + downloads + comics`` по-прежнему покрывает корпус.

    Ось здесь — ИМЕННО ИСТОЧНИК (``_comics_source_sql_clause``), а не членство в
    ``comic_pages``. Чип отвечает «с какого сайта строка», а не «страница ли это
    комикса»; менять его ответ нельзя — 488 живых строк прибиты тестами. Кто
    спрашивает про содержание, передаёт ``comics_scope`` в ``/api/gallery``.
    """
    if ft == 'all':
        return _not_comics_source_sql_clause(f'{prefix}_nc')
    if ft == 'comics':
        return _comics_source_sql_clause(prefix)
    if ft == 'gallery':
        not_comics, params = _not_comics_source_sql_clause(f'{prefix}_nc')
        return (f"(folder_type = 'gallery' AND {not_comics})", params)

    if ft == 'downloads':
        dl_dir = settings.get('downloads_dir', 'Downloads')
        # Динамический список паков: все подпапки первого уровня под
        # downloads_dir, реально присутствующие в БД. Не хардкодим имена
        # (Rule34/Danbooru/nhentai/...) — они приходят из структуры папок.
        seen_folders = set()
        like_patterns = []
        # все реально существующие подпапки downloads_dir в БД
        try:
            from ..database import get_async_session
            import asyncio
        except Exception:
            pass
        # Синхронный fallback: собрать префиксы из БД через sync sqlite
        try:
            import sqlite3, os as _os
            from ..config import _DB_PATH
            if _os.path.exists(_DB_PATH):
                conn = sqlite3.connect(_DB_PATH)
                try:
                    rows = conn.execute(
                        "SELECT DISTINCT path FROM files WHERE path LIKE ?",
                        (dl_dir + '/%',),
                    ).fetchall()
                finally:
                    conn.close()
                for (p,) in rows:
                    rest = p[len(dl_dir) + 1:]
                    top = rest.split('/')[0] if '/' in rest else rest
                    if top and top not in seen_folders:
                        like_patterns.append(f'{dl_dir}/{top}/%')
                        seen_folders.add(top)
        except Exception:
            pass
        if not like_patterns:
            like_patterns.append(f'{dl_dir}/%')
        placeholders = ' OR '.join(f'path LIKE :{prefix}_like{i}' for i in range(1, len(like_patterns) + 1))
        params = {f'{prefix}_like{i}': pat for i, pat in enumerate(like_patterns, start=1)}
        not_comics, comics_params = _not_comics_source_sql_clause(f'{prefix}_nc')
        params.update(comics_params)
        return (f"(folder_type = 'downloads' AND ({placeholders}) AND {not_comics})", params)
    return ('1=0', {})


async def find_file_in_db(file_rel_path: str, settings: dict) -> dict | None:
    """Ищет файл в БД по относительному пути."""
    if not os.path.exists(_DB_PATH):
        return None
    try:
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if settings.get('media_dir'):
            md = settings['media_dir'].rstrip('/')
            child = os.path.basename(md)
            if child:
                attempts.append(child + '/' + file_rel_path.lstrip('/'))
        attempts.append(os.path.basename(file_rel_path))
        row = None
        async with get_async_session() as session:
            for a in attempts:
                result = await session.execute(
                    text('SELECT path, name, tags, type FROM files WHERE path = :path'),
                    {'path': a},
                )
                row = result.fetchone()
                if row:
                    break
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception as _exc:
        log.error('find_file_in_db suppressed Exception', exc=_exc)
    return None


def compute_md5(filepath: str) -> str:
    """CPU-bound MD5 (hashlib + file read); sync — вызывается через asyncio.to_thread."""
    # Не криптография: MD5 здесь — идентификатор файла (r34/danbooru индексируют
    # по нему), поэтому `usedforsecurity=False` фиксирует намерение, а не гасит
    # предупреждение. Ни один потребитель не проверяет дайджест как секрет.
    h = hashlib.md5(usedforsecurity=False)
    with open(filepath, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def _md5_from_filename(filename: str) -> str | None:
    """Extract MD5 hash from filename if it starts with a 32-char hex string."""
    m = re.match(r'^([0-9a-fA-F]{32})(?![0-9a-fA-F])', filename)
    return m.group(1).lower() if m else None


def compute_dhash(filepath: str) -> str:
    """Compute difference hash (dHash) for an image file. Returns 16-char hex string or empty string on failure."""
    try:
        _prev_max_pixels = Image.MAX_IMAGE_PIXELS
        Image.MAX_IMAGE_PIXELS = 100_000_000  # cap (~10k x 10k), bombs still rejected
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.Resampling.LANCZOS)
            data = small.tobytes()
            bits = []
            for y in range(8):
                row = y * 9
                for x in range(8):
                    bits.append('1' if data[row + x] > data[row + x + 1] else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''
    finally:
        Image.MAX_IMAGE_PIXELS = _prev_max_pixels


def get_image_dimensions(filepath: str) -> tuple[int, int]:
    """Returns (width, height), or (0, 0) for anything that cannot be measured.

    Images go through PIL. Videos cannot be opened by PIL at all, so they are
    probed with ffprobe (`_video_dimensions_sync`, defined below with the rest of
    the ffprobe cluster) — without it every clip resolved to (0, 0) and the
    gallery packed it into a square box, because 0/0 degrades to DEFAULT_RATIO 1.
    """
    if os.path.splitext(filepath)[1].lower() in _VIDEO_EXTS:
        return _video_dimensions_sync(filepath)
    try:
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


def get_file_type(ext: str) -> str:
    """Returns 'image', 'video', 'audio', or 'other' based on file extension."""
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'


def get_aspect_ratio_tag(width: int, height: int) -> str:
    """Return aspect ratio tag like '16:9', '4:3' from width/height."""
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''


# Cached ffprobe availability: detected once, reused across calls (no per-call
# shutil.which). Tests patch this directly to force the probe path.
_FFPROBE_AVAILABLE = None


def _video_has_audio_sync(filepath: str) -> bool:
    """Проверяет наличие аудиодорожки через ffprobe (sync, через to_thread)."""
    global _FFPROBE_AVAILABLE
    if _FFPROBE_AVAILABLE is None:
        _FFPROBE_AVAILABLE = shutil.which('ffprobe') is not None
    if not _FFPROBE_AVAILABLE:
        return False
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
             '--', filepath],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'audio'
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return False


async def video_has_audio(filepath: str) -> bool:
    """CPU-bound (subprocess ffprobe): выполняется в отдельном потоке."""
    return await asyncio.to_thread(_video_has_audio_sync, filepath)


# ffprobe -of csv with an explicit `x` separator, so the answer is one token:
# `1920x1080`. Anything else (empty, `N/A`, half a pair) is "unmeasurable".
_VIDEO_DIM_RE = re.compile(r'^(\d+)x(\d+)$')


def _video_dimensions_sync(filepath: str) -> tuple[int, int]:
    """True (width, height) of the first video stream, or (0, 0) on ANY failure.

    Same shape as `_video_has_audio_sync`: the cached `_FFPROBE_AVAILABLE` global,
    `--` before the path, a bounded timeout, and the narrow (TimeoutExpired,
    SubprocessError, OSError) guard. The failure contract is deliberately one-sided
    — (0, 0) is the honest unknown and is what every caller already handled, so a
    broken probe degrades to today's behaviour instead of writing garbage.
    """
    global _FFPROBE_AVAILABLE
    if _FFPROBE_AVAILABLE is None:
        _FFPROBE_AVAILABLE = shutil.which('ffprobe') is not None
    if not _FFPROBE_AVAILABLE:
        return 0, 0
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'v:0',
             '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0',
             '--', filepath],
            capture_output=True, text=True, timeout=5
        )
        if result.returncode != 0:
            return 0, 0
        line = result.stdout.strip().splitlines()
        m = _VIDEO_DIM_RE.match(line[0].strip()) if line else None
        return (int(m.group(1)), int(m.group(2))) if m else (0, 0)
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return 0, 0


async def _ensure_scan_results_table() -> None:
    """Create the scan_results table for persistent found status."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)')
            )
            await session.commit()
    except Exception as _exc:
        log.error('_ensure_scan_results_table suppressed Exception', exc=_exc)


async def _mark_tags_found(rel_path: str) -> None:
    """Mark a file as having tags found."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 1, :found_at)'),
                {'path': rel_path, 'found_at': int(time.time())},
            )
            await session.commit()
        log.debug('tags_found marked for', rel_path=rel_path)
    except Exception as _exc:
        log.error('_mark_tags_found suppressed Exception', exc=_exc)


async def _mark_tags_not_found(rel_path: str) -> None:
    """Mark a file as checked but no API tags found."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        async with get_async_session() as session:
            await session.execute(
                text('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (:path, 0, :found_at)'),
                {'path': rel_path, 'found_at': int(time.time())},
            )
            await session.commit()
        log.debug('tags_not_found marked for', rel_path=rel_path)
    except Exception as _exc:
        log.error('_mark_tags_not_found suppressed Exception', exc=_exc)


def _list_dir_sync(safe_path: str, media_dir: str) -> list[dict]:
    entries = []
    for name in sorted(os.listdir(safe_path), key=lambda n: (not os.path.isdir(os.path.join(safe_path, n)), n.lower())):
        full = os.path.join(safe_path, name)
        if name.lower() in _RESTRICTED_FOLDERS:
            continue
        try:
            rel_path = ''
            if media_dir:
                rp = os.path.relpath(full, media_dir)
                if not rp.startswith('..'):
                    rel_path = rp
            entries.append({'name': name, 'path': full, 'rel_path': rel_path, 'is_dir': os.path.isdir(full), 'mtime': int(os.path.getmtime(full)) if not os.path.isdir(full) else 0})
        except OSError as _exc:
            log.error('_list_dir_sync suppressed OSError', exc=_exc)
    return entries


# Общее ТЕЛО предиката «токен пережил» — рекурсивный CSV-split files.tags, где
# токен остаётся, если он непустой, не мета-тег и не аспект-тег (^\d+:\d+$).
# Мета-теги/аспекты = ровно то, что отбрасывает database._has_non_meta_tags,
# поэтому EXISTS/NOT EXISTS от этого тела дают SQL-двойников предиката из payload
# строки (media_gallery.py:153 'fetched'). Тело ОДНО на оба направления: расхождение
# здесь означало бы, что файл проходит один фильтр и не проходит другой.
_TAG_SURVIVES_SQL = (
    " WITH RECURSIVE _sp(_tok, _rest) AS ("
    "   SELECT '', COALESCE(files.tags, '') || ','"
    "   UNION ALL"
    "   SELECT substr(_rest, 1, instr(_rest, ',') - 1), substr(_rest, instr(_rest, ',') + 1)"
    "   FROM _sp WHERE _rest <> ''"
    " )"
    " SELECT 1 FROM _sp"
    " WHERE TRIM(_sp._tok) <> ''"
    " AND LOWER(TRIM(_sp._tok)) NOT IN ('sound', 'animated', 'photo', 'video', 'gif')"
    # The LEGACY `ratio:W:H` shape: nothing in `files.tags` carries it any more
    # (measured 2026-11-10 — 0 rows), but `tag_category_members` still holds 9 of
    # them as `meta`, so the predicate states the rule rather than the current
    # data. `config.is_meta_tag()` is the Python twin of this whole clause.
    " AND LOWER(TRIM(_sp._tok)) NOT LIKE 'ratio:%'"
    " AND NOT (TRIM(_sp._tok) NOT GLOB '*[^0-9:]*'"
    "   AND (LENGTH(TRIM(_sp._tok)) - LENGTH(REPLACE(TRIM(_sp._tok), ':', ''))) = 1"
    "   AND LENGTH(TRIM(_sp._tok)) >= 3)"
)

# NOT EXISTS поверх рекурсивного CSV-split files.tags: «untagged» когда ни один токен не пережил trim,
# исключение мета-тегов и аспект-тегов (^\d+:\d+$). Зеркалит фронтовый noTagsOnly → NOT _has_non_meta_tags.
_UNTAGGED_SQL = "NOT EXISTS (" + _TAG_SURVIVES_SQL + ")"

# Точная инверсия untagged: «tagged» когда ХОТЯ БЫ ОДИН токен пережил. EXISTS и
# NOT EXISTS на одном подзапросе взаимно исключают, поэтому пересечение двух
# фильтров пусто, а объединение равно полному набору (tests/test_gallery_tagged.py).
# Серверный, а не клиентский: total/pages считают ту же отфильтрованную базу.
_TAGGED_SQL = "EXISTS (" + _TAG_SURVIVES_SQL + ")"

# ── /api/gallery pagination + search contract ──
_GALLERY_PER_PAGE_CAP = 200
#: Потолок номера страницы. Смещение = (page-1)*per_page, поэтому страница
#: за пределом капа давала бы либо пустой ответ, либо OverflowError от
#: sqlite3 (то есть 500). Живая библиотека — 2832 строки, то есть ~15
#: страниц по 200; кап на три порядка выше потолка.
_GALLERY_PAGE_CAP = 1_000_000
_GALLERY_SORT_ORDERS: dict[str, str] = {
    'name': 'name COLLATE NOCASE ASC',
    'newest': 'mtime DESC',
    'oldest': 'mtime ASC',
}


async def file_info(raw_path: str, safe: str, settings: dict) -> dict:
    """Build file info dict: size, dimensions, DB tags (api_fileinfo helper)."""
    info = {}
    stat = os.stat(safe)
    size = stat.st_size
    if size < 1024:
        info['size'] = f'{size} B'
    elif size < 1024 * 1024:
        info['size'] = f'{size / 1024:.1f} KB'
    else:
        info['size'] = f'{size / 1024 / 1024:.1f} MB'
    ext = os.path.splitext(raw_path)[1].lower()
    if ext in _IMAGE_EXTS:
        try:
            def _open_image():
                with Image.open(safe) as img:
                    return f'{img.width}×{img.height}'
            info['dimensions'] = await asyncio.to_thread(_open_image)
        except Exception as _exc:
            log.error('file_info suppressed Exception', exc=_exc)
    if os.path.exists(_DB_PATH):
        media_dir = settings.get('media_dir', '')
        rel_for_db = raw_path
        if media_dir and raw_path.startswith(media_dir):
            rel_for_db = os.path.relpath(raw_path, media_dir)
        row = await find_file_in_db(rel_for_db, settings)
        if row:
            info['db_tags'] = row['tags']
            try:
                tag_colors, _ = await _get_tag_categories()
                info['tag_categories'] = tag_colors
            except Exception:
                info['tag_categories'] = {}
        else:
            info['db_tags'] = ''
            info['tag_categories'] = {}
    return info


def pick_folder(pick_type: str) -> dict:
    """Open system folder picker dialog (zenity → kdialog); None on failure (F-7)."""
    if pick_type == 'folder':
        zenity_cmd = ['zenity', '--file-selection', '--directory', '--title=Select folder']
        kdialog_cmd = ['kdialog', '--getexistingdirectory', '--title=Select folder']
        for cmd in [zenity_cmd, kdialog_cmd]:
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                if r.returncode == 0 and r.stdout.strip():
                    return {'path': r.stdout.strip()}
            except FileNotFoundError:
                continue
            except subprocess.TimeoutExpired:
                continue
    return {'path': None}