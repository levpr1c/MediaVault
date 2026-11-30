"""SFW-рейтинг файла: `deepghs/anime_rating` (3 класса) + NudeNet 320n как страховка.

Модель выбрана ВЛАДЕЛЬЦЕМ 2026-11-16 («окей делай») по замеру
`scripts/rating_variants.py` и `scripts/rating_probe.py` на его же корпусе:

* ``deepghs/anime_rating`` вариант ``mobilenetv3_v1_pruned_ls0.1`` — 16.8 МБ,
  вход 384, **24 мс/файл**, три метки ``safe|r15|r18``; согласие с ручным
  ожиданием владельца 0.838 против 0.751 у старого `wd-vit-tagger-v3`;
* ``NudeNet 320n`` — 12.2 МБ, статический вход 320, **46 мс/файл**, 18 меток.
  На пороге **0.20** он поймал 10 из 18 явно-NSFW файлов и дал **0 ложных
  срабатываний на 18 SFW**; 8 из 18 нарисованных страниц комиксов он не видит
  вовсе. То есть это высокоточная/низкополнотная подстраховка, а не второй
  классификатор — поэтому её роль ровно одна: ПРИНУДИТЕЛЬНЫЙ `r18`.

`SmilingWolf/wd-vit-tagger-v3` НЕ удалён: он остаётся для тегов
(`services/model_tagger`) и для строк с ``content_kind='real'`` — на
фотографиях `dbrating`/`rating` были слабее, и владелец сказал не трогать эту
половину. Развилка — в задаче (`tasks/sfw_classify.py`), не здесь.

── ПРЕПРОЦЕССИНГ: СКОПИРОВАН, НЕ ВЫВЕДЕН ───────────────────────────────────

**Классификатор** — ветка `_img_encode` из `dghs-imgutils`
(`imgutils/generic/classify.py::_raw_predict`), ровно как в
`scripts/rating_probe.py::_prep_dbrating`, где она воспроизвела опубликованные
вероятности до 6 знаков:

* вход онной-модели ДИНАМИЧЕСКИЙ (`['batch', 3, 'height', 'width']`), поэтому
  `size=(width, height)` не берётся и работает дефолт ``_img_encode`` — **384**
  (на 224 те же эталоны дают мусор: `general/1.jpg` → sensitive 0.53);
* ``load_image(force_background='white', mode='RGB')`` — альфа композитится на
  БЕЛОМ;
* ``image.resize((384, 384), Image.BILINEAR)`` — прямое растяжение в квадрат,
  БЕЗ letterbox и БЕЗ кропа;
* ``rgb_encode(order_='CHW')`` (RGB, 0..1) и ``normalize=(0.5, 0.5)`` →
  ``(x - 0.5) / 0.5``, CHW float32 ``[1, 3, 384, 384]``.

**NudeNet** — снят с `nudenet/nudenet.py` (v3), как в
`scripts/rating_variants.py::_prep_nudenet`: паддинг в КВАДРАТ НУЛЯМИ справа и
снизу, resize 320, RGB, ``/255``, CHW; постпроцесс — порог 0.2, NMS 0.25/0.45
(OpenCV в проекте нет и добавлять нельзя, поэтому NMS собран на numpy).

Оба пути повторены ДОСЛОВНО по смыслу, но с потолком памяти из
`sfw_classify._prepare_image` (импорт `_MAX_PIXELS`, не копия числа): размеры
читаются из заголовка ДО декода, JPEG отдаётся через ``draft()``, и полноразмерный
буфер не собирается вовсе. Отличие от эталона одно — предварительное уменьшение
до 2× стороны входа; для модели это тот же вход (BILINEAR в тот же квадрат), а
пик памяти не зависит от размера исходника. Ровно этот путь уже один раз положил
воркер Granian на 95-мегапиксельном кадре (см. `sfw_classify._prepare_image`).

── ПРАВИЛА (числа — замеренные, не настройки) ──────────────────────────────

* :data:`MARGIN_UNKNOWN` = **0.15** — ``top1 − top2 < 0.15`` → метки НЕТ
  (`unknown`, те же семантика, что у ``content_kind='unknown'``: «смотрели и не
  поняли», а не «не смотрели»).
* :data:`REGION_FORCE_BY_CLASS` — порог **на каждый класс свой**, потому что
  классы ведут себя по-разному. Руками размеченные 980 файлов (2026-11-17)
  показали: грудь надёжна на всём диапазоне (92% точности при 0.2 и 98% при 0.8),
  гениталии/анус/мужские гениталии — 92–100%, а **ягодицы 47–53% при ЛЮБОМ
  пороге**, поэтому ягодицы из форсирования исключены. Единый порог 0.80,
  стоявший здесь до замера, выбрасывал 40% верных находок груди и при этом
  закрывал файлы по ягодицам, которые владелец считает мягкими.
* :data:`R18_CONFIDENT` = **0.60** — ГЕЙТ, а не вердикт: детектор спрашивают
  только там, где классификатор не назвал файл `r18` с вероятностью ≥ 0.60.
  Решение владельца дословно: «если модель говорит, что файл не r18 (r18 ниже
  60, r15 больше 60), то включается NudeNet, чтобы ТОЧНО решить». Поскольку
  детектор умеет только ДОБАВИТЬ `r18`, на уверенной строке он ничего изменить не
  может — а это 63% библиотеки, то есть 46 мс на файл впустую.
* :data:`R15_AS` = ``'sensitive'`` — ЕДИНСТВЕННАЯ строка, которая переводит
  3-классовый ответ модели в наш 4-классовый словарь. Изменение этой константы
  меняет решение ВЕЗДЕ (`content_rating`, фильтры, отчёты), потому что
  `rating_map()` собирается из неё при каждом вызове, а не повторяет литерал.
  Второе отображение (`r15 → questionable`) замерялось как вариант (b) и
  владельцем не выбрано.

Колонки в БД (миграция `e7c41b9d5a23`): ``content_rating3`` — СЫРОЙ ответ
модели (``safe|r15|r18``, NULL когда не классифицировали), ``content_rating`` —
ВЫВЕДЕННОЕ 4-классовое значение, ``content_rating_score`` / ``content_rating_gap``
— уверенность. В ``content_rating`` 3-классовый словарь не попадает никогда.

Импорт onnxruntime/numpy/PIL — только внутри функций: extra ``tagger`` может не
стоять, и обычный импорт приложения не должен тянуть 15 МБ рантайма.

Экспорт: classify_file, decide, status, to_rating, rating_map, model_dir,
         model_path, reset_runtime, RATING3_LABELS, RATING_CLASSES,
         MARGIN_UNKNOWN, REGION_FORCE_BY_CLASS, R18_CONFIDENT, R15_AS, REASON_UNKNOWN,
         REASON_NUDENET,
         MODEL_REPO, MODEL_VARIANT, REGION_MODEL, INSTALL_HINT
"""

