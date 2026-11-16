"""Сухой прогон смены модели рейтинга: ЧТО ИЗМЕНИТСЯ, если нажать кнопку.

Владелец 2026-11-16 выбрал `deepghs/anime_rating` (`mobilenetv3_v1_pruned_ls0.1`)
вместо `wd-vit-tagger-v3` для всего, что не фотография, плюс NudeNet 320n как
принудительный `r18`. Перед тем как писать это в 2817 живых строк, он должен
увидеть дифф — этот скрипт и есть дифф.

**Скрипт НИЧЕГО не пишет.** БД открывается `mode=ro`, файлы читаются через
прод-границу (`_safe_media_path` с `allow_restricted=True`), модельные сессии
только читают. Единственный побочный эффект — скачивание ONNX в
`~/.local/share/MediaVault/models/`, если файла там ещё нет (16.8 МБ; NudeNet
12.2 МБ) — ровно то же, что сделает задача.

── ЧТО ПЕЧАТАЕТСЯ ──────────────────────────────────────────────────────────

1. Распределение 4-классового `content_rating` ДО и ПОСЛЕ (после — выведенное
   значение, которое запишет задача), плюс `unknown` отдельной строкой.
2. Сколько строк меняют метку, сколько становятся `unknown`, сколько NudeNet
   принуждает к `r18` там, где классификатор сказал бы `safe`/`r15`.
3. 25 самых интересных флипов с путями: сначала те, где меняется решение
   ПЛИТКИ (`SFW_PLAIN = general|sensitive` — живое правило фронтенда), затем
   принуждённые детектором, затем самые дальние шаги по лестнице классов.

── ПРАВИЛА ТЕ ЖЕ, ЧТО У ЗАДАЧИ ─────────────────────────────────────────────

Развилка повторяет `tasks/sfw_classify._classify_row` построчно, включая реестр
тегов: `content_kind='real'` → WD-путь (`sfw_classify.classify_file`), остальное
→ `rating_model.classify_file`, но реестр `services/nsfw_tags` проверяется ДО
модели на обоих. Иначе дифф описывал бы не тот код, который потом побежит.

── ЗАПУСК ──────────────────────────────────────────────────────────────────

    uv run python scripts/rating_migrate_diff.py               # вся библиотека
    uv run python scripts/rating_migrate_diff.py --limit 200    # быстрый смоук
    uv run python scripts/rating_migrate_diff.py --no-real      # не гонять WD

~2817 строк на 4-ядерной машине: 24 мс классификатор + 46 мс детектор на арт,
плюс WD на 91 фотографии. Полный прогон — несколько минут, это нормально.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
import time

_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(_REPO_ROOT, 'src'))

from app.config import _DB_PATH, _safe_media_path, load_settings  # noqa: E402

#: Словарь `files.content_rating`, порядок = лестница классов (для «дальности»).
RATING_CLASSES: tuple[str, ...] = ('general', 'sensitive', 'questionable', 'explicit')
#: Живое правило плитки фронтенда (`static/vue/src/shared/sfw/index.ts`,
#: `SFW_PLAIN_RATINGS`): эти два значения НЕ прячут картинку. Всё остальное,
#: включая unknown и пустое, плитку включает.
SFW_PLAIN: frozenset[str] = frozenset({'general', 'sensitive'})
#: Сколько флипов печатать подробно.
TOP_FLIPS = 25

_INDEX = {name: index for index, name in enumerate(RATING_CLASSES)}


# ── БД (только чтение) ──────────────────────────────────────────────────────


def _rows(limit: int) -> list[tuple[str, str, str, str]]:
    """Строки с уже записанным рейтингом: (path, content_rating, kind, tags)."""
    sql = (
        "SELECT path, COALESCE(content_rating, ''), COALESCE(content_kind, ''),"
        " COALESCE(tags, '') FROM files"
        " WHERE type = 'image' AND COALESCE(path, '') <> ''"
        " AND COALESCE(content_rating, '') <> ''"
        " ORDER BY path"
    )
    params: dict = {}
    if limit > 0:
        sql += ' LIMIT :limit'
        params['limit'] = limit
    con = sqlite3.connect(f'file:{_DB_PATH}?mode=ro', uri=True)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def _resolve(raw_path: str, media_settings: dict) -> str | None:
    try:
        resolved = _safe_media_path(raw_path, media_settings, allow_restricted=True)
    except Exception:
        return None
    if resolved and os.path.isfile(resolved):
        return resolved
    return None


# ── Один вердикт (та же развилка, что в задаче) ─────────────────────────────


def _verdict(raw_path: str, tags: str, kind: str, media_settings: dict,
             *, with_real: bool) -> dict:
    """`{'after', 'after3', 'score', 'gap', 'reason', 'region', 'path_used'}`.

    'after' — это РОВНО то, что задача запишет в `content_rating`
    (`''` при unknown), 'after3' — в `content_rating3` (`None`, когда сырого
    3-классового ответа нет).
    """
    from app.services import nsfw_tags, rating_model, sfw_classify

    absolute = _resolve(raw_path, media_settings)
    if not absolute:
        return {'after': None, 'after3': None, 'score': None, 'gap': None,
                'reason': 'not_found', 'region': None, 'path_used': ''}
    if kind == 'real':
        if not with_real:
            # Фотографии не меняют модель — их вердикт остаётся тем же, что в БД.
            return {'after': None, 'after3': None, 'score': None, 'gap': None,
                    'reason': 'not_remeasured', 'region': None, 'path_used': 'WD'}
        result = sfw_classify.classify_file(absolute, tags)
        rating = result.get('rating') or ''
        scores = result.get('scores') or {}
        gap = None
        if len(scores) > 1:
            ordered = sorted((float(v) for v in scores.values()), reverse=True)
            gap = round(ordered[0] - ordered[1], 4)
        return {'after': rating if rating in RATING_CLASSES else '',
                'after3': None, 'score': result.get('score'), 'gap': gap,
                'reason': str(result.get('reason') or ''), 'region': None,
                'path_used': 'WD'}

    registry = nsfw_tags.rating_for_tags(tags)
    if registry:
        return {'after': registry, 'after3': None, 'score': 1.0, 'gap': None,
                'reason': sfw_classify.REASON_REGISTRY, 'region': None,
                'path_used': 'registry'}

    result = rating_model.classify_file(absolute)
    label = result.get('label')
    return {'after': rating_model.to_rating(label),
            'after3': label,
            'score': result.get('score'),
            'gap': result.get('gap'),
            'reason': str(result.get('reason') or ''),
            'region': result.get('region'),
            'path_used': 'art',
            'scores': result.get('scores') or {}}


# ── Отчёты ──────────────────────────────────────────────────────────────────


def _plated(rating: str) -> bool:
    return (rating or '').strip().lower() not in SFW_PLAIN


def _bucket(rating: str) -> str:
    return rating if rating in RATING_CLASSES else 'unknown'


def _distribution(rows: list[dict], key: str) -> dict[str, int]:
    counts: dict[str, int] = {name: 0 for name in RATING_CLASSES}
    counts['unknown'] = 0
    for row in rows:
        counts[_bucket(row[key])] += 1
    return counts


def _print_distribution(before: dict[str, int], after: dict[str, int]) -> None:
    print('\n=== РАСПРЕДЕЛЕНИЕ 4-КЛАССОВОГО content_rating ===')
    header = f'{"класс":13s} {"до":>7s} {"после":>7s} {"Δ":>7s}'
    print(header)
    print('-' * len(header))
    for name in (*RATING_CLASSES, 'unknown'):
        delta = after[name] - before[name]
        print(f'{name:13s} {before[name]:7d} {after[name]:7d} {delta:+7d}')
    print(f'{"ИТОГО":13s} {sum(before.values()):7d} {sum(after.values()):7d}')


def _interesting(row: dict) -> tuple:
    """Ключ сортировки «интересности» флипа (больше — интереснее)."""
    before, after = row['before'], row['after']
    score = 0
    if _plated(before) != _plated(after):
        score += 10  # меняется ВИДИМОСТЬ: плитка появилась или исчезла
    if row['reason'] == 'nudenet':
        score += 6  # детектор продавил r18 против классификатора
    if before in _INDEX and after in _INDEX:
        score += abs(_INDEX[after] - _INDEX[before])
    elif after == '' or before == '':
        score += 3  # «стало неизвестно» / «перестало быть неизвестным»
    return (-score, -abs(row['gap'] or 0.0), row['path'])


def _transition(row: dict) -> str:
    return f'{row["before"] or "—"} → {row["after"] or "—"}'


def _print_transitions(changed: list[dict]) -> None:
    """Сколько строк в КАЖДОМ переходе: это и есть форма изменения.

    Без этой таблицы список из 25 флипов врёт о целом: один частый переход
    (например, `sensitive → explicit` от детектора) вытесняет из него все
    остальные, и читатель видит 25 одинаковых строк.
    """
    counts: dict[str, int] = {}
    for row in changed:
        key = _transition(row)
        counts[key] = counts.get(key, 0) + 1
    print(f'\n=== ПЕРЕХОДЫ (всего {len(changed)}) ===')
    for key, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:15]:
        print(f'  {key:34s} {count:5d}')


def _pick_flips(changed: list[dict], limit: int = TOP_FLIPS) -> list[dict]:
    """Круговая нарезка по ПЕРЕХОДАМ: один частый переход не занимает весь список.

    Внутри перехода первым идёт тот файл, где модель/детектор увереннее всего;
    между переходами — по «интересности» самого перехода (видимость, принуждение,
    дальность шага) и по его размеру.
    """
    groups: dict[str, list[dict]] = {}
    for row in sorted(changed, key=_interesting):
        groups.setdefault(_transition(row), []).append(row)
    if not groups:
        return []
    order = sorted(
        groups,
        key=lambda key: (
            _interesting(groups[key][0])[0],
            -min(len(groups[key]), 20) / 20,
            key,
        ),
    )
    picked: list[dict] = []
    while len(picked) < limit and any(groups[key] for key in order):
        for key in order:
            if groups[key] and len(picked) < limit:
                picked.append(groups[key].pop(0))
    return picked


def _num(value: object, places: int = 3) -> str:
    """Число для отчёта; `—` когда его нет (у реестра тегов уверенности НЕТ)."""
    return f'{value:.{places}f}' if isinstance(value, (int, float)) else '—'


def _print_flips(flips: list[dict]) -> None:
    print(f'\n=== {TOP_FLIPS} ФЛИПОВ ДЛЯ ГЛАЗ (из {len(flips)}, по одному переходу за раз) ===')
    if not flips:
        print('  флипов нет')
        return
    for index, row in enumerate(_pick_flips(flips), 1):
        raw3 = row['after3'] or '—'
        region = row.get('region') or {}
        region_text = ''
        if region.get('hit'):
            region_text = (f" NudeNet {region.get('label') or '—'}"
                           f"={_num(region.get('score'), 2)}")
        elif region and region.get('available') is False:
            # «Детектор не запускался» и «детектор посмотрел и не увидел» — разные
            # факты; в отчёте они не должны выглядеть одинаково.
            region_text = ' NudeNet не запускался'
        detail = f"{row['before'] or '—'} → {row['after'] or '—'}"
        print(f'{index:>3}. {detail:26s} raw3={raw3:5s} '
              f'score={_num(row["score"]):5s} gap={_num(row["gap"]):5s} '
              f'reason={row["reason"] or "classifier":16s}{region_text}')
        print(f'     {row["path"]}')


def _argmax(scores: dict) -> str:
    """Метка классификатора по его же вероятностям ('' когда их нет)."""
    return max(scores, key=lambda label: scores[label]) if scores else ''


#: Причины, при которых прогон бессмысленен: модель не поднялась вообще.
_MODEL_LEVEL = frozenset({'dependency_missing', 'model_download_failed',
                          'labels_mismatch', 'session_failed'})


# ── main ────────────────────────────────────────────────────────────────────


def main() -> int:
    parser = argparse.ArgumentParser(
        description='Сухой прогон смены модели рейтинга (ничего не пишет)',
    )
    parser.add_argument('--limit', type=int, default=0, help='взять первые N строк (0 = все)')
    parser.add_argument('--no-real', action='store_true',
                        help='не пересчитывать фотографии (content_kind=real) через WD')
    parser.add_argument('--json', default='', help='дополнительно сохранить строки сюда (JSON)')
    args = parser.parse_args()

    from app.logging_setup import configure_structlog

    configure_structlog()  # warning'и модели в stderr, отчёт остаётся чистым

    from app.services import rating_model, sfw_classify

    media_settings = load_settings()
    if not media_settings.get('media_dir'):
        print('media_dir не задан — БД пуста или настройки недоступны', file=sys.stderr)
        return 2

    probe = rating_model.status()
    if not probe['available']:
        print(f"extra `tagger` не установлен ({probe['reason']}): {rating_model.INSTALL_HINT}",
              file=sys.stderr)
        return 2
    print(f"[models] классификатор {'есть' if probe['model_present'] else 'будет скачан'}"
          f" ({probe['model']})")
    print(f"[models] детектор {'есть' if probe['region_present'] else 'будет скачан'}"
          f" ({probe['region']})")
    wd = sfw_classify.tagger_status()
    with_real = not args.no_real and wd['available'] and wd['model_present']
    if args.no_real:
        print('[models] фотографии НЕ пересчитываются (--no-real)')
    elif not wd['model_present']:
        print(f"[models] WD-модели нет на диске ({wd['model_dir']}) — фотографии не "
              f'пересчитываются, их вердикт остаётся прежним', file=sys.stderr)

    stored = _rows(args.limit)
    print(f'[db] строк с записанным рейтингом: {len(stored)}')
    if not stored:
        print('нечего сравнивать: content_rating пуст у всех строк', file=sys.stderr)
        return 3

    # ── Прогон ──────────────────────────────────────────────────────────────
    started = time.perf_counter()
    rows: list[dict] = []
    failures: dict[str, int] = {}
    for index, (path, before, kind, tags) in enumerate(stored, 1):
        verdict = _verdict(path, tags, kind, media_settings, with_real=with_real)
        reason = verdict['reason']
        if reason in _MODEL_LEVEL:
            failures[reason] = failures.get(reason, 0) + 1
        rows.append({'path': path, 'before': before, 'kind': kind or '—', **verdict})
        if index % 100 == 0 or index == len(stored):
            elapsed = time.perf_counter() - started
            per_file = elapsed / index
            print(f'  [{index}/{len(stored)}] {per_file * 1000:.0f} мс/файл, '
                  f'осталось ~{(len(stored) - index) * per_file:.0f} s', file=sys.stderr)
    elapsed = time.perf_counter() - started

    if failures and len(failures) == 1 and not any(r['after'] is not None for r in rows):
        reason = next(iter(failures))
        print(f'модель не поднялась ({reason}) — сравнивать нечего, ничего не записано',
              file=sys.stderr)
        return 4

    # ── Срезы ───────────────────────────────────────────────────────────────
    measurable = [row for row in rows if row['after'] is not None]
    missing = [row for row in rows if row['reason'] == 'not_found']
    not_remeasured = [row for row in rows if row['reason'] == 'not_remeasured']
    changed = [row for row in measurable if row['before'] != row['after']]
    unknown_now = [row for row in measurable if row['after'] == '']
    forced = [row for row in measurable if row['reason'] == 'nudenet']
    # Классификатор сам не сказал бы r18 — вот ради этих строк детектор и стоит.
    forced_override = [row for row in forced if _argmax(row.get('scores') or {}) != 'r18']
    registry = [row for row in measurable if row['path_used'] == 'registry']
    plate_flips = [row for row in measurable if _plated(row['before']) != _plated(row['after'])]
    # Направление важнее счётчика: «плитка появилась» — осторожное движение,
    # «плитка исчезла» — файл, который был спрятан, стал виден. Второе и надо
    # смотреть глазами.
    tile_on = [row for row in plate_flips if not _plated(row['before'])]
    tile_off = [row for row in plate_flips if not _plated(row['after'])]

    print(f'\n=== ПРОГОН: {len(rows)} строк за {elapsed:.0f} s '
          f'({elapsed / max(len(rows), 1):.2f} s/строка) ===')
    print(f'  пересчитано:            {len(measurable)}')
    if not_remeasured:
        print(f'  фотографии (не трогали): {len(not_remeasured)}')
    if missing:
        print(f'  нет на диске:            {len(missing)}')
    if failures:
        print('  отказы модели:          ' + ', '.join(f'{k}×{v}' for k, v in failures.items()))

    _print_distribution(_distribution(measurable, 'before'), _distribution(measurable, 'after'))

    # ── Итоговые числа ──────────────────────────────────────────────────────
    print('\n=== ЧТО ИЗМЕНИТСЯ ===')
    print(f'  меняют метку:                 {len(changed):5d} из {len(measurable)} '
          f'({100 * len(changed) / max(len(measurable), 1):.1f}%)')
    print(f'  становятся unknown:           {len(unknown_now):5d} '
          f'(зазор top1−top2 < {rating_model.MARGIN_UNKNOWN})')
    print(f'  меняют решение ПЛИТКИ:        {len(plate_flips):5d} '
          f'(general/sensitive ↔ остальное)')
    print(f'    плитка появилась (спряталось):           {len(tile_on):5d}')
    print(f'    плитка исчезла (СТАЛО ВИДНО):            {len(tile_off):5d}')
    print(f'  NudeNet принудил r18:         {len(forced):5d} '
          f'(порог {rating_model.NUDENET_FORCE})')
    print(f'    из них классификатор был бы не r18: {len(forced_override):5d}')
    print(f'  вердикт реестра тегов:        {len(registry):5d}')
    if measurable:
        paths: dict[str, int] = {}
        for row in measurable:
            paths[row['path_used']] = paths.get(row['path_used'], 0) + 1
        print('  чьим путём посчитано:         '
              + ', '.join(f'{name} {count}' for name, count in sorted(paths.items())))

    _print_transitions(changed)
    _print_flips(changed)

    if args.json:
        import json

        with open(args.json, 'w', encoding='utf-8') as fh:
            json.dump(rows, fh, ensure_ascii=False, indent=1)
        print(f'\nстроки: {args.json}')

    print('\n  Ничего не записано: БД открывалась mode=ro. Кнопка — за владельцем.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
