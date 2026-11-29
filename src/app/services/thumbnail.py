"""Генерация и кэширование превью изображений и видео.

Экспорт: get_thumbnail, get_thumbnail_async, get_thumbnail_blurred
"""

import contextlib
import hashlib
import io
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import warnings

from PIL import Image, ImageFilter
from sqlalchemy import text

import app.state

from ..config import (
    _DB_PATH,
    _THUMB_BLUR_LONG,
    _THUMB_BLUR_Q,
    _THUMB_BLUR_RADII,
    _THUMB_GENERATION_CONCURRENCY,
    _THUMB_LARGE,
    _THUMB_LONG,
    _THUMB_MAX_SOURCE_PIXELS,
    _THUMB_Q_CROPPED,
    _THUMB_Q_NORMAL,
    _THUMB_RATIO_LIMIT,
    _VIDEO_EXTS,
    load_settings,
)
from ..database import get_async_session
from ..logging_setup import get_logger

# Re-export, NOT a use: `tests/test_media_helpers_dedup.py` pins that every
# dHash entry point in this tree is the SAME function object, and this module
# used to compute its own. Removing the import because `ruff` calls it unused
# breaks that guarantee, which is the whole point of the test.
from .media_helpers import compute_dhash as _compute_dhash  # noqa: F401

# THE frame-size probe for the video branch, and the same function that fills
# `files.width`/`height`. Imported rather than re-implemented: a second ffprobe
# call site is a second thing to keep in sync with `-select_streams v:0` and the
# `csv=s=x:p=0` answer format (`_VIDEO_DIM_RE` lives there, not here).
from .media_helpers import _video_dimensions_sync

log = get_logger(__name__)


# ── Границы генерации (codex-security MEDIUM, 2026-11-29) ─────────────────
#
# ОДИН бюджет декодирования на ОБА класса медиа, и оба барьера стоят на
# единственном производителе AVIF-байтов (`_make_thumbnail_bytes` /
# `_make_video_thumbnail_bytes`), поэтому второй копии, которую надо держать
# в синхроне, по-прежнему нет.
#
# Картинка читается из ЗАГОЛОВКА до `load()` (`_check_declared_pixels`), видео —
# из ЗАГОЛОВКА КОНТЕЙНЕРА до декодирования кадра (`_video_declared_pixels` →
# `media_helpers._video_dimensions_sync`), а вторым барьером у ffmpeg стоит
# `-max_pixels`, который отказывает уже САМ декодер (см. аргументы вызова).
# `-vf scale` остаётся ФОРМИРОВАНИЕМ ВЫХОДА, а не контролем ресурсов: он
# применяется после того, как кадр распакован.
#
# Один слот = один PIL-декод+энкод ИЛИ один ffmpeg-вызов. Значение и его
# обоснование — в `config._THUMB_GENERATION_CONCURRENCY`. Process-pool путь
# (`workers.generate_thumbnail_async`) ограничен собственным `max_workers`, а
# этот семафор держит путь `asyncio.to_thread`, которым ходит `/api/thumbnail`.
_GEN_SEM = threading.BoundedSemaphore(_THUMB_GENERATION_CONCURRENCY)

#: Негативный кэш видео: path+mtime → момент неудачи. Короткий, чтобы
#: починенный/перекодированный файл (другой mtime) не ждал истечения TTL.
_VIDEO_FAILURE_TTL = 300.0
_video_failure_cache: dict[tuple[str, int], float] = {}


class _SourceTooLarge(Exception):
    """Заявленный в заголовке размер больше `_THUMB_MAX_SOURCE_PIXELS`."""


@contextlib.contextmanager
def _bomb_guard():
    """Прижать порог Pillow к нашему бюджету и сделать предупреждение фатальным.

    Pillow предупреждает (`DecompressionBombWarning`) на `MAX_IMAGE_PIXELS`
    (дефолт ~89.4 MP) и падает (`DecompressionBombError`) на 2x от него. Дефолтный
    порог предупреждения НИЖЕ трёх реальных файлов библиотеки, поэтому оставлять
    его как есть нельзя: поднятие до бюджета делает слово «бомба» ровно тем, что
    этот модуль отказывается декодировать, и позволяет считать предупреждение
    ошибкой без ложного отказа настоящей картинке. Все потоки ставят одно и то же
    значение, поэтому временная глобальная подмена безопасна.
    """
    previous = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = _THUMB_MAX_SOURCE_PIXELS
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            yield
    finally:
        Image.MAX_IMAGE_PIXELS = previous