from __future__ import annotations

import contextlib
import os
import threading
import time
import urllib.request

from .. import config as _config
from ..logging_setup import get_logger

# Один бюджет памяти на все классификаторы: «слишком большой для рейтинга» и
# «нормальный для вида» — это противоречие, а не настройка.
from .media_helpers import get_file_type
from .pillow_guard import bomb_guard as _bomb_guard
from .sfw_classify import _MAX_PIXELS

# Словарь `files.content_rating` — ровно тот же, что у WD-пути и у источников;
# второй копии не заводим (ре-экспорт, поэтому алиас явный).
from .sfw_classify import RATING_CLASSES as RATING_CLASSES

log = get_logger(__name__)

MODEL_REPO = 'deepghs/anime_rating'
MODEL_VARIANT = 'mobilenetv3_v1_pruned_ls0.1'
MODEL_URL = 'https://huggingface.co/{repo}/resolve/main/{variant}/{name}'
#: Сторона входа. Схема ONNX динамическая, поэтому значение — из `_img_encode`
#: (см. шапку), а не из `meta.json`: `img_size` там есть только у swinv2, и
#: imgutils его не читает.
MODEL_SIDE = 384

REGION_MODEL = 'nudenet/320n'
REGION_URL = 'https://github.com/notAI-tech/NudeNet/releases/download/v3.4.2/320n.onnx'
REGION_SIDE = 320
#: Порог детектора — ровно библиотечный (`nudenet.py` режет по 0.2). Он же
#: верхняя граница точности: ниже 0.2 библиотека не отдаёт детекций вовсе.
REGION_DETECT = 0.20
#: Классы 320n, которые считаются «откровенным», и порог КАЖДОГО из них.
#:
#: Пороги измерены на ручной разметке владельца (980 файлов, 2026-11-17,
#: `scripts/labels_eval.py`). Точность детекции среди помеченных «порно»:
#:
#: * ``FEMALE_BREAST_EXPOSED``    0.5 → **94%** точности, 59% полноты; и это
#:   НЕ падает с порогом (0.2 → 92%, 0.8 → 98%): грудь детектится надёжно на
#:   всём диапазоне. Раньше здесь стоял 0.80 «по аналогии с ягодицами» — это
#:   выбрасывало 40% верных находок без выигрыша в точности;
#: * ``FEMALE_GENITALIA_EXPOSED`` 0.4 → 92% (0.2..0.6 держат 90-92%);
#: * ``ANUS_EXPOSED``             0.4 → 100%; ``MALE_GENITALIA_EXPOSED`` 0.3 → 100%;
#: * ``BUTTOCKS_EXPOSED`` 0.80 — **ПРАВИЛО ВКУСА ВЛАДЕЛЬЦА, не порог точности**
#:   (2026-11-22). Его слова: «я бы лучше скрывал этот файл: там просто жопа
#:   настолько большая» — про `Rule34/13a65964…` с ягодицами 0.804. «И это не
#:   исключение, давай для всей галереи правило: если больше 80 процентов — скрыть».
#:
#:   Здесь важно не путать две вещи, поэтому обе записаны:
#:   ТОЧНОСТЬ у класса 47–53% на любом пороге (при 0.8 — 17%), то есть ягодицы
#:   НЕ различают порно и мягкое; на 980 размеченных файлах включение ягодиц
#:   дало бы +3 верных закрытия ценой ~80 ложных. Мы их выключали именно за это.
#:   ВКУС владельца от замера не зависит: он хочет не видеть акцент на ягодицах
#:   в фиде, и 0.80 — его цифра, а не наша рекомендация. Отсюда следствие, которое
#:   надо помнить при следующем споре о правилах: часть закрытий здесь
#:   ЗАВЕДОМО ложные по разметке, и это осознанный выбор, а не дефект порога.
#:
#: Итог правила на той же разметке: модель ИЛИ детектор даёт точность 90.0% и
#: полноту 97.4% против 91.2% / 94.0% у одной модели — то есть +25 найденных
#: из 44 пропущенных, ценой 13 лишних закрытий.
REGION_FORCE_BY_CLASS: dict[str, float] = {
    'FEMALE_BREAST_EXPOSED': 0.50,
    'FEMALE_GENITALIA_EXPOSED': 0.40,
    'ANUS_EXPOSED': 0.40,
    'MALE_GENITALIA_EXPOSED': 0.30,
    # Вкус владельца, не точность класса — см. блок выше.
    'BUTTOCKS_EXPOSED': 0.80,
}
#: Классы, которые форсируют `r18`. Производное от словаря выше, чтобы не
#: держать второй список, который может с ним разъехаться.
REGION_EXPLICIT_CLASSES: frozenset[str] = frozenset(REGION_FORCE_BY_CLASS)
#: Все 18 меток 320n, в порядке выхода модели (postprocess берёт argmax по хвосту).
REGION_LABELS: tuple[str, ...] = (
    'FEMALE_GENITALIA_COVERED', 'FACE_FEMALE', 'BUTTOCKS_EXPOSED',
    'FEMALE_BREAST_EXPOSED', 'FEMALE_GENITALIA_EXPOSED', 'MALE_BREAST_EXPOSED',
    'ANUS_EXPOSED', 'FEET_EXPOSED', 'BELLY_COVERED', 'FEET_COVERED',
    'ARMPITS_COVERED', 'ARMPITS_EXPOSED', 'FACE_MALE', 'BELLY_EXPOSED',
    'MALE_GENITALIA_EXPOSED', 'ANUS_COVERED', 'FEMALE_BREAST_COVERED',
    'BUTTOCKS_COVERED',
)

