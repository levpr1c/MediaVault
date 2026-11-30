"""Art/real: фотография это или рисунок/аниме-арт — модель `deepghs/anime_real_cls`.

Третий классификатор владельца (после рейтинга SFW и тегов). Вопрос у него один:
«это ФОТОГРАФИЯ или РИСУНОК?» — и ответ ложится в `files.content_kind`, отдельную
колонку, а НЕ в `content_class` (там уже живёт чужой словарь `unknown/hentai`,
и два словаря в одной колонке — это тихая порча данных, а не экономия).

Модель: ``deepghs/anime_real_cls``, вариант ``mobilenetv3_v1.4_dist`` (ONNX,
16.8 МБ, 4.18M параметров, accuracy 98.78% на своём датасете). Метки ровно две:
``['anime', 'real']`` (``mobilenetv3_v1.4_dist/meta.json`` в репозитории модели),
лицензия openrail. Метка ``anime`` отображается в наш ``art``: владелец просил
«фотография или рисунок/аниме-арт», и второе слово модели — именно рисунок.

── ПРЕПРОЦЕССИНГ: ОТКУДА ВЗЯТ, ДОСЛОВНО ──────────────────────────────────────
На карточке модели его НЕТ, поэтому он снят с исходников `dghs-imgutils` (та
библиотека — официальный клиент этих моделей):

* ``imgutils/validate/real.py`` — ``anime_real_score()`` → ``classify_predict_score``
  с ``repo_id='deepghs/anime_real_cls'``, ``model_name='mobilenetv3_v1.4_dist'``;
* ``imgutils/generic/classify.py`` — ``ClassifyModel._raw_predict``: картинка
  грузится ``load_image(image, force_background='white', mode='RGB')`` (альфа
  композитится на БЕЛОМ), затем ``preprocess.json`` модели, если он есть;
* ``preprocess.json`` в ``mobilenetv3_v1.4_dist/`` НЕТ (в списке файлов
  репозитория его нет), значит работает fallback-ветка ``_img_encode``:
  ``image.resize((width, height), Image.BILINEAR)`` — то есть РАСТЯЖЕНИЕ до
  точного квадрата 384×384 без сохранения пропорций и без кропа, — затем
  ``rgb_encode(order_='CHW')`` (``/255.0``, float32) и
  ``(data - 0.5) / 0.5`` по всем трём каналам. Итог: CHW float32 в ``[-1, 1]``,
  батч ``[1, 3, 384, 384]``, вход сессии ``input``, выход ``output``.

Порядок «resize → stretch» здесь повторён по СМЫСЛУ, но с ограниченной памятью
(см. `_prepare_image`): полноразмерный декод 95-мегапиксельного кадра уже один
раз положил воркер Granian в `sfw_classify`, и второй такой же путь в этом файле
недопустим. Бюджет пикселей берётся ОДИН на оба классификатора —
``sfw_classify._MAX_PIXELS`` (импорт, не копия числа): два разных потолка
означали бы, что один и тот же файл «слишком большой» для рейтинга и «нормальный»
для вида.

Импорт onnxruntime/numpy/PIL — только внутри функций: на этой машине extra
``tagger`` уже стоит, но модуль не должен тянуть 15 МБ рантайма при обычном
импорте приложения (и не должен падать, если extra нет).

Экспорт: classify_file, status, model_dir, model_path, reset_runtime,
         decide_kind, effective_kind, tag_kind, source_kind, SOURCE_KIND,
         KIND_ART, KIND_REAL, DB_KINDS, MODEL_REPO, INSTALL_HINT
"""

from __future__ import annotations

import contextlib
import os
import threading
import time
import urllib.request

from .. import config as _config
from ..logging_setup import get_logger
# Один бюджет памяти на два классификатора: «слишком большой для рейтинга» и
# «нормальный для вида» — это противоречие, а не настройка.
from .media_helpers import get_file_type
from .pillow_guard import bomb_guard as _bomb_guard
from .sfw_classify import _MAX_PIXELS

log = get_logger(__name__)

MODEL_REPO = 'deepghs/anime_real_cls'
MODEL_VARIANT = 'mobilenetv3_v1.4_dist'
MODEL_FILE = f'{MODEL_VARIANT}.onnx'
MODEL_URL = 'https://huggingface.co/{repo}/resolve/main/{variant}/model.onnx'
# Запасная сторона входа; фактическая читается из сессии (как в `sfw_classify`).
DEFAULT_INPUT_SIDE = 384

