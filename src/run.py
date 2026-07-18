#!/usr/bin/env python3
"""MediaVault — точка входа через FastAPI create_app() factory + uvicorn.

Usage:
    python run.py                  # host=0.0.0.0 port=5050
    python run.py --port 8080
    python run.py --debug
"""

import os
import sys

# Ensure src/ is on path so `from app import ...` works
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='MediaVault')
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--debug', action='store_true')
    args = parser.parse_args()

    import uvicorn
    uvicorn.run(
        'app:create_app',
        host=args.bind,
        port=args.port,
        factory=True,
        log_level='info' if not args.debug else 'debug',
        reload=args.debug,
    )
