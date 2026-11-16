"""Замер: распределение скоров NudeNet ПО КЛАССАМ на всей библиотеке.

Вопрос владельца (2026-11-16): один порог 0.80 не годится — он глушит грудь
(0.47 на файле, где соски реально видны), потому что подобран по ягодицам.
Нужны пороги по классам, и их нельзя брать на глаз: в БД хранится только
итоговый вердикт, а не скоры детектора.

Скрипт печатает по каждому классу распределение максимального скора на файл:
сколько строк попадает в корзины 0.2–0.3, 0.3–0.4, … 0.9–1.0. НИЧЕГО НЕ ПИШЕТ
в БД (mode=ro), не трогает продуктовый код.

Запуск:  uv run python scripts/nudenet_score_sweep.py [--limit N] [--json out.json]
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
from collections import defaultdict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src'))

from app import config  # noqa: E402
from app.services import rating_model  # noqa: E402

BUCKETS = (0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)


def db_path() -> str:
    return os.path.join(config._DB_DIR, 'MediaVaultDataBase.db')


def rows(limit: int, only_kind: str) -> list[tuple[str, str]]:
    con = sqlite3.connect(f'file:{db_path()}?mode=ro', uri=True)
    sql = "select path, coalesce(content_kind,'') from files where type='image' order by path"
    if only_kind:
        sql = sql.replace('order by', f"and content_kind = '{only_kind}' order by")
    data = con.execute(sql).fetchall()
    con.close()
    return data[:limit] if limit else data


def bucket_of(score: float) -> str:
    for edge in BUCKETS:
        if score < edge:
            return f'{edge - 0.1:.1f}-{edge:.1f}'
    return '0.9-1.0'


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--json', default='')
    ap.add_argument('--kind', default='', help='только строки этого content_kind')
    args = ap.parse_args()

    settings = config.load_settings()
    data = rows(args.limit, args.kind)
    per_class: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    tops: dict[str, float] = defaultdict(float)
    records: list[dict] = []
    started = time.monotonic()
    done = misses = 0

    for index, (rel, _kind) in enumerate(data, 1):
        abs_path = config._safe_media_path(rel, settings, allow_restricted=True)
        if not abs_path or not os.path.isfile(abs_path):
            misses += 1
            continue
        # СЫРЫЕ детекции, без порога принуждения: `_region()` уже режет по
        # NUDENET_FORCE и вернул бы только срабатывания — на этом первый прогон
        # замера и потерял все скоры ниже 0.80.
        try:
            runtime = rating_model._get_region_runtime()
            arr = rating_model._prepare_region(abs_path, runtime['side'])
            raw = runtime['session'].run([runtime['output']], {runtime['input']: arr})
            detections = rating_model._detections(raw)
        except Exception:  # битый файл, слишком большой — считаем пропуском
            misses += 1
            continue
        done += 1
        best: dict[str, float] = {}
        for detection in detections:
            label = detection['class']
            if label not in rating_model.REGION_EXPLICIT_CLASSES:
                continue
            best[label] = max(best.get(label, 0.0), float(detection['score']))
        for label, score in best.items():
            per_class[label][bucket_of(score)] += 1
            tops[label] = max(tops[label], score)
            # Пофайлово: нужно, чтобы сопоставить скор с тегами и получить
            # точность по корзинам, а не только форму распределения.
            records.append({'path': rel, 'class': label, 'score': round(score, 4)})
        if index % 200 == 0:
            rate = (time.monotonic() - started) / index
            print(f'  [{index}/{len(data)}] {rate * 1000:.0f} мс/файл, '
                  f'осталось ~{int(rate * (len(data) - index))} s', flush=True)

    elapsed = time.monotonic() - started
    print(f'\n=== {done} файлов за {elapsed:.0f} s, недоступно {misses} ===')
    print('По классам: сколько файлов имеют ЭТОТ класс как максимальный и в какой корзине скора.')
    print('(в корзине 0.2-0.3 — значит детектор нашёл класс со скором 0.2…0.29)\n')
    for label in sorted(per_class, key=lambda k: -sum(per_class[k].values())):
        buckets = per_class[label]
        total = sum(buckets.values())
        print(f'{label}  —  {total} файлов, максимум {tops[label]:.2f}')
        for key in ('0.2-0.3', '0.3-0.4', '0.4-0.5', '0.5-0.6', '0.6-0.7', '0.7-0.8', '0.8-0.9', '0.9-1.0'):
            n = buckets.get(key, 0)
            if n:
                print(f'    {key}  {n:>5}')
        print()
    if args.json:
        with open(args.json, 'w', encoding='utf-8') as fh:
            json.dump({'buckets': {k: dict(v) for k, v in per_class.items()},
                       'records': records}, fh, ensure_ascii=False)
        print('json:', args.json)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
