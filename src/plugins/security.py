"""AST-guard + SHA-256 integrity for the plugin loader (F-3 remediation).

The plugin system executes arbitrary Python from ``{DB_DIR}/plugins`` at
startup. This module provides two layers of defense:

* ``scan_plugin_source`` — a static AST filter that refuses obviously
  malicious code (``__import__``/``eval``/``exec``/``compile``, process
  spawning, getattr escapes, file writes outside allowed roots) before the
  plugin is executed.
* ``sha256_file`` / ``compute_plugin_hashes`` — SHA-256 manifest used to
  detect plugin tampering between starts (``plugins_hashes`` in settings).

⚠ This is a *filter*, not a sandbox: obfuscated code can bypass it. Plugins
are trusted code. A full subprocess sandbox is a separate future plan.
"""

from __future__ import annotations

import ast
import hashlib
import os
from pathlib import Path

# ── Import allow-list ──────────────────────────────────────────────────────
# Stdlib modules a plugin may import. Deliberately EXCLUDED (RCE-adjacent,
# no legit plugin need): subprocess, ctypes, importlib, pkgutil, runpy, code,
# codeop, pty, resource, fcntl, mmap, multiprocessing, builtins, site, dis,
# marshal, pickle, shelve, sqlite3.
_STDLIB_ALLOW = frozenset({
    'abc', 'argparse', 'asyncio', 'base64', 'binascii', 'bisect', 'calendar',
    'collections', 'concurrent', 'contextlib', 'copy', 'csv', 'dataclasses',
    'datetime', 'decimal', 'enum', 'functools', 'getpass', 'glob', 'hashlib',
    'hmac', 'html', 'http', 'io', 'itertools', 'json', 'logging', 'math',
    'operator', 'os', 'pathlib', 'random', 're', 'secrets', 'shutil',
    'signal', 'socket', 'ssl', 'stat', 'string', 'struct', 'sys', 'tempfile',
    'textwrap', 'threading', 'time', 'traceback', 'types', 'typing',
    'unicodedata', 'urllib', 'uuid', 'warnings', 'weakref', 'xml', 'zipfile',
    'zlib',
})

# Third-party HTTP/parsing libs — the app itself uses httpx; the two shipped
# plugins import requests/bs4/flask (fact, 2026-08-30).
_THIRD_PARTY_ALLOW = frozenset({
    'requests', 'httpx', 'bs4', 'flask', 'PIL', 'lxml', 'aiohttp', 'yaml',
    'orjson', 'ujson', 'dateutil', 'tenacity', 'pydantic', 'fastapi',
})

# ── Hard-blocked call targets ─────────────────────────────────────────────
_BLOCKED_CALLS = frozenset({
    '__import__', 'eval', 'exec', 'compile',
    'os.system', 'os.popen',
    'os.spawnl', 'os.spawnle', 'os.spawnlp', 'os.spawnlpe',
    'os.spawnv', 'os.spawnve', 'os.spawnvp', 'os.spawnvpe',
    'os.execl', 'os.execle', 'os.execlp', 'os.execlpe',
    'os.execv', 'os.execve', 'os.execvp', 'os.execvpe',
    'os.startfile',
    'subprocess.run', 'subprocess.Popen', 'subprocess.call',
    'subprocess.check_call', 'subprocess.check_output',
    'subprocess.getoutput', 'subprocess.getstatusoutput',
    'subprocess.create_subprocess_exec', 'subprocess.create_subprocess_shell',
})

# getattr-escape attribute names (classic Python sandbox escapes).
_BLOCKED_ATTRS = frozenset({
    '__subclasses__', '__globals__', '__bases__', '__mro__', '__builtins__',
})

# Dangerous target names for getattr-second-argument: if the 2nd arg resolves
# to one of these at runtime, it could lead to RCE or destructive file ops.
_BLOCKED_GETATTR_VALUES = frozenset({
    'system', 'popen', 'startfile',
    'spawnl', 'spawnle', 'spawnlp', 'spawnlpe',
    'spawnv', 'spawnve', 'spawnvp', 'spawnvpe',
    'execl', 'execle', 'execlp', 'execlpe',
    'execv', 'execve', 'execvp', 'execvpe',
    '__import__', 'eval', 'exec', 'compile',
    'rmtree', 'copytree', 'remove', 'unlink', 'chmod', 'chown', 'symlink',
    'Popen', 'run', 'call', 'check_call', 'check_output',
    'getoutput', 'getstatusoutput',
})

