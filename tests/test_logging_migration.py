"""Сторож миграции логирования: legacy-фасад ``log_*`` не возвращается.

До P3 ``src/app/helpers.py`` держал собственную стек-логирования: свой stdout-
хендлер, свой файловый, свой ``LOG_LEVEL`` и — главное — **никакого**
редактирования секретов. Именно оттуда ``require_auth`` писал целые cookie-словари,
а URL к Rule34 уходили с ``api_key=…`` внутри.

Фасад удалён, единственный стек — ``app.logging_setup``. Тест держит два
инварианта, как ``window.innerWidth`` держат фронтовые suite'ы:

1. ни один модуль ``src/`` не импортирует ``log_debug|log_info|log_warning|
   log_error|log_request`` из ``helpers``;
2. ни один модуль ``src/`` не ВЫЗЫВАЕТ эти имена (вызов без импорта — это
   NameError в ``except``, ровно та поломка, ради которой написан
   ``test_scan_markers_error_logging.py``).

Исключение — семейство ``tagfetch_*``: его мигрирует отдельная ветка, поэтому
файлы перечислены явно. Список должен только сокращаться.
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

#: Долг другой ветки (tagfetch-фича). Каждая строка должна исчезнуть вместе
#: с её миграцией; добавлять сюда новое — значит снова заводить второй стек.
_DEFERRED = {
    'app/routes/tagfetch.py',
    'app/routes/tagfetch_comics.py',
    'app/services/tagfetch_helpers.py',
    'app/services/tagfetch_ops.py',
    'app/services/tagfetch_save.py',
    'app/services/tagfetch_scan.py',
    'app/tasks/tagfetch_comics.py',
    'app/tasks/tagfetch_comics_enrich.py',
    'app/tasks/tagfetch_gallery.py',
    'app/tasks/tagfetch_retry.py',
}


def _modules():
    return sorted(path for path in _SRC.rglob('*.py') if '__pycache__' not in path.parts)


def _relative(path: Path) -> str:
    return path.relative_to(_SRC).as_posix()


def _deferred_modules():
    return [path for path in _modules() if _relative(path) in _DEFERRED]


def _migrated():
    """Модули, которые обязаны быть уже переведены (shim и tagfetch — нет)."""
    return [
        path for path in _modules()
        if _relative(path) not in _DEFERRED and _relative(path) != 'app/helpers.py'
    ]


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


def test_helpers_keeps_a_shim_only_because_the_tagfetch_family_still_calls_it():
    """Shim не должен пережить своего последнего потребителя.

    Как только ``_DEFERRED`` опустеет (tagfetch переехал), этот тест упадёт и
    заставит удалить блок «legacy shim» из ``app/helpers.py`` — иначе в проекте
    останется второй вход в логирование без причины.
    """
    import app.helpers as helpers

    still_used = any(
        hasattr(helpers, name)
        for name in _LEGACY_NAMES
        if any(name in path.read_text(encoding='utf-8') for path in _deferred_modules())
    )
    assert still_used, (
        'в _DEFERRED больше нет потребителей shim — удалите блок «legacy shim» '
        'из src/app/helpers.py и этот тест'
    )


def test_helpers_keeps_the_level_bridge():
    """``_set_log_level``/``LOG`` остаются: на них завязаны настройки и тесты."""
    import app.helpers as helpers

    assert callable(helpers._set_log_level)
    assert helpers.LOG.name == 'mediavault'
    assert helpers.LOG_LEVEL in ('info', 'warning', 'debug')
