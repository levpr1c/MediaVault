#!/usr/bin/env python3
"""Mutation gate: mutates one function at a time, reports which tests still pass.

Владелец (2026-11-18): «Тест обязательно должен проверять определённую функцию:
если функцию удалить — тест не должен проходить». Этот инструмент НАХОДИТ тесты,
которые выживают; он ничего не чинит и не переписывает.

Как это работает
----------------
1. В каждом целевом модуле каждая нетривиальная функция мутируется ОДИН раз:
   тело заменяется на ``return None`` (def-строка, декораторы, docstring и
   сигнатура остаются; комментарии между docstring и телом сохраняются).
   Тривиальные тела (``pass``, ``return None``, ``...``,
   ``raise NotImplementedError``, тело из одного docstring) не мутируются —
   мутировать их ничего не доказывает.
2. Для каждого модуля строится карта «модуль → тест-файлы» БЕЗ прогона всех
   тестов: файлы, импортирующие модуль (ast-разбор Import/ImportFrom), файлы,
   где dotted-путь модуля встречается текстом (monkeypatch-строки и т.п.), и
   ``tests/test_<имя_модуля>.py`` всегда. Размер карты печатается.
3. Прогон только подмножества: ``uv run pytest <files> -q --no-cov -x``.
   ``--no-cov`` обязателен: покрытие включено в addopts и делает каждый прогон
   втрое дороже, а это НЕ CI-гейт. ``--timeout=120`` добавляется, только если
   установлен pytest-timeout.
4. Классификация мутации: ``killed`` (подмножество упало на НОВОМ тесте),
   ``survived`` (подмножество прошло/упало ровно как на чистом baseline),
   ``skipped`` (нет карты / нечего мутировать / нет тестов) и отдельный статус
   ``error`` (сборка не собралась, зависание, ошибка запуска) — ошибка сборки
   НИКОГДА не считается ``survived``. Для каждого модуля сначала гоняется
   baseline (модуль не тронут) и запоминаются его падения: порядок-зависимые
   падения полного прогона внутри подмножества вычитаются, чтобы падение
   «по расписанию» не выглядело убийством.
5. Отчёт: ``/tmp/opencode/mutation-report.json`` (module, function, status,
   failing test ids, duration) + саммари в stdout.

Безопасность
------------
* Перед первой мутацией: ``tar czf /tmp/opencode/src-tests-backup-*.tgz src
  tests pyproject.toml``.
* НИКАКОГО ``git checkout``/``stash``/``clean``/``reset``. Мутированный файл
  восстанавливается из копии его ТОЧНЫХ байтов в ``finally`` и проверяется
  ``hashlib.sha256``; расхождение — громкий выход с кодом 3.
* Одна мутация в полёте, без параллелизма (SQLite-фикстуры, одна temp-БД).
* Если после прогона pytest дерево стало грязнее, чем было, — весь прогон
  останавливается с сообщением (данные в отчёте сохраняются).

Использование
-------------
    uv run python scripts/mutation_gate.py                 # все модули src/app
    uv run python scripts/mutation_gate.py --modules rating_model nsfw_tags
    uv run python scripts/mutation_gate.py --limit-modules 6   # калибровка
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import os
import re
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_APP = ROOT / 'src' / 'app'
TESTS = ROOT / 'tests'
REPORT_PATH = Path('/tmp/opencode/mutation-report.json')
BACKUP_DIR = Path('/tmp/opencode')
PYTEST_TIMEOUT = 600  # жёсткий потолок subprocess; pytest-timeout в репо НЕ установлен

TRIVIAL_NOTE = 'trivial body'


# ── git / дерево ────────────────────────────────────────────────────────────

def git_status_lines() -> set[str]:
    out = subprocess.run(
        ['git', 'status', '--porcelain'], cwd=ROOT, capture_output=True, text=True, check=True,
    ).stdout
    return {line for line in out.splitlines() if line.strip()}


def tree_watch(pre_existing: set[str]) -> None:
    """Дерево в blast radius прогона (``src/``, ``tests/``, ``pyproject.toml``)
    не имеет права грязнеть. Что-либо ещё (например, параллельная сессия,
    правящая ``static/vue``) — не кровь pytest, поэтому игнорируется."""
    now = git_status_lines()
    mine = {line for line in now - pre_existing
            if line.split(maxsplit=1)[-1].lstrip().startswith(('src/', 'tests/', 'pyproject.toml'))}
    if mine:
        print('STOP: pytest left src/tests/pyproject dirty; new entries:')
        for line in sorted(mine):
            print(f'  {line}')
        raise SystemExit('aborting the whole run: tree dirtiness is unexpected')


def make_backup() -> Path:
    stamp = time.strftime('%H%M')
    dest = BACKUP_DIR / f'src-tests-backup-{stamp}.tgz'
    subprocess.run(
        ['tar', 'czf', str(dest), 'src', 'tests', 'pyproject.toml'],
        cwd=ROOT, capture_output=True, check=True,
    )
    return dest


# ── цели ────────────────────────────────────────────────────────────────────

def discover_modules(filter_names: list[str]) -> list[tuple[Path, str]]:
    """``src/app/**/*.py`` → [(path, 'app.services.foo')]. alembic/ и
    re-export-only ``__init__.py`` (без функций) пропускаются."""
    targets: list[tuple[Path, str]] = []
    for path in sorted(SRC_APP.rglob('*.py')):
        if '__pycache__' in path.parts or 'alembic' in path.parts:
            continue
        dotted = 'app.' + str(path.relative_to(SRC_APP)).removesuffix('.py').replace(os.sep, '.')
        if dotted.endswith('.__init__') or dotted == 'app.__init__':
            dotted = dotted.removesuffix('.__init__') if dotted.endswith('.__init__') else 'app'
            # dotted == 'app' только для самого src/app/__init__.py — тоже цель,
            # но файл-фабрика мутировать целиком опасно: см. --modules.
        tree = ast.parse(path.read_text(encoding='utf-8'))
        if not any(isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) for n in ast.walk(tree)):
            continue  # re-export-only __init__ и файлы без функций не мутируются
        targets.append((path, dotted))
    if filter_names:
        def wanted(dotted: str) -> bool:
            return any(name == dotted or dotted.endswith(f'.{name}') for name in filter_names)
        targets = [(p, d) for p, d in targets if wanted(d)]
    return targets


def module_functions(path: Path) -> list[tuple[str, ast.FunctionDef | ast.AsyncFunctionDef]]:
    """Нетривиальные функции модуля: (qualname, node). Вложенные — тоже цели."""
    found: list[tuple[str, ast.FunctionDef | ast.AsyncFunctionDef]] = []
    parents: dict[int, str] = {}

    def visit(node, prefix: str) -> None:
        for child in ast.iter_child_nodes(node):
            name = prefix
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                name = f'{prefix}{child.name}'
                parents[id(child)] = name
                if not body_is_trivial(child):
                    found.append((name, child))
            elif isinstance(child, ast.ClassDef):
                name = f'{prefix}{child.name}.'
            visit(child, name)

    visit(ast.parse(path.read_text(encoding='utf-8')), '')
    return found


def _docstring_leads(stmts: list[ast.stmt]) -> bool:
    return bool(
        stmts
        and isinstance(stmts[0], ast.Expr)
        and isinstance(stmts[0].value, ast.Constant)
        and isinstance(stmts[0].value.value, str)
    )


def body_is_trivial(node: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    stmts = node.body[1:] if _docstring_leads(node.body) else node.body
    if not stmts:
        return True  # тело из одного docstring
    if len(stmts) > 1:
        return False
    only = stmts[0]
    if isinstance(only, ast.Pass):
        return True
    if isinstance(only, ast.Return) and only.value is None:
        return True
    if isinstance(only, ast.Expr) and isinstance(only.value, ast.Constant) \
            and only.value.value is Ellipsis:
        return True
    if isinstance(only, ast.Raise) and isinstance(only.exc, ast.Call):
        return getattr(only.exc.func, 'id', '') == 'NotImplementedError'
    return False


# ── мутация ─────────────────────────────────────────────────────────────────

def mutate_source(src: str, node: ast.FunctionDef | ast.AsyncFunctionDef) -> str | None:
    """Тело после docstring → ``return None``. Декораторы/сигнатура/docstring
    и комментарии до первого стейтмента остаются на месте. None = не вышло."""
    lines = src.splitlines(keepends=True)
    stmts = node.body
    start = (stmts[1] if _docstring_leads(stmts) else stmts[0]).lineno
    if start > node.end_lineno:
        return None
    first_line = lines[start - 1]
    indent = first_line[:len(first_line) - len(first_line.lstrip())]
    body = f'{indent}return None\n' if first_line.endswith('\n') else f'{indent}return None'
    mutated = lines[:start - 1] + [body] + lines[node.end_lineno:]
    return ''.join(mutated)


# ── карта модуль → тесты ────────────────────────────────────────────────────

def imported_app_modules(test_file: Path) -> set[str]:
    """Точные модули, которые тест-файл импортирует (ast, без эвристик)."""
    mods: set[str] = set()
    try:
        tree = ast.parse(test_file.read_text(encoding='utf-8'))
    except SyntaxError:
        return mods
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            mods.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            mods.add(node.module)
            mods.update(f'{node.module}.{alias.name}' for alias in node.names)
    return mods


def build_map(targets: list[tuple[Path, str]]) -> dict[str, list[str]]:
    """Модуль → тест-файлы, по трём признакам: импорт модуля (ast), dotted-путь
    в тексте (monkeypatch-строки и т.п.), имя модуля в тексте СЛОВОМ
    (``\\bmedia_gallery\\b`` — покрывает HTTP-тесты, которые зовут модуль через
    роут, не импортируя его). Качество карты видно в печати размера: короткое
    имя вроде ``content_kind`` совпадает и с колонкой БД — это осознанный
    over-match в пользу полноты, лишний файл стоит только секунд прогона."""
    dotted_set = {d for _, d in targets}
    words = {d: re.compile(rf'\b{re.escape(d.rsplit(".", 1)[-1])}\b') for d in dotted_set}
    mapping: dict[str, set[str]] = {d: set() for d in dotted_set}
    for test_file in sorted(TESTS.glob('test_*.py')):
        text = test_file.read_text(encoding='utf-8')
        imports = imported_app_modules(test_file)
        rel = str(test_file.relative_to(ROOT))
        for dotted in dotted_set:
            short = dotted.rsplit('.', 1)[-1]
            if dotted in imports or test_file.name == f'test_{short}.py' \
                    or dotted in text or words[dotted].search(text):
                mapping[dotted].add(rel)
    return {d: sorted(files) for d, files in mapping.items()}


# ── запуск подмножества ─────────────────────────────────────────────────────

_FAILED_ID = re.compile(r'^(?:FAILED|ERROR) (\S+)')


def pytest_timeout_plugin() -> bool:
    probe = subprocess.run(
        ['uv', 'run', '--no-sync', 'python', '-c', 'import pytest_timeout'],
        cwd=ROOT, capture_output=True,
    )
    return probe.returncode == 0


def run_subset(files: list[str], early_stop: bool, has_timeout_plugin: bool) -> dict:
    cmd = ['uv', 'run', '--no-sync', 'pytest', *files, '-q', '--no-cov', '-rEf', '--tb=line',
           '-p', 'no:cacheprovider']
    if early_stop:
        cmd.append('-x')
    if has_timeout_plugin:
        cmd += ['--timeout=120']
    started = time.monotonic()
    timed_out = False
    try:
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True,
                              start_new_session=True, timeout=PYTEST_TIMEOUT)
        duration = time.monotonic() - started
    except subprocess.TimeoutExpired:
        duration = time.monotonic() - started
        timed_out = True
        proc = subprocess.CompletedProcess(cmd, returncode=-9, stdout='', stderr='')
    failed = {_FAILED_ID.match(line).group(1)
              for line in (proc.stdout + proc.stderr).splitlines()
              if _FAILED_ID.match(line)}
    return {
        'exit': proc.returncode,
        'failed': sorted(failed),
        'duration': round(duration, 1),
        'timed_out': timed_out,
        'tail': (proc.stdout + proc.stderr)[-1200:],
    }


def classify(baseline: dict, run: dict) -> tuple[str, list[str]]:
    """(status, failing-ids новичка). Ошибка сборки/зависание — `error`, не `survived`."""
    if run['timed_out'] or run['exit'] not in (0, 1):
        return 'error', run['failed']
    new_failures = [fid for fid in run['failed'] if fid not in set(baseline['failed'])]
    if new_failures:
        return 'killed', new_failures
    if run['exit'] == 0 and not baseline['failed']:
        return 'survived', []
    if baseline['failed']:
        return 'survived', []  # упало ровно как до мутации — ничего не проверяет
    return 'error', run['failed']  # exit 0 без baseline-падений сюда не доходит


# ── отчёт ───────────────────────────────────────────────────────────────────

def write_report(results: list[dict]) -> None:
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding='utf-8')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--modules', nargs='*', default=[],
                        help='имена или dotted-пути; пусто = все модули src/app')
    parser.add_argument('--limit-modules', type=int, default=0,
                        help='взять только первые N модулей (калибровка)')
    parser.add_argument('--report', default=str(REPORT_PATH))
    parser.add_argument('--map-only', action='store_true',
                        help='напечатать карту модуль → тесты и выйти')
    args = parser.parse_args()

    targets = discover_modules(args.modules)
    if args.limit_modules:
        targets = targets[:args.limit_modules]
    if not targets:
        raise SystemExit('no target modules matched')

    mapping = build_map(targets)
    print('test map (module → test files):')
    for _, dotted in targets:
        print(f'  {dotted}: {len(mapping[dotted])} files: {", ".join(mapping[dotted]) or "—"}')
        if not mapping[dotted]:
            print('    ⚠ NO MAPPED TESTS — mutations will be skipped')
    if args.map_only:
        return


    has_timeout_plugin = pytest_timeout_plugin()
    print(f'pytest-timeout plugin: {"present" if has_timeout_plugin else "ABSENT (no --timeout)"}')

    backup = make_backup()
    print(f'backup: {backup}')

    pre_existing = git_status_lines()
    report_path = Path(args.report)
    results: list[dict] = []
    wall_start = time.monotonic()

    for path, dotted in targets:
        files = mapping[dotted]
        original = path.read_bytes()
        digest = hashlib.sha256(original).hexdigest()
        text = original.decode('utf-8')
        functions = module_functions(path)
        if not functions:
            continue

        print(f'\n=== {dotted} ({len(functions)} mutations; {len(files)} mapped test files) ===')
        baseline = run_subset(files, early_stop=False, has_timeout_plugin=has_timeout_plugin)
        tree_watch(pre_existing)
        if baseline['exit'] not in (0, 1):
            print(f"  baseline FAILED to collect (exit {baseline['exit']}) — module skipped")
            print('  ' + baseline['tail'][-600:].replace('\n', '\n  '))
            for name, _node in functions:
                results.append({'module': dotted, 'function': name, 'status': 'error',
                                'failing': [], 'duration': 0.0,
                                'note': f'baseline exit {baseline["exit"]}'})
            write_report(results)
            continue
        print(f"  baseline: exit {baseline['exit']}, {len(baseline['failed'])} failing, "
              f"{baseline['duration']}s")

        for name, node in functions:
            mutated = mutate_source(text, node)
            if mutated is None:
                results.append({'module': dotted, 'function': name, 'status': 'skipped',
                                'failing': [], 'duration': 0.0, 'note': TRIVIAL_NOTE})
                continue
            try:
                path.write_bytes(mutated.encode('utf-8'))
                run = run_subset(files, early_stop=not baseline['failed'],
                                 has_timeout_plugin=has_timeout_plugin)
                status, failing = classify(baseline, run)
                note = '' if not run['timed_out'] else f'pytest hung >{PYTEST_TIMEOUT}s'
                results.append({'module': dotted, 'function': name, 'status': status,
                                'failing': failing, 'duration': run['duration'], 'note': note})
                print(f'  {name}: {status}'
                      + (f' ← {", ".join(failing[:3])}' if failing else '')
                      + f" ({run['duration']}s)")
            finally:
                path.write_bytes(original)
                if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                    raise SystemExit(f'FATAL: byte-restore mismatch in {path}')
            tree_watch(pre_existing)
            write_report(results)

    write_report(results)

    # ── саммари ──
    statuses = [r['status'] for r in results]
    counts = {s: statuses.count(s) for s in ('killed', 'survived', 'skipped', 'error')}
    wall = round(time.monotonic() - wall_start, 1)
    attempted = counts['killed'] + counts['survived']
    per_mut = round(wall / max(attempted, 1), 1)
    print('\n── SUMMARY ──────────────────────────────────────────────')
    print(f'mutations attempted: {attempted}  killed: {counts["killed"]}  '
          f'survived: {counts["survived"]}  skipped: {counts["skipped"]}  error: {counts["error"]}')
    print(f'wall time: {wall}s ({per_mut}s per attempted mutation, incl. baselines)')
    survivors: dict[str, list[str]] = {}
    for r in results:
        if r['status'] == 'survived':
            survivors.setdefault(r['module'], []).append(r['function'])
    for module, names in sorted(survivors.items(), key=lambda kv: -len(kv[1]))[:25]:
        print(f'  {module}: {len(names)} survived → {", ".join(names[:8])}'
              + (' …' if len(names) > 8 else ''))
    if counts['error']:
        print('collection/run errors (never counted as survived):')
        for r in results:
            if r['status'] == 'error':
                print(f"  {r['module']}::{r['function']} — {r['note']}")
    print(f'report: {report_path}')

    print('\n── git status --porcelain (final) ──')
    final = subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT,
                           capture_output=True, text=True, check=True).stdout
    print(final, end='')
    new_lines = set(final.splitlines()) - pre_existing
    mine = {line for line in new_lines
            if line.split(maxsplit=1)[-1].lstrip().startswith(('src/', 'tests/', 'pyproject.toml'))}
    others = new_lines - mine
    if mine:
        print('UNEXPECTED dirt in src/tests/pyproject (this run\'s blast radius):')
        for line in sorted(mine):
            print(f'  {line}')
    if others:
        print('concurrent-session entries outside this run\'s blast radius (NOT touched by '
              'this run, present in git status only):')
        for line in sorted(others):
            print(f'  {line}')


if __name__ == '__main__':
    main()
