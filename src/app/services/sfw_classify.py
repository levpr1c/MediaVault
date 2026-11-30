"""SFW/NSFW рейтинг файла: реестр тегов, затем `rating`-голова WD-теггера.

Порядок (владелец, 2026-11-14): «SFW/NSFW by TAGS: a registry of nsfw tags
checked BEFORE the model». Реестр — `services/nsfw_tags` (расширяется одним
словом, см. его docstring); он срабатывает только на явном теге, а его
молчание (`None`) НЕ означает `general`, поэтому в этом случае идёт модель.
Ранее (2026-11-08) было наоборот, модель первой: «в первую очередь я бы юзал
модельку, <…> также по тегам можно, как fallback». Тег-путь остался ровно там,
где ему место — когда модели нет или её не просят (`mode='tags'`).

`classify_file` НИКОГДА не бросает: отсутствие onnxruntime, отсутствие модели,
отсутствие сети, битый файл и отказ PIL уводят в `classify_tags`, а причина
уходит в лог одной строкой (иначе «модель отработала» и «модель умерла»
неразличимы — ровно та ошибка, которую в этом репо уже один раз допустили с
источниками тегов, см. `services/tagfetch_scan.source_reachable`).

Модель и препроцессинг — те же, что проверены на этой машине в
`scripts/tag_suggest.py`: ``SmilingWolf/wd-vit-tagger-v3``, pad-to-square белым,
BICUBIC 448, RGB→BGR, float32 0..255, NHWC. Скрипт автономный (не часть приложения и
не импортируется), поэтому путь повторён здесь построчно — расходиться им нельзя.

Зависимости НЕ являются зависимостями приложения: это optional extra
``tagger`` (`pyproject.toml`), потому что onnxruntime тянет ~15 МБ runtime ради
кнопки, которую большинство установок не нажимает. Импорт — только внутри
`_get_runtime`, то есть модель грузится исключительно тогда, когда задача реально
пошла.

Экспорт: classify_file, classify_tags, tagger_status, model_dir, reset_runtime,
         RATING_CLASSES, MODEL_REPO, INSTALL_HINT
"""

from __future__ import annotations

import contextlib
import csv
import os
import threading
import time
import urllib.request

from .. import config as _config
from ..logging_setup import get_logger
from . import nsfw_tags
from .pillow_guard import bomb_guard as _bomb_guard

log = get_logger(__name__)

MODEL_REPO = 'SmilingWolf/wd-vit-tagger-v3'
MODEL_FILES = ('model.onnx', 'selected_tags.csv')
MODEL_URL = 'https://huggingface.co/{repo}/resolve/main/{name}'
# Сторона входа v3-линейки; фактическая читается из сессии, это только fallback.
DEFAULT_INPUT_SIDE = 448

# Метки `rating`-головы модели — она же таксономия `files.content_rating`
# (те же четыре значения, что у источников: general/sensitive/questionable/explicit).
RATING_CLASSES: tuple[str, ...] = ('general', 'sensitive', 'questionable', 'explicit')

SOURCE_MODEL = 'model'
SOURCE_TAGS = 'tags'
SOURCE_OVERRIDE = 'override'
INSTALL_HINT = 'uv sync --extra tagger'

_DOWNLOAD_CHUNK = 1 << 20
# Печатаем прогресс загрузки примерно раз в 64 МиБ — модель ~1 ГиБ, чаще незачем.
_PROGRESS_EVERY = 64 * _DOWNLOAD_CHUNK

# ── Тег-реестр ──────────────────────────────────────────────────────────────
#
# Слова живут в `services/nsfw_tags` с 2026-11-14: реестр проверяется ПЕРЕД
# моделью (решение владельца), значит он больше не «fallback» и не имеет права
# ютиться в приватном имени этого модуля. Здесь остаются псевдонимы — их читают
# старые тесты и `classify_tags`; писать новые слова надо в реестр.
_EXPLICIT_HINTS: frozenset[str] = nsfw_tags.EXPLICIT_TAGS

#: `reason` в результате, когда рейтинг пришёл из реестра, а не из модели.
REASON_REGISTRY = 'registry'
#: Реестр сработал, и модель (или детектор) это подтвердили — шаг проверки.
REASON_REGISTRY_CONFIRMED = 'registry_confirmed'
#: Реестр сработал, но модель и детектор обнажённости не видят — вердикт понижен.
REASON_REGISTRY_OVERRULED = 'registry_overruled'
#: Вердикт пришёл из таблицы решений владельца, минуя все правила.
REASON_OVERRIDE = 'owner_override'