#: Порог нерешительности: `top1 − top2 < 0.15` → метки нет.
MARGIN_UNKNOWN = 0.15
#: Когда детектор вообще спрашивают: только если классификатор НЕ уверен в `r18`.
#:
#: Решение владельца (2026-11-16): «если модель говорит, что файл не r18 (r18 ниже
#: 60, r15 больше 60), то включается NudeNet, чтобы ТОЧНО решить». Смысл в том,
#: что страховка нужна ровно там, где модель мягкая: детектор умеет только
#: добавлять `r18`, поэтому на файле, который классификатор уже назвал `r18` с
#: вероятностью ≥ 0.60, он не может изменить вердикт ни в одну сторону — и 46 мс
#: на такой файл тратились впустую (это 63% библиотеки).
#:
#: Следствие для `reason`: у уверенно-`r18` строки регион НЕ спрашивался, и
#: `region['available']` там `False` — «не смотрели», а не «посмотрели и не нашли».
R18_CONFIDENT = 0.60

#: ЕДИНСТВЕННАЯ строка отображения 3 классов в наш 4-классовый словарь.
R15_AS = 'sensitive'

RATING3_LABELS: tuple[str, ...] = ('safe', 'r15', 'r18')

REASON_UNKNOWN = 'unknown'
REASON_NUDENET = 'nudenet'

