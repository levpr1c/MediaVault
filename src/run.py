#!/usr/bin/env python3
"""MediaVault — точка входа через create_app() factory.

Usage:
    python run.py                  # host=0.0.0.0 port=5050
    python run.py --port 8080
    python run.py --debug
"""

import sys
import os

# Ensure src/ is on path so `from app import ...` works
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from app import create_app  # noqa: E402

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='MediaVault')
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--bind', default='0.0.0.0')
    parser.add_argument('--debug', action='store_true')
    args = parser.parse_args()

    application = create_app()
    application.run(host=args.bind, port=args.port, debug=args.debug)