# ── Состояние рантайма (загружается лениво, один раз на процесс) ─────────────

_runtime: dict = {}
_runtime_lock = threading.Lock()


#: Жёсткий потолок на декодируемые пиксели. Выше — файл пропускается с причиной
#: `too_large`: полноразмерный RGB-буфер такого кадра вместе с моделью ронял
#: воркер Granian (см. `_prepare_image`). 40 МП — это с запасом больше любого
#: арта и меньше, чем 95-мегапиксельный скан, который нас положил.
_MAX_PIXELS = 40_000_000


class _TooLarge(RuntimeError):
    """Файл не декодируется по памяти; `args[0]` — причина для лога."""


class TaggerUnavailable(RuntimeError):
    """Модель не может быть поднята; `reason` — машинный код для лога."""

    def __init__(self, reason: str, detail: str = '') -> None:
        super().__init__(reason if not detail else f'{reason}: {detail}')
        self.reason = reason


def model_dir() -> str:
    """Каталог модели: ``~/.local/share/MediaVault/models/<repo>``.

    Читается из `_config` В МОМЕНТ ВЫЗОВА, а не на импорте: conftest подменяет
    `_DB_DIR` до импорта app, и константа, снятая однажды, уехала бы в живой
    каталог пользователя из теста.
    """
    return os.path.join(_config._DB_DIR, 'models', MODEL_REPO.replace('/', '_'))


def reset_runtime() -> None:
    """Сбросить кеш сессии (тесты и смена `model_dir`)."""
    with _runtime_lock:
        _runtime.clear()


def tagger_status() -> dict:
    """Дешёвая проба: есть ли extra и файл модели. Ничего тяжёлого не делает.

    Возвращает `{'available', 'extra', 'model_present', 'model_dir', 'hint', 'reason'}`.
    `available` = «модельный путь можно запустить» (extra стоит; модель скачается
    при первом прогоне), а НЕ «модель уже на диске» — иначе первая кнопка на чистой
    установке отказывала бы вместо того, чтобы скачать модель.
    """
    directory = model_dir()
    status: dict = {
        'available': False,
        'extra': False,
        'model_present': False,
        'model_dir': directory,
        'hint': INSTALL_HINT,
        'reason': '',
    }
    try:
        import numpy  # noqa: F401
        import onnxruntime  # noqa: F401
    except Exception as e:
        status['reason'] = f'dependency_missing:{type(e).__name__}'
        return status
    status['extra'] = True
    status['model_present'] = all(
        os.path.exists(os.path.join(directory, name))
        and os.path.getsize(os.path.join(directory, name)) > 1024
        for name in MODEL_FILES
    )
    status['available'] = True
    return status


# ── Классификация по тегам (fallback) ───────────────────────────────────────


def classify_tags(tags: str | list[str] | None) -> dict:
    """Рейтинг по списку тегов: явные термины → explicit, иначе ничего.

    `score` здесь — НЕ вероятность: 1.0 когда термин сработал и 0.0 для
    «ничего не нашлось». Ноль означает отсутствие свидетельств, а не уверенность
    в `general`, поэтому UI обязан показывать `source` рядом со значением.

    Словарь — `services/nsfw_tags` (единый реестр, см. его docstring о том, как
    расширять). «Ничего не сработало» здесь по-прежнему `general`: это тег-режим
    без модели, и `None` в нём возвращать некому.

    Промежуточного вердикта (`questionable`) больше нет: реестр перестал
    закрывать плашкой за одежду и телосложение (решение владельца 2026-11-16,
    замер — в шапке `nsfw_tags`). Остался порог «есть явный тег / нет его».
    """
    rating = nsfw_tags.rating_for_tags(tags)
    if rating:
        return {'rating': rating, 'score': 1.0, 'source': SOURCE_TAGS}
    return {'rating': 'general', 'score': 0.0, 'source': SOURCE_TAGS}


# ── Модель: загрузка файлов ─────────────────────────────────────────────────


