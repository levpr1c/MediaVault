"""Мелкие утилиты: логирование, безопасность путей.

Экспорт: log_debug, log_info, log_error, log_warning,
         log_debug_green, log_debug_red, log_debug_cyan, log_debug_yellow,
         log_info_green, log_info_red, log_info_cyan, log_info_yellow,
         log_request, _set_log_level, LOG, LOG_LEVEL, path_safety
"""

import logging
import logging.handlers
import os
import sys

# ── Логирование ──

LOG = logging.getLogger('mediavault')
_LOG_FORMAT = logging.Formatter(
    '%(asctime)s [MV] [%(levelname)s] %(message)s', datefmt='%H:%M:%S'
)
_LOG_SH = logging.StreamHandler(sys.stdout)
_LOG_SH.setFormatter(_LOG_FORMAT)
LOG.addHandler(_LOG_SH)

_LOG_DIR = os.path.expanduser('~/.local/share/MediaVault')
os.makedirs(_LOG_DIR, exist_ok=True)  # fresh systems: dir may not exist yet

try:
    _LOG_FH = logging.handlers.RotatingFileHandler(
        os.path.join(_LOG_DIR, 'mediavault.log'),
        maxBytes=5 * 1024 * 1024, backupCount=3
    )
    _LOG_FH.setFormatter(_LOG_FORMAT)
    LOG.addHandler(_LOG_FH)
except Exception:
    pass  # file logging is optional

LOG_LEVEL: str = 'info'  # 'info' | 'warning' | 'debug'

_ANSI_RESET = '\033[0m'
_ANSI_GREEN = '\033[92m'
_ANSI_RED = '\033[91m'
_ANSI_YELLOW = '\033[93m'
_ANSI_CYAN = '\033[96m'


def _set_log_level(level: str) -> None:
    """Устанавливает уровень логирования."""
    global LOG_LEVEL
    if level not in ('info', 'warning', 'debug'):
        level = 'info'
    LOG_LEVEL = level
    LOG.setLevel({
        'info': logging.INFO,
        'warning': logging.WARNING,
        'debug': logging.DEBUG
    }[level])


def log_debug(msg: str, *args: object) -> None:
    if LOG_LEVEL == 'debug':
        LOG.debug(msg, *args)


def log_debug_green(msg: str, *args: object) -> None:
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_GREEN + msg + _ANSI_RESET, *args)


def log_debug_red(msg: str, *args: object) -> None:
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_RED + msg + _ANSI_RESET, *args)


def log_debug_cyan(msg: str, *args: object) -> None:
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_CYAN + msg + _ANSI_RESET, *args)


def log_debug_yellow(msg: str, *args: object) -> None:
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_YELLOW + msg + _ANSI_RESET, *args)


def log_info(msg: str, *args: object) -> None:
    LOG.info(msg, *args)


def log_info_green(msg: str, *args: object) -> None:
    LOG.info(_ANSI_GREEN + msg + _ANSI_RESET, *args)


def log_info_red(msg: str, *args: object) -> None:
    LOG.info(_ANSI_RED + msg + _ANSI_RESET, *args)


def log_info_cyan(msg: str, *args: object) -> None:
    LOG.info(_ANSI_CYAN + msg + _ANSI_RESET, *args)


def log_info_yellow(msg: str, *args: object) -> None:
    LOG.info(_ANSI_YELLOW + msg + _ANSI_RESET, *args)


def log_error(msg: str, *args: object) -> None:
    LOG.error(msg, *args)


def log_warning(msg: str, *args: object) -> None:
    LOG.warning(msg, *args)


def log_request(method: str, path: str, query: str, status: int) -> None:
    full = path + ('?' + query if query else '')
    if status < 300:
        log_debug_green('%s %s → %d', method, full, status)
    elif status < 400:
        log_debug_cyan('%s %s → %d', method, full, status)
    elif status < 500:
        log_debug_yellow('%s %s → %d', method, full, status)
    else:
        log_debug_red('%s %s → %d', method, full, status)


# ── Безопасность путей ──

_RESTRICTED_FOLDERS = ['nhentai', 'comics']


def path_safety(path: str) -> str:
    """Нормализует путь: разрешает симлинки, приводит к абсолютному."""
    return os.path.abspath(os.path.realpath(path))


def is_restricted_path(path: str) -> bool:
    """Проверяет, не попадает ли путь в ограниченные папки (nhentai, comics)."""
    parts = path.replace('\\', '/').lower().split('/')
    return any(folder in parts for folder in _RESTRICTED_FOLDERS)