# File-op call targets → path-containment check (literal paths only).
_FILE_OP_CALLS = frozenset({
    'open', 'os.open', 'os.remove', 'os.unlink', 'os.makedirs', 'os.rmdir',
    'os.removedirs', 'os.rename', 'os.replace', 'os.chmod', 'os.chown',
    'os.link', 'os.symlink', 'os.truncate', 'os.utime',
    'Path', 'pathlib.Path',
    'Path.open', 'Path.read_text', 'Path.read_bytes',
    'Path.write_text', 'Path.write_bytes', 'Path.unlink', 'Path.mkdir',
    'Path.rmdir', 'Path.rename', 'Path.replace', 'Path.touch', 'Path.chmod',
    'Path.symlink_to', 'Path.hardlink_to',
    'shutil.copy', 'shutil.copy2', 'shutil.copyfile', 'shutil.move',
    'shutil.rmtree', 'shutil.copytree',
})

# Leaf names that must never be from-imported (aligns with _BLOCKED_CALLS /
# _FILE_OP_CALLS): `from os import system` would otherwise bypass the call
# check — `system(...)` is a bare Name call, not in any block set.
_DANGEROUS_IMPORT_LEAVES = frozenset({
    '__import__', 'eval', 'exec', 'compile',
    'system', 'popen', 'startfile',
    'spawnl', 'spawnle', 'spawnlp', 'spawnlpe',
    'spawnv', 'spawnve', 'spawnvp', 'spawnvpe',
    'execl', 'execle', 'execlp', 'execlpe',
    'execv', 'execve', 'execvp', 'execvpe',
    'run', 'Popen', 'call', 'check_call', 'check_output',
    'getoutput', 'getstatusoutput',
    'create_subprocess_exec', 'create_subprocess_shell',
    'open', 'remove', 'unlink', 'makedirs', 'rmdir', 'removedirs',
    'rename', 'replace', 'chmod', 'chown', 'link', 'symlink',
    'truncate', 'utime',
    'copy', 'copy2', 'copyfile', 'move', 'rmtree', 'copytree',
    'read_text', 'read_bytes', 'write_text', 'write_bytes',
    'mkdir', 'touch', 'symlink_to', 'hardlink_to',
})


def _call_target(node: ast.AST, aliases: dict[str, str]) -> str:
    """Dotted name of a call/attribute chain, e.g. ``os.path.join``.

    Resolves the first segment through import aliases (``import os as o`` →
    ``o.system`` → ``os.system``).
    """
    if isinstance(node, ast.Name):
        return aliases.get(node.id, node.id)
    if isinstance(node, ast.Attribute):
        base = _call_target(node.value, aliases)
        return f'{base}.{node.attr}' if base else node.attr
    return ''


def _collect_constants(tree: ast.Module) -> dict[str, str]:
    """Module-level string constants (used to resolve file-op paths)."""
    constants: dict[str, str] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                constants[node.targets[0].id] = node.value.value
        elif (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Name)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            constants[node.target.id] = node.value.value
    return constants


def _collect_aliases(tree: ast.Module) -> dict[str, str]:
    """Import aliases (``import os as o`` → ``o`` → ``os``) for call resolution."""
    aliases: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.asname:
                    aliases[alias.asname] = alias.name
        elif isinstance(node, ast.ImportFrom):
            if node.level > 0 or node.module is None:
                continue
            for alias in node.names:
                if alias.asname:
                    aliases[alias.asname] = f'{node.module}.{alias.name}'
    return aliases


def _resolve_path_arg(node: ast.AST | None, constants: dict[str, str], aliases: dict[str, str]) -> str | None:
    """Resolve a path expression to a literal string, if statically possible."""
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        return constants.get(node.id)
    if isinstance(node, ast.Call):
        target = _call_target(node.func, aliases)
        if target == 'os.path.join':
            resolved: list[str] = []
            for arg in node.args:
                part = _resolve_path_arg(arg, constants, aliases)
                if part is None:
                    return None
                resolved.append(part)
            return os.path.join(*resolved)
        if target in ('Path', 'pathlib.Path') and node.args:
            return _resolve_path_arg(node.args[0], constants, aliases)
        return None
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Div):
        left = _resolve_path_arg(node.left, constants, aliases)
        right = _resolve_path_arg(node.right, constants, aliases)
        if left is not None and right is not None:
            return os.path.join(left, right)
        return None
    return None


def _file_op_path(node: ast.Call, constants: dict[str, str], aliases: dict[str, str]) -> str | None:
    """Path argument of a file-op call, if statically resolvable."""
    target = _call_target(node.func, aliases)
    if target in ('Path', 'pathlib.Path'):
        return _resolve_path_arg(node.args[0], constants, aliases) if node.args else None
    if target.startswith('Path.') or target.startswith('pathlib.Path.'):
        if isinstance(node.func, ast.Attribute):
            return _resolve_path_arg(node.func.value, constants, aliases)
        return None
    if node.args:
        return _resolve_path_arg(node.args[0], constants, aliases)
    return None