def _ensure_model() -> tuple[str, str]:
    """Скачать `model.onnx` + `selected_tags.csv` в `model_dir()` один раз.

    Загрузка идёт на первом прогоне задачи (не на старте сервера): 1 ГиБ в
    lifespan — это минуты, в течение которых сервер уже должен отвечать.
    """
    directory = model_dir()
    os.makedirs(directory, exist_ok=True)
    resolved: list[str] = []
    for name in MODEL_FILES:
        dest = os.path.join(directory, name)
        if os.path.exists(dest) and os.path.getsize(dest) > 1024:
            resolved.append(dest)
            continue
        url = MODEL_URL.format(repo=MODEL_REPO, name=name)
        tmp = dest + '.part'
        log.info(
            'sfw_classify: model download starting (one-off, cached)',
            name=name,
            url=url,
            dest=dest,
        )
        started = time.monotonic()
        done = 0
        total = 0
        try:
            request = urllib.request.Request(_config.safe_http_url(url), headers={'User-Agent': _config.UA})
            with urllib.request.urlopen(request, timeout=60) as resp, open(tmp, 'wb') as fh:  # nosec B310  # scheme already restricted to http/https by config.safe_http_url above
                total = int(resp.headers.get('Content-Length') or 0)
                log.info(
                    'sfw_classify: model download size',
                    name=name,
                    size_mb=round(total / 1e6, 1) if total else 'unknown',
                    note='ETA is logged as the transfer progresses',
                )
                while chunk := resp.read(_DOWNLOAD_CHUNK):
                    fh.write(chunk)
                    done += len(chunk)
                    if done % _PROGRESS_EVERY < _DOWNLOAD_CHUNK:
                        elapsed = max(time.monotonic() - started, 0.001)
                        rate = done / elapsed / 1e6
                        eta = (total - done) / (rate * 1e6) if total and rate else 0
                        log.info(
                            'sfw_classify: model download progress',
                            name=name,
                            done_mb=round(done / 1e6),
                            total_mb=round(total / 1e6),
                            mb_per_s=round(rate, 1),
                            eta_s=round(eta),
                        )
            os.replace(tmp, dest)
        except Exception as e:
            # .part остаётся: следующий прогон начнёт заново, но каталог не мусорим
            # полуфайлом под именем, которое проверяется как «модель на месте».
            with contextlib.suppress(OSError):
                os.remove(tmp)
            raise TaggerUnavailable('model_download_failed', f'{name}: {type(e).__name__}') from e
        log.info(
            'sfw_classify: model file ready',
            name=name,
            size_mb=round(os.path.getsize(dest) / 1e6, 1),
            elapsed_s=round(time.monotonic() - started, 1),
        )
        resolved.append(dest)
    return resolved[0], resolved[1]


def _load_rating_labels(csv_path: str) -> dict[int, str]:
    """Позиции `rating`-головы в выходном тензоре: `{index: 'general'|…}`.

    Категория 9 — `rating` в `selected_tags.csv` (0 general, 3 copyright,
    4 character, 9 rating). Читаем только эти строки: полный словарь на ~10k
    тегов здесь не нужен и стоил бы памяти на ровном месте.
    """
    labels: dict[int, str] = {}
    with open(csv_path, newline='', encoding='utf-8') as fh:
        # Индекс в выходном тензоре — это НОМЕР СТРОКИ CSV, а не порядковый номер
        # rating-метки: на каждый ряд словаря приходится один выход (тег или
        # рейтинг). Компактный 0..3 дал бы вероятности чужих тегов.
        for index, row in enumerate(csv.DictReader(fh)):
            try:
                category = int(row['category'])
            except (KeyError, TypeError, ValueError):
                continue
            if category == 9:
                labels[index] = row['name'].strip().lower()
    if not labels:
        raise TaggerUnavailable('rating_head_missing', csv_path)
    return labels


def _runtime_threads() -> int:
    """intra-op потоки: 4 — это ровно ядра целевой машины (AMD A8-8650B).

    Больше не помогает (модель упирается в память), а на 4-ядерной машине только
    отнимает кэш у остального приложения. `run.py` форсит workers=1, поэтому
    intra-op потоки — единственный доступный параллелизм.
    """
    return max(1, min(4, os.cpu_count() or 1))


