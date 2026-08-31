"""Comics shared seams: settings/safe-path wrappers, filename helpers, upload caps.

Экспорт: _settings, _safe_media_path, _COMICS_IMAGE_EXTS, _sanitize_filename,
_natural_key, _read_bounded
"""

import os
import re

from fastapi import UploadFile

from ...config import _safe_media_path as _config_safe_media_path
from ...config import load_settings


def _settings():
    return load_settings()


def _safe_media_path(requested_path, allow_restricted=False):
    return _config_safe_media_path(requested_path, load_settings(), allow_restricted=allow_restricted)


_COMICS_IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.gif'}


def _sanitize_filename(name: str) -> str:
    """Strip directory components from a client-supplied filename (traversal neutralizer)."""
    base = os.path.basename(name.replace('\\', '/')).strip().lstrip('.')
    return base or 'upload'


def _natural_key(s: str) -> list[str | int]:
    """Natural sort key: digit runs compare numerically ('p2' < 'p10')."""
    return [int(c) if c.isdigit() else c.lower() for c in re.split(r'(\d+)', s)]


async def _read_bounded(file: UploadFile, cap: int) -> bytes:
    """Read an UploadFile with a hard byte cap (bounded memory)."""
    chunks: list[bytes] = []
    remaining = cap + 1
    while remaining > 0:
        chunk = await file.read(min(65536, remaining))
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    await file.close()
    return b''.join(chunks)