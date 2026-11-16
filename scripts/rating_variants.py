"""Замер: три размера `deepghs/anime_dbrating`, два `deepghs/anime_rating` и NudeNet 320n.

ТОЛЬКО ИЗМЕРЕНИЕ. Скрипт читает БД в `mode=ro`, файлы — через прод-границу
(`_safe_media_path`), и ничего не пишет: ни в БД, ни в настройки, ни в `src/`.
Ни одной продуктовой строки он не меняет — выбор модели делает человек по этой
таблице.

Выборка — та же, что у `scripts/rating_probe.py`: кандидаты из БД, прореженные по
всему множеству, WD (`wd-vit-tagger-v3`) на пуле, затем `select()` по трём
корзинам владельца (nsfw / sfw / ambiguous). Скрипт НЕ переопределяет правила —
он импортирует `rating_probe.select`, поэтому выборка не может разойтись с
эталонным замером. Отличие одно: `--per-bucket` (по умолчанию 18 → 54 файла).

── ЧТО ПЕЧАТАЕТСЯ ───────────────────────────────────────────────────────────
1. Таблица по моделям: on-disk MB, ms/файл (медиана, min–max), ΔRSS и пиковый RSS
   в СВЕЖЕМ процессе на модель, согласие с WD по корзинам.
2. Для 3-классовых `anime_rating` — ОБА отображения в наш словарь:
   (a) r15 → `sensitive` (остаётся видимой), (b) r15 → `questionable` (уходит под
   плитку). Правило плитки берётся из ЖИВОГО кода, не из докстроки:
   `SFW_PLAIN_RATINGS = ['general','sensitive']` (`static/vue/src/shared/sfw/index.ts`),
   то есть плашка есть у `explicit`/`questionable`/неизвестного.
   Печатается, сколько файлов МЕНЯЮТ решение о плитке против хранимого рейтинга,
   и список самих файлов — их надо посмотреть глазами.
3. NudeNet 320n: ms/файл, ΔRSS, детекции по файлам (класс + score) и главное
   число — сколько файлов он объявляет откровенными там, где классификатор сказал
   `safe`/`r15` (по каждой 3-классовой модели).

── ПРЕПРОЦЕССИНГ ────────────────────────────────────────────────────────────
`anime_dbrating` / `anime_rating` — путь `dghs-imgutils`, восстановленный в
`rating_probe._prep_dbrating`: `draft` до стороны входа, альфа на белом, прямой
BILINEAR-resize в точный квадрат (без letterbox и кропа), RGB 0..1,
`(x − 0.5) / 0.5`, CHW. Размер входа берётся из СХЕМЫ ONNX, как это делает
`Generic/classify.py::_raw_predict` (статический вход → его размер; динамический →
дефолт 384), а не из `meta.json`: `img_size` там есть только у swinv2 и imgutils
его не читает.

NudeNet 320n — свой вход, снят с `nudenet/nudenet.py` (v3): паддинг в квадрат
НУЛЯМИ справа/снизу, resize 320×320, RGB, `/255`, CHW. Порог 0.2 → NMS 0.25/0.45
как в библиотеке. OpenCV в проекте нет и добавлять его нельзя, поэтому
эквивалент собран на PIL/numpy + NMS на numpy.

── ЗАПУСК ───────────────────────────────────────────────────────────────────
    uv run python scripts/rating_variants.py                    # 54 файла, все модели
    uv run python scripts/rating_variants.py --per-bucket 6     # те же 18, что в probe
    uv run python scripts/rating_variants.py --dir ~/Pictures   # если vault не смонтирован
    uv run python scripts/rating_variants.py --rss-probe rating-caformer_v1
"""

from __future__ import annotations

import argparse
import contextlib
import glob
import json
import os
import statistics
import sys
import time
from dataclasses import dataclass

_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(_REPO_ROOT, 'src'))
sys.path.insert(0, os.path.join(_REPO_ROOT, 'scripts'))

import rating_probe as probe  # noqa: E402  — эталонная выборка, не копия

