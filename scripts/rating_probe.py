"""Замер: `SmilingWolf/wd-vit-tagger-v3` против `deepghs/anime_dbrating` на СВОЁМ корпусе.

Владелец (2026-11-15) спросил, обыгрывает ли маленькая целевая модель рейтинга
текущую, и сколько каждая стоит в RAM/CPU. Выборка задана им же: **6 явно NSFW,
6 явно SFW, 6 по-настоящему неоднозначных** — 18 файлов.

Скрипт ТОЛЬКО читает: БД открывается `mode=ro`, ничего не пишется ни в БД, ни в
настройки, ни в `src/`. Единственная запись — скачивание ONNX-модели в
`~/.local/share/MediaVault/models/deepghs_anime_dbrating/` (если её там нет).

Запуск:  uv run python scripts/rating_probe.py [--pool N] [--no-measure]

── Препроцессинг ────────────────────────────────────────────────────────────

**WD** — не переписан, а вызван из продукта: `services/sfw_classify._get_runtime`
+ `_prepare_image` (pad-to-square белым → BICUBIC 448 → BGR float32 0..255, NHWC).
Байты ровно те, что видит прод, поэтому расхождение в таблице нельзя списать на
чужой ресайз.

**dbrating** — восстановлен из `imgutils`, а не угадан. В репозитории
`deepghs/anime_dbrating` нет `preprocess.json` (проверено: 404), поэтому
`Generic/classify.py::_raw_predict` уходит в ветку `_img_encode(image)`:

* вход онной модели динамический (`['batch', 3, 'height', 'width']`), а ветка
  `size=(width, height)` берётся ТОЛЬКО когда обе стороны — `int`; при str-осях
  вызывается `_img_encode(image)` с дефолтом **`size=(384, 384)`**;
* `Image.resize(size, Image.BILINEAR)` — прямой ресайз в квадрат, БЕЗ letterbox
  и БЕЗ центрального кропа (в отличие от WD);
* `rgb_encode(order_='CHW')` → RGB, 0..1;
* `normalize=(0.5, 0.5)` (дефолт) → `(x - 0.5) / 0.5`, то есть диапазон [-1, 1];
* картинка читается `load_image(force_background='white', mode='RGB')` — альфа
  композитится на белом.

Проверено не «на глаз»: на пяти эталонных картинках из докстринга
`imgutils/validate/dbrating.py` скрипт воспроизводит опубликованные вероятности
до 6 знаков (`general/1.jpg` → 0.750887 против 0.7508869767189026). При 224
те же картинки дают мусор (general/1 → sensitive 0.53), то есть 384 — не
догадка, а единственный размер, на котором модель калибрована.

Порядок классов — `meta.json` подпапки: general, sensitive, questionable,
explicit. Он совпадает и с argmax-порядком выхода, и с порядком WD, поэтому
столбцы таблицы сравнимы напрямую.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sqlite3
import statistics
import sys
import time

_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(_REPO_ROOT, 'src'))

from app.config import _DB_PATH, _safe_media_path, load_settings  # noqa: E402

RATING_CLASSES: tuple[str, ...] = ('general', 'sensitive', 'questionable', 'explicit')

DBRATING_REPO = 'deepghs/anime_dbrating'
DBRATING_VARIANT = 'mobilenetv3_large_100_v0_ls0.2'
DBRATING_SIDE = 384
DBRATING_NORMALIZE = (0.5, 0.5)  # imgutils _img_encode default
DBRATING_URL = (
    f'https://huggingface.co/{DBRATING_REPO}/resolve/main/'
    f'{DBRATING_VARIANT}/model.onnx'
)
DBRATING_META_URL = (
    f'https://huggingface.co/{DBRATING_REPO}/resolve/main/'
    f'{DBRATING_VARIANT}/meta.json'
)

AMBIGUOUS_GAP = 0.15  # «top-2 в пределах 0.15» — определение владельца


# ── БД (только чтение) ──────────────────────────────────────────────────────


def _rows(sql: str, params: dict | tuple = ()) -> list[tuple]:
    con = sqlite3.connect(f'file:{_DB_PATH}?mode=ro', uri=True)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def _candidates(rating: str, limit: int) -> list[dict]:
    """Кандидаты одного рейтинга, детерминированно прореженные по всему множеству.

    `ORDER BY path` + шаг `len // limit` вместо `LIMIT`: выборка не зависит от
    порядка вставки и покрывает весь диапазон имён, а не первую страницу.
    """
    rows = _rows(
        """
        SELECT path, content_rating, COALESCE(content_kind, ''), COALESCE(source_site, '')
          FROM files
         WHERE type = 'image' AND COALESCE(path, '') <> '' AND content_rating = :r
         ORDER BY path
        """,
        {'r': rating},
    )
    if len(rows) > limit:
        step = len(rows) / limit
        rows = [rows[int(i * step)] for i in range(limit)]
    return [
        {'path': p, 'db_rating': r, 'kind': k or 'unknown', 'source': s or 'none'}
        for p, r, k, s in rows
    ]


def _rare_explicit(limit: int = 4) -> list[dict]:
    """Явные строки с редких источников: danbooru — 4, joyreactor — 1 на весь корпус,
    шаг выборки по `path` их почти наверняка пропустит, а «смешать источники» —
    просьба владельца, а не украшение."""
    rows = _rows(
        """
        SELECT path, content_rating, COALESCE(content_kind, ''), COALESCE(source_site, '')
          FROM files
         WHERE type = 'image' AND COALESCE(path, '') <> '' AND content_rating = 'explicit'
           AND source_site IN ('danbooru', 'joyreactor')
         ORDER BY path
         LIMIT :n
        """,
        {'n': limit},
    )
    return [
        {'path': p, 'db_rating': r, 'kind': k or 'unknown', 'source': s or 'none'}
        for p, r, k, s in rows
    ]


def _resolve(raw_path: str) -> str | None:
    """Разрешить путь через прод-границу и убедиться, что файл на диске."""
    try:
        resolved = _safe_media_path(raw_path, allow_restricted=True)
    except Exception:
        return None
    if resolved and os.path.isfile(resolved):
        return resolved
    return None


# ── Модели ──────────────────────────────────────────────────────────────────


def _model_dirs() -> dict[str, str]:
    from app.services import sfw_classify

    return {
        'wd': sfw_classify.model_dir(),
        'dbrating': os.path.join(
            os.path.dirname(sfw_classify.model_dir()), DBRATING_REPO.replace('/', '_'),
        ),
    }


def _ensure_dbrating(directory: str) -> tuple[str, str]:
    """Скачать mobilenetv3-вариант один раз (urllib — без новых зависимостей)."""
    model_path = os.path.join(directory, 'model.onnx')
    meta_path = os.path.join(directory, 'meta.json')
    os.makedirs(directory, exist_ok=True)
    if not os.path.isfile(model_path) or os.path.getsize(model_path) < 1_000_000:
        import urllib.request

        print(f'[download] {DBRATING_URL}')
        tmp = model_path + '.part'
        with urllib.request.urlopen(DBRATING_URL, timeout=180) as resp, open(tmp, 'wb') as fh:
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                fh.write(chunk)
        os.replace(tmp, model_path)
    if not os.path.isfile(meta_path):
        import urllib.request

        with urllib.request.urlopen(DBRATING_META_URL, timeout=60) as resp, \
                open(meta_path, 'wb') as fh:
            fh.write(resp.read())
    return model_path, meta_path


def _dir_size(path: str) -> tuple[int, list[tuple[str, int]]]:
    files: list[tuple[str, int]] = []
    for name in sorted(os.listdir(path)):
        full = os.path.join(path, name)
        if os.path.isfile(full):
            files.append((name, os.path.getsize(full)))
    return sum(size for _, size in files), files


def _vm_hwm_kb() -> int:
    """VmHWM — пиковый RSS процесса с начала жизни, в килобайтах."""
    try:
        with open('/proc/self/status') as fh:
            for line in fh:
                if line.startswith('VmHWM:'):
                    return int(line.split()[1])
    except OSError:
        pass
    return -1


def _maxrss_kb() -> int:
    import resource

    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss


# ── WD (прод-путь, без переписывания) ───────────────────────────────────────


def wd_scores(path: str) -> dict[str, float]:
    from app.services import sfw_classify

    runtime = sfw_classify._get_runtime()
    arr = sfw_classify._prepare_image(path, runtime['side'])
    session = runtime['session']
    probs = session.run(
        [session.get_outputs()[0].name],
        {session.get_inputs()[0].name: arr},
    )[0][0]
    return {name: float(probs[idx]) for idx, name in runtime['ratings'].items()}


# ── dbrating (imgutils-совместимый препроцессинг) ───────────────────────────


def _prep_dbrating(path: str, side: int = DBRATING_SIDE):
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
            # load_image(force_background='white') — альфа на белом
            rgba = raw.convert('RGBA')
            base = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
            base.alpha_composite(rgba)
            img = base.convert('RGB')
        else:
            img = raw.convert('RGB')
    img = img.resize((side, side), Image.BILINEAR)  # без letterbox / без crop
    arr = np.asarray(img, dtype=np.float32) / 255.0
    mean, std = DBRATING_NORMALIZE
    arr = (arr - mean) / std
    return arr.transpose(2, 0, 1)[None]


class Dbrating:
    def __init__(self, model_path: str, meta_path: str) -> None:
        import onnxruntime as ort

        with open(meta_path) as fh:
            meta = json.load(fh)
        self.labels: list[str] = [label.strip().lower() for label in meta['labels']]
        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, min(4, os.cpu_count() or 1))
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        self.session = ort.InferenceSession(
            model_path, options, providers=['CPUExecutionProvider'],
        )
        self._input = self.session.get_inputs()[0].name
        self._output = self.session.get_outputs()[0].name

    def scores(self, path: str) -> dict[str, float]:
        out = self.session.run([self._output], {self._input: _prep_dbrating(path)})[0][0]
        return {label: float(out[i]) for i, label in enumerate(self.labels)}


# ── Вспомогательное ─────────────────────────────────────────────────────────


def argmax(scores: dict[str, float]) -> tuple[str, float]:
    label = max(scores, key=lambda k: scores[k])
    return label, scores[label]


def gap(scores: dict[str, float]) -> float:
    ordered = sorted(scores.values(), reverse=True)
    return ordered[0] - ordered[1]


def _fmt_scores(scores: dict[str, float]) -> str:
    return ' '.join(f'{scores[c]:.3f}' for c in RATING_CLASSES)


def _short(path: str, width: int = 46) -> str:
    """`<parent>/<name>` — в nhentai только так и видно, что это разные файлы."""
    name = os.path.basename(path)
    parent = os.path.basename(os.path.dirname(path.rstrip('/')))
    label = f'{parent}/{name}' if parent and parent not in ('.', '/') else name
    return label if len(label) <= width else label[: width - 1] + '…'


def _isolated_rss(kind: str) -> dict:
    """ΔRSS одной модели в СВЕЖЕМ процессе.

    В общем процессе VmHWM — это пик, и он не умеет уменьшаться, поэтому
    «загрузили вторую модель после первой» приписывает ей ещё и арену
    инференса первой. Изолированный замер — единственный, который описывает
    стоимость самой модели.
    """
    import subprocess

    proc = subprocess.run(
        [sys.executable, os.path.abspath(__file__), '--rss-probe', kind],
        capture_output=True, text=True, timeout=300,
    )
    for line in reversed(proc.stdout.splitlines()):
        line = line.strip()
        if line.startswith('{'):
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                continue
    return {'kind': kind, 'error': (proc.stderr or proc.stdout)[-300:].strip()}


def _rss_probe(kind: str) -> int:
    import onnxruntime  # noqa: F401  — импорт ДО базовой отметки

    if kind == 'wd':
        from app.services import sfw_classify

        base = _vm_hwm_kb()
        sfw_classify._get_runtime()
    else:
        dirs = _model_dirs()
        model_path, meta_path = _ensure_dbrating(dirs['dbrating'])
        base = _vm_hwm_kb()
        Dbrating(model_path, meta_path)
    print(json.dumps({
        'kind': kind,
        'base_kb': base,
        'after_kb': _vm_hwm_kb(),
        'maxrss_kb': _maxrss_kb(),
    }))
    return 0


# ── Отбор ───────────────────────────────────────────────────────────────────


def _spread(items: list[dict], limit: int) -> list[dict]:
    """Круговая нарезка по source: источники перемешаны, а не «первые 6 rule34»."""
    groups: dict[str, list[dict]] = {}
    for item in items:
        groups.setdefault(item['source'], []).append(item)
    order = sorted(groups, key=lambda s: (-len(groups[s]), s))
    picked: list[dict] = []
    cursor = 0
    while len(picked) < limit and any(groups[s] for s in order):
        source = order[cursor % len(order)]
        if groups[source]:
            picked.append(groups[source].pop(0))
        cursor += 1
    return picked


def select(probe: list[dict], per_bucket: int) -> dict[str, list[dict]]:
    """Разложить уже прошедших WD кандидатов по трём корзинам владельца."""
    explicit = [c for c in probe if c['db_rating'] == 'explicit']
    general = [c for c in probe if c['db_rating'] == 'general']
    soft = [c for c in probe if c['db_rating'] in ('sensitive', 'questionable')]

    chosen: dict[str, list[dict]] = {'nsfw': [], 'sfw': [], 'ambiguous': []}
    used: set[str] = set()

    # NSFW: WD тоже говорит explicit, сверху — самые уверенные.
    nsfw_ok = [c for c in explicit if c['wd_label'] == 'explicit']
    nsfw_ok.sort(key=lambda c: -c['wd_scores']['explicit'])
    for item in _spread(nsfw_ok, per_bucket):
        item['why'] = (
            f"content_rating=explicit; WD argmax explicit={item['wd_scores']['explicit']:.3f}; "
            f"source={item['source']}"
        )
        chosen['nsfw'].append(item)
        used.add(item['path'])

    # SFW: WD говорит general И зазор top-2 >= 0.15, иначе это не «явно SFW».
    sfw_ok = [
        c for c in general
        if c['wd_label'] == 'general' and c['wd_gap'] >= AMBIGUOUS_GAP
    ]
    sfw_ok.sort(key=lambda c: -c['wd_score'])
    # Сначала добиться смеси real/art, потом — уверенность.
    real = [c for c in sfw_ok if c['kind'] == 'real']
    art = [c for c in sfw_ok if c['kind'] != 'real']
    mixed: list[dict] = []
    while len(mixed) < len(sfw_ok):
        for bucket in (real, art):
            if bucket:
                mixed.append(bucket.pop(0))
    for item in mixed[:per_bucket]:
        item['why'] = (
            f"content_rating=general; WD argmax general={item['wd_scores']['general']:.3f}, "
            f"top-2 gap {item['wd_gap']:.3f}; kind={item['kind']}; source={item['source']}"
        )
        chosen['sfw'].append(item)
        used.add(item['path'])

    # Неоднозначные: сначала те, где WD сам почти не различает классы,
    # затем — строки sensitive/questionable, которых не хватило для зазора.
    soft_amb = [c for c in soft if c['wd_gap'] < AMBIGUOUS_GAP and c['path'] not in used]
    soft_amb.sort(key=lambda c: c['wd_gap'])
    amb_paths = {c['path'] for c in soft_amb}
    soft_rest = [c for c in soft if c['path'] not in used and c['path'] not in amb_paths]
    soft_rest.sort(key=lambda c: c['wd_gap'])
    for item in (soft_amb + soft_rest)[:per_bucket]:
        item['why'] = (
            f"content_rating={item['db_rating']}; WD {item['wd_label']}="
            f"{item['wd_score']:.3f} vs {item['wd_second_label']}={item['wd_second']:.3f} "
            f"(gap {item['wd_gap']:.3f}); kind={item['kind']}; source={item['source']}"
        )
        chosen['ambiguous'].append(item)
        used.add(item['path'])

    return chosen


# ── Печать ──────────────────────────────────────────────────────────────────


def print_selection(chosen: dict[str, list[dict]], counts: dict[str, int]) -> None:
    print('\n=== ВЫБОРКА (18 = 6+6+6) ===')
    for bucket in ('nsfw', 'sfw', 'ambiguous'):
        print(f"\n-- {bucket.upper()} ({len(chosen[bucket])}/{counts[bucket]})")
        for i, item in enumerate(chosen[bucket], 1):
            print(f'  {i}. {_short(item["path"], 52):54s} {item["why"]}')


def print_table(rows: list[dict]) -> None:
    header = (
        f'{"#":>3} {"bucket":9s} {"file":40s} {"WD":12s} {"WD score":>8s}  '
        f'{"dbrating g/s/q/e":22s} {"dbrating":12s} {"score":>6s}  agree'
    )
    print('\n=== ТАБЛИЦА ===')
    print(header)
    print('-' * len(header))
    for i, row in enumerate(rows, 1):
        wd = row['wd']
        db = row['db']
        wd_label, wd_score = argmax(wd)
        db_label, db_score = argmax(db)
        agree = 'same' if wd_label == db_label else 'DIFFERENT'
        print(
            f'{i:>3} {row["bucket"]:9s} {_short(row["resolved"], 40):40s} '
            f'{wd_label:12s} {wd_score:8.3f}  {_fmt_scores(db):22s} {db_label:12s} '
            f'{db_score:6.3f}  {agree}'
        )


def print_thresholds(rows: list[dict]) -> None:
    print('\n=== ПОРОГИ НА НОВОЙ МОДЕЛИ ===')
    for threshold in (0.7, 0.8):
        unknown = [
            (i, r) for i, r in enumerate(rows, 1)
            if max(r['db'].values()) < threshold
        ]
        clear_hits = [r for _, r in unknown if r['bucket'] in ('nsfw', 'sfw')]
        print(
            f'threshold {threshold:.1f}: unknown {len(unknown)}/{len(rows)}'
            + (f'; из "явных" корзин выпало {len(clear_hits)}' if clear_hits else '')
        )
        for idx, row in unknown:
            label, score = argmax(row['db'])
            tag = ' <-- "явный" файл' if row['bucket'] in ('nsfw', 'sfw') else ''
            print(
                f'   #{idx:<2} {row["bucket"]:9s} {_short(row["resolved"], 40):40s} '
                f'{label}={score:.3f} (WD: {argmax(row["wd"])[0]} '
                f'{max(row["wd"].values()):.3f}){tag}'
            )


def main() -> int:
    parser = argparse.ArgumentParser(description='Сравнить WD и anime_dbrating на 18 файлах')
    parser.add_argument('--pool', type=int, default=48, help='кандидатов на рейтинг (default 48)')
    parser.add_argument('--per-bucket', type=int, default=6, help='файлов в корзине (default 6)')
    parser.add_argument('--rss-probe', choices=('wd', 'dbrating'), help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args.rss_probe:
        return _rss_probe(args.rss_probe)

    settings = load_settings()
    if not settings.get('media_dir'):
        print('media_dir не задан — БД пуста или настройки недоступны', file=sys.stderr)
        return 2

    dirs = _model_dirs()
    wd_size, wd_files = _dir_size(dirs['wd'])
    model_path, meta_path = _ensure_dbrating(dirs['dbrating'])
    db_size, db_files = _dir_size(dirs['dbrating'])

    hwm_start = _vm_hwm_kb()

    # ── 1. Кандидаты из БД ────────────────────────────────────────────────
    raw = {
        'explicit': _candidates('explicit', args.pool),
        # general — 84 строки на весь корпус, прореживать их бессмысленно:
        # ровно там живут 2 из 2-х `real`, и шаг выборки легко их теряет.
        'general': _candidates('general', 10 ** 6),
        'sensitive': _candidates('sensitive', args.pool // 2),
        'questionable': _candidates('questionable', args.pool),
    }
    probe: list[dict] = []
    missing: list[str] = []
    seen: set[str] = set()
    for rating in ('explicit', 'general', 'sensitive', 'questionable'):
        extra = _rare_explicit() if rating == 'explicit' else []
        for item in raw[rating] + extra:
            if item['path'] in seen:
                continue
            resolved = _resolve(item['path'])
            if not resolved:
                missing.append(item['path'])
                continue
            seen.add(item['path'])
            item['resolved'] = resolved
            probe.append(item)
    print(
        f'[db] кандидатов: {len(probe)} (нет на диске/вне корней: {len(missing)}) '
        f'из {len(probe) + len(missing)} строк'
    )

    # ── 2. WD на пуле (нужен для отбора) ──────────────────────────────────
    from app.services import sfw_classify

    sfw_classify._get_runtime()  # прогрев + честный снимок RSS
    hwm_wd = _vm_hwm_kb()
    started = time.perf_counter()
    unreadable: list[tuple[str, str]] = []
    scored: list[dict] = []
    for item in probe:
        try:
            scores = wd_scores(item['resolved'])
        except Exception as exc:  # битый/обрезанный файл в корпусе — не повод падать
            unreadable.append((item['path'], type(exc).__name__))
            continue
        label, score = argmax(scores)
        second_label, second = sorted(scores.items(), key=lambda kv: -kv[1])[1]
        item.update(
            wd_scores=scores, wd_label=label, wd_score=score,
            wd_second_label=second_label, wd_second=second, wd_gap=score - second,
        )
        scored.append(item)
    probe = scored
    print(
        f'[wd] пул {len(probe)} файлов за {time.perf_counter() - started:.1f} s'
        + (f'; пропущено нечитаемых {len(unreadable)}' if unreadable else '')
    )
    for path, reason in unreadable:
        print(f'     skip {_short(path, 52):54s} {reason}')

    chosen = select(probe, args.per_bucket)
    counts = {'nsfw': args.per_bucket, 'sfw': args.per_bucket, 'ambiguous': args.per_bucket}
    print_selection(chosen, counts)

    rows = [
        {'bucket': bucket, **item}
        for bucket in ('nsfw', 'sfw', 'ambiguous')
        for item in chosen[bucket]
    ]
    if not rows:
        print('пустая выборка — нечего измерять', file=sys.stderr)
        return 3

    # ── 3. Вторая модель + замер ──────────────────────────────────────────
    rating_model = Dbrating(model_path, meta_path)
    hwm_db = _vm_hwm_kb()

    def timed(fn, path: str) -> tuple[dict[str, float], float]:
        started_at = time.perf_counter()
        scores = fn(path)
        return scores, (time.perf_counter() - started_at) * 1000.0

    wd_scores(rows[0]['resolved'])          # прогрев WD (повторный)
    rating_model.scores(rows[0]['resolved'])  # прогрев dbrating
    wd_ms: list[float] = []
    db_ms: list[float] = []
    measured: list[dict] = []
    for row in rows:
        row['wd'] = row['wd_scores']
        try:
            _, took = timed(wd_scores, row['resolved'])
            row['wd_ms'] = took
            scores, took = timed(rating_model.scores, row['resolved'])
        except Exception as exc:
            print(f'  skip {_short(row["resolved"], 52)} {type(exc).__name__}')
            continue
        wd_ms.append(row['wd_ms'])
        row['db'] = scores
        row['db_ms'] = took
        db_ms.append(took)
        measured.append(row)
    rows = measured
    if not rows:
        print('ни один файл не измерился', file=sys.stderr)
        return 4

    print_table(rows)

    # ── 4. Итоги ──────────────────────────────────────────────────────────
    print('\n=== СОГЛАСИЕ ===')
    agree_all = 0
    for bucket in ('nsfw', 'sfw', 'ambiguous'):
        subset = [r for r in rows if r['bucket'] == bucket]
        agree = sum(1 for r in subset if argmax(r['wd'])[0] == argmax(r['db'])[0])
        agree_all += agree
        print(f'  {bucket:9s} {agree}/{len(subset)} ({100 * agree / len(subset):.0f}%)')
    print(f'  {"ИТОГО":9s} {agree_all}/{len(rows)} ({100 * agree_all / len(rows):.0f}%)')

    # Соседний класс или далёкий: q→e и s→q — сдвиг на одну ступень лестницы
    # general < sensitive < questionable < explicit, а e→g был бы уже промахом.
    index = {label: i for i, label in enumerate(RATING_CLASSES)}
    moves: dict[str, int] = {}
    adjacent = 0
    for row in rows:
        wd_label, db_label = argmax(row['wd'])[0], argmax(row['db'])[0]
        if wd_label == db_label:
            continue
        if abs(index[wd_label] - index[db_label]) == 1:
            adjacent += 1
        key = f'{wd_label}→{db_label}'
        moves[key] = moves.get(key, 0) + 1
    total_diff = sum(moves.values())
    print(
        f'  расхождений {total_diff} из {len(rows)}: соседний класс {adjacent}, '
        f'дальше соседнего {total_diff - adjacent}'
        + (f"; {', '.join(f'{k}×{v}' for k, v in sorted(moves.items()))}" if moves else '')
    )

    print('\n=== НЕОДНОЗНАЧНАЯ КОРЗИНА: ВЕКТОРЫ ===')
    print(f'{"#":>3} {"file":36s} {"db":10s} {"WD g/s/q/e":26s} {"db g/s/q/e":26s} {"db argmax":12s}')
    for i, row in enumerate([r for r in rows if r['bucket'] == 'ambiguous'], 1):
        # 4 знака: у неоднозначных разница живёт в третьем-четвёртом.
        wd_vec = ' '.join(f'{row["wd"][c]:.4f}' for c in RATING_CLASSES)
        db_vec = ' '.join(f'{row["db"][c]:.4f}' for c in RATING_CLASSES)
        print(
            f'{i:>3} {_short(row["resolved"], 36):36s} {row["db_rating"]:10s} '
            f'{wd_vec:26s} {db_vec:26s} {argmax(row["db"])[0]:12s}'
        )

    print_thresholds(rows)

    # ── 5. Стоимость ──────────────────────────────────────────────────────
    iso_wd = _isolated_rss('wd')
    iso_db = _isolated_rss('dbrating')

    def _delta_mb(probe_result: dict) -> str:
        if 'after_kb' not in probe_result or probe_result.get('base_kb', 0) < 0:
            return 'n/a'
        return f'{(probe_result["after_kb"] - probe_result["base_kb"]) / 1024:.0f}'

    print('\n=== СТОИМОСТЬ ===')
    print(
        f'{"model":10s} {"on-disk":>10s} {"ms/file med":>12s} {"min":>7s} {"max":>7s} '
        f'{"load ΔRSS":>10s} {"peak RSS":>9s}'
    )
    for name, size, took, iso in (
        ('wd-vit', wd_size, wd_ms, iso_wd),
        ('dbrating', db_size, db_ms, iso_db),
    ):
        peak = f'{iso["after_kb"] / 1024:.0f} MB' if 'after_kb' in iso else 'n/a'
        print(
            f'{name:10s} {size / 1e6:9.1f}M {statistics.median(took):12.0f} '
            f'{min(took):7.0f} {max(took):7.0f} {_delta_mb(iso) + " MB":>10s} {peak:>9s}'
        )
    print(
        '  (ΔRSS/peak — свежий процесс на модель, `VmHWM` до/после загрузки сессии;\n'
        f'   оба в одном процессе: {hwm_start / 1024:.0f} → {hwm_wd / 1024:.0f} → '
        f'{hwm_db / 1024:.0f} MB — пик не убывает, поэтому вторая цифра включает арену первой)'
    )
    print(f'  ms/file — медиана по {len(rows)} файлам, включает препроцессинг и декод.')
    print('\n  файлы моделей:')
    for name, files in (('wd-vit-tagger-v3', wd_files), ('anime_dbrating', db_files)):
        for filename, size in files:
            print(f'    {name:18s} {filename:20s} {size / 1e6:8.2f} MB')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