def _check_declared_pixels(img: Image.Image, filepath: str) -> None:
    """Отказ ДО `load()`: `Image.open` прочитал только заголовок.

    Это второй барьер после `_bomb_guard` и работает для форматов, которые не
    проходят через проверку размера Pillow на `open` (или если она отключена
    вызывающим).
    """
    w, h = img.size
    if w > 0 and h > 0 and w * h > _THUMB_MAX_SOURCE_PIXELS:
        raise _SourceTooLarge(f'{w}x{h} = {w * h} px > {_THUMB_MAX_SOURCE_PIXELS}')


def _video_declared_pixels(filepath: str) -> int:
    """`width * height` первого видеопотока из ЗАГОЛОВКА контейнера; `0` — неизвестно.

    Тот же зонд, которым библиотека заполняет `files.width`/`height`, поэтому
    «заявленный размер» здесь и в БД — одно и то же число. `ffprobe` читает
    заголовок потока (для mp4 — из moov), а не кадр, так что на бомбе это
    несколько миллисекунд вместо гигабайтов RSS.

    `0` означает «измерить не удалось»: битый файл, отсутствующий ffprobe,
    таймаут зонда. Это НЕ отказ — отказом занимается барьер в самом ffmpeg
    (`-max_pixels`), который работает и тогда, когда зонд молчит. Падение зонда
    не должно ронять запрос: разницу между «не знаю» и «слишком много» решает
    вызывающий.
    """
    w, h = _video_dimensions_sync(filepath)
    return w * h if w > 0 and h > 0 else 0


def _remember_video_failure(key: tuple[str, int] | None) -> None:
    # `key is None` means the path could not be stat'ed (see the branch in
    # `_make_video_thumbnail_bytes`): there is no mtime to expire the entry
    # against, so nothing is remembered.
    if key is None:
        return
    if len(_video_failure_cache) > 512:
        _video_failure_cache.clear()
    _video_failure_cache[key] = time.monotonic()


def _prepare_image_thumb(img: Image.Image) -> tuple[Image.Image, bool]:
    """Crop to 21/9 past the bound FROM THE START, then fit the preview box.

    Единственная реализация: `workers._generate_thumbnail_sync` вызывает её же.
    Обе точки писали в ОДИН кэш `thumbnail_cache` по path+mtime, так что при
    расхождении зритель получал бы байты того маршрута, который отдал их первым.

    ── CROP FROM THE LEADING EDGE, NOT FROM THE MIDDLE (owner, 2026-11-23)
    «Если это длинный файл, сейчас в гриде берётся кроп по центру и картинка
    обрезается к 21:9. Я же хочу, чтобы осталось самое НАЧАЛО.» A long manga
    strip centre-cropped shows its middle: not the top of the page, not the
    panel that opens it, nothing a reader recognises the page by. So a tall
    source keeps its TOP (`0, 0, w, new_h`) and a wide one keeps its LEFT
    (`0, 0, new_w, h`) — the same rule on both axes: the leading edge survives.

    THE COST, stated rather than discovered later: the tile no longer shows what
    is around the centre, and for a tall page the interesting panel is often in
    the middle. That is the trade the owner asked for; the full page is one
    lightbox click away, and the tile now reads as "this is the beginning".

    ⚠ СМЕНА КРОПА НЕ СБРАСЫВАЕТ КЭШ САМА. `thumbnail_cache` ключуется парой
    path+mtime, а кроп mtime не меняет: после этой правки (2026-11-23) строки
    файлов ВНЕ полосы [9/21, 21/9] надо снять руками, иначе они продолжат
    отдавать свои старые центральные байты:
        DELETE FROM thumbnail_cache
         WHERE path IN (SELECT path FROM files WHERE width > 0 AND height > 0
                        AND (height * 9.0 / width > 21.0 OR width * 9.0 / height > 21.0));
    Строки блюра — тем же условием по части пути до `#blur`. Стирать ВЕСЬ кэш
    нельзя: это ~90 МБ и полная регенерация библиотеки на первом открытии.

    Вернувшийся `cropped` — не косметика: по нему выбирается качество AVIF
    (`_THUMB_Q_CROPPED`), потому что кроп — это единственный случай, когда
    источник был заметно больше превью.
    """
    w, h = img.size
    cropped = False
    if w > 0 and h > 0:
        if h / w > _THUMB_RATIO_LIMIT:
            new_h = int(w * _THUMB_RATIO_LIMIT)
            img = img.crop((0, 0, w, new_h))
            cropped = True
        elif w / h > _THUMB_RATIO_LIMIT:
            new_w = int(h * _THUMB_RATIO_LIMIT)
            img = img.crop((0, 0, new_w, h))
            cropped = True
    img.thumbnail((_THUMB_LARGE, _THUMB_LONG), Image.Resampling.LANCZOS)
    if img.mode in ('RGBA', 'P'):
        img = img.convert('RGB')
    return img, cropped


def _make_video_thumbnail_bytes(filepath: str) -> bytes | None:
    """Один кадр ffmpeg → AVIF; КАЖДЫЙ выход убирает временный файл.

    Темп-файл удалялся только на успешной строке, так что таймаут или
    отсутствующий кодек оставляли по одному `*.avif` в системном temp на каждую
    неудачу. Теперь это `try/finally`, а ffmpeg проверяется ДО создания файла:
    машина без ffmpeg не должна выделять под него ни байта. Неудача запоминается
    на `_VIDEO_FAILURE_TTL` секунд по path+mtime, чтобы битое видео в стене из 40
    плиток не форкало 40 ffmpeg-процессов на каждую прокрутку.

    ТОТ ЖЕ БЮДЖЕТ, ЧТО У КАРТИНОК. Кадр декодируется ДО `scale`, поэтому
    `-vf scale` — формирование выхода, а не контроль ресурсов: маленький
    архивный файл, объявляющий 40000x30000, аллоцирует полный битмап (1.8 ГБ на
    кадр в yuv420p, 3.6 ГБ в RGBA — и по одному на поток декодера) ещё до того,
    как фильтр его уменьшит. Поэтому размер первого видеопотока читается из
    ЗАГОЛОВКА (`_video_declared_pixels`) и сравнивается с
    `_THUMB_MAX_SOURCE_PIXELS` ДО `ffmpeg`; в самом ffmpeg тот же потолок держит
    `-max_pixels`. Отказ — тот же `None`, что и любая другая неудача этого пути,
    и кэшируется он только для пути, у которого есть mtime.
    """
    if shutil.which('ffmpeg') is None:
        log.debug('_make_thumbnail VIDEO NO FFMPEG', path=filepath)
        return None
    try:
        stamp = int(os.path.getmtime(filepath))
    except OSError:
        # No stat → NOTHING to key a failure on. `0` here would collide every
        # missing path that shares a name, and it would also pin a 300-second
        # failure for a file that appears a moment later. Uncached is the honest
        # state: the caller asked about a path this process cannot see.
        stamp = None
    failure_key = None if stamp is None else (filepath, stamp)
    if failure_key is not None and time.monotonic() - _video_failure_cache.get(failure_key, 0.0) < _VIDEO_FAILURE_TTL:
        log.debug('_make_thumbnail VIDEO NEGATIVE CACHED', path=filepath)
        return None

    with _GEN_SEM:
        t0 = time.time()
        declared = _video_declared_pixels(filepath)
        if declared > _THUMB_MAX_SOURCE_PIXELS:
            # Refusal BEFORE a frame is decoded, and remembered like any other
            # failure: 300 s, keyed on path+mtime (so a re-encoded file is free).
            _remember_video_failure(failure_key)
            log.warning(
                '_make_thumbnail VIDEO REFUSED: declared frame above budget',
                path=filepath,
                pixels=declared,
            )
            return None
        data = b''
        vid_res = '?'
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(suffix='.avif')
            os.close(fd)
            env = {**os.environ, 'FONTCONFIG_PATH': '/etc/fonts'}
            # ffmpeg has no `--` option terminator: `-i` consumes the next token
            # as its value, so a dash-prefixed filename must be made non-option
            # via a `./` prefix (absolute paths already start with `/`).
            input_arg = filepath if not filepath.startswith('-') else './' + filepath
            # `-max_pixels` (libavcodec, ED.VAS) is the SECOND barrier: the
            # decoder refuses a frame above the budget before it allocates the
            # bitmap, which is what still protects us when ffprobe is missing or
            # the header lies. `-threads 1` keeps the decoder from opening one
            # frame buffer per core. Neither is a memory cap for the whole
            # process: container parsing and the filter graph are outside it.
            r = subprocess.run(
                ['ffmpeg', '-y', '-max_pixels', str(_THUMB_MAX_SOURCE_PIXELS),
                 '-threads', '1', '-i', input_arg, '-vframes', '1', '-vf',
                 f'scale={_THUMB_LARGE}:-1', '-c:v', 'libsvtav1',
                 '-preset', '10', '-crf', '30', tmp],
                capture_output=True, timeout=30, env=env)
            stderr = r.stderr.decode('utf-8', errors='replace') if r.stderr else ''
            # Extract resolution from ffmpeg output
            res_match = re.search(r'Stream.*Video.* (\d+)x(\d+)', stderr)
            vid_res = 'x'.join(res_match.groups()) if res_match else '?'
            with open(tmp, 'rb') as f:
                data = f.read()
        except subprocess.TimeoutExpired:
            log.debug('_make_thumbnail VIDEO TIMEOUT', path=filepath)
        except Exception as e:
            log.debug('_make_thumbnail VIDEO ERROR', path=filepath, error=e)
        finally:
            if tmp is not None:
                with contextlib.suppress(OSError):
                    os.unlink(tmp)
        elapsed = time.time() - t0
        if data:
            _video_failure_cache.pop(failure_key, None)
            log.debug(
                '_make_thumbnail VIDEO',
                path=filepath,
                res=vid_res,
                thumb=len(data),
                time=elapsed,
            )
            return data

    _remember_video_failure(failure_key)
    log.debug('_make_thumbnail VIDEO EMPTY', path=filepath, res=vid_res, time=elapsed)
    return None


def _make_thumbnail_bytes(filepath: str) -> bytes | None:
    """Generate AVIF thumbnail bytes for an image or video file.

    Both branches are bounded by the SAME decode budget: at most
    `_THUMB_GENERATION_CONCURRENCY` generations run at once, and a source
    (image header, or the first video stream's declared frame) is refused once
    the declared pixel count exceeds `_THUMB_MAX_SOURCE_PIXELS` — the decode
    never starts for it. The video branch adds ffmpeg's own `-max_pixels` as the
    barrier that survives a missing or lying probe.
    """
    ext = os.path.splitext(filepath)[1].lower()
    if ext in _VIDEO_EXTS:
        return _make_video_thumbnail_bytes(filepath)
    try:
        t0 = time.time()
        with _GEN_SEM, _bomb_guard():
            img = Image.open(filepath)
            _check_declared_pixels(img, filepath)
            orig_res = f'{img.size[0]}x{img.size[1]}'
            img, cropped = _prepare_image_thumb(img)
            quality = _THUMB_Q_CROPPED if cropped else _THUMB_Q_NORMAL
            buf = io.BytesIO()
            img.save(buf, 'AVIF', quality=quality)
            data = buf.getvalue()
        elapsed = time.time() - t0
        log.debug(
            '_make_thumbnail IMAGE',
            path=filepath,
            orig=orig_res,
            width=img.size[0],
            height=img.size[1],
            q=quality,
            bytes=len(data),
            time=elapsed,
        )
        return data
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, _SourceTooLarge) as e:
        log.warning(
            '_make_thumbnail IMAGE REFUSED: declared size above budget',
            path=filepath,
            error=e,
        )
        return None
    except Exception as e:
        log.debug('_make_thumbnail IMAGE ERROR', path=filepath, error=e)
        return None