RATING_CLASSES: tuple[str, ...] = probe.RATING_CLASSES
#: Мета-теги, которые не должны попадать в отчёт как «метка».
PLAIN_RATINGS: frozenset[str] = frozenset({'general', 'sensitive'})
#: Порог «NudeNet считает это откровенным».
NUDENET_FLAG = 0.35
NUDENET_EXPLICIT_CLASSES: frozenset[str] = frozenset({
    'FEMALE_GENITALIA_EXPOSED',
    'MALE_GENITALIA_EXPOSED',
    'ANUS_EXPOSED',
    'BUTTOCKS_EXPOSED',
    'FEMALE_BREAST_EXPOSED',
})
#: Классы 320n, порядок — из `nudenet/nudenet.py` (`__labels`).
NUDENET_LABELS: tuple[str, ...] = (
    'FEMALE_GENITALIA_COVERED', 'FACE_FEMALE', 'BUTTOCKS_EXPOSED',
    'FEMALE_BREAST_EXPOSED', 'FEMALE_GENITALIA_EXPOSED', 'MALE_BREAST_EXPOSED',
    'ANUS_EXPOSED', 'FEET_EXPOSED', 'BELLY_COVERED', 'FEET_COVERED',
    'ARMPITS_COVERED', 'ARMPITS_EXPOSED', 'FACE_MALE', 'BELLY_EXPOSED',
    'MALE_GENITALIA_EXPOSED', 'ANUS_COVERED', 'FEMALE_BREAST_COVERED',
    'BUTTOCKS_COVERED',
)

MODELS_ROOT_NAME = 'models'


# ── Модели ───────────────────────────────────────────────────────────────────


@dataclass
class ModelSpec:
    key: str
    repo: str
    variant: str
    family: str                       # dbrating | rating | nudenet
    labels: tuple[str, ...]
    #: Кандидаты стороны входа, если схема ONNX динамическая.
    sides: tuple[int, ...] = (384,)
    legacy_flat: bool = False         # файлы лежат в корне каталога репозитория
    note: str = ''
    resolved_side: int = 0
    session: object = None
    input_name: str = ''
    output_name: str = ''
    files: tuple[str, str, str] = ('', '', '')   # onnx, meta, tags


DBRATING_LABELS = ('general', 'sensitive', 'questionable', 'explicit')
RATING3_LABELS = ('safe', 'r15', 'r18')

MODELS: tuple[ModelSpec, ...] = (
    ModelSpec('dbrating-mobilenet', 'deepghs/anime_dbrating',
              'mobilenetv3_large_100_v0_ls0.2', 'dbrating', DBRATING_LABELS,
              sides=(384,), legacy_flat=True),
    ModelSpec('dbrating-caformer', 'deepghs/anime_dbrating',
              'caformer_s36_v0_ls0.2', 'dbrating', DBRATING_LABELS, sides=(384,)),
    ModelSpec('dbrating-swinv2', 'deepghs/anime_dbrating',
              'swinv2pv3_v0_ls0.2', 'dbrating', DBRATING_LABELS, sides=(384, 448, 512)),
    ModelSpec('rating-mobilenet_v1', 'deepghs/anime_rating',
              'mobilenetv3_v1_pruned_ls0.1', 'rating', RATING3_LABELS, sides=(384, 224)),
    ModelSpec('rating-caformer_v1', 'deepghs/anime_rating',
              'caformer_s36_v1_pruned_ls0.1', 'rating', RATING3_LABELS, sides=(384,)),
    ModelSpec('nudenet-320n', 'nudenet', '320n', 'nudenet', NUDENET_LABELS, sides=(320,)),
)

MODEL_BY_KEY: dict[str, ModelSpec] = {model.key: model for model in MODELS}

#: Два отображения 3-классовой модели в наш 4-классовый словарь.
PLATE_MAPPINGS: dict[str, dict[str, str]] = {
    '(a) r15→sensitive': {'safe': 'general', 'r15': 'sensitive', 'r18': 'explicit'},
    '(b) r15→questionable': {'safe': 'general', 'r15': 'questionable', 'r18': 'explicit'},
}


