"""Оценка модели и детектора по РУЧНОЙ разметке владельца.

Вход — `labels.json`, который выгружает лист разметки
(`scripts/nudenet_review_sheet.py`): ``[{path, truth, model3, nudenet:[{class,score}]}]``,
где ``truth`` — то, что владелец увидел глазами (`r18` / `r15` / `safe`).

Печатает три вещи, на которых выбираются пороги:

1. точность классификатора по каждому классу правды;
2. точность и полнота ДЕТЕКТОРА по классам и порогам (порог выбирается по ним);
3. итоговое правило «модель ИЛИ детектор» против «только модель».

Ничего не пишет и в сеть не ходит: только файл разметки.

Запуск:  uv run python scripts/labels_eval.py --labels /tmp/opencode/labels-1000.json
"""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict

PRIORITY = ('FEMALE_BREAST_EXPOSED', 'BUTTOCKS_EXPOSED', 'FEMALE_GENITALIA_EXPOSED',
            'ANUS_EXPOSED', 'MALE_GENITALIA_EXPOSED')


def top(record: dict, cls: str) -> float:
    """Максимальный скор этого класса в строке (0.0, если класса нет)."""
    return max((d['score'] for d in record.get('nudenet') or [] if d['class'] == cls), default=0.0)


def porn(record: dict) -> bool:
    return record['truth'] == 'r18'


def report_model(rows: list[dict]) -> None:
    print('=== КЛАССИФИКАТОР против правды ===')
    per_truth: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        per_truth[row['truth']][row.get('model3') or '—'] += 1
    total_ok = 0
    for truth in ('r18', 'r15', 'safe'):
        counts = per_truth[truth]
        n = sum(counts.values())
        ok = counts[truth]
        total_ok += ok
        wrong = '  '.join(f'{k}={v}' for k, v in counts.most_common() if k != truth)
        print(f'  правда {truth:<5} (n={n:>3}): верно {ok:>3} ({ok / n * 100:>3.0f}%)  {wrong}')
    print(f'  итого точность: {total_ok / len(rows) * 100:.1f}% на {len(rows)} файлах\n')


def report_detector(rows: list[dict]) -> None:
    P = sum(1 for r in rows if porn(r))
    print(f'=== ДЕТЕКТОР по классам (порно по правде: {P}) ===')
    for cls in PRIORITY:
        print(f'\n{cls}')
        for threshold in (0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9):
            hits = [r for r in rows if top(r, cls) >= threshold]
            if not hits:
                continue
            tp = sum(1 for r in hits if porn(r))
            print(f'  ≥{threshold:.1f}: сработок {len(hits):>3}  порно {tp:>3}  '
                  f'точность {tp / len(hits) * 100:>3.0f}%  полнота {tp / P * 100:>3.0f}%')
    blind = [r for r in rows if porn(r) and not r.get('nudenet')]
    print(f'\nпорно, которое детектор не видит ни при каком пороге: {len(blind)} из {P} '
          f'({len(blind) / P * 100:.0f}%) — поэтому он не может решать вместо модели\n')


def report_rules(rows: list[dict], force: dict[str, float]) -> None:
    P = sum(1 for r in rows if porn(r))

    def detector(record: dict) -> bool:
        return any(top(record, cls) >= threshold for cls, threshold in force.items())

    def quality(rule, name: str) -> None:
        tp = sum(1 for r in rows if rule(r) and porn(r))
        fp = sum(1 for r in rows if rule(r) and not porn(r))
        precision = tp / (tp + fp) * 100 if tp + fp else 0.0
        print(f'  {name:<44} точность {precision:>5.1f}%  полнота {tp / P * 100:>5.1f}%  '
              f'TP {tp:>3} FP {fp:>3}')

    print('=== ПРАВИЛА ===')
    quality(lambda r: r.get('model3') == 'r18', 'только модель (r18)')
    quality(lambda r: r.get('model3') == 'r18' or detector(r), 'модель ИЛИ детектор')
    missed = [r for r in rows if porn(r) and r.get('model3') != 'r18']
    caught = [r for r in missed if detector(r)]
    print(f'\n  порно, которое модель пропустила: {len(missed)}; детектор поймал {len(caught)}')
    print(f'  пороги, по которым считалось: {force}')


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--labels', required=True, help='labels.json из листа разметки')
    parser.add_argument('--breast', type=float, default=0.50)
    parser.add_argument('--genitalia', type=float, default=0.40)
    parser.add_argument('--anus', type=float, default=0.40)
    parser.add_argument('--male', type=float, default=0.30)
    args = parser.parse_args()

    with open(args.labels, encoding='utf-8') as handle:
        rows = json.load(handle)
    force = {
        'FEMALE_BREAST_EXPOSED': args.breast,
        'FEMALE_GENITALIA_EXPOSED': args.genitalia,
        'ANUS_EXPOSED': args.anus,
        'MALE_GENITALIA_EXPOSED': args.male,
    }
    print(f'размечено: {len(rows)}  |  по правде: {dict(Counter(r["truth"] for r in rows))}\n')
    report_model(rows)
    report_detector(rows)
    report_rules(rows, force)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