# Метки модели → наш словарь. `anime` — это и есть «рисунок/арт» владельца;
# второе слово модели (`real`) совпадает с нашим буквально.
LABEL_TO_KIND: dict[str, str] = {'anime': 'art', 'real': 'real'}
KIND_ART = 'art'
KIND_REAL = 'real'
#: Полный словарь колонки `files.content_kind`. `comic` зарезервирован под
#: страницы комиксов (их не спрашивают у модели), `unknown` — честное «не
#: смотрели/не смогли», и именно оно, а не NULL, попадает в БД, когда модель
#: сказала «не знаю». NULL остаётся NULL: пере-прогон может перезаписать
#: результат, но не должен превращать «не считали» в сентинель.
DB_KINDS: tuple[str, ...] = (KIND_ART, KIND_REAL, 'comic', 'unknown')

#: Теги, которые ОПРОВЕРГАЮТ вердикт модели `real`.
#:
#: Владелец, 2026-11-11: «если у фото есть тег 3d, ну наверное это не real; я бы
#: смотрел сначала на meta-tags, а потом на значение real/art». Это ровно тот
#: случай, который дал ему «под Real видны арты»: на его корпусе
#: `peterh_lewd` — 9 art / 2 real, `geulimykun` — 27 art / 3 real, то есть
#: 3D-рендеры (Koikatsu/Blender) проходят как фотографии, потому что по текстуре
#: они фотореалистичны. Это записанный failure mode этой модели, а не дефект
#: подключения.
#:
#: Правило применяется НА ЧТЕНИИ, а не при классификации: теги приходят позже
#: (tagfetch, ручная правка), и вердикт, зашитый в колонку навсегда, разошёлся бы
#: с ними. Сама колонка остаётся честной записью того, что сказала модель.
#:
#: Список — единственный рычаг. `cosplay` здесь НЕТ намеренно: косплей — это
#: фотография живого человека, пусть и одетого как персонаж.
#: Ниже этой уверенности вердикт не пишется как `art`/`real`, а становится
#: `unknown`. Замер по живым файлам (`scripts/content_kind_probe.py`, 2026-11-11):
#: настоящие фото 0.958-0.985, а 3D-рендеры, которые модель ошибочно зовёт
#: фотографией, — 0.900-0.989. Окна между классами НЕТ, поэтому порог стоит
#: низко: он ловит не «3D», а честную нерешимость. Ложные `real` переворачивает
#: тег-правило (`effective_kind`).
MIN_KIND_CONFIDENCE = 0.75


def decide_kind(kind: str | None, score: object, min_confidence: float = MIN_KIND_CONFIDENCE) -> str | None:
    """Вердикт для записи в БД: ярлык модели, либо `unknown` при низкой уверенности.

    `None` (модель не смотрела) остаётся `None` — это «не смотрели», а не «не
    поняли». `unknown` — «посмотрели и не поняли», и именно его фильтр `Real` не
    показывает.
    """
    if kind not in (KIND_ART, KIND_REAL):
        return kind
    try:
        confidence = float(score or 0.0)
    except (TypeError, ValueError):
        confidence = 0.0
    return 'unknown' if confidence < min_confidence else kind


TAG_DENIES_REAL: frozenset[str] = frozenset({
    '3d',
    '3d_(artwork)',
    '3d_animation',
    '3d_model',
    'blender_(software)',
    'render',
    'realistic',
})

# ── Источник → вид (владелец, 2026-11-14) ───────────────────────────────────
#
# Таблица владельца, дословно: art — rule34, danbooru, nhentai, hentaichan,
# gelbooru, e621, yandere; real photo — realbooru; both — ehentai, joyreactor
# (решаются по тегам), неизвестный источник — тоже по тегам/модели.
#
# Источник берётся из `files.source_site` (его и до-заполняет скан из ПУТИ —
# `content_classifier.infer_site_from_path`, `Downloads/Rule34/…` → `rule34`),
# так что `manual`, `ehentai` и `joyreactor` сюда НЕ попадают вовсе: их вид
# решает тег, а если тег молчит — модель.
#
# Порядок применения — `effective_kind`: ТЕГИ → ИСТОЧНИК → МОДЕЛЬ. Источник
# сильнее модели, потому что он про происхождение файла, а модель — про
# текстуру: у неё записанный failure mode, когда 3D-рендер уходит в `real`
# (см. TAG_DENIES_REAL). Тег сильнее источника — владелец сказал прямо:
# «3d на realbooru всё равно art», «cosplay — НЕ арт».
SOURCE_KIND: dict[str, str] = {
    'rule34': KIND_ART,
    'danbooru': KIND_ART,
    'nhentai': KIND_ART,
    'hentaichan': KIND_ART,
    'gelbooru': KIND_ART,
    'e621': KIND_ART,
    'yandere': KIND_ART,
    'realbooru': KIND_REAL,
}