def _models_root() -> str:
    """`~/.local/share/MediaVault/models` — из `_DB_DIR` В МОМЕНТ ВЫЗОВА."""
    from app import config as _config

    return os.path.join(_config._DB_DIR, MODELS_ROOT_NAME)


def _repo_dir(spec: ModelSpec) -> str:
    return os.path.join(_models_root(), spec.repo.replace('/', '_'))


def _variant_dir(spec: ModelSpec) -> str:
    if spec.family == 'nudenet':
        return _repo_dir(spec)        # `models/nudenet/320n.onnx`
    if spec.legacy_flat:
        # Каталог, куда писал `rating_probe` и первая версия сервиса: файлы в корне.
        return _repo_dir(spec)
    return os.path.join(_repo_dir(spec), spec.variant)


def _spec_files(spec: ModelSpec) -> tuple[str, str, str]:
    directory = _variant_dir(spec)
    onnx = os.path.join(directory, 'model.onnx' if spec.family != 'nudenet' else f'{spec.variant}.onnx')
    meta = os.path.join(directory, 'meta.json')
    size = _file_size(onnx)
    return onnx, meta, size


def _file_size(path: str) -> int:
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def _mb(size: int) -> str:
    return f'{size / 1e6:6.1f}' if size else '   —  '


def _present(spec: ModelSpec) -> bool:
    onnx, meta, _ = _spec_files(spec)
    need_meta = spec.family != 'nudenet'
    return _file_size(onnx) > 100_000 and (not need_meta or _file_size(meta) > 16)


def _load(spec: ModelSpec) -> ModelSpec:
    """Поднять сессию один раз и запомнить имена входов/выходов."""
    if spec.session is not None:
        return spec
    import json as _json

    import onnxruntime as ort

    onnx, meta, _ = _spec_files(spec)
    if not os.path.isfile(onnx):
        raise RuntimeError(f'{spec.key}: нет файла {onnx}')
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    session = ort.InferenceSession(onnx, options, providers=['CPUExecutionProvider'])
    spec.session = session
    spec.input_name = session.get_inputs()[0].name
    spec.output_name = session.get_outputs()[0].name
    if spec.family == 'nudenet':
        spec.resolved_side = 320
    else:
        with open(meta, encoding='utf-8') as fh:
            labels = tuple(str(x).strip().lower() for x in _json.load(fh)['labels'])
        if labels != spec.labels:
            raise RuntimeError(f'{spec.key}: метки {labels} != ожидаемых {spec.labels}')
        spec.resolved_side = _resolve_side(spec)
    return spec


def _resolve_side(spec: ModelSpec) -> int:
    """Сторона входа: статическая схема ONNX, иначе — кандидат из спеки."""
    try:
        shape = spec.session.get_inputs()[0].shape
    except Exception:
        shape = []
    height = shape[2] if len(shape) > 2 else None
    width = shape[3] if len(shape) > 3 else None
    if isinstance(height, int) and isinstance(width, int) and height > 0:
        return int(width or height)
    return spec.sides[0]


def _side_candidates(spec: ModelSpec) -> tuple[int, ...]:
    """Размеры, которые имеет смысл перепроверить руками (динамическая схема)."""
    try:
        shape = spec.session.get_inputs()[0].shape
    except Exception:
        shape = []
    height = shape[2] if len(shape) > 2 else None
    if isinstance(height, int) and height > 0:
        return (int(height),)
    return tuple(spec.sides)


# ── Препроцессинг ────────────────────────────────────────────────────────────


def _prep_imgutils(path: str, side: int):
    """`load_image(force_background='white')` → BILINEAR-квадрат → CHW [-1, 1].

    Дословно `rating_probe._prep_dbrating` = `imgutils.generic.classify._img_encode`.
    """
    import numpy as np
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = None
    with Image.open(path) as raw:
        with contextlib.suppress(Exception):
            raw.draft('RGB', (side, side))
        has_alpha = raw.mode in ('RGBA', 'LA', 'PA') or (
            raw.mode == 'P' and 'transparency' in raw.info
        )
        if has_alpha:
            rgba = raw.convert('RGBA')
            base = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
            base.alpha_composite(rgba)
            img = base.convert('RGB')
        else:
            img = raw.convert('RGB')
    img = img.resize((side, side), Image.BILINEAR)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = (arr - 0.5) / 0.5
    return arr.transpose(2, 0, 1)[None]


