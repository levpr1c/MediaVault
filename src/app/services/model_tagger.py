"""Теги ОТ МОДЕЛИ: общие теги WD-теггера, которыми можно до-заполнить строку.

Четвёртая роль моделей владельца (2026-11-14): «Files that still have no real
tags get tags from the model — also a separate button, never automatic».

Здесь только ИНФЕРЕНС и решение «какие теги». Куда их писать — вопрос хранения,
и он решён отдельно: **своя таблица `file_model_tags`**, а НЕ `files.tags`
(причины — в docstring миграции `b5f7c2d8a130`: `files.tags` питает флаг
`fetched` и предикаты `tagged`/`untagged`, и модельный тег в нём сделал бы
«есть настоящие теги» ложью для каждой тронутой строки). Задача, которая
пишет, — `tasks/model_tagger`, реестр `file_model_tags` — её единственный
писатель.

Модель и препроцессинг НЕ свои: `sfw_classify._get_runtime()` +
`sfw_classify._prepare_image()`. Это тот же `SmilingWolf/wd-vit-tagger-v3`
(1 ГиБ весов, ~10k меток), который уже стоит для `rating`-головы, и второй
экземпляр сессии означал бы второй гигабайт RSS и вторую копию эталонного
препроцессинга, которую надо держать в синхроне. Разница только в том, что
читается из выхода: `selected_tags.csv` целиком, а не четыре `rating`-строки.

Порог уверенности 0.35 — эталон WD (`SmilingWolf/wd-tagger` `app.py`,
`general_threshold`). Меньше — в теги полезет шум, больше — пропадёт всё
редкое; порог один на все категории намеренно, потому что калибровать его
по-категорийно здесь не на чем (нет разметки).

Категории: 0 `general` и 4 `character` (словарь WD: 0 general, 3 copyright,
4 character, 9 rating). `copyright` не берём — это не описание содержимого, а
название франшизы; `rating` живёт в `content_rating` и решается
`services/sfw_classify`.

Экспорт: suggest_tags, status, reset_cache, THRESHOLD, MAX_TAGS, CATEGORIES
"""

from __future__ import annotations

import csv
import os
import threading

from ..logging_setup import get_logger
from . import sfw_classify
from .media_helpers import get_file_type

log = get_logger(__name__)

#: Порог WD для общих тегов (см. шапку модуля).
THRESHOLD = 0.35
#: Потолок на строку: 32 тега описывают кадр, 300 делают из строки шум.
MAX_TAGS = 32
#: Категории WD, которые считаются «тегами содержимого».
CATEGORIES: tuple[int, ...] = (0, 4)

MODEL_NAME = sfw_classify.MODEL_REPO

#: `{csv_path: [(index, name), …]}` — словарь на ~10k строк читается один раз
#: за процесс; цена — 1 МБ памяти, цена перечитывания — на каждый файл.
_labels_cache: dict[str, list[tuple[int, str]]] = {}
_labels_lock = threading.Lock()


def reset_cache() -> None:
    """Сбросить кеш словаря (тесты и смена `model_dir`)."""
    with _labels_lock:
        _labels_cache.clear()


def _general_labels(csv_path: str) -> list[tuple[int, str]]:
    """`[(индекс выхода, имя тега)]` для категорий `CATEGORIES`.

    Индекс в выходном тензоре — это НОМЕР СТРОКИ CSV (на каждый ряд словаря
    приходится один выход), поэтому читаем перечислением, как
    `sfw_classify._load_rating_labels`.
    """
    cached = _labels_cache.get(csv_path)
    if cached is not None:
        return cached
    with _labels_lock:
        cached = _labels_cache.get(csv_path)
        if cached is not None:
            return cached
        labels: list[tuple[int, str]] = []
        with open(csv_path, newline='', encoding='utf-8') as fh:
            for index, row in enumerate(csv.DictReader(fh)):
                try:
                    category = int(row['category'])
                except (KeyError, TypeError, ValueError):
                    continue
                if category in CATEGORIES:
                    name = (row.get('name') or '').strip()
                    if name:
                        labels.append((index, name))
        _labels_cache[csv_path] = labels
        return labels


def status() -> dict:
    """Дешёвая проба: extra и файлы модели. Делегирует `sfw_classify`."""
    probe = sfw_classify.tagger_status()
    return {
        'available': probe['available'],
        'extra': probe['extra'],
        'model_present': probe['model_present'],
        'model_dir': probe['model_dir'],
        'model': MODEL_NAME,
        'hint': probe['hint'],
        'reason': probe['reason'],
        'threshold': THRESHOLD,
        'max_tags': MAX_TAGS,
    }


def suggest_tags(path: str, limit: int = MAX_TAGS) -> dict:
    """Теги одного файла. Никогда не бросает.

    Возвращает ровно ``{'tags', 'reason'}``:

    * ``tags`` — имена тегов по убыванию уверенности, не длиннее `limit`.
      Пустой список — это «тегов нет ИЛИ модель не смотрела», и различает их
      `reason`.
    * ``reason`` — ``''`` при успехе, иначе машинный код: `not_found`,
      `not_image`, `too_large`, `dependency_missing`, `model_download_failed`,
      `session_failed`, `model_error:<Type>`.

    Оценки не возвращаются: они нужны были, чтобы отобрать теги, а хранить
    рядом с именем число без порога — значит обещать калибровку, которой нет.
    """
    if not path or not os.path.isfile(path):
        return {'tags': [], 'reason': 'not_found'}
    if get_file_type(os.path.splitext(path)[1].lower()) != 'image':
        return {'tags': [], 'reason': 'not_image'}
    try:
        runtime = sfw_classify._get_runtime()
        labels = _general_labels(os.path.join(sfw_classify.model_dir(), 'selected_tags.csv'))
        arr = sfw_classify._prepare_image(path, runtime['side'])
        session = runtime['session']
        probs = session.run(
            [session.get_outputs()[0].name],
            {session.get_inputs()[0].name: arr},
        )[0][0]
        picked = sorted(
            ((float(probs[index]), name) for index, name in labels if float(probs[index]) >= THRESHOLD),
            key=lambda pair: pair[0],
            reverse=True,
        )[: max(1, int(limit))]
        return {'tags': [name for _score, name in picked], 'reason': ''}
    except sfw_classify._TooLarge as e:
        # Не ошибка модели: файл не влез в бюджет памяти. Строку не пишем, чтобы
        # следующий прогон попробовал снова.
        log.warning(
            'model_tagger: skipped — image too large to decode safely',
            file=os.path.basename(path),
            reason=str(e.args[0] if e.args else 'too_large'),
        )
        return {'tags': [], 'reason': 'too_large'}
    except sfw_classify.TaggerUnavailable as e:
        log.warning('model_tagger: model unavailable', reason=e.reason, hint=sfw_classify.INSTALL_HINT)
        return {'tags': [], 'reason': e.reason}
    except Exception as e:
        log.warning('model_tagger: model error', file=os.path.basename(path), error=repr(e))
        return {'tags': [], 'reason': f'model_error:{type(e).__name__}'}