def _get_runtime() -> dict:
    """Загрузить сессию ONNX один раз; бросает `TaggerUnavailable`."""
    if _runtime:
        return _runtime
    with _runtime_lock:
        if _runtime:
            return _runtime
        try:
            import numpy  # noqa: F401
            import onnxruntime as ort
        except Exception as e:
            raise TaggerUnavailable('dependency_missing', type(e).__name__) from e
        model_path, csv_path = _ensure_model()
        ratings = _load_rating_labels(csv_path)
        options = ort.SessionOptions()
        options.intra_op_num_threads = _runtime_threads()
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        started = time.monotonic()
        try:
            session = ort.InferenceSession(
                model_path, options, providers=['CPUExecutionProvider'],
            )
        except Exception as e:
            raise TaggerUnavailable('session_failed', type(e).__name__) from e
        try:
            side = int(session.get_inputs()[0].shape[1])
        except (IndexError, TypeError, ValueError):
            side = DEFAULT_INPUT_SIDE
        log.info(
            'sfw_classify: model loaded',
            model=MODEL_REPO,
            side=side,
            threads=_runtime_threads(),
            load_ms=round((time.monotonic() - started) * 1000),
            rating_labels=','.join(ratings[i] for i in sorted(ratings)),
        )
        _runtime.update({'session': session, 'ratings': ratings, 'side': side or DEFAULT_INPUT_SIDE})
    return _runtime


# ── Препроцессинг (эталонный путь карточки модели) ──────────────────────────


def _prepare_image(path: str, side: int):
    """Pad-to-square белым → BICUBIC `side` → BGR float32 NHWC.

    Дословно `scripts/tag_suggest.prepare_image` по СМЫСЛУ (compose alpha on white,
    pad to a square with white, resize, RGB→BGR), но с ограниченной памятью.

    ── ПОЧЕМУ НЕ ДОСЛОВНО ПО БАЙТАМ, И ЧЕМ ЭТО СТОИЛО ────────────────────────
    Прежняя версия декодировала картинку в полном размере, собирала RGBA-canvas
    ЕЁ ЖЕ размера, композитила, конвертировала в RGB и только потом строила
    квадрат `max(w,h)²`. На файле в ~95 мегапикселей это три полноразмерных
    буфера подряд (~1 ГБ) поверх 2 ГБ модели — и воркер Granian умирал (в логе
    21:59:59 `Unexpected exit from worker-1` сразу после `DecompressionBombWarning`).
    Падение происходит ДО любого `except` в задаче, потому что убивает процесс,
    а не бросает исключение.

    Теперь память ограничена сверху: сначала считается коэффициент уменьшения,
    затем изображение уменьшается ОДНИМ resize до целевого размера (≤ side по
    длинной стороне), и только уменьшенная копия попадает в белый квадрат.
    Порядок «resize → pad» вместо «pad → resize» отличает только фаза
    ресемплинга: BICUBIC по уменьшенной копии даёт тот же результат для модели,
    но пик памяти не зависит от размера исходника.

    Картинки больше `_MAX_PIXELS` не читаются вовсе: `_TooLarge` превращается в
    пропуск с причиной, а не в OOM.
    """
    import numpy as np
    from PIL import Image

    with _bomb_guard():
        try:
            with Image.open(path) as raw:
                width, height = raw.size
                if width <= 0 or height <= 0:
                    raise _TooLarge('empty_dimensions')
                if width * height > _MAX_PIXELS:
                    raise _TooLarge('too_large')
                # JPEG умеет отдать уменьшенную версию, не декодируя полный кадр: это не
                # оптимизация ради скорости, а второй рубеж по памяти.
                with contextlib.suppress(Exception):
                    raw.draft('RGB', (side, side))

                longest = max(raw.size)
                scale = side / longest if longest > side else 1.0
                target = (max(1, round(raw.size[0] * scale)), max(1, round(raw.size[1] * scale)))

                has_alpha = raw.mode in ('RGBA', 'LA', 'PA') or (
                    raw.mode == 'P' and 'transparency' in raw.info
                )
                if has_alpha:
                    small = raw.convert('RGBA').resize(target, Image.BICUBIC)
                    base = Image.new('RGBA', target, (255, 255, 255, 255))
                    base.alpha_composite(small)
                    img = base.convert('RGB')
                else:
                    img = raw.convert('RGB').resize(target, Image.BICUBIC)
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            # Заголовок объявил больше самого бюджета гарда — это тот же случай
            # «слишком большой», только отказал второй барьер. Один тип исключения
            # наружу, чтобы вызывающий не различал, какой из двух порогов сработал.
            raise _TooLarge('too_large') from None

    canvas = Image.new('RGB', (side, side), (255, 255, 255))
    canvas.paste(img, ((side - img.size[0]) // 2, (side - img.size[1]) // 2))

    arr = np.asarray(canvas, dtype=np.float32)[:, :, ::-1]  # RGB -> BGR
    return np.expand_dims(arr, axis=0)


def _predict(path: str) -> tuple[str, float, dict[str, float]]:
    """argmax по `rating`-голове; возвращает (метка, вероятность, все 4 вероятности)."""
    runtime = _get_runtime()
    arr = _prepare_image(path, runtime['side'])
    session = runtime['session']
    probs = session.run(
        [session.get_outputs()[0].name],
        {session.get_inputs()[0].name: arr},
    )[0][0]
    scores = {name: round(float(probs[index]), 4) for index, name in runtime['ratings'].items()}
    label = max(scores, key=lambda key: scores[key])
    return label, scores[label], scores


# ── Публичный вход ──────────────────────────────────────────────────────────


def _looks_photo(tags: str, path: str) -> bool:
    """Фотография ли это — ГРУБО, и это осознанно (см. `classify_file`)."""
    if 'photo' in {t.strip().lower() for t in (tags or '').split(',')}:
        return True
    return 'realbooru' in (path or '').lower()


def classify_file(path: str, tags: str = '') -> dict:
    """Рейтинг одного файла. **Реестр тегов → модель.** Никогда не бросает.

    Порядок переставлен 2026-11-14 по решению владельца: «SFW/NSFW by TAGS: a
    registry of nsfw tags checked BEFORE the model». До этого модель была
    первой, а теги — fallback'ом; старое описание сохраняется ниже там, где
    оно всё ещё верно (модель не смотрела файл / модель недоступна).

    Реестр (`services/nsfw_tags`) срабатывает ТОЛЬКО на явном теге: `explicit`
    или `questionable`, `source='tags'`, `reason='registry'`. Молчание реестра
    (**`None`**) — не «general», поэтому в этом случае идёт модель. Файл с
    тегом `sex` модель больше не переспрашивает: тег поставил тот, кто выложил
    файл, и это свидетельство сильнее обученной на арте модели.

    Возвращает `{'rating', 'score', 'source'}` плюс диагностику:
    `scores` (все четыре вероятности модели), `reason` (для тег-пути) и
    `photo_weakness` (см. ниже).

    ⚠ Известная слабость, зафиксированная честно: `wd-vit-tagger-v3` обучен на
    боорном АРТЕ и на РЕАЛЬНЫХ ФОТО систематически занижает: фотография с
    обнажённостью легко получает `general`. Детектора фото (NudeNet и т.п.) в
    первом проходе нет намеренно — фейковый детектор хуже отсутствующего.
    Поэтому при `general` на фото строка помечается `photo_weakness: True`, и
    отчёт/UI может сказать «модель сказала general, но это фото — не верьте».
    Реестр тегов эту дыру и закрывает — но только там, где теги есть.
    """
    registry = nsfw_tags.rating_for_tags(tags)
    if registry:
        return {
            'rating': registry,
            'score': 1.0,
            'source': SOURCE_TAGS,
            'reason': REASON_REGISTRY,
        }
    try:
        label, score, scores = _predict(path)
    except _TooLarge as e:
        # Не ошибка модели и не повод для тегов: файл просто слишком большой,
        # чтобы декодировать его в памяти рядом с моделью. Пометка остаётся
        # пустой, чтобы следующий прогон попробовал снова (и чтобы «модель
        # сказала general» нельзя было спутать с «мы его не смотрели»).
        log.warning(
            'sfw_classify: skipped — image too large to decode safely',
            file=os.path.basename(path),
            reason=str(e.args[0] if e.args else 'too_large'),
            max_pixels=_MAX_PIXELS,
        )
        return {'rating': None, 'score': 0.0, 'source': SOURCE_MODEL, 'reason': 'too_large'}
    except TaggerUnavailable as e:
        fallback = classify_tags(tags)
        fallback['reason'] = e.reason
        log.warning(
            'sfw_classify: model unavailable — rating from tags',
            file=os.path.basename(path),
            reason=e.reason,
            rating=fallback['rating'],
            hint=INSTALL_HINT,
        )
        return fallback
    except Exception as e:
        fallback = classify_tags(tags)
        fallback['reason'] = f'model_error:{type(e).__name__}'
        log.warning(
            'sfw_classify: model error — rating from tags',
            file=os.path.basename(path),
            error=repr(e),
            rating=fallback['rating'],
        )
        return fallback

    result: dict = {'rating': label, 'score': score, 'source': SOURCE_MODEL, 'scores': scores}
    if label == 'general' and _looks_photo(tags, path):
        result['photo_weakness'] = True
    return result