INSTALL_HINT = 'uv sync --extra tagger'

_DOWNLOAD_CHUNK = 1 << 20
#: После resize картинка ограничивается 2× стороной входа — полноразмерный декод
#: в память не попадает вовсе (см. `_decode_bounded`).
_PRE_RESIZE_FACTOR = 2

_runtime: dict = {}
_runtime_lock = threading.Lock()
_region_runtime: dict = {}
_region_lock = threading.Lock()


class RatingUnavailable(RuntimeError):
    """Модель не может быть поднята; `reason` — машинный код для лога."""

    def __init__(self, reason: str, detail: str = '') -> None:
        super().__init__(reason if not detail else f'{reason}: {detail}')
        self.reason = reason


class _TooLarge(RuntimeError):
    """Файл не декодируется по памяти; `args[0]` — причина для лога."""


# ── Каталоги и проба ────────────────────────────────────────────────────────


def model_dir() -> str:
    """``~/.local/share/MediaVault/models/deepghs_anime_rating/<variant>``.

    Читается из `_config` В МОМЕНТ ВЫЗОВА, а не на импорте: conftest подменяет
    `_DB_DIR` до импорта app, и снятая однажды константа уехала бы в живой
    каталог пользователя из теста (та же причина, что в `sfw_classify`).
    """
    return os.path.join(_config._DB_DIR, 'models', MODEL_REPO.replace('/', '_'), MODEL_VARIANT)


def model_path() -> str:
    return os.path.join(model_dir(), 'model.onnx')


def region_dir() -> str:
    return os.path.join(_config._DB_DIR, 'models', 'nudenet')


def region_model_path() -> str:
    return os.path.join(region_dir(), '320n.onnx')


def reset_runtime() -> None:
    """Сбросить кеши сессий (тесты и смена `model_dir`)."""
    with _runtime_lock:
        _runtime.clear()
    with _region_lock:
        _region_runtime.clear()