# ── Размытый вариант: тот же кроп, свой файл в кэше ──


def blur_cache_key(filepath: str, radius: int) -> str:
    """Идентичность блюр-варианта в `thumbnail_cache` — НИКОГДА не острый.

    `thumbnail_cache.path` — первичный ключ, поэтому в него кладётся md5 от строки,
    которая НАЗЫВАЕТ радиус: `blur=16` не может ни прочитать, ни перезаписать острую
    миниатюру. Это и есть требование «blur — часть идентичности кэша, а не
    пост-обработка готового файла»: острые байты производятся ровно тем же кодом,
    что и раньше, и не зависят от того, спрашивал ли кто-нибудь когда-нибудь дефокус.
    """
    return f'{filepath}#blur{radius}'


def _blur_and_shrink(img: Image.Image, radius: int) -> Image.Image:
    """Уменьшить, ПОТОМ размыть: размытие уничтожает детали, файл должен быть мал.

    Порядок не косметический. Размытие после уменьшения стоит O(пикселей маленькой
    картинки); уменьшение после размытия пришлось бы делать по полному превью и
    сохранило бы от него только средние значения. Геометрия кропа к этому моменту
    уже произведена вызывающим — здесь меняется только масштаб.
    """
    img = img.convert('RGB')
    long_edge = max(img.size)
    if long_edge > _THUMB_BLUR_LONG:
        ratio = _THUMB_BLUR_LONG / long_edge
        img = img.resize(
            (max(1, round(img.size[0] * ratio)), max(1, round(img.size[1] * ratio))),
            Image.Resampling.LANCZOS,
        )
    return img.filter(ImageFilter.GaussianBlur(radius))


def _make_blurred_thumbnail_bytes(filepath: str, radius: int) -> bytes | None:
    """AVIF-байты размытого превью: кроп как у острого, затем Гаусс + уменьшение.

    Кроп берётся у `_prepare_image_thumb` — единственной реализации — поэтому
    отданная пропорция совпадает с пропорцией острого превью, и `object-fit: cover`
    на плитке ведёт себя одинаково для обоих файлов. Видео получает кадр тем же
    путём, что и острое превью (ffmpeg, без кропа), и размывается уже он.
    """
    ext = os.path.splitext(filepath)[1].lower()
    try:
        t0 = time.time()
        if ext in _VIDEO_EXTS:
            frame = _make_thumbnail_bytes(filepath)
            if not frame:
                return None
            img = Image.open(io.BytesIO(frame))
        else:
            with _GEN_SEM, _bomb_guard():
                img = Image.open(filepath)
                _check_declared_pixels(img, filepath)
                img, _ = _prepare_image_thumb(img)
        img = _blur_and_shrink(img, radius)
        buf = io.BytesIO()
        img.save(buf, 'AVIF', quality=_THUMB_BLUR_Q)
        data = buf.getvalue()
        log.debug(
            '_make_blurred_thumbnail',
            path=filepath,
            radius=radius,
            width=img.size[0],
            height=img.size[1],
            bytes=len(data),
            time=time.time() - t0,
        )
        return data
    except Exception as e:
        log.debug('_make_blurred_thumbnail ERROR', path=filepath, radius=radius, error=e)
        return None


# ── Кэш: чтение/запись одной пары функций, ключ — параметр ──


def _cache_read(cache_key: str, file_mtime: int, *, path: str) -> bytes | None:
    """Строка `thumbnail_cache` по ключу, если её mtime совпадает с файлом."""
    if not os.path.exists(_DB_PATH):
        return None
    # Ключ кэша, не секрет: MD5 здесь — короткий адрес строки `thumbnail_cache`,
    # а не криптография → `usedforsecurity=False` фиксирует это намерение.
    h = hashlib.md5(cache_key.encode('utf-8'), usedforsecurity=False).hexdigest()
    try:
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        try:
            row = conn.execute(
                'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
                [h]
            ).fetchone()
        finally:
            conn.close()
    except Exception as e:
        log.debug('_thumbnail cache read error', path=path, error=e)
        return None
    if row is None:
        log.debug('_thumbnail CACHE MISS', path=path, key=cache_key)
        return None
    if row[1] != file_mtime:
        log.debug('_thumbnail CACHE STALE', path=path, row=row[1], file_mtime=file_mtime)
        return None
    log.debug('_thumbnail CACHE HIT', path=path, key=cache_key, thumb_bytes=len(row[0]))
    return row[0]


