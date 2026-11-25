"""Comics routes package: CRUD + tags + metadata + single-file upload.

Экспорт: comics_router

The CBZ-import endpoint was removed with the comics creation wizard
(`ComicsWizardView.vue`) on 2026-11-25 — the wizard was its only consumer.

Module-level seams kept here for test monkeypatching (tests/test_comics_t21.py
patches `comics_module._settings` / `_COMICS_UPLOAD_MAX_BYTES` and reads
`_COMICS_IMAGE_EXTS`): the upload-file route plus `_secure_write_bytes` live in
THIS module so they resolve the patched names from `__init__` globals at
request time.
"""

import os
import uuid

from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import JSONResponse

from ...config import (
    _COMICS_UPLOAD_MAX_BYTES,
    _safe_media_path as _config_safe_media_path,
)
from ...logging_setup import get_logger
from ..admin import require_permission
from ...schemas import UploadResult
from ...services.trash import trash_file
from .common import (
    _COMICS_IMAGE_EXTS,
    _read_bounded,
    _sanitize_filename,
    _settings,
)
from .crud import router as _crud_router
from .metadata import router as _metadata_router
from .tags import router as _tags_router

log = get_logger(__name__)

comics_router = APIRouter()
comics_router.include_router(_crud_router)
comics_router.include_router(_tags_router)
comics_router.include_router(_metadata_router)


async def _secure_write_bytes(rel_path: str, data: bytes) -> str | None:
    """Write bytes to media_dir/rel_path with a _safe_media_path containment proof.

    Target is built from sanitized components, then proven to resolve inside
    media_dir via _safe_media_path AFTER writing (catches symlink/realpath escapes).
    Returns the absolute path, or None when containment cannot be proven.

    A failed proof does not unlink the file: it moves to `<media_dir>/.mv-trash/`
    via `services.trash`, and if even that refuses (the path is outside the media
    root, so there is nowhere legitimate to move it) the file is left alone.
    """
    settings = _settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return None
    root = os.path.realpath(media_dir)
    target = os.path.realpath(os.path.join(root, rel_path))
    if not target.startswith(root.rstrip(os.sep) + os.sep):
        return None
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, 'wb') as f:
        f.write(data)
    proven = _config_safe_media_path(target, settings, allow_restricted=True)
    if proven != target:
        await trash_file(target, reason='containment_failed', settings=settings)
        return None
    return target


@comics_router.post('/api/comics/upload-file', response_model=UploadResult)
async def api_comics_upload_file(
    file: UploadFile = File(...),
    user: dict = Depends(require_permission('comics-edit')),
):
    """Single-image upload for the comics editor (task 21A).

    Ext whitelist + hard size cap; traversal filenames neutralized to basename;
    write proven contained by _safe_media_path.
    """
    filename = file.filename or ''
    ext = os.path.splitext(filename)[1].lower()
    if ext not in _COMICS_IMAGE_EXTS:
        return JSONResponse(status_code=400, content={'error': 'disallowed_extension'})
    data = await _read_bounded(file, _COMICS_UPLOAD_MAX_BYTES)
    if len(data) > _COMICS_UPLOAD_MAX_BYTES:
        return JSONResponse(status_code=400, content={'error': 'file_too_large'})
    safe_name = _sanitize_filename(filename)
    stem = os.path.splitext(safe_name)[0]
    unique_name = f'{stem}_{uuid.uuid4().hex[:8]}{ext}'
    rel = f"{_settings().get('comics_dir', 'Comics')}/uploads/{unique_name}"
    abs_path = await _secure_write_bytes(rel, data)
    if abs_path is None:
        return JSONResponse(status_code=500, content={'error': 'write_failed'})
    log.info('[Comics] upload-file', rel=rel, count=len(data))
    return {'path': rel.replace(os.sep, '/'), 'name': safe_name}