def status() -> dict:
    """Дешёвая проба: есть ли extra и файлы моделей. Ничего тяжёлого не делает.

    `available` = «модельный путь можно запустить» (extra стоит; файл скачается
    при первом прогоне), а НЕ «модель уже на диске» — иначе первая кнопка на
    чистой установке отказывала бы вместо того, чтобы скачать 16.8 МБ.
    """
    result: dict = {
        'available': False,
        'extra': False,
        'model_present': False,
        'region_present': False,
        'model': f'{MODEL_REPO}/{MODEL_VARIANT}',
        'region': REGION_MODEL,
        'model_dir': model_dir(),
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
    result['model_present'] = _present(model_path())
    result['region_present'] = _present(region_model_path())
    result['available'] = True
    return result


def _present(path: str) -> bool:
    try:
        return os.path.exists(path) and os.path.getsize(path) > 1024
    except OSError:
        return False


# ── Загрузка файлов моделей ─────────────────────────────────────────────────


def _download(url: str, dest: str, *, timeout: int = 120) -> str:
    """Скачать файл через urllib (новых зависимостей не добавляем).

    Полуфайл не остаётся под именем, которое проверяется как «модель на месте»:
    `.part` удаляется на любой ошибке (как в `sfw_classify`).
    """
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + '.part'
    log.info('rating_model: download starting (one-off, cached)', url=url, dest=dest)
    started = time.monotonic()
    try:
        request = urllib.request.Request(_config.safe_http_url(url), headers={'User-Agent': _config.UA})
        with urllib.request.urlopen(request, timeout=timeout) as resp, open(tmp, 'wb') as fh:  # nosec B310  # scheme already restricted to http/https by config.safe_http_url above
            while chunk := resp.read(_DOWNLOAD_CHUNK):
                fh.write(chunk)
        os.replace(tmp, dest)
    except Exception as e:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise RatingUnavailable('model_download_failed', type(e).__name__) from e
    log.info('rating_model: file ready', name=os.path.basename(dest),
             size_mb=round(os.path.getsize(dest) / 1e6, 1),
             elapsed_s=round(time.monotonic() - started, 1))
    return dest


def _ensure_model() -> str:
    """Скачать `model.onnx` (+ `meta.json`) один раз, на первом прогоне задачи."""
    dest = model_path()
    if _present(dest):
        return dest
    _download(MODEL_URL.format(repo=MODEL_REPO, variant=MODEL_VARIANT, name='model.onnx'), dest)
    meta_dest = os.path.join(model_dir(), 'meta.json')
    if not _present(meta_dest):
        with contextlib.suppress(RatingUnavailable):
            # meta.json не обязателен (метки — константа), но если он есть, мы
            # сверяем порядок классов (`_check_labels`). Сеть за метаданными не
            # критична: без него классификатор всё равно поднимется.
            _download(MODEL_URL.format(repo=MODEL_REPO, variant=MODEL_VARIANT, name='meta.json'),
                      meta_dest, timeout=30)
    return dest


def _check_labels(directory: str) -> None:
    """Сверить порядок классов с `meta.json`, если он есть.

    Порядок — часть контракта: индексы выхода модели это и есть `safe/r15/r18`.
    Отказ громкий, а не тихий: перепутанные метки означают, что весь корпус
    разметили неверно, и это дороже, чем неподнятая модель.
    """
    import json

    meta_path = os.path.join(directory, 'meta.json')
    if not os.path.isfile(meta_path):
        return
    try:
        with open(meta_path, encoding='utf-8') as fh:
            labels = tuple(str(x).strip().lower() for x in json.load(fh)['labels'])
    except Exception as e:  # битый/чужой meta.json — не повод не работать
        log.warning('rating_model: meta.json unreadable', path=meta_path, error=repr(e))
        return
    if labels != RATING3_LABELS:
        raise RatingUnavailable('labels_mismatch', f'{labels} != {RATING3_LABELS}')


# ── Сессии (ленивые, по одной на процесс) ───────────────────────────────────


def _runtime_threads() -> int:
    """intra-op потоки: 4 — ровно ядра целевой машины (AMD A8-8650B).

    Та же причина, что в `sfw_classify._runtime_threads`: `run.py` форсит
    workers=1, значит intra-op — единственный доступный параллелизм.
    """
    return max(1, min(4, os.cpu_count() or 1))


def _session_options(ort) -> object:
    options = ort.SessionOptions()
    options.intra_op_num_threads = _runtime_threads()
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return options


def _get_runtime() -> dict:
    """Поднять сессию классификатора один раз; бросает `RatingUnavailable`."""
    if _runtime:
        return _runtime
    with _runtime_lock:
        if _runtime:
            return _runtime
        try:
            import numpy  # noqa: F401
            import onnxruntime as ort
        except Exception as e:
            raise RatingUnavailable('dependency_missing', type(e).__name__) from e
        path = _ensure_model()
        _check_labels(model_dir())
        started = time.monotonic()
        try:
            session = ort.InferenceSession(path, _session_options(ort),
                                           providers=['CPUExecutionProvider'])
        except Exception as e:
            raise RatingUnavailable('session_failed', type(e).__name__) from e
        log.info('rating_model: model loaded',
                 model=f'{MODEL_REPO}/{MODEL_VARIANT}', side=MODEL_SIDE,
                 threads=_runtime_threads(),
                 load_ms=round((time.monotonic() - started) * 1000),
                 labels=','.join(RATING3_LABELS))
        _runtime.update({
            'session': session,
            'input': session.get_inputs()[0].name,
            'output': session.get_outputs()[0].name,
            'side': MODEL_SIDE,
        })
    return _runtime


def _get_region_runtime() -> dict:
    """Поднять сессию NudeNet один раз; бросает `RatingUnavailable`.

    Отдельный лок, а не общий с классификатором: `_predict` держит свой замок
    только на загрузке, но вложенный захват того же не-реентерабельного
    `threading.Lock` — это мгновенный дедлок, а не «медленно».
    """
    if _region_runtime:
        return _region_runtime
    with _region_lock:
        if _region_runtime:
            return _region_runtime
        try:
            import onnxruntime as ort
        except Exception as e:
            raise RatingUnavailable('dependency_missing', type(e).__name__) from e
        path = region_model_path()
        if not _present(path):
            _download(REGION_URL, path)
        started = time.monotonic()
        try:
            session = ort.InferenceSession(path, _session_options(ort),
                                          providers=['CPUExecutionProvider'])
        except Exception as e:
            raise RatingUnavailable('session_failed', type(e).__name__) from e
        log.info('rating_model: region model loaded', model=REGION_MODEL, side=REGION_SIDE,
                 threads=_runtime_threads(),
                 load_ms=round((time.monotonic() - started) * 1000))
        _region_runtime.update({
            'session': session,
            'input': session.get_inputs()[0].name,
            'output': session.get_outputs()[0].name,
            'side': REGION_SIDE,
        })
    return _region_runtime


# ── Препроцессинг (память ограничена сверху) ────────────────────────────────


def _decode_bounded(path: str, side: int, *, white_alpha: bool):
    """RGB-картинка, уменьшенная до ≤ 2×`side` по длинной стороне.

    Потолок памяти тот же, что в `sfw_classify._prepare_image` и
    `content_kind._prepare_image`: размеры читаются из заголовка ДО декода,
    JPEG отдаётся уменьшенным через ``draft()``, и только уменьшенная копия
    попадает в трансформации модели. Полноразмерный декод 95-мегапиксельного
    кадра уже один раз убил воркер Granian (убивает процесс, не бросает
    исключение), поэтому этого пути здесь нет.

    `white_alpha` — `load_image(force_background='white')` классификатора (альфа
    на БЕЛОМ). У NudeNet такого нет: библиотека делает просто
    ``convert('RGB')``, и здесь повторено именно это.
    """
    from PIL import Image

    cap = side * _PRE_RESIZE_FACTOR
    with _bomb_guard():
        try:
            with Image.open(path) as raw:
                width, height = raw.size
                if width <= 0 or height <= 0:
                    raise _TooLarge('empty_dimensions')
                if width * height > _MAX_PIXELS:
                    raise _TooLarge('too_large')
                with contextlib.suppress(Exception):
                    raw.draft('RGB', (cap, cap))

                has_alpha = raw.mode in ('RGBA', 'LA', 'PA') or (
                    raw.mode == 'P' and 'transparency' in raw.info
                )
                if white_alpha and has_alpha:
                    rgba = raw.convert('RGBA')
                    base = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
                    base.alpha_composite(rgba)
                    img = base.convert('RGB')
                else:
                    img = raw.convert('RGB')

                if max(img.size) > cap:
                    factor = cap / max(img.size)
                    img = img.resize(
                        (max(1, round(img.size[0] * factor)), max(1, round(img.size[1] * factor))),
                        Image.BILINEAR,
                    )
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            # Заголовок объявил больше бюджета Pillow — тот же отказ «слишком
            # большой», просто от второго барьера; наружу один тип исключения.
            raise _TooLarge('too_large') from None
    return img


def _prepare_classifier(path: str, side: int):
    """RGB на белом → BILINEAR-квадрат `side` → ``(x−0.5)/0.5`` → CHW.

    Дословно `scripts/rating_probe.py::_prep_dbrating` = `_img_encode`: прямое
    РАСТЯЖЕНИЕ до точного квадрата, без letterbox и без кропа. Не «чините» на
    кроп — модель калибрована именно на таком входе (см. шапку).
    """
    import numpy as np
    from PIL import Image

    img = _decode_bounded(path, side, white_alpha=True)
    img = img.resize((side, side), Image.BILINEAR)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - 0.5) / 0.5
    return np.expand_dims(arr.transpose(2, 0, 1).astype(np.float32), axis=0)


