#!/usr/bin/env python3
"""MediaVault — точка входа через FastAPI create_app() factory + Granian.

Usage:
    python run.py                  # address=0.0.0.0 port=5050
    python run.py --port 8080
    python run.py --debug          # debug-level логи
"""

import asyncio
import os
import sys

# Ensure src/ is on path so `from app import ...` works
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description='MediaVault')
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--debug', action='store_true',
                        help='Включает debug-level логи')
    args = parser.parse_args()

    if args.debug:
        from app.helpers import _set_log_level
        _set_log_level('info')

    from granian.server.embed import Server
    from granian.constants import Interfaces

    def app_factory():
        from app import create_app
        return create_app()

    server = Server(
        app_factory,
        address=args.bind,
        port=args.port,
        interface=Interfaces.ASGI,
        factory=True,
        log_level='debug' if args.debug else 'info',
    )
    asyncio.run(server.serve())
