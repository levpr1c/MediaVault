"""Сторож миграции логирования: legacy-фасад ``log_*`` не возвращается.

До P3 ``src/app/helpers.py`` держал собственную стек-логирования: свой stdout-
хендлер, свой файловый, свой ``LOG_LEVEL`` и — главное — **никакого**
редактирования секретов. Именно оттуда ``require_auth`` писал целые cookie-словари,
а URL к Rule34 уходили с ``api_key=…`` внутри.

Фасад удалён, единственный стек — ``app.logging_setup``. Тест держит три
инварианта, как ``window.innerWidth`` держат фронтовые suite'ы:

1. ни один модуль ``src/`` не импортирует ``log_debug|log_info|log_warning|
   log_error|log_request`` из ``helpers``;
2. ни один модуль ``src/`` не ВЫЗЫВАЕТ эти имена (вызов без импорта — это
   NameError в ``except``, ровно та поломка, ради которой написан
   ``test_scan_markers_error_logging.py``);
3. ``app.helpers`` больше не отдаёт эти имена вовсе — второй вход в логирование
   не должен появиться даже для одного файла.

``_DEFERRED`` пуст: миграция завершена, семейство ``tagfetch_*`` переехало.
Добавлять сюда имя — значит снова заводить второй стек.
"""

import re
from pathlib import Path

_SRC = Path(__file__).resolve().parents[1] / 'src'

_LEGACY_NAMES = (
    'log_debug',
    'log_debug_green',
    'log_debug_red',
    'log_debug_cyan',
    'log_debug_yellow',
    'log_info',
    'log_info_green',
    'log_info_red',
    'log_info_cyan',
    'log_info_yellow',
    'log_warning',
    'log_error',
    'log_request',
)

_IMPORT_RE = re.compile(
    r'from\s+[\w.]*helpers\s+import\s+(?:\([^)]*\)|[^\n(]*)',
    re.DOTALL,
)
_CALL_RE = re.compile(
    r'\b(?:' + '|'.join(_LEGACY_NAMES) + r')\s*\('
)

#: ПУСТО и должно остаться пустым: последний потребитель фасада (tagfetch)
#: переехал на ``get_logger``. Список сохранён как форма запрета, а не как
#: разрешение — новая строка здесь означала бы «второй стек снова разрешён».
_DEFERRED: set[str] = set()


def _modules():
    return sorted(path for path in _SRC.rglob('*.py') if '__pycache__' not in path.parts)


def _relative(path: Path) -> str:
    return path.relative_to(_SRC).as_posix()


def _migrated():
    """Все модули ``src/``, кроме явно отложенных (сейчас — ни одного)."""
    return [path for path in _modules() if _relative(path) not in _DEFERRED]


def test_no_module_imports_the_legacy_log_family():
    """Фасад удалён: импорт любого ``log_*`` из helpers — регресс."""
    offenders = []
    for path in _migrated():
        for match in _IMPORT_RE.finditer(path.read_text(encoding='utf-8')):
            statement = match.group(0)
            if any(re.search(rf'\b{name}\b', statement) for name in _LEGACY_NAMES):
                offenders.append(f'{_relative(path)}: {statement.strip()}')
    assert not offenders, (
        'legacy log_* фасад снова импортируют (используйте app.logging_setup.get_logger):\n'
        + '\n'.join(offenders)
    )


def test_no_module_calls_the_legacy_log_family():
    """Вызов без импорта — NameError в обработчике, а не запись в лог."""
    offenders = []
    for path in _migrated():
        for lineno, line in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
            code = line.split('#', 1)[0]
            if _CALL_RE.search(code):
                offenders.append(f'{_relative(path)}:{lineno}: {line.strip()}')
    assert not offenders, (
        'legacy log_* всё ещё вызывается (используйте log = get_logger(__name__)):\n'
        + '\n'.join(offenders)
    )


def test_helpers_no_longer_exposes_the_legacy_log_family():
    """Shim удалён вместе с последним потребителем; второй вход запрещён.

    Раньше здесь стоял обратный тест: он падал, как только ``_DEFERRED``
    опустеет, и заставлял удалить shim. Список пуст, shim удалён, поэтому
    инвариант перевёрнут — имя, вернувшееся в ``app.helpers``, это регресс.
    """
    import app.helpers as helpers

    resurrected = [name for name in _LEGACY_NAMES if hasattr(helpers, name)]
    assert not resurrected, (
        'legacy shim снова в app/helpers.py — удалите его, единственный стек: '
        'app.logging_setup.get_logger\n' + '\n'.join(resurrected)
    )


def test_helpers_keeps_the_level_bridge():
    """``_set_log_level``/``LOG`` остаются: на них завязаны настройки и тесты."""
    import app.helpers as helpers

    assert callable(helpers._set_log_level)
    assert helpers.LOG.name == 'mediavault'
    assert helpers.LOG_LEVEL in ('info', 'warning', 'debug')