def _prepare_region(path: str, side: int):
    """Нулевой паддинг в квадрат → resize `side` → RGB 0..1 → CHW.

    Дословно `scripts/rating_variants.py::_prep_nudenet` =
    `nudenet._read_image`: паддинг СПРАВА и СНИЗУ (не по центру), чёрным.
    """
    import numpy as np
    from PIL import Image

    img = _decode_bounded(path, side, white_alpha=False)
    width, height = img.size
    longest = max(width, height)
    canvas = Image.new('RGB', (longest, longest), (0, 0, 0))
    canvas.paste(img, (0, 0))
    canvas = canvas.resize((side, side), Image.BILINEAR)
    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    return np.expand_dims(arr.transpose(2, 0, 1).astype(np.float32), axis=0)


# ── Инференс ────────────────────────────────────────────────────────────────


def _predict(path: str) -> dict[str, float]:
    """Три вероятности модели по одному файлу."""
    runtime = _get_runtime()
    arr = _prepare_classifier(path, runtime['side'])
    probs = runtime['session'].run(
        [runtime['output']], {runtime['input']: arr},
    )[0][0]
    return {label: float(probs[index]) for index, label in enumerate(RATING3_LABELS)}


def _nms(boxes: list[list[float]], scores: list[float], iou_threshold: float) -> list[int]:
    """NMS как `cv2.dnn.NMSBoxes` (IoU, детерминированно, без OpenCV)."""
    order = sorted(range(len(scores)), key=lambda i: -scores[i])
    keep: list[int] = []
    while order:
        current = order.pop(0)
        keep.append(current)
        if not order:
            break
        x1, y1, w1, h1 = boxes[current]
        rest = []
        for index in order:
            x2, y2, w2, h2 = boxes[index]
            ix = max(0.0, min(x1 + w1, x2 + w2) - max(x1, x2))
            iy = max(0.0, min(y1 + h1, y2 + h2) - max(y1, y2))
            inter = ix * iy
            union = w1 * h1 + w2 * h2 - inter
            if union <= 0 or inter / union <= iou_threshold:
                rest.append(index)
        order = rest
    return keep