def _prep_nudenet(path: str, side: int = 320):
    """`nudenet._read_image`: паддинг в квадрат нулями → 320 → RGB 0..1 → CHW."""
    import numpy as np
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = None
    with Image.open(path) as raw:
        img = raw.convert('RGB')
    width, height = img.size
    longest = max(width, height)
    canvas = Image.new('RGB', (longest, longest), (0, 0, 0))
    canvas.paste(img, (0, 0))          # паддинг СПРАВА и СНИЗУ, как в библиотеке
    canvas = canvas.resize((side, side), Image.BILINEAR)
    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    return arr.transpose(2, 0, 1)[None]


def _nms(boxes, scores, score_threshold: float, iou_threshold: float) -> list[int]:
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


def _score(spec: ModelSpec, path: str) -> tuple[dict[str, float], list[dict], float]:
    """(вероятности по меткам, детекции NudeNet, мс) для одного файла."""
    started = time.perf_counter()
    if spec.family == 'nudenet':
        arr = _prep_nudenet(path, 320)
        raw = spec.session.run([spec.output_name], {spec.input_name: arr})[0]
        return {}, _nudenet_detections(raw), (time.perf_counter() - started) * 1000.0

    arr = _prep_imgutils(path, spec.resolved_side)
    probs = spec.session.run([spec.output_name], {spec.input_name: arr})[0][0]
    scores = {label: float(probs[index]) for index, label in enumerate(spec.labels)}
    return scores, [], (time.perf_counter() - started) * 1000.0


def _nudenet_detections(raw) -> list[dict]:
    """Повтор `nudenet._postprocess`: центр→угол, порог 0.2, NMS 0.25/0.45."""
    import numpy as np

    outputs = np.transpose(np.squeeze(raw[0]))
    boxes: list[list[float]] = []
    scores: list[float] = []
    classes: list[str] = []
    for row in outputs:
        class_scores = row[4:]
        best = float(np.amax(class_scores))
        if best < 0.2:
            continue
        class_id = int(np.argmax(class_scores))
        x, y, w, h = (float(row[0]), float(row[1]), float(row[2]), float(row[3]))
        boxes.append([max(0.0, x - w / 2), max(0.0, y - h / 2), w, h])
        scores.append(best)
        classes.append(NUDENET_LABELS[class_id])
    keep = _nms(boxes, scores, 0.25, 0.45)
    return [
        {'class': classes[i], 'score': round(scores[i], 3), 'box': [round(v, 1) for v in boxes[i]]}
        for i in keep
    ]


# ── Выборка ──────────────────────────────────────────────────────────────────