def _cache_write(cache_key: str, file_mtime: int, data: bytes, *, path: str) -> None:
    """`INSERT OR REPLACE` строки кэша; ошибка БД не фатальна — байты уже есть."""
    h = hashlib.md5(cache_key.encode('utf-8'), usedforsecurity=False).hexdigest()
    try:
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        conn.execute(
            'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
            [h, sqlite3.Binary(data), file_mtime]
        )
        conn.commit()
        conn.close()
        log.debug('_thumbnail SAVED TO DB', path=path, key=cache_key, thumb_bytes=len(data))
    except Exception as e:
        log.debug('_thumbnail db write error', path=path, error=e)


def get_thumbnail(filepath: str) -> bytes | None:
    """Get thumbnail bytes for a file — from DB cache or freshly generated.

    Sync-функция: вызывается из воркер-потоков (asyncio.to_thread в media.py
    api_thumbnail и db_mgmt regen). БД — напрямую через sqlite3.connect(_DB_PATH)
    (паттерн db_mgmt.py), т.к. sync-путь get_db упразднён в B7.
    """
    if not filepath or not os.path.exists(filepath):
        log.debug('_get_thumbnail: path missing or not exists', filepath=filepath)
        return None
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)
    cached = _cache_read(filepath, file_mtime, path=filepath)
    if cached is not None:
        return cached
    t0 = time.time()
    data = _make_thumbnail_bytes(filepath)
    elapsed = time.time() - t0
    if data:
        log.debug(
            '_get_thumbnail GENERATED',
            path=filepath,
            size=fsize,
            thumb_bytes=len(data),
            time=elapsed,
        )
        _cache_write(filepath, file_mtime, data, path=filepath)
    else:
        log.debug('_get_thumbnail FAILED', path=filepath, size=fsize)
    return data


def get_thumbnail_blurred(filepath: str, radius: int) -> bytes | None:
    """Размытый вариант {@link get_thumbnail} — СВОЯ строка кэша, свой ключ.

    Ключ — `blur_cache_key(filepath, radius)`: радиус входит в идентичность, поэтому
    острая миниатюра не может быть подменена размытой и наоборот. Генерация идёт от
    ИСХОДНОГО файла (для видео — от кадра, снятого тем же ffmpeg-вызовом), а не от
    готовой острой строки кэша: иначе «попросили блюр» меняло бы байты, которые
    потом получит тот, кто блюра не просил.

    Неизвестный радиус — `None` (роут отвечает 400 до вызова, это второй барьер).
    """
    if not filepath or not os.path.exists(filepath):
        return None
    if radius not in _THUMB_BLUR_RADII:
        return None
    file_mtime = int(os.path.getmtime(filepath))
    cache_key = blur_cache_key(filepath, radius)
    cached = _cache_read(cache_key, file_mtime, path=filepath)
    if cached is not None:
        return cached
    data = _make_blurred_thumbnail_bytes(filepath, radius)
    if data:
        _cache_write(cache_key, file_mtime, data, path=filepath)
    return data


# ── Async API (ProcessPoolExecutor через workers) ──