#: Источники, у которых вид НЕ выводится из сайта: `ehentai`/`joyreactor` —
#: «both» по таблице владельца, `manual` — файл, который он загрузил сам и
#: который ни один источник не опознал. Перечислены явно, а не «всё остальное»,
#: чтобы опечатка в новом сайте не выглядела как осознанное решение.
SOURCE_KIND_UNDECIDED: frozenset[str] = frozenset({'ehentai', 'e-hentai', 'joyreactor', 'manual'})


def source_kind(source_site: str | None) -> str | None:
    """Вид по источнику: `art` / `real` / `None` (решают теги или модель).

    `None` — сигнал «источник молчит», а не «unknown-вид». Нормализация та же,
    что у `content_classifier` (нижний регистр, обрезка), потому что значения в
    живой базе приходят в обоих регистрах (`nHentai`/`nhentai`).
    """
    site = (source_site or '').strip().lower()
    if not site or site in SOURCE_KIND_UNDECIDED:
        return None
    return SOURCE_KIND.get(site)


def tag_kind(
    tags: str | None,
    drawing_tags: frozenset[str] | set[str] = frozenset(),
) -> str | None:
    """Тег-сигнал «это рисунок»: всегда `art` либо `None`.

    Два независимых сигнала, оба переворачивают только `real` → `art`:

    1. `TAG_DENIES_REAL` — теги вида `3d` / `render`, то есть прямое указание,
       как картинка сделана.
    2. `drawing_tags` — теги категорий `artist` / `character` / `copyright`
       (`tag_category_members`), которые передаёт вызывающий. Это оказалось
       РЕШАЮЩИМ на живом корпусе: у шести ложных `real` из Rule34 тега `3d` нет
       вообще, зато есть полный буровский набор (`asuka_langley`, `peterh_lewd`).
       Фотография живого человека не несёт тега персонажа; рисунок — почти
       всегда.

    Обратное направление (`art` → `real`) не делается никогда: тег `photo` стоит
    на 96% корпуса и не значит ничего. `None` — «теги молчат».
    """
    tokens = {token.strip().lower() for token in (tags or '').split(',') if token.strip()}
    if tokens & TAG_DENIES_REAL:
        return KIND_ART
    if drawing_tags and tokens & drawing_tags:
        return KIND_ART
    return None


def effective_kind(
    tags: str | None,
    kind: str | None,
    drawing_tags: frozenset[str] | set[str] = frozenset(),
    source_site: str | None = None,
) -> str | None:
    """Итоговый вид строки: СНАЧАЛА теги, ПОТОМ источник, ПОТОМ модель.

    Порядок — решение владельца (2026-11-14): «The tag signal WINS over the
    source; the model is the last resort». Это порядок ПРИМЕНЕНИЯ, а не порядок
    записи: `files.content_kind` остаётся честной записью вердикта (`модель` или
    `источник`, см. `tasks/content_kind_job`), потому что теги приходят позже
    (tagfetch, ручная правка) и зашитый в колонку тег-вердикт разошёлся бы с
    ними.

    `None` (строку не смотрели) и `comic` (страницы комиксов) не трогаются
    ничем: `None` остаётся `None`, иначе фильтр `Real`/`Art` начал бы показывать
    то, что никто не классифицировал. `unknown` («смотрели и не поняли») —
    трогается: тег, а за ним источник, имеют право дать вердикт, которого модель
    дать не смогла.
    """
    if kind is None or kind == 'comic':
        return kind
    from_tags = tag_kind(tags, drawing_tags)
    if from_tags:
        return from_tags
    from_source = source_kind(source_site)
    if from_source:
        return from_source
    return kind

INSTALL_HINT = 'uv sync --extra tagger'

_DOWNLOAD_CHUNK = 1 << 20
# 16.8 МБ: печатать прогресс чаще, чем раз в мегабайт, не нужно, но и реже
# нельзя — загрузка идёт на первом прогоне задачи, в логе должна быть строка.
_PROGRESS_EVERY = 4 * _DOWNLOAD_CHUNK
#: После resize первый этап ограничивается 2× стороной входа: полноразмерный
#: декод в память не попадает вовсе (см. `_prepare_image`).
_PRE_RESIZE_FACTOR = 2

_runtime: dict = {}
_runtime_lock = threading.Lock()


class KindUnavailable(RuntimeError):
    """Модель не может быть поднята; `reason` — машинный код для лога."""

    def __init__(self, reason: str, detail: str = '') -> None:
        super().__init__(reason if not detail else f'{reason}: {detail}')
        self.reason = reason


class _TooLarge(RuntimeError):
    """Файл не декодируется по памяти; `args[0]` — причина для лога."""


def model_dir() -> str:
    """Каталог модели: ``~/.local/share/MediaVault/models/deepghs_anime_real_cls``.

    Читается из `_config` В МОМЕНТ ВЫЗОВА, а не на импорте: conftest подменяет
    `_DB_DIR` до импорта app, и снятая однажды константа уехала бы в живой
    каталог пользователя из теста (та же причина, что в `sfw_classify`).
    """
    return os.path.join(_config._DB_DIR, 'models', MODEL_REPO.replace('/', '_'))


def model_path() -> str:
    return os.path.join(model_dir(), MODEL_FILE)


def reset_runtime() -> None:
    """Сбросить кеш сессии (тесты и смена `model_dir`)."""
    with _runtime_lock:
        _runtime.clear()


def status() -> dict:
    """Дешёвая проба: есть ли extra и файл модели. Ничего тяжёлого не делает.

    `available` = «модельный путь можно запустить» (extra стоит, файл скачается
    при первом прогоне), а НЕ «модель уже на диске» — иначе первая кнопка на
    чистой установке отказывала бы вместо того, чтобы скачать 16.8 МБ.
    """
    directory = model_dir()
    path = model_path()
    result: dict = {
        'available': False,
        'extra': False,
        'model_present': False,
        'model_dir': directory,
        'model': f'{MODEL_REPO}/{MODEL_VARIANT}',
        'hint': INSTALL_HINT,
        'reason': '',
    }
    try:
        import numpy  # noqa: F401
        import onnxruntime  # noqa: F401
    except Exception as e:
        result['reason'] = f'dependency_missing:{type(e).__name__}'
        return result
    result['extra'] = True
    result['model_present'] = os.path.exists(path) and os.path.getsize(path) > 1024
    result['available'] = True
    return result


# ── Модель: загрузка файла ──────────────────────────────────────────────────


def _ensure_model() -> str:
    """Скачать ONNX в `model_dir()` один раз (на первом прогоне, не на старте).

    16.8 МБ в lifespan — это ещё не минуты, но загрузка в старте сервера
    означала бы, что первый запуск на чистой установке ждёт сеть до первого
    ответа. Поэтому
    файл качается там же, где грузится сессия: в рабочем потоке задачи.
    """
    dest = model_path()
    if os.path.exists(dest) and os.path.getsize(dest) > 1024:
        return dest
    os.makedirs(model_dir(), exist_ok=True)
    url = MODEL_URL.format(repo=MODEL_REPO, variant=MODEL_VARIANT)
    tmp = dest + '.part'
    log.info('content_kind: model download starting (one-off, cached)', url=url, dest=dest)
    started = time.monotonic()
    done = 0
    total = 0
    try:
        request = urllib.request.Request(_config.safe_http_url(url), headers={'User-Agent': _config.UA})
        with urllib.request.urlopen(request, timeout=60) as resp, open(tmp, 'wb') as fh:  # nosec B310  # scheme already restricted to http/https by config.safe_http_url above
            total = int(resp.headers.get('Content-Length') or 0)
            while chunk := resp.read(_DOWNLOAD_CHUNK):
                fh.write(chunk)
                done += len(chunk)
                if done % _PROGRESS_EVERY < _DOWNLOAD_CHUNK:
                    elapsed = max(time.monotonic() - started, 0.001)
                    rate = done / elapsed / 1e6
                    eta = (total - done) / (rate * 1e6) if total and rate else 0
                    log.info(
                        'content_kind: model download progress',
                        done_mb=round(done / 1e6, 1),
                        total_mb=round(total / 1e6, 1) if total else 'unknown',
                        mb_per_s=round(rate, 1),
                        eta_s=round(eta),
                    )
        os.replace(tmp, dest)
    except Exception as e:
        # Как в `sfw_classify`: полуфайл не остаётся под именем, которое
        # проверяется как «модель на месте».
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise KindUnavailable('model_download_failed', type(e).__name__) from e
    log.info(
        'content_kind: model file ready',
        size_mb=round(os.path.getsize(dest) / 1e6, 1),
        elapsed_s=round(time.monotonic() - started, 1),
    )
    return dest