def _select(per_bucket: int, pool: int) -> tuple[list[dict], list[str]]:
    """Ровно правила `rating_probe`: кандидаты → WD на пуле → `select()`."""
    raw = {
        'explicit': probe._candidates('explicit', pool),
        # general — 84 строки на весь корпус: прореживать их бессмысленно.
        'general': probe._candidates('general', 10 ** 6),
        'sensitive': probe._candidates('sensitive', max(per_bucket, pool // 2)),
        'questionable': probe._candidates('questionable', pool),
    }
    probe_rows: list[dict] = []
    missing: list[str] = []
    seen: set[str] = set()
    for rating in ('explicit', 'general', 'sensitive', 'questionable'):
        extra = probe._rare_explicit() if rating == 'explicit' else []
        for item in raw[rating] + extra:
            if item['path'] in seen:
                continue
            resolved = probe._resolve(item['path'])
            if not resolved:
                missing.append(item['path'])
                continue
            seen.add(item['path'])
            item['resolved'] = resolved
            probe_rows.append(item)
    print(f'[db] кандидатов: {len(probe_rows)} (нет на диске: {len(missing)})', file=sys.stderr)

    scored: list[dict] = []
    started = time.perf_counter()
    for index, item in enumerate(probe_rows, 1):
        try:
            scores = probe.wd_scores(item['resolved'])
        except Exception:
            missing.append(item['path'])
            continue
        label, score = probe.argmax(scores)
        second_label, second = sorted(scores.items(), key=lambda kv: -kv[1])[1]
        item.update(wd_scores=scores, wd_label=label, wd_score=score,
                    wd_second_label=second_label, wd_second=second,
                    wd_gap=score - second)
        scored.append(item)
        if index % 10 == 0:
            print(f'  [wd] {index}/{len(probe_rows)} за {time.perf_counter() - started:.0f} s',
                  file=sys.stderr)

    chosen = probe.select(scored, per_bucket)
    rows = [
        {'bucket': bucket, **item}
        for bucket in ('nsfw', 'sfw', 'ambiguous')
        for item in chosen[bucket]
    ]
    return rows, missing


def _from_dir(directory: str, limit: int) -> tuple[list[dict], list[str]]:
    """Режим без vault: файлы из каталога, «было» = WD-метка (как в проде)."""
    names = sorted(
        path for pattern in ('*.jpg', '*.jpeg', '*.png', '*.webp')
        for path in glob.glob(os.path.join(os.path.expanduser(directory), '**', pattern), recursive=True)
    )
    if limit > 0:
        names = names[:limit]
    rows: list[dict] = []
    missing: list[str] = []
    for path in names:
        try:
            scores = probe.wd_scores(path)
        except Exception:
            missing.append(path)
            continue
        label, score = probe.argmax(scores)
        rows.append({
            'bucket': 'dir', 'path': path, 'resolved': path, 'db_rating': label,
            'kind': '', 'source': '', 'wd_scores': scores, 'wd_label': label,
            'wd_score': score, 'wd_gap': 0.0,
        })
    return rows, missing


# ── Отчёты ───────────────────────────────────────────────────────────────────


def _bucket_agreement(rows: list[dict], labels: list[str]) -> dict[str, tuple[int, int]]:
    """{корзина: (совпало, всего)} — argmax модели против WD."""
    result: dict[str, list[int]] = {}
    for row, label in zip(rows, labels, strict=True):
        bucket = row['bucket']
        hit, total = result.get(bucket, [0, 0])
        result[bucket] = [hit + (1 if label == row['wd_label'] else 0), total + 1]
    return {key: (value[0], value[1]) for key, value in result.items()}


def _label_distribution(labels: list[str]) -> str:
    counts: dict[str, int] = {}
    for label in labels:
        if not label:
            continue
        counts[label] = counts.get(label, 0) + 1
    return ' '.join(f'{key} {value}' for key, value in sorted(counts.items(), key=lambda kv: -kv[1]))


def _plated(rating: str | None) -> bool:
    """Живое правило плитки: `SFW_PLAIN_RATINGS = ['general','sensitive']`."""
    return (rating or '').strip().lower() not in PLAIN_RATINGS


def _fmt_pairs(pairs: dict[str, tuple[int, int]]) -> str:
    return ' '.join(f'{key} {hit}/{total}' for key, (hit, total) in pairs.items())


def _mapped(labels: list[str], mapping: dict[str, str]) -> list[str]:
    return [mapping.get(label, label) for label in labels]


def _agreement_cell(item: dict) -> str:
    if item['family'] == 'nudenet':
        return '—'
    if item['family'] == 'rating':
        parts = []
        for name, mapping in PLATE_MAPPINGS.items():
            pairs = _bucket_agreement(item['rows'], _mapped(item['labels'], mapping))
            parts.append(f'{name.split()[0]} {_fmt_pairs(pairs)}')
        return ' | '.join(parts)
    return _fmt_pairs(_bucket_agreement(item['rows'], item['labels']))


def _print_model_table(results: list[dict]) -> None:
    print('\n=== ТАБЛИЦА ПО МОДЕЛЯМ ===')
    header = (f'{"model":22s} {"MB":>6s} {"side":>5s} {"ms med":>7s} {"min–max":>11s} '
              f'{"ΔRSS":>7s} {"peak":>7s}  согласие с WD')
    print(header)
    print('-' * len(header))
    for item in results:
        ms = item.get('ms') or []
        rss = item.get('rss') or {}
        delta = f'{rss["delta_mb"]:.0f} MB' if 'delta_mb' in rss else 'n/a'
        peak = f'{rss["peak_mb"]:.0f} MB' if 'peak_mb' in rss else 'n/a'
        span = f'{min(ms):.0f}–{max(ms):.0f}' if ms else '—'
        print(f'{item["key"]:22s} {item["mb"]:>6s} {item["side"]:>5d} '
              f'{statistics.median(ms):7.0f} {span:>11s} {delta:>7s} {peak:>7s}  '
              f'{item["agreement_text"]}')


def _print_plate(rows: list[dict], results: list[dict]) -> None:
    print('\n=== ПЛИТКА: сколько строк меняют решение (rule: plated = не general/sensitive) ===')
    for item in results:
        if item['family'] == 'nudenet':
            continue
        if item['family'] != 'rating':
            # 4-классовые сравниваются напрямую, без отображения.
            labels = item['labels']
            flips = [
                (row, label) for row, label in zip(rows, labels, strict=True)
                if _plated(label) != _plated(row['db_rating'] or row['wd_label'])
            ]
            print(f'  {item["key"]:22s} меняют плитку {len(flips):3d}/{len(rows)}')
            for row, label in flips[:8]:
                print(f'      {row["db_rating"]:12s} → {label:12s} {probe._short(row["resolved"], 46)}')
            continue
        for name, mapping in PLATE_MAPPINGS.items():
            flips = []
            for row, label in zip(rows, labels_for(item), strict=True):
                mapped = mapping.get(label, label)
                if _plated(mapped) != _plated(row['db_rating'] or row['wd_label']):
                    flips.append((row, label, mapped))
            print(f'  {item["key"]:22s} {name:22s} меняют плитку {len(flips):3d}/{len(rows)}')
            for row, label, mapped in flips:
                print(f'      {row["db_rating"]:12s} → {mapped:12s} ({label}) '
                      f'{probe._short(row["resolved"], 46)}')


def _print_nudenet(rows: list[dict], results: list[dict]) -> None:
    nude = next((item for item in results if item['family'] == 'nudenet'), None)
    if not nude:
        print('\n=== NudeNet ===\n  не измерялся (нет файла модели)')
        return
    print('\n=== NudeNet 320n: детекции ===')
    for row, detections in zip(rows, nude['detections'], strict=True):
        flagged = [d for d in detections if d['class'] in NUDENET_EXPLICIT_CLASSES
                   and d['score'] >= NUDENET_FLAG]
        top = max((d['score'] for d in detections), default=0.0)
        marks = ','.join(f'{d["class"]}:{d["score"]:.2f}' for d in detections[:3])
        print(f'  {row["bucket"]:9s} {row["db_rating"] or row["wd_label"]:12s} '
              f'top {top:4.2f} {"FLAG" if flagged else "    "} {probe._short(row["resolved"], 40):40s} {marks}')

    print('\n=== NudeNet как страховка: сколько файлов он зовёт откровенными,'
          ' а классификатор — safe/r15 ===')
    for item in results:
        if item['family'] != 'rating':
            continue
        hits = []
        r18_flagged = r18_total = 0
        for row, label, detections in zip(rows, labels_for(item), nude['detections'], strict=True):
            flagged = any(d['class'] in NUDENET_EXPLICIT_CLASSES and d['score'] >= NUDENET_FLAG
                          for d in detections)
            if label == 'r18':
                r18_total += 1
                r18_flagged += 1 if flagged else 0
            if flagged and label in ('safe', 'r15'):
                hits.append((row, label))
        print(f'  {item["key"]:22s} NudeNet «откровенно» при safe/r15: {len(hits):2d}/{len(rows)}'
              f';  R18-отзыв {r18_flagged}/{r18_total}')
        for row, label in hits:
            print(f'      {label:4s} {probe._short(row["resolved"], 46)}')


def labels_for(item: dict) -> list[str]:
    """Метка argmax по каждому файлу выборки (у NudeNet пустая строка)."""
    return item['labels']


# ── RSS: свежий процесс на модель ────────────────────────────────────────────


def _rss_probe(key: str) -> int:
    import onnxruntime  # noqa: F401 — импорт ДО базовой отметки

    spec = MODEL_BY_KEY[key]
    base = probe._vm_hwm_kb()
    _load(spec)
    # Прогрев: одна фиктивная картинка не нужна, интересна стоимость загрузки
    # сессии и/или первого запуска.
    print(json.dumps({
        'key': key,
        'base_kb': base,
        'after_kb': probe._vm_hwm_kb(),
        'maxrss_kb': probe._maxrss_kb(),
    }))
    return 0


def _rss_for(key: str) -> dict:
    import subprocess

    proc = subprocess.run(
        [sys.executable, os.path.abspath(__file__), '--rss-probe', key],
        capture_output=True, text=True, timeout=900,
    )
    for line in reversed(proc.stdout.splitlines()):
        line = line.strip()
        if line.startswith('{'):
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                continue
            if data.get('base_kb', -1) >= 0 and data.get('after_kb', -1) >= 0:
                data['delta_mb'] = (data['after_kb'] - data['base_kb']) / 1024
                data['peak_mb'] = data['after_kb'] / 1024
            return data
    return {'error': (proc.stderr or proc.stdout)[-300:].strip()}


# ── main ─────────────────────────────────────────────────────────────────────


def main() -> int:
    parser = argparse.ArgumentParser(description='Замер вариантов рейтинга и NudeNet (ничего не пишет)')
    parser.add_argument('--per-bucket', type=int, default=18, help='файлов в корзине (default 18 → 54)')
    parser.add_argument('--pool', type=int, default=0, help='кандидатов на рейтинг (default: 4×per-bucket)')
    parser.add_argument('--dir', default='', help='взять файлы из каталога (vault не смонтирован)')
    parser.add_argument('--limit', type=int, default=0, help='с --dir: сколько файлов взять')
    parser.add_argument('--models', default='', help='подмножество ключей через запятую')
    parser.add_argument('--json', default='', help='сохранить сырые результаты сюда (README: только этот файл)')
    parser.add_argument('--rss-probe', default='', help=argparse.SUPPRESS)
    parser.add_argument('--sizes-only', action='store_true', help='только входные размеры и наличие файлов')
    args = parser.parse_args()

    if args.rss_probe:
        return _rss_probe(args.rss_probe)

    from app.logging_setup import configure_structlog

    configure_structlog()  # warning'и в stderr, отчёт остаётся чистым

    wanted = [m for m in MODELS if not args.models or m.key in args.models.split(',')]

    if args.sizes_only:
        for spec in wanted:
            present = _present(spec)
            side = '—'
            note = ''
            if present:
                try:
                    _load(spec)
                    side = str(spec.resolved_side)
                    note = 'sizes ' + ' / '.join(str(s) for s in _side_candidates(spec))
                except Exception as e:
                    note = f'ошибка: {type(e).__name__}: {e}'
            onnx, _meta, size = _spec_files(spec)
            print(f'{spec.key:22s} {_mb(size)} MB  side {side:>4s}  '
                  f'{"есть" if present else "НЕТ "}  {note}')
        return 0

    if args.dir:
        rows, missing = _from_dir(args.dir, args.limit)
        print(f'[dir] файлов: {len(rows)} (пропущено {len(missing)}) — это НЕ выборка владельца',
              file=sys.stderr)
    else:
        pool = args.pool or max(48, args.per_bucket * 4)
        rows, missing = _select(args.per_bucket, pool)
    counts: dict[str, int] = {}
    for row in rows:
        counts[row['bucket']] = counts.get(row['bucket'], 0) + 1
    print(f'\n=== ВЫБОРКА ===\n  {len(rows)} файлов: '
          + ', '.join(f'{k} {v}' for k, v in sorted(counts.items())))
    if missing:
        print(f'  пропущено (нет на диске): {len(missing)}')
    if not rows:
        print('\nНЕЧЕГО ИЗМЕРЯТЬ: ни один файл выборки не читается.\n'
              'Если это живая машина — проверьте, смонтирован ли vault (media_dir):\n'
              '  ls "$(python -c \'import sys;sys.path.insert(0,"src");'
              'from app.config import load_settings as l;print(l()["media_dir"])\')"\n'
              'При пустом каталоге замер невозможен: модель не на чем запускать.',
              file=sys.stderr)
        return 3

    results: list[dict] = []
    for spec in wanted:
        onnx, _meta, size = _spec_files(spec)
        item: dict = {'key': spec.key, 'family': spec.family, 'mb': _mb(size).strip(),
                      'labels': [], 'detections': [], 'ms': [], 'rss': {}}
        if not _present(spec):
            print(f'  [{spec.key}] файла нет — пропускаю', file=sys.stderr)
            results.append(item)
            continue
        try:
            _load(spec)
        except Exception as e:
            print(f'  [{spec.key}] не поднялся: {e}', file=sys.stderr)
            results.append(item)
            continue

        # Размер входа: если схема динамическая и кандидатов несколько, выбираем
        # по уверенности на NSFW-корзине и печатаем оба варианта.
        candidates = _side_candidates(spec)
        if len(candidates) > 1 and spec.family != 'nudenet':
            nsfw = [r for r in rows if r['bucket'] == 'nsfw'] or rows[:6]
            best_side, best_score = spec.resolved_side, -1.0
            for side in candidates:
                spec.resolved_side = side
                total = 0.0
                for row in nsfw:
                    try:
                        scores, _, _ = _score(spec, row['resolved'])
                    except Exception:
                        continue
                    key = 'r18' if spec.family == 'rating' else 'explicit'
                    total += scores.get(key, 0.0)
                mean = total / max(len(nsfw), 1)
                print(f'  [{spec.key}] side {side}: средняя P(откровенное) на NSFW = {mean:.3f}',
                      file=sys.stderr)
                if mean > best_score:
                    best_side, best_score = side, mean
            spec.resolved_side = best_side
        item['side'] = spec.resolved_side

        labels: list[str] = []
        detections: list[list[dict]] = []
        times: list[float] = []
        for row in rows:
            try:
                scores, dets, took = _score(spec, row['resolved'])
            except Exception as e:
                print(f'  [{spec.key}] {probe._short(row["resolved"], 40)}: {type(e).__name__}',
                      file=sys.stderr)
                labels.append('')
                detections.append([])
                continue
            times.append(took)
            if spec.family == 'nudenet':
                detections.append(dets)
                labels.append('')
            else:
                labels.append(max(scores, key=lambda k: scores[k]))
        item['labels'] = labels
        item['detections'] = detections
        item['ms'] = times
        item['rows'] = rows
        item['distribution'] = _label_distribution(labels)
        item['agreement_text'] = _agreement_cell(item)
        item['rss'] = _rss_for(spec.key)
        print(f'  [{spec.key}] {len(times)} файлов, медиана '
              f'{statistics.median(times) if times else 0:.0f} мс', file=sys.stderr)
        results.append(item)

    _print_model_table(results)
    print('\n=== РАСПРЕДЕЛЕНИЕ МЕТОК (argmax) ===')
    for item in results:
        if item['family'] == 'nudenet':
            continue
        print(f'  {item["key"]:22s} {item.get("distribution", "")}')
    print('\n=== WD (эталон выборки) ===')
    print('  ' + _label_distribution([row['wd_label'] for row in rows]))
    _print_plate(rows, results)
    _print_nudenet(rows, results)

    if args.json:
        with open(args.json, 'w', encoding='utf-8') as fh:
            json.dump({'sample': [
                {'path': r['path'], 'bucket': r['bucket'], 'db_rating': r['db_rating'],
                 'kind': r.get('kind'), 'wd_label': r['wd_label'],
                 'wd_scores': r.get('wd_scores')} for r in rows
            ], 'models': results}, fh, ensure_ascii=False, indent=1)
        print(f'\nсырые результаты: {args.json}')
    print('\n  Ничего не записано: БД открывалась mode=ro.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
