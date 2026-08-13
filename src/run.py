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


def resolve_bind(cli_bind: str | None, settings: dict) -> str:
    """Bind-адрес для Granian: явный CLI --bind в приоритете, иначе из deployment.

    deployment == 'public' → 0.0.0.0 (доступ из локальной сети);
    иначе (включая отсутствие ключа) → 127.0.0.1 (локальный доступ).
    """
    if cli_bind:
        return cli_bind
    return '0.0.0.0' if settings.get('deployment') == 'public' else '127.0.0.1'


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

    if args.debug:
        from app.helpers import _set_log_level
        _set_log_level('debug')

    _ = args.workers  # ignored: single worker avoids shared-state sync overhead
    workers = 1

    if args.bind is None:
        from app.config import load_settings
        args.bind = resolve_bind(None, load_settings())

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
        log_access=args.debug,
    )
    server.serve()