def _path_allowed(path: str, allowed_roots: list[Path]) -> bool:
    norm = os.path.abspath(os.path.realpath(path))
    for root in allowed_roots:
        root_str = str(root.resolve())
        if norm == root_str or norm.startswith(root_str + os.sep):
            return True
    return False


def _import_allowed(top: str, plugin_local_roots: frozenset[str]) -> bool:
    if top in _STDLIB_ALLOW or top in _THIRD_PARTY_ALLOW:
        return True
    return top in plugin_local_roots or top == 'plugins'


def _check_imports(tree: ast.Module, plugin_local_roots: frozenset[str]) -> list[str]:
    violations: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split('.')[0]
                if not _import_allowed(top, plugin_local_roots):
                    violations.append(f'import {alias.name} — не в allow-list')
        elif isinstance(node, ast.ImportFrom):
            if node.level > 0:
                continue  # относительный импорт — локальный для плагина
            if node.module is None:
                continue
            top = node.module.split('.')[0]
            if not _import_allowed(top, plugin_local_roots):
                violations.append(f'from {node.module} import ... — не в allow-list')
            else:
                for alias in node.names:
                    if alias.name in _DANGEROUS_IMPORT_LEAVES:
                        violations.append(f'from {node.module} import {alias.name} — запрещено (опасное имя)')
    return violations


def _check_attrs(tree: ast.Module) -> list[str]:
    violations: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and node.attr in _BLOCKED_ATTRS:
            violations.append(f'доступ к атрибуту {node.attr} запрещён (getattr-escape)')
    return violations


def _check_calls(
    tree: ast.Module,
    constants: dict[str, str],
    aliases: dict[str, str],
    allowed_roots: list[Path],
) -> tuple[list[str], list[str]]:
    hard: list[str] = []
    warnings: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        target = _call_target(node.func, aliases)
        if target in _BLOCKED_CALLS:
            hard.append(f'вызов {target}() запрещён')
            continue
        if target == 'getattr' and len(node.args) >= 2:
            arg = node.args[1]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                if arg.value in _BLOCKED_ATTRS:
                    hard.append(f'getattr({arg.value!r}) запрещён (getattr-escape)')
                    continue
                if arg.value in _BLOCKED_GETATTR_VALUES:
                    hard.append(f'getattr({arg.value!r}) запрещён (dangerous target)')
                    continue
            else:
                warnings.append('getattr() с динамическим 2-м аргументом — статически не проверена безопасность')
                continue
        if target in _FILE_OP_CALLS:
            path = _file_op_path(node, constants, aliases)
            if path is None:
                warnings.append(f'файловая операция {target}() с динамическим путём — статически не проверена')
            elif not _path_allowed(path, allowed_roots):
                hard.append(f'файловая операция {target}() вне разрешённых путей: {path}')
    return hard, warnings


def scan_plugin_source(
    source: str,
    filename: Path,
    allowed_roots: list[Path],
    plugin_local_roots: frozenset[str],
) -> tuple[list[str], list[str]]:
    """Static AST filter over plugin source.

    Returns ``(hard_violations, warnings)``. Hard violations refuse the
    plugin; warnings are logged but do not block (dynamic paths cannot be
    verified statically — this is a filter for obviously-malicious code,
    NOT a sandbox).
    """
    try:
        tree = ast.parse(source, filename=str(filename))
    except SyntaxError as exc:
        return [f'не удалось разобрать {filename.name}: {exc}'], []

    constants = _collect_constants(tree)
    aliases = _collect_aliases(tree)
    hard: list[str] = []
    warnings: list[str] = []

    hard.extend(_check_imports(tree, plugin_local_roots))
    hard.extend(_check_attrs(tree))
    call_hard, call_warnings = _check_calls(tree, constants, aliases, allowed_roots)
    hard.extend(call_hard)
    warnings.extend(call_warnings)
    return hard, warnings


def sha256_file(path: Path) -> str:
    """SHA-256 hex digest of a file (streamed, 64 KiB chunks)."""
    digest = hashlib.sha256()
    with open(path, 'rb') as fh:
        for chunk in iter(lambda: fh.read(65536), b''):
            digest.update(chunk)
    return digest.hexdigest()


def compute_plugin_hashes(plugin_dir: str | Path) -> dict[str, str]:
    """SHA-256 of every ``.py`` under the plugin folder (relative posix paths)."""
    root = Path(plugin_dir)
    return {
        py.relative_to(root).as_posix(): sha256_file(py)
        for py in sorted(root.rglob('*.py'))
    }