def _detections(raw) -> list[dict]:
    """Повтор `nudenet._postprocess`: центр→угол, порог 0.2, NMS 0.25/0.45."""
    import numpy as np

    outputs = np.transpose(np.squeeze(raw[0]))
    boxes: list[list[float]] = []
    scores: list[float] = []
    classes: list[str] = []
    for row in outputs:
        class_scores = row[4:]
        best = float(np.amax(class_scores))
        if best < REGION_DETECT:
            continue
        class_id = int(np.argmax(class_scores))
        x, y, w, h = (float(row[0]), float(row[1]), float(row[2]), float(row[3]))
        boxes.append([max(0.0, x - w / 2), max(0.0, y - h / 2), w, h])
        scores.append(best)
        classes.append(REGION_LABELS[class_id])
    keep = _nms(boxes, scores, 0.45)
    return [{'class': classes[i], 'score': round(scores[i], 3)} for i in keep]


def _no_region(available: bool = False) -> dict:
    return {'hit': False, 'label': '', 'score': 0.0, 'available': available}


def _region(path: str) -> dict:
    """Вердикт детектора по одному файлу. НИКОГДА не бросает.

    Отсутствие модели/рантайма — это `available: False`, а не «ничего не нашли»:
    иначе «детектор не запускался» и «детектор посмотрел и не увидел» стали бы
    одной цифрой, а это разные факты (та же причина, по которой у
    `classify_file` есть `reason`). Классификаторный вердикт при этом НЕ теряется:
    страховка не имеет права утащить за собой основной путь.
    """
    try:
        runtime = _get_region_runtime()
        arr = _prepare_region(path, runtime['side'])
        raw = runtime['session'].run([runtime['output']], {runtime['input']: arr})
    except _TooLarge as e:
        log.warning('rating_model: region skipped — image too large',
                    file=os.path.basename(path),
                    reason=str(e.args[0] if e.args else 'too_large'))
        return _no_region()
    except RatingUnavailable as e:
        log.warning('rating_model: region model unavailable', reason=e.reason,
                    hint=INSTALL_HINT, model=REGION_MODEL)
        return _no_region()
    except Exception as e:
        log.warning('rating_model: region error', file=os.path.basename(path), error=repr(e))
        return _no_region()

    region = _no_region(available=True)
    for detection in _detections(raw):
        threshold = REGION_FORCE_BY_CLASS.get(detection['class'])
        if threshold is None:
            continue
        if detection['score'] < threshold:
            continue
        if detection['score'] > region['score']:
            region.update(hit=True, label=detection['class'], score=detection['score'])
    return region


# ── Правила ─────────────────────────────────────────────────────────────────


def decide(scores: dict[str, float], region: dict | None = None) -> dict:
    """Применить правила к сырым вероятностям. Чистая функция — её и пинят тесты.

    Порядок правил важен: **NudeNet сильнее зазора**. Файл, где классификатор не
    может выбрать между `safe` и `r15`, но детектор увидел явный класс, — это
    `r18`, а не `unknown`: страховка существует ровно для того, чтобы решить то,
    что модель не решила.

    `score` — вероятность ИТОГОВОГО решения: при принуждении это score детектора,
    иначе top-1 классификатора. `gap` — всегда зазор top-1/top-2 классификатора,
    потому что именно его проверяет :data:`MARGIN_UNKNOWN`; у принуждённой строки
    эти два числа описывают разные вещи, и это записано в docstring колонок.
    """
    region = region or _no_region()
    ordered = sorted(scores.items(), key=lambda kv: -kv[1])
    top_label, top_score = ordered[0]
    gap = top_score - ordered[1][1] if len(ordered) > 1 else top_score
    result: dict = {
        'label': None,
        'score': round(top_score, 4),
        'gap': round(gap, 4),
        'scores': {label: round(value, 4) for label, value in scores.items()},
        'region': region,
        'reason': '',
    }
    if region.get('hit'):
        result['label'] = 'r18'
        result['score'] = round(float(region.get('score') or 0.0), 4)
        result['reason'] = REASON_NUDENET
        return result
    if gap < MARGIN_UNKNOWN:
        result['reason'] = REASON_UNKNOWN
        return result
    result['label'] = top_label
    return result


