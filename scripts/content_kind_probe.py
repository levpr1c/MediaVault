"""Замер art/real на ЗАВЕДОМО разных файлах, прежде чем ставить порог.

Владелец, 2026-11-11: «сначала прогони тест на разных фото, чтобы явно некоторые
были real фото, и некоторые 3д» — то есть сначала цифры, потом условие.

Две группы подбираются по признакам, которые видны в БД и не зависят от модели:

* **real** — телефонные снимки (`IMG_*`, `RDT_*`) и фото-посты JoyReactor, то
  есть файлы, которые физически не могут быть рисунком;
* **3d** — строки с тегом `3d` плюс те, у которых есть теги категорий
  `artist`/`character`/`copyright`, а вердикт модели `real` (ровно те, на
  которые владелец показал пальцем: «под Real видны арты»).

Запуск:  uv run python scripts/content_kind_probe.py [--per-group 12]

Скрипт НИЧЕГО НЕ ПИШЕТ в БД: он только печатает таблицу и распределение
уверенности, по которому выбирается порог.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src'))

from app.config import _DB_PATH, _safe_media_path, load_settings  # noqa: E402
from app.services import content_kind  # noqa: E402


def _rows(sql: str, params: tuple = ()) -> list[tuple]:
    con = sqlite3.connect(f'file:{_DB_PATH}?mode=ro', uri=True)
    try:
        return con.execute(sql, params).fetchall()
    finally:
        con.close()


def _pick_real(limit: int) -> list[str]:
    sql = """
        SELECT path FROM files
         WHERE type = 'image' AND COALESCE(path, '') <> ''
           AND (name LIKE 'IMG\\_%' ESCAPE '\\' OR name LIKE 'RDT\\_%' ESCAPE '\\')
         LIMIT :n
    """
    rows = [r[0] for r in _rows(sql, {'n': limit})]
    if rows:
        return rows
    # Фолбэк: фото-посты JoyReactor, которые модель уже назвала фотографией.
    return [r[0] for r in _rows(
        "SELECT path FROM files WHERE content_kind = 'real' AND source_site = 'joyreactor' LIMIT ?",
        (limit,),
    )]


def _pick_3d(limit: int) -> list[str]:
    tagged = [r[0] for r in _rows(
        """
        SELECT path FROM files
         WHERE type = 'image' AND COALESCE(path, '') <> ''
           AND ',' || LOWER(tags) || ',' LIKE '%,3d,%'
         LIMIT ?
        """,
        (limit,),
    )]
    drawing = [r[0] for r in _rows(
        """
        SELECT f.path FROM files f
         WHERE f.type = 'image' AND f.content_kind = 'real'
           AND EXISTS (
             SELECT 1 FROM tag_category_members m
              WHERE m.category IN ('artist', 'character', 'copyright')
                AND ',' || LOWER(f.tags) || ',' LIKE '%,' || LOWER(m.tag_name) || ',%'
           )
         LIMIT ?
        """,
        (limit,),
    )]
    out: list[str] = []
    for path in tagged + drawing:
        if path not in out:
            out.append(path)
    return out[:limit]


def _run(group: str, expected: str, paths: list[str], settings: dict) -> list[dict]:
    results = []
    for rel_path in paths:
        absolute = _safe_media_path(rel_path, settings, allow_restricted=True)
        if not absolute:
            results.append({'group': group, 'expected': expected, 'path': rel_path,
                            'kind': 'MISSING', 'score': 0.0, 'reason': 'not_on_disk'})
            continue
        verdict = content_kind.classify_file(absolute)
        results.append({
            'group': group,
            'expected': expected,
            'path': rel_path,
            'kind': verdict.get('kind'),
            'score': float(verdict.get('score') or 0.0),
            'reason': verdict.get('reason') or '',
        })
    return results


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--per-group', type=int, default=12)
    args = parser.parse_args()

    settings = load_settings()
    print(f'модель: {content_kind.MODEL_REPO}  (файл: {content_kind.model_path()})\n')

    real = _run('real', 'real', _pick_real(args.per_group), settings)
    three_d = _run('3d', 'art', _pick_3d(args.per_group), settings)
    rows = real + three_d

    width = max((len(r['path']) for r in rows), default=20)
    print(f'{"ожидали":<10}{"сказала":<10}{"score":>7}  {"путь":<{width}}')
    print('-' * (28 + width))
    for row in rows:
        print(f'{row["expected"]:<10}{str(row["kind"]):<10}{row["score"]:>7.3f}  {row["path"][:width]}')

    print()
    for expected in ('real', 'art'):
        scores = [r['score'] for r in rows if r['expected'] == expected and r['kind'] not in (None, 'MISSING')]
        if not scores:
            print(f'{expected}: нет пригодных строк')
            continue
        wrong = [r for r in rows if r['expected'] == expected and r['kind'] != expected]
        print(f'{expected}: n={len(scores)}  min={min(scores):.3f}  max={max(scores):.3f}  '
              f'ошибок={len(wrong)}')
        if wrong:
            for r in wrong:
                print(f'   промах: {r["kind"]} {r["score"]:.3f}  {r["path"][:70]}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