async def get_thumbnail_async(filepath: str) -> bytes | None:
    """Async-версия get_thumbnail: CPU-bound генерация в ProcessPoolExecutor.

    Кэш БД — через async сессию, генерация thumbnail — в пуле процессов.
    """

    from .workers import generate_thumbnail_async

    if not filepath or not os.path.exists(filepath):
        log.debug('_get_thumbnail_async: path missing or not exists', filepath=filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8'), usedforsecurity=False).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)

    # Кэш-чтение — async сессия
    if os.path.exists(_DB_PATH):
        try:
            async with get_async_session() as session:
                row = (
                    await session.execute(
                        text('SELECT data, mtime FROM thumbnail_cache WHERE path = :path'),
                        {'path': h},
                    )
                ).fetchone()
                if row and row[1] == file_mtime:
                    log.debug(
                        '_get_thumbnail_async CACHE HIT',
                        path=filepath,
                        size=fsize,
                        thumb_bytes=len(row[0]),
                    )
                    return row[0]
        except Exception as e:
            log.debug('_get_thumbnail_async cache read error', path=filepath, error=e)

    # CPU-bound генерация в ProcessPoolExecutor
    t0 = time.time()
    data = await generate_thumbnail_async(filepath)
    elapsed = time.time() - t0
    if data:
        log.debug(
            '_get_thumbnail_async GENERATED',
            path=filepath,
            size=fsize,
            thumb_bytes=len(data),
            time=elapsed,
        )
        # Кэш-запись — async сессия
        try:
            async with get_async_session() as session:
                await session.execute(
                    text(
                        'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) '
                        'VALUES (:path, :data, :mtime)'
                    ),
                    {'path': h, 'data': data, 'mtime': file_mtime},
                )
                await session.commit()
        except Exception as e:
            log.debug('_get_thumbnail_async db write error', path=filepath, error=e)
    else:
        log.debug('_get_thumbnail_async FAILED', path=filepath, size=fsize)
    return data


# ── Регенерация всех миниатюр ──


def _regen_all_thumbnails() -> None:
    """Regenerate all thumbnails for all image/video files in the DB.

    Sync-функция (выполняется в воркер-потоке через asyncio.to_thread из
    db_mgmt.py) — БД через raw sqlite3.connect (get_db упразднён в B7).
    """
    try:
        s = load_settings()
        media_dir = s.get('media_dir', '')
        conn = sqlite3.connect(_DB_PATH, timeout=30)
        conn.execute('DELETE FROM thumbnail_cache')
        conn.commit()
        files = conn.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        conn.close()
        total = len(files)
        generated = 0
        skipped = 0
        failed = 0
        app.state.thumb_regen_progress = {
            'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all',
            '_started_at': time.time(),
        }
        app.state.thumb_regen_cancel = False
        log.debug('_regen_all_thumbnails: regenerating thumbnails', total=total)
        for i, row in enumerate(files):
            if app.state.thumb_regen_cancel:
                log.debug('_regen_all_thumbnails: cancelled at', index=i, total=total)
                break
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            t0 = time.time()
            if os.path.exists(full):
                try:
                    data = get_thumbnail(full)
                    elapsed = time.time() - t0
                    if data:
                        generated += 1
                        log.debug(
                            '_regen_all_thumbnails GENERATED',
                            index=i + 1,
                            total=total,
                            elapsed=elapsed,
                            row=row[0],
                        )
                    else:
                        failed += 1
                        log.debug(
                            '_regen_all_thumbnails FAILED',
                            index=i + 1,
                            total=total,
                            elapsed=elapsed,
                            row=row[0],
                        )
                except Exception as e:
                    elapsed = time.time() - t0
                    failed += 1
                    log.debug(
                        '_regen_all_thumbnails ERROR',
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
                    '_regen_all_thumbnails SKIP (not found)',
                    index=i + 1,
                    total=total,
                    elapsed=elapsed,
                    row=row[0],
                )
            app.state.thumb_regen_progress['current'] = i + 1
            app.state.thumb_regen_progress['skipped'] = skipped
        log.debug(
            '_regen_all_thumbnails: generated, skipped, failed total',
            generated=generated,
            skipped=skipped,
            failed=failed,
            total=total,
        )
    except Exception as e:
        log.error('_regen_all_thumbnails error', error=e)
    finally:
        app.state.thumb_regen_progress['running'] = False
        app.state.thumb_regen_progress['_started_at'] = None
        app.state.thumb_regen_cancel = False


# Legacy aliases (underscore-prefixed, for routes transitioning from web_app)
_get_thumbnail = get_thumbnail
_get_thumbnail_async = get_thumbnail_async