def rating_map() -> dict[str, str]:
    """Отображение 3 классов в 4-классовый словарь — собирается ИЗ `R15_AS`.

    Функция, а не константа, ровно по одной причине: словарь, собранный один раз
    на импорте, заставил бы править решение в двух местах. Здесь `r15` читается
    из :data:`R15_AS` при каждом вызове, поэтому смена этой константы меняет
    вердикт ВЕЗДЕ — в `content_rating`, в отчётах, в сухом прогоне.
    """
    return {'safe': 'general', 'r15': R15_AS, 'r18': 'explicit'}


def to_rating(label: str | None) -> str:
    """3 класса → 4-классовый словарь `files.content_rating` ('' = нет класса)."""
    return rating_map().get(label or '', '')


# ── Публичный вход ──────────────────────────────────────────────────────────


def _failure(reason: str) -> dict:
    return {
        'label': None,
        'score': 0.0,
        'gap': 0.0,
        'scores': {},
        'region': _no_region(),
        'reason': reason,
    }


def classify_file(path: str, allow_region: bool = True) -> dict:
    """Рейтинг одного файла: классификатор + принуждение детектором. Не бросает.

    Возвращает ровно ``{'label', 'score', 'gap', 'scores', 'region', 'reason'}``:

    * ``label`` — ``'safe'`` / ``'r15'`` / ``'r18'``, либо ``None``: не смотрели
      (`not_found` / `not_image` / `too_large` / модель не поднялась) или смотрели
      и не поняли (``reason='unknown'``). NULL в `content_rating3` — это первое;
      второе тоже NULL, но с причиной в `reason`, поэтому «не смотрели» и «не
      поняли» не сливаются в одну строку.
    * ``score`` / ``gap`` / ``scores`` — см. `decide`.
    * ``region`` — ``{'hit', 'label', 'score', 'available'}``: сработал ли
      детектор, какой класс, с какой уверенностью, и запускался ли он вообще.
    * ``reason`` — '' при чистом вердикте классификатора, иначе машинный код:
      ``unknown``, ``nudenet``, ``not_found``, ``not_image``, ``too_large``,
      ``dependency_missing``, ``model_download_failed``, ``labels_mismatch``,
      ``session_failed``, ``model_error:<Type>``.
    """
    if not path or not os.path.isfile(path):
        return _failure('not_found')
    if get_file_type(os.path.splitext(path)[1].lower()) != 'image':
        return _failure('not_image')
    try:
        scores = _predict(path)
    except _TooLarge as e:
        log.warning('rating_model: skipped — image too large to decode safely',
                    file=os.path.basename(path),
                    reason=str(e.args[0] if e.args else 'too_large'),
                    max_pixels=_MAX_PIXELS)
        return _failure('too_large')
    except RatingUnavailable as e:
        log.warning('rating_model: model unavailable', file=os.path.basename(path),
                    reason=e.reason, hint=INSTALL_HINT)
        return _failure(e.reason)
    except Exception as e:
        # Битый файл, неподдерживаемый кодек, отказ PIL: одна строка не имеет
        # права уронить прогон на 2900 строк.
        log.warning('rating_model: model error', file=os.path.basename(path), error=repr(e))
        return _failure(f'model_error:{type(e).__name__}')
    ask_region = allow_region and _needs_region(scores)
    return decide(scores, _region(path) if ask_region else _no_region())


def _needs_region(scores: dict[str, float]) -> bool:
    """Спрашивать ли детектор про этот файл.

    `False` только когда классификатор уже уверен в `r18` (≥ :data:`R18_CONFIDENT`):
    детектор умеет лишь ПРИНУДИТЬ `r18`, значит на таком файле он не может ничего
    изменить, и 46 мс были бы потрачены зря. Всё остальное — мягкий вердикт,
    нерешительность, `safe` — идёт в детектор: там страховка и нужна.
    """
    ordered = sorted(scores.items(), key=lambda kv: -kv[1])
    return not (ordered and ordered[0][0] == 'r18' and ordered[0][1] >= R18_CONFIDENT)
