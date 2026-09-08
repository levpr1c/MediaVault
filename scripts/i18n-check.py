#!/usr/bin/env python3
"""i18n drift report: backend LOCALE (src/app/i18n.py) vs vue-i18n (static/vue/src/i18n/locales/*.json).

The two systems use different key conventions (flat camelCase vs nested
namespaces) and are synced MANUALLY — so this is a report, not a gate:
it lists normalized mismatches for human review. Exit 0 always.
"""
import ast
import json
import sys


def norm(s: str) -> str:
    return ''.join(c.lower() for c in s if c.isalnum())


def flat(d: dict, prefix: str = '') -> dict:
    out = {}
    for k, v in d.items():
        key = f'{prefix}.{k}' if prefix else k
        if isinstance(v, dict):
            out.update(flat(v, key))
        else:
            out[key] = v
    return out


def main() -> None:
    tree = ast.parse(open('src/app/i18n.py').read())
    locale = None
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and getattr(node.targets[0], 'id', '') == 'LOCALE':
            locale = ast.literal_eval(node.value)
            break
    if not locale:
        print('LOCALE dict not found', file=sys.stderr)
        return
    be = set(locale['en'].keys())
    fe = flat(json.load(open('static/vue/src/i18n/locales/en.json')))
    feset = {norm(k) for k in fe}
    beset = {norm(k) for k in be}
    be_only = sorted(k for k in be if norm(k) not in feset)
    fe_only = sorted(k for k in fe if norm(k) not in beset)
    print(f'backend keys: {len(be)}, frontend leaves: {len(fe)}')
    print(f'backend-only (no normalized frontend match): {len(be_only)}')
    for k in be_only:
        print(f'  - {k}')
    print(f'frontend-only (no normalized backend match): {len(fe_only)}')
    for k in sorted(fe_only)[:30]:
        print(f'  + {k}')
    if len(fe_only) > 30:
        print(f'  ... and {len(fe_only) - 30} more')


if __name__ == '__main__':
    main()
