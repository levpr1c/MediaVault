#!/usr/bin/env python3
"""MediaVault — точка входа через FastAPI create_app() + Granian.

Usage:
    python run.py                          # host=0.0.0.0 port=5050 workers=auto(cpu_count)
    python run.py --port 8080
    python run.py --workers 4
    python run.py --debug
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='MediaVault')
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--workers', type=int, default=0,
                        help='Количество воркеров (0=auto, os.cpu_count())')
    parser.add_argument('--debug', action='store_true',
                        help='Debug-логи + 1 воркер')
    args = parser.parse_args()

    if args.debug:
        from app.helpers import _set_log_level
        _set_log_level('info')

    workers = args.workers
    if workers == 0:
        import multiprocessing
        workers = multiprocessing.cpu_count()
    if args.debug:
        workers = 1  # debug = 1 воркер для простоты

    from granian.constants import Interfaces
    from granian.server import Server

    server = Server(
        'app:create_app',
        address=args.bind,
        port=args.port,
        workers=workers,
        interface=Interfaces.ASGI,
        factory=True,
        log_level='debug' if args.debug else 'info',
        log_access=args.debug,
    )
    server.serve()
