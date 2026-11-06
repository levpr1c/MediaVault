"""Comics routes package: CRUD + tags + metadata + upload/CBZ-import.

Экспорт: comics_router

Module-level seams kept here for test monkeypatching (tests/test_comics_t21.py
patches `comics_module._settings` / `_COMICS_UPLOAD_MAX_BYTES` / `_CBZ_*` and
reads `_COMICS_IMAGE_EXTS`): upload-file and import-cbz routes plus
`_secure_write_bytes` live in THIS module so they resolve the patched names
from `__init__` globals at request time.
"""

import io
import os
import uuid
import zipfile

from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import JSONResponse

from ...config import (
    _CBZ_MAX_ENTRIES,
    _CBZ_MAX_ENTRY_BYTES,
    _CBZ_MAX_TOTAL_BYTES,
    _COMICS_UPLOAD_MAX_BYTES,
    _safe_media_path as _config_safe_media_path,
)
from ...logging_setup import get_logger
from ..admin import require_permission
from ...schemas import ImportCbzResult, UploadResult
from ...services.trash import trash_file
from .common import (
    _COMICS_IMAGE_EXTS,
    _natural_key,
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


@comics_router.post('/api/comics/import-cbz', response_model=ImportCbzResult)
async def api_comics_import_cbz(
    file: UploadFile = File(...),
    user: dict = Depends(require_permission('comics-edit')),
):
    """Import a .cbz archive: extract whitelisted images into cbz-import/<stem>/.

    Security (task 21B): entry-count / total-uncompressed / per-entry caps;
    absolute paths, '..' segments and symlink entries reject the WHOLE archive;
    every write goes through _secure_write_bytes (_safe_media_path proof).
    """
    filename = file.filename or ''
    if os.path.splitext(filename)[1].lower() != '.cbz':
        return JSONResponse(status_code=400, content={'error': 'not_a_cbz'})
    data = await _read_bounded(file, _CBZ_MAX_TOTAL_BYTES)
    if len(data) > _CBZ_MAX_TOTAL_BYTES:
        return JSONResponse(status_code=400, content={'error': 'archive_too_large'})
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        return JSONResponse(status_code=400, content={'error': 'bad_archive'})

    paths: list[str] = []
    with zf:
        entries = [i for i in zf.infolist() if not i.is_dir()]
        if len(entries) > _CBZ_MAX_ENTRIES:
            return JSONResponse(status_code=400, content={'error': 'too_many_entries'})
        if sum(i.file_size for i in entries) > _CBZ_MAX_TOTAL_BYTES:
            return JSONResponse(status_code=400, content={'error': 'archive_too_large'})
        for info in entries:
            if info.file_size > _CBZ_MAX_ENTRY_BYTES:
                return JSONResponse(status_code=400, content={'error': 'entry_too_large'})
            parts = info.filename.replace('\\', '/').split('/')
            if info.filename.startswith(('/', '\\')) or (len(parts[0]) == 2 and parts[0][1] == ':'):
                return JSONResponse(status_code=400, content={'error': 'unsafe_entry'})
            if '..' in parts or not parts[-1]:
                return JSONResponse(status_code=400, content={'error': 'unsafe_entry'})
            if (info.external_attr >> 16) & 0o170000 == 0o120000:  # S_IFLNK
                return JSONResponse(status_code=400, content={'error': 'symlink_entry'})
        images = sorted(
            (i for i in entries if os.path.splitext(i.filename)[1].lower() in _COMICS_IMAGE_EXTS),
            key=lambda i: _natural_key(i.filename),
        )
        stem = os.path.splitext(_sanitize_filename(filename))[0] or 'cbz'
        for info in images:
            payload = zf.read(info)
            rel = f"cbz-import/{stem}/{info.filename.replace(chr(92), '/')}"
            abs_path = await _secure_write_bytes(rel, payload)
            if abs_path is None:
                return JSONResponse(status_code=500, content={'error': 'write_failed'})
            paths.append(rel.replace(os.sep, '/'))
    log.info('[Comics] import-cbz: → pages', filename=filename, count=len(paths))
    return {'paths': paths}