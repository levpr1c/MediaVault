"""Единая настройка логирования MediaVault.

Экспорт: setup_logging, granian_dictconfig, configure_structlog, get_logger,
         set_level, get_level, DEFAULT_LOG_FILE

Правила, которые здесь закреплены:

* **одно место** в приложении вызывает ``logging.config.dictConfig`` — этот модуль;
  Granian получает тот же словарь через ``Server(log_dictconfig=...)``;
* **один формат** строки для всех источников (приложение, Granian, httpx, фон):
  ``2026-10-25 21:14:03.512 INFO  mediavault.http  http.request  method=GET status=200``;
  в консоли нет даты и есть цвет, в файле есть дата и нет цвета;
* **уровень ставится на хендлерах**, поэтому смена уровня из настроек действует
  на все логгеры сразу и без перезапуска;
* **ничего не делается на импорте**: ни каталогов, ни хендлеров, ни ``dictConfig``.

Стиль вызова (единственный разрешённый в новом коде)::

    from app.logging_setup import get_logger

    log = get_logger(__name__)
    log.info('thumbnail.generated', path=rel, bytes=size, duration_ms=12)
    log.error('download.failed', url=url, exc_info=True)
"""

from __future__ import annotations

import logging
import logging.config
import os
import re
import sys
from typing import Any

import structlog
from structlog.dev import Column, ConsoleRenderer, KeyValueColumnFormatter

__all__ = [
    'DEFAULT_LOG_DIR',
    'DEFAULT_LOG_FILE',
    'configure_structlog',
    'get_level',
    'get_logger',
    'granian_dictconfig',
    'set_level',
    'setup_logging',
]

# ── Куда пишем ───────────────────────────────────────────────────────────────

DEFAULT_LOG_DIR = os.path.join('~', '.local', 'share', 'MediaVault')
DEFAULT_LOG_FILE = os.path.join(DEFAULT_LOG_DIR, 'mediavault.log')

_MAX_BYTES = 5 * 1024 * 1024
_BACKUP_COUNT = 5
_ENCODING = 'utf-8'

#: Строка ``MEDIAVAULT_LOG_FILE``: пустая → только консоль, путь → файл.
_LOG_FILE_ENV = 'MEDIAVAULT_LOG_FILE'
#: ``MEDIAVAULT_LOGGING=off`` полностью отключает переконфигурацию (тесты).
_LOGGING_ENV = 'MEDIAVAULT_LOGGING'

# ── Уровни ───────────────────────────────────────────────────────────────────

_LEVELS: dict[str, int] = {
    'debug': logging.DEBUG,
    'info': logging.INFO,
    'warning': logging.WARNING,
    'error': logging.ERROR,
    'critical': logging.CRITICAL,
}

#: Логгеры, которые получают наши хендлеры и не наследуют чужие.
_OWN_LOGGERS = ('mediavault', '_granian', 'granian.access', 'granian.error')

#: Шумные библиотеки: их DEBUG — это тела ответов и SQL, а не наши события.
_QUIET_LOGGERS = ('httpx', 'httpcore', 'asyncio', 'sqlalchemy.engine')

# ── Секреты ──────────────────────────────────────────────────────────────────

_SECRET_KEYS = frozenset({
    'api_key', 'apikey', 'api-key', 'user_id', 'userid', 'key', 'token',
    'access_token', 'refresh_token', 'password', 'passwd', 'secret',
    'authorization', 'cookie', 'set-cookie',
    # E-Hentai's compound `gid:token` handle: the numeric half is safe, the token
    # half is a credential. The call site logs the gid alone; this key keeps a
    # future call site from putting the whole pair into a log line.
    'gid_token',
})

_SECRET_RE = re.compile(
    r'(?i)\b(api[_-]?key|apikey|user[_-]?id|token|access[_-]?token|password|secret)=([^&\s"\']+)'
)

_UNSET = object()

# ── Процессоры structlog ─────────────────────────────────────────────────────


def redact_secrets(logger: Any, method_name: str, event_dict: dict) -> dict:
    """Вырезать секреты из события до того, как оно попадёт в любой приёмник.

    Две линии защиты: ключ события из списка и значение-строка, внутри которой
    есть ``api_key=…``/``token=…`` (Rule34 и Danbooru кладут ключи в query-строку).
    """
    for key in list(event_dict):
        if key.lower() in _SECRET_KEYS:
            event_dict[key] = '***'

    for key, value in list(event_dict.items()):
        if isinstance(value, str) and '=' in value:
            event_dict[key] = _SECRET_RE.sub(lambda m: f'{m.group(1)}=***', value)

    return event_dict


def _truncate_timestamp(logger: Any, method_name: str, event_dict: dict) -> dict:
    """Оставить в отметке времени миллисекунды: ``…:03.512`` вместо шести цифр."""
    ts = event_dict.get('timestamp')
    if isinstance(ts, str) and len(ts) > 23:
        event_dict['timestamp'] = ts[:23]
    return event_dict


def _strip_date(logger: Any, method_name: str, event_dict: dict) -> dict:
    """В консоли дата не нужна — только время."""
    ts = event_dict.get('timestamp')
    if isinstance(ts, str) and len(ts) >= 19:
        event_dict['timestamp'] = ts[11:]
    return event_dict


class _LevelColumn:
    """Колонка уровня: ``INFO`` без скобок, с цветом и выравниванием."""

    def __init__(self, styles: Any, width: int = 7) -> None:
        self._width = width
        self._reset = styles.reset
        self._styles = {
            'critical': styles.level_critical,
            'exception': styles.level_exception,
            'error': styles.level_error,
            'warning': styles.level_warn,
            'warn': styles.level_warn,
            'info': styles.level_info,
            'debug': styles.level_debug,
            'notset': styles.level_notset,
        }

    def __call__(self, key: str, value: object) -> str:
        text = str(value).upper().ljust(self._width)
        style = self._styles.get(str(value).lower(), '')
        if not style:
            return text
        return f'{style}{text}{self._reset}'


def _columns(styles: Any) -> list[Column]:
    """Фиксированный порядок колонок: время, уровень, логгер, событие, поля."""
    return [
        Column(
            'timestamp',
            KeyValueColumnFormatter(None, styles.timestamp, styles.reset, str, postfix=' '),
        ),
        Column('level', _LevelColumn(styles)),
        Column(
            'logger',
            KeyValueColumnFormatter(None, styles.logger_name, styles.reset, str, postfix=' '),
        ),
        Column(
            'event',
            KeyValueColumnFormatter(None, styles.bright, styles.reset, str, postfix=' '),
        ),
        Column(
            '',
            KeyValueColumnFormatter(styles.kv_key, styles.kv_value, styles.reset, str),
        ),
    ]


def _stdout_supports_color() -> bool:
    if os.environ.get('NO_COLOR'):
        return False
    if os.environ.get('FORCE_COLOR'):
        return True
    stream = sys.stdout
    return bool(getattr(stream, 'isatty', lambda: False)())


def _foreign_pre_chain() -> list[Any]:
    """Процессоры для записей, пришедших из обычного ``logging``.

    Через эту цепочку идут строки Granian, httpx, sqlalchemy и (до P3)
    адаптер ``helpers.py`` — они получают те же поля, что и structlog-события.
    """
    return [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.PositionalArgumentsFormatter(),
        structlog.processors.TimeStamper(fmt='%Y-%m-%d %H:%M:%S.%f', utc=False),
        _truncate_timestamp,
        redact_secrets,
    ]


def _make_processor_formatter(file_mode: bool) -> Any:
    """Собрать ``ProcessorFormatter`` для консоли или файла."""
    from structlog.stdlib import ProcessorFormatter

    colors = False if file_mode else _stdout_supports_color()
    styles = ConsoleRenderer.get_default_column_styles(colors)
    renderer = ConsoleRenderer(columns=_columns(styles), sort_keys=False)

    processors: list[Any] = [ProcessorFormatter.remove_processors_meta]
    if not file_mode:
        processors.append(_strip_date)
    processors.append(renderer)

    return ProcessorFormatter(
        processors=processors,
        foreign_pre_chain=_foreign_pre_chain(),
    )


def _make_console_formatter() -> Any:
    return _make_processor_formatter(file_mode=False)


def _make_file_formatter() -> Any:
    return _make_processor_formatter(file_mode=True)


def configure_structlog() -> None:
    """Глобальная конфигурация structlog: всё уходит в stdlib-запись.

    Идемпотентна и НЕ трогает хендлеры. Вызывается из ``setup_logging`` и из
    ``create_app``: без неё ``get_logger`` отдаёт дефолтный structlog-принтер,
    который пишет в stdout мимо ``redact_secrets`` и мимо файла — то есть
    первый же секрет в событии утёк бы открытым текстом.
    """
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.stdlib.add_log_level,
            structlog.stdlib.add_logger_name,
            structlog.stdlib.PositionalArgumentsFormatter(),
            structlog.processors.TimeStamper(fmt='%Y-%m-%d %H:%M:%S.%f', utc=False),
            _truncate_timestamp,
            redact_secrets,
            structlog.processors.StackInfoRenderer(),
            structlog.dev.set_exc_info,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        wrapper_class=structlog.stdlib.BoundLogger,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )


# ── Имена логгеров ───────────────────────────────────────────────────────────


def _logger_name(name: str | None) -> str:
    """Привести ``__name__`` к общему префиксу ``mediavault``.

    ``app.routes.media`` → ``mediavault.routes.media``, ``backends.api_raw`` →
    ``mediavault.backends.api_raw``. Так все логгеры висят на одной ветке,
    а ``grep mediavault.fetch`` находит всю работу с сайтами.
    """
    if not name:
        return 'mediavault'
    if name == 'mediavault' or name.startswith('mediavault.'):
        return name
    if name == 'app':
        return 'mediavault'
    if name.startswith('app.'):
        return 'mediavault.' + name[len('app.'):]
    return 'mediavault.' + name


def get_logger(name: str | None = None) -> Any:
    """Получить structlog-логгер приложения: ``log = get_logger(__name__)``."""
    return structlog.get_logger(_logger_name(name))


# ── Уровень ──────────────────────────────────────────────────────────────────


def _resolve_level(level: str | int | None) -> tuple[str, int]:
    if isinstance(level, int):
        for name, value in _LEVELS.items():
            if value == level:
                return name, value
        return 'info', logging.INFO
    name = (level or os.environ.get('MEDIAVAULT_LOG_LEVEL') or 'info').strip().lower()
    if name == 'warn':
        name = 'warning'
    if name not in _LEVELS:
        name = 'info'
    return name, _LEVELS[name]


def _own_handlers() -> list[logging.Handler]:
    """Хендлеры, созданные нашим конфигом (по имени ``console``/``file``)."""
    found: list[logging.Handler] = []
    seen: set[int] = set()
    for logger_name in _OWN_LOGGERS:
        for handler in logging.getLogger(logger_name).handlers:
            if id(handler) in seen:
                continue
            seen.add(id(handler))
            if getattr(handler, 'name', '') in ('console', 'file'):
                found.append(handler)
    return found


def set_level(level: str | int | None) -> str:
    """Сменить уровень на хендлерах (без перезапуска и без ``dictConfig``)."""
    name, value = _resolve_level(level)
    handlers = _own_handlers()
    for handler in handlers:
        handler.setLevel(value)
    if not handlers:
        # Конфиг ещё не применялся — запоминаем для ближайшего setup_logging.
        os.environ['MEDIAVAULT_LOG_LEVEL'] = name
    return name


def get_level() -> str:
    """Текущий уровень (по консольному хендлеру)."""
    for handler in _own_handlers():
        if getattr(handler, 'name', '') == 'console':
            for name, value in _LEVELS.items():
                if value == handler.level:
                    return name
    return (os.environ.get('MEDIAVAULT_LOG_LEVEL') or 'info').lower()


# ── Сборка конфига ───────────────────────────────────────────────────────────


def _resolve_log_file(log_file: str | None | object) -> str | None:
    """Куда писать файл. Пустая строка/``None`` → только консоль."""
    if log_file is not _UNSET:
        value = log_file
    elif _LOG_FILE_ENV in os.environ:
        value = os.environ[_LOG_FILE_ENV]
    else:
        value = DEFAULT_LOG_FILE

    if value is None or value == '':
        return None
    return os.path.expanduser(str(value))


def _build_config(level_name: str, level_value: int, log_file: str | None) -> dict[str, Any]:
    handlers: dict[str, Any] = {
        'console': {
            'class': 'logging.StreamHandler',
            'stream': 'ext://sys.stdout',
            'formatter': 'console',
            'level': level_value,
        },
    }
    logger_handlers = ['console']

    if log_file:
        directory = os.path.dirname(log_file)
        if directory:
            os.makedirs(directory, exist_ok=True)
        handlers['file'] = {
            'class': 'logging.handlers.RotatingFileHandler',
            'filename': log_file,
            'maxBytes': _MAX_BYTES,
            'backupCount': _BACKUP_COUNT,
            'encoding': _ENCODING,
            'formatter': 'file',
            'level': level_value,
        }
        logger_handlers.append('file')

    loggers: dict[str, Any] = {
        'mediavault': {
            'handlers': logger_handlers,
            'level': logging.DEBUG,
            'propagate': True,
        },
        '_granian': {
            'handlers': logger_handlers,
            'level': logging.INFO,
            'propagate': False,
        },
        'granian.access': {
            'handlers': logger_handlers,
            'level': logging.INFO,
            'propagate': False,
        },
        'granian.error': {
            'handlers': logger_handlers,
            'level': logging.WARNING,
            'propagate': False,
        },
    }
    for name in _QUIET_LOGGERS:
        loggers[name] = {'level': logging.WARNING}

    return {
        'version': 1,
        'disable_existing_loggers': False,
        'formatters': {
            'console': {'()': 'app.logging_setup._make_console_formatter'},
            'file': {'()': 'app.logging_setup._make_file_formatter'},
        },
        'handlers': handlers,
        'loggers': loggers,
    }


def setup_logging(level: str | int | None = None, log_file: str | None | object = _UNSET) -> str:
    """Применить единый конфиг логирования. Возвращает имя уровня.

    Вызывается дважды за старт: из ``run.py`` (до создания Granian) и из
    ``create_app`` (в процессе-воркере). Оба вызова дают один и тот же словарь,
    поэтому повторное применение ничего не меняет, кроме переоткрытия файла.

    ``MEDIAVAULT_LOGGING=off`` отключает переконфигурацию целиком (используется
    в тестах, чтобы не перетирать хендлеры pytest).
    """
    level_name, level_value = _resolve_level(level)

    # structlog → stdlib-запись настраивается всегда, даже когда хендлеры
    # трогать запрещено: иначе под тестами log.info уйдёт в stdout мимо
    # logging, и caplog не увидит ни одной записи.
    configure_structlog()

    if os.environ.get(_LOGGING_ENV, '').strip().lower() in ('off', '0', 'false', 'no'):
        return get_level()

    path = _resolve_log_file(log_file)

    try:
        logging.config.dictConfig(_build_config(level_name, level_value, path))
    except Exception as exc:  # noqa: BLE001 — файл недоступен, но сервер должен подняться
        logging.config.dictConfig(_build_config(level_name, level_value, None))
        logging.getLogger('mediavault').warning(
            'log.file_disabled path=%s error=%s', path, exc,
        )

    return level_name


def granian_dictconfig(level: str | int | None = None) -> dict[str, Any]:
    """Тот же словарь для ``granian.Server(log_dictconfig=...)``.

    Granian применяет его в ``Server.__init__`` через ``dictConfig``, поэтому
    ``_granian`` и ``granian.access`` обязаны быть перечислены здесь же —
    иначе сервер потеряет наши хендлеры.
    """
    level_name, level_value = _resolve_level(level)
    return _build_config(level_name, level_value, _resolve_log_file(_UNSET))
