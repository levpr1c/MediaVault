#!/usr/bin/env python3
"""MediaVault — точка входа через FastAPI create_app() + Granian.

Usage:
    python run.py                          # host=127.0.0.1 port=5050 workers=auto(cpu_count)
    python run.py --port 8080
    python run.py --workers 4
    python run.py --debug
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from app.logging_setup import configure_structlog, get_logger  # noqa: E402 — needs sys.path above

# Процессоры (и редактирование секретов) включаются до первого сообщения:
# `acquire_instance_lock` пишет раньше, чем `setup_logging` ставит хендлеры.
configure_structlog()
log = get_logger(__name__)

# Held open for the process lifetime: closing it would release the lock.
_INSTANCE_LOCK_FD = None


def acquire_instance_lock(lock_path: str):
    """Take an exclusive, non-blocking lock so two servers never share one DB file.

    SQLite tolerates concurrent *cooperating* writers, but two independent
    Granian engines on the same file diverge in WAL state and readers start
    failing with ``file is not a database`` on every endpoint (gallery,
    categories, comics, metrics) until one writer exits. :5050 also allows
    SO_REUSEPORT co-bind, so the second process starts silently.

    Args:
        lock_path: path of the lock file (normally ``<DB_DIR>/.mediavault.lock``).

    Returns:
        Open file object holding the lock (keep referenced while serving),
        or None when fcntl is unavailable (non-POSIX platform → guard skipped).

    Raises:
        SystemExit(2): another live instance already holds the lock.
    """
    global _INSTANCE_LOCK_FD
    try:
        import fcntl
    except ImportError:
        return None
    _INSTANCE_LOCK_FD = open(lock_path, 'w')  # noqa: SIM115 — fd must stay open: close releases the lock
    try:
        fcntl.flock(_INSTANCE_LOCK_FD, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log.error(
            'server.lock_busy — another instance is already running; '
            'refusing a second server on the same database file',
            lock_path=lock_path,
        )
        raise SystemExit(2) from None
    _INSTANCE_LOCK_FD.write(str(os.getpid()))
    _INSTANCE_LOCK_FD.flush()
    return _INSTANCE_LOCK_FD


def resolve_bind(cli_bind: str | None, settings: dict) -> str:
    """Bind-адрес для Granian: явный CLI --bind в приоритете, иначе из deployment.

    deployment == 'public' → 0.0.0.0 (доступ из локальной сети);
    иначе (включая отсутствие ключа) → 127.0.0.1 (локальный доступ).
    """
    if cli_bind:
        return cli_bind
    # 0.0.0.0 принимается осознанно (решение владельца): это его собственная
    # LAN-установка, а `deployment == 'public'` — флаг, который он ставит сам;
    # дефолт остаётся 127.0.0.1.
    return '0.0.0.0' if settings.get('deployment') == 'public' else '127.0.0.1'  # nosec B104  # accepted: owner's LAN bind flag


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='MediaVault')
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--bind', default=None,
                        help='Адрес для биндинга. По умолчанию берётся из settings.json '
                             '(0.0.0.0 при deployment=public, иначе 127.0.0.1); '
                             '0.0.0.0 открывает доступ из локальной сети — '
                             'опасно при нуле пользователей: админ без пароля. '
                             'Явный --bind переопределяет settings.json')
    parser.add_argument('--workers', type=int, default=0,
                        help='Количество воркеров (0=auto, os.cpu_count())')
    parser.add_argument('--debug', action='store_true',
                        help='Debug-логи + 1 воркер')
    args = parser.parse_args()

    from app.logging_setup import granian_dictconfig, setup_logging

    # Единый конфиг до первого сообщения: файл + консоль, один формат.
    # --debug включает DEBUG для ВСЕХ процессов, включая воркер, который
    # импортирует app:create_app и никогда не исполняет этот блок.
    if args.debug:
        os.environ['MEDIAVAULT_LOG_LEVEL'] = 'debug'
    setup_logging('debug' if args.debug else None)

    _ = args.workers  # ignored: single worker avoids shared-state sync overhead
    workers = 1

    if args.bind is None:
        from app.config import load_settings
        args.bind = resolve_bind(None, load_settings())

    from app.config import _DB_DIR, _ensure_db_dir
    _ensure_db_dir()
    acquire_instance_lock(os.path.join(_DB_DIR, '.mediavault.lock'))

    from granian.constants import Interfaces
    from granian.log import LogLevels
    from granian.server import Server

    server = Server(
        'app:create_app',
        address=args.bind,
        port=args.port,
        workers=workers,
        interface=Interfaces.ASGI,
        factory=True,
        log_level=LogLevels.debug if args.debug else LogLevels.info,
        # Тот же словарь, что и у приложения: _granian и granian.access пишут
        # в те же хендлеры тем же форматом. Access-log самого Granian выключен —
        # приложение пишет свою строку http.request с request_id (P1).
        log_dictconfig=granian_dictconfig('debug' if args.debug else None),
        log_access=False,
    )
    server.serve()
