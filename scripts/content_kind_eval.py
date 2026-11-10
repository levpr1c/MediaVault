"""Оценка art/real-классификатора на ЖИВОЙ библиотеке — БЕЗ единой записи в БД.

Зачем отдельный скрипт, а не задача: владельцу нужно было ЧИСЛО до того, как
колонка `files.content_kind` появится. Поэтому здесь только чтение (`sqlite3`
открывается в режиме `ro`), стратифицированная выборка и отчёт в markdown.

Выборка стратифицирована по `source_site`: сайты — это разные популяции картинок
(рисованные борды против сканов манги), и «средний процент real по библиотеке»
без стратификации описывал бы 62% NULL-строк и ничего не говорил бы об остальных.

Запуск (из корня репозитория):

    uv run python scripts/content_kind_eval.py
    uv run python scripts/content_kind_eval.py --total 300 --seed 20261110

Скрипт НИЧЕГО не пишет в БД и не трогает `files`. Отчёт — единственный выход,
он же и есть доказательство для решения «включать ли колонку».

Экспорт: collect_sample, run_eval, write_report, main
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sqlite3
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'src'))

DEFAULT_REPORT = ROOT / '.slim' / 'deepwork' / 'spa-foundation' / 'content-kind-eval.md'
#: Доли выборки по `source_site`. Пропорционально живой базе (1750/545/488/73/35)
#: было бы 182/57/51/8/4, и 8 danbooru-строк не отличили бы «модель путается на
#: борде» от «на борде попалось одно фото». Поэтому малые страты подняты, а
#: сумма всё равно ~300.
STRATA: tuple[tuple[str | None, int], ...] = (
    (None, 130),
    ('rule34', 65),
    ('nhentai', 65),
    ('danbooru', 25),
    ('joyreactor', 15),
)

IMAGE_SQL = (
    "SELECT path FROM files WHERE type = 'image' AND COALESCE(path, '') <> '' "
    'AND {site_clause} ORDER BY path'
)


def _connect() -> sqlite3.Connection:
    """Только чтение: `mode=ro` физически не даёт скрипту испортить живую базу."""
    from app.config import _DB_PATH

    uri = f'file:{_DB_PATH}?mode=ro'
    return sqlite3.connect(uri, uri=True)


def _site_clause(site: str | None) -> tuple[str, dict]:
    if site is None:
        return 'source_site IS NULL', {}
    return 'LOWER(source_site) = :site', {'site': site.lower()}


def collect_sample(total: int, seed: int) -> list[dict]:
    """Стратифицированная выборка СУЩЕСТВУЮЩИХ файлов.

    Файл, которого нет на диске (vault размонтирован, строка устарела), в
    выборку не попадает: классифицировать нечего, а «missing» в отчёте — это
    шум, а не свойство модели. Число отброшенных считается и печатается.
    """
    from app.config import _safe_media_path, load_settings

    settings = load_settings()
    rng = random.Random(seed)
    rows: list[dict] = []
    missing = 0
    per_stratum: dict[str, int] = {}
    conn = _connect()
    try:
        for site, quota in STRATA:
            clause, params = _site_clause(site)
            candidates = [r[0] for r in conn.execute(IMAGE_SQL.format(site_clause=clause), params)]
            present: list[str] = []
            for rel in candidates:
                abs_path = _safe_media_path(rel, settings, allow_restricted=True)
                if abs_path and os.path.isfile(abs_path):
                    present.append(rel)
                else:
                    missing += 1
            take = min(quota, len(present))
            key = site if site is not None else 'NULL'
            per_stratum[key] = take
            for rel in rng.sample(present, take):
                abs_path = _safe_media_path(rel, settings, allow_restricted=True)
                rows.append({'path': rel, 'abs': abs_path, 'site': site})
    finally:
        conn.close()
    print(f'sample: {len(rows)} rows (requested {total}); missing on disk: {missing}')
    print('per stratum:', json.dumps(per_stratum, ensure_ascii=False, sort_keys=True))
    return rows


def run_eval(rows: list[dict]) -> list[dict]:
    """Прогнать модель по выборке. `classify_file` никогда не бросает."""
    from app.services import content_kind

    status = content_kind.status()
    print('model:', json.dumps({k: status[k] for k in ('available', 'extra', 'model_present', 'model')},
                               ensure_ascii=False))
    if not status['available']:
        raise SystemExit(f'classifier unavailable: {status["reason"]} ({status["hint"]})')

    results: list[dict] = []
    started = time.monotonic()
    for index, row in enumerate(rows, 1):
        file_started = time.perf_counter()
        result = content_kind.classify_file(row['abs'])
        elapsed_ms = (time.perf_counter() - file_started) * 1000
        results.append({
            **row,
            'kind': result.get('kind'),
            'score': float(result.get('score') or 0.0),
            'reason': result.get('reason') or '',
            'scores': result.get('scores') or {},
            'ms': round(elapsed_ms, 1),
        })
        if index % 25 == 0:
            done = time.monotonic() - started
            print(f'  {index}/{len(rows)}  {done / index * 1000:.0f} ms/file', flush=True)
    return results


def _histogram(results: list[dict]) -> list[tuple[str, int]]:
    """10 бакетов по вероятности выбранной метки (0.50 … 1.00)."""
    buckets = Counter()
    for item in results:
        score = item['score']
        if not item['kind']:
            continue
        edge = min(9, max(0, int((score - 0.5) / 0.05)))
        buckets[edge] += 1
    return [
        (f'{0.50 + i * 0.05:.2f}–{0.50 + (i + 1) * 0.05:.2f}', buckets.get(i, 0))
        for i in range(10)
    ]


def write_report(results: list[dict], report_path: Path, elapsed_s: float) -> str:
    """Собрать markdown-отчёт и вернуть его же строкой."""
    by_kind = Counter(item['kind'] or 'none' for item in results)
    by_reason = Counter(item['reason'] for item in results if item['reason'])
    per_site: dict[str, Counter] = {}
    for item in results:
        key = item['site'] if item['site'] is not None else 'NULL'
        per_site.setdefault(key, Counter())[item['kind'] or 'none'] += 1
    scored = [item for item in results if item['kind']]
    lowest = sorted(scored, key=lambda item: item['score'])[:20]

    lines: list[str] = []
    lines.append('# content_kind — оценка `deepghs/anime_real_cls` (mobilenetv3_v1.4_dist)')
    lines.append('')
    lines.append('Сгенерировано `scripts/content_kind_eval.py`. **Живая БД только читалась** '
                 '(`sqlite3` `mode=ro`), ни одной записи в `files` этот прогон не сделал.')
    lines.append('')
    lines.append(f'- выборка: **{len(results)}** файлов, стратифицированно по `source_site`')
    lines.append(f'- время: **{elapsed_s:.1f} с**, '
                 f'**{sum(item["ms"] for item in results) / max(1, len(results)):.0f} мс/файл**')
    lines.append('- препроцессинг: RGB на белом → BILINEAR stretch 384×384 → CHW float32, '
                 '`(x/255 − 0.5)/0.5`; источник — `dghs-imgutils` '
                 '(`imgutils/generic/classify.py::_img_encode`, fallback-ветка, '
                 'т.к. `preprocess.json` у этого варианта модели отсутствует)')
    lines.append('')
    lines.append('## Итог по классам')
    lines.append('')
    lines.append('| класс | файлов | доля |')
    lines.append('|---|---:|---:|')
    for key in ('art', 'real', 'none'):
        count = by_kind.get(key, 0)
        lines.append(f'| `{key}` | {count} | {count / max(1, len(results)) * 100:.1f}% |')
    lines.append('')
    if by_reason:
        lines.append('Отказы/пропуски: ' + ', '.join(f'`{k}` × {v}' for k, v in sorted(by_reason.items())))
        lines.append('')
    lines.append('## По источникам')
    lines.append('')
    lines.append('| source_site | файлов | art | real | none |')
    lines.append('|---|---:|---:|---:|---:|')
    for site in sorted(per_site):
        counts = per_site[site]
        total = sum(counts.values())
        lines.append(
            f'| {site} | {total} | {counts.get("art", 0)} | {counts.get("real", 0)} | '
            f'{counts.get("none", 0)} |'
        )
    lines.append('')
    lines.append('## Все строки, которые модель назвала `real`')
    lines.append('')
    lines.append('Это и есть проверка гипотезы «модель отвечает про СТИЛЬ, а не про происхождение»: '
                 'если здесь окажутся 3D-рендеры и фотореалистичные иллюстрации — класс `real` '
                 'нельзя показывать как «фотография».')
    lines.append('')
    lines.append('| # | score | source_site | path |')
    lines.append('|---:|---:|---|---|')
    real_rows = sorted((item for item in results if item['kind'] == 'real'),
                       key=lambda item: item['score'])
    for index, item in enumerate(real_rows, 1):
        site = item['site'] if item['site'] is not None else 'NULL'
        lines.append(f'| {index} | {item["score"]:.4f} | {site} | `{item["path"]}` |')
    lines.append('')
    lines.append('## Гистограмма уверенности (вероятность выбранной метки)')
    lines.append('')
    lines.append('| бакет | файлов |')
    lines.append('|---|---:|')
    for label, count in _histogram(results):
        lines.append(f'| {label} | {count} |')
    lines.append('')
    lines.append('## 20 самых неуверенных')
    lines.append('')
    lines.append('| # | score | kind | source_site | path |')
    lines.append('|---:|---:|---|---|---|')
    for index, item in enumerate(lowest, 1):
        site = item['site'] if item['site'] is not None else 'NULL'
        lines.append(
            f'| {index} | {item["score"]:.4f} | `{item["kind"]}` | {site} | `{item["path"]}` |'
        )
    lines.append('')
    lines.append('## Что это значит')
    lines.append('')

    real_share = by_kind.get('real', 0) / max(1, len(scored) or 1)
    if real_share >= 0.25:
        lines.append(
            f'⚠ Доля `real` = **{real_share * 100:.1f}%** при том, что в библиотеке владельца '
            'реальных фотографий почти нет. Такая цифра означает, что модель отвечает про '
            '**стиль**, а не про происхождение: 3D-рендеры, скриншоты и фотореалистичные '
            'иллюстрации она зовёт `real`. В таком виде колонку включать нельзя — сначала '
            'надо посмотреть 20 строк ниже и решить, что делать с этим классом.'
        )
    else:
        lines.append(
            f'Доля `real` = **{real_share * 100:.1f}%** от классифицированных '
            f'({by_kind.get("real", 0)} из {len(scored)}). Для библиотеки, где почти всё — '
            'рисунок, это правдоподобно; 20 самых неуверенных строк выше стоит всё равно '
            'просмотреть глазами.'
        )
    lines.append('')

    text = '\n'.join(lines)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(text, encoding='utf-8')
    return text


def _strata(total: int) -> tuple[tuple[str | None, int], ...]:
    """Квоты: пропорциональное масштабирование к `total`, если он задан."""
    base = sum(quota for _, quota in STRATA)
    if total <= 0 or total == base:
        return STRATA
    return tuple((site, max(1, round(quota * total / base))) for site, quota in STRATA)


def main() -> int:
    parser = argparse.ArgumentParser(description='Оценить art/real-классификатор на живой библиотеке')
    parser.add_argument('--total', type=int, default=0,
                        help='переопределить сумму квот (по умолчанию сумма STRATA)')
    parser.add_argument('--seed', type=int, default=20261110)
    parser.add_argument('--report', type=Path, default=DEFAULT_REPORT)
    args = parser.parse_args()

    rows = collect_sample(sum(quota for _, quota in _strata(args.total)), args.seed)
    started = time.monotonic()
    results = run_eval(rows)
    elapsed = time.monotonic() - started
    text = write_report(results, args.report, elapsed)
    counts = Counter(item['kind'] or 'none' for item in results)
    print()
    print(f'kind: art={counts.get("art", 0)} real={counts.get("real", 0)} none={counts.get("none", 0)}')
    print(f'report: {args.report}')
    print('-' * 60)
    print('\n'.join(text.splitlines()[:40]))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