def _runtime_threads() -> int:
    """intra-op потоки: 4 — ровно ядра целевой машины (AMD A8-8650B).

    Та же причина, что в `sfw_classify._runtime_threads`: `run.py` форсит
    workers=1, поэтому intra-op — единственный доступный параллелизм, а больше
    четырёх на четырёх ядрах только отнимает кэш у приложения.
    """
    return max(1, min(4, os.cpu_count() or 1))


def _get_runtime() -> dict:
    """Загрузить сессию ONNX один раз; бросает `KindUnavailable`."""
    if _runtime:
        return _runtime
    with _runtime_lock:
        if _runtime:
            return _runtime
        try:
            import numpy  # noqa: F401
            import onnxruntime as ort
        except Exception as e:
            raise KindUnavailable('dependency_missing', type(e).__name__) from e
        path = _ensure_model()
        options = ort.SessionOptions()
        options.intra_op_num_threads = _runtime_threads()
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        started = time.monotonic()
        try:
            session = ort.InferenceSession(
                path, options, providers=['CPUExecutionProvider'],
            )
        except Exception as e:
            raise KindUnavailable('session_failed', type(e).__name__) from e
        inputs = session.get_inputs()
        input_name = inputs[0].name if inputs else 'input'
        try:
            shape = inputs[0].shape
            side = int(shape[-1]) if len(shape) == 4 else DEFAULT_INPUT_SIDE
        except (IndexError, TypeError, ValueError):
            side = DEFAULT_INPUT_SIDE
        log.info(
            'content_kind: model loaded',
            model=f'{MODEL_REPO}/{MODEL_VARIANT}',
            side=side,
            threads=_runtime_threads(),
            load_ms=round((time.monotonic() - started) * 1000),
            labels=','.join(sorted(LABEL_TO_KIND)),
        )
        _runtime.update({'session': session, 'side': side or DEFAULT_INPUT_SIDE,
                         'input': input_name})
    return _runtime


# ── Препроцессинг (путь `dghs-imgutils`, память ограничена сверху) ──────────


def _prepare_image(path: str, side: int):
    """RGB на белом → BILINEAR stretch `side`×`side` → CHW float32 в [-1, 1].

    Повторяет ``_img_encode`` из ``imgutils/generic/classify.py`` (см. шапку
    модуля), но с потолком памяти. Прежний путь `sfw_classify` декодировал кадр
    в полном размере и собирал ещё три полноразмерных буфера — на 95-мегапиксельном
    файле это ~1 ГБ и смерть воркера Granian (убивает процесс, не бросает
    исключение). Поэтому здесь:

    1. размеры читаются из заголовка и СРАВНИВАЮТСЯ с `_MAX_PIXELS` до декода:
       слишком большой файл → `_TooLarge` → пропуск, а не OOM;
    2. ``draft`` отдаёт уменьшенную версию JPEG, не декодируя полный кадр;
    3. если сторона больше 2× целевой, первый resize уменьшает картинку (BILINEAR),
       и только уменьшенная копия растягивается до точного квадрата.

    Отличие от эталона ровно одно — двухступенчатый resize на больших файлах.
    Для модели это тот же вход (BILINEAR в точный квадрат), а пик памяти не
    зависит от размера исходника. Для файлов ≤ 2× стороны путь буквально
    совпадает с `_img_encode`.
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
                # JPEG умеет отдать уменьшенную версию, не декодируя полный кадр: второй
                # рубеж по памяти, не оптимизация скорости.
                with contextlib.suppress(Exception):
                    raw.draft('RGB', (side * _PRE_RESIZE_FACTOR, side * _PRE_RESIZE_FACTOR))

                has_alpha = raw.mode in ('RGBA', 'LA', 'PA') or (
                    raw.mode == 'P' and 'transparency' in raw.info
                )
                if has_alpha:
                    # `load_image(..., force_background='white')` эталона: альфа на белом.
                    rgba = raw.convert('RGBA')
                    base = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
                    base.alpha_composite(rgba)
                    img = base.convert('RGB')
                else:
                    img = raw.convert('RGB')

                if max(img.size) > side * _PRE_RESIZE_FACTOR:
                    longest = max(img.size)
                    factor = (side * _PRE_RESIZE_FACTOR) / longest
                    pre = (max(1, round(img.size[0] * factor)), max(1, round(img.size[1] * factor)))
                    img = img.resize(pre, Image.BILINEAR)

                # Эталон: `image.resize((width, height), Image.BILINEAR)` — РАСТЯЖЕНИЕ
                # до квадрата, без сохранения пропорций. Не «чините» на кроп: модель
                # обучена именно на таком входе.
                img = img.resize((side, side), Image.BILINEAR)
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            # Заголовок объявил больше бюджета Pillow — это тот же отказ «слишком
            # большой», просто от второго барьера; наружу один тип исключения.
            raise _TooLarge('too_large') from None

    arr = np.asarray(img, dtype=np.float32) / 255.0  # HWC, [0, 1]
    arr = np.transpose(arr, (2, 0, 1))  # CHW
    arr = (arr - 0.5) / 0.5  # mean=std=0.5 (`normalize=(0.5, 0.5)`)
    return np.expand_dims(arr.astype(np.float32), axis=0)


def _predict(path: str) -> tuple[str, float, dict[str, float]]:
    """argmax по двум меткам; возвращает (наш вид, вероятность, все вероятности)."""
    runtime = _get_runtime()
    arr = _prepare_image(path, runtime['side'])
    session = runtime['session']
    probs = session.run(
        [session.get_outputs()[0].name],
        {runtime['input']: arr},
    )[0][0]
    scores = {
        LABEL_TO_KIND[label]: round(float(probs[index]), 4)
        for index, label in enumerate(('anime', 'real'))
    }
    kind = max(scores, key=lambda key: scores[key])
    return kind, scores[kind], scores


# ── Публичный вход ──────────────────────────────────────────────────────────


def classify_file(path: str) -> dict:
    """Вид одного файла. Никогда не бросает.

    Возвращает ровно ``{'kind', 'score', 'reason'}`` (+ `scores` при успехе):

    * ``kind`` — ``'art'`` / ``'real'``, либо ``None`` когда модель не смотрела
      файл. Это НЕ `unknown`: `unknown` в БД означает «посмотрели и не поняли»
      (см. `tasks/content_kind_job`), а `None` здесь — «не смотрели вовсе».
    * ``score`` — вероятность выбранной метки (0.0 при отказе). Это НЕ мера
      «насколько это фото»: для `art` это P(anime), и 0.51 арт ничем не лучше
      0.99 арта — поэтому рядом с ним в отчёте печатается `reason`.
    * ``reason`` — '' при успехе, иначе машинный код: `not_image`, `not_found`,
      `too_large`, `dependency_missing`, `model_download_failed`,
      `session_failed`, `model_error:<Type>`.
    """
    if not path or not os.path.isfile(path):
        return {'kind': None, 'score': 0.0, 'reason': 'not_found'}
    ext = os.path.splitext(path)[1].lower()
    if get_file_type(ext) != 'image':
        return {'kind': None, 'score': 0.0, 'reason': 'not_image'}
    try:
        kind, score, scores = _predict(path)
    except _TooLarge as e:
        # Не ошибка модели и не повод что-то писать: файл просто не влез в
        # бюджет памяти. `kind=None` оставляет колонку как была.
        log.warning(
            'content_kind: skipped — image too large to decode safely',
            file=os.path.basename(path),
            reason=str(e.args[0] if e.args else 'too_large'),
            max_pixels=_MAX_PIXELS,
        )
        return {'kind': None, 'score': 0.0, 'reason': 'too_large'}
    except KindUnavailable as e:
        log.warning(
            'content_kind: model unavailable',
            file=os.path.basename(path),
            reason=e.reason,
            hint=INSTALL_HINT,
        )
        return {'kind': None, 'score': 0.0, 'reason': e.reason}
    except Exception as e:
        # Битый файл, неподдерживаемый кодек, отказ PIL: одна строка не имеет
        # права уронить прогон на 2800 строк.
        log.warning(
            'content_kind: model error',
            file=os.path.basename(path),
            error=repr(e),
        )
        return {'kind': None, 'score': 0.0, 'reason': f'model_error:{type(e).__name__}'}

    return {'kind': kind, 'score': score, 'reason': '', 'scores': scores}
