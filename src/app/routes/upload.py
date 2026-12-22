"""Upload one file into the media library.

Экспорт: upload_router

`POST /api/admin/upload` — multipart `file` plus an optional `folder`. This is the
backend half of the gallery's «добавить файл в библиотеку» flow: the reader picks
a file from the phone/desktop, it lands inside the media root, gets a `files` row
through the SAME indexing path a download uses, and then the UI copies tags from
a source search onto that row (`POST /api/save_file`, which already exists).

WHY A NEW MODULE AND NOT A FUNCTION IN `admin.py`. The endpoint is not an admin
operation: it is a library write, and `admin.py` is the users/permissions/scan
router. The only thing it borrows from there is the permission gate.

NO SECOND WRITE PATH. The bytes go through one atomic `os.replace` after a
containment proof against `media_dir`, and the row goes through
`services.download_post.index_download` — the same function every downloaded
original uses. A second indexer would be a second definition of `folder_type`,
dimensions and `files.tags`.
"""

import os
import uuid

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse

from .. import state as app_state
from ..config import _MEDIA_EXTS, _safe_media_path, is_restricted_path
from ..logging_setup import get_logger
from ..routes.admin import require_permission
from ..schemas import LibraryUploadResult, SaveFileResult
from ..services.download_post import index_download
from ..services.tagfetch_save import save_file

upload_router = APIRouter()

log = get_logger(__name__)

# One media file, not a library archive. The cap is enforced WHILE STREAMING (a
# 2 GiB upload must not be read into RAM first), which is why it cannot be the
# same 20 MiB single-image cap comics uses — videos legitimately exceed it.
_MAX_UPLOAD_BYTES = 512 * 1024 * 1024
_CHUNK = 1 << 16


def _sanitize_folder(raw: str) -> str | None:
    """Resolve a client-supplied subfolder to safe, relative path components.

    Returns `''` for the root, a `/`-joined relative path, or `None` when the
    value cannot be trusted. `..` and dot-directories are refused rather than
    normalized away: a caller that sends `a/../b` is not describing a folder,
    and quietly turning it into `b` would make the containment proof the only
    thing standing between the request and the filesystem.

    `is_restricted_path` refuses `comics` and `nhentai` — those trees are owned
    by the comics reader and the source downloader, and an upload dropping rows
    inside them would appear as comic pages.
    """
    parts = [p for p in str(raw).replace('\\', '/').split('/') if p not in ('', '.')]
    if len(parts) > 8:
        return None
    for part in parts:
        if part == '..' or part.startswith('.') or part.startswith('-'):
            return None
        if any(ch in part for ch in ('\x00', ':', '*', '?', '"', '<', '>', '|')):
            return None
        if is_restricted_path(part):
            return None
    return '/'.join(parts)


def _sanitize_filename(raw: str) -> str | None:
    """Strip every directory component and keep a writable basename.

    Same neutralizer as the comics upload (`routes/comics/common.py:27`), plus a
    refusal on characters that are not portable in a filename. The stem is never
    trusted for uniqueness — see `_unique_target`.
    """
    base = os.path.basename(str(raw).replace('\\', '/')).strip().lstrip('.')
    if not base:
        return None
    if any(ch in base for ch in ('\x00', ':', '*', '?', '"', '<', '>', '|')):
        return None
    return base


def _unique_target(directory: str, name: str) -> str:
    """`name`, or `stem_<8hex>.ext` when `name` is already taken.

    A second `photo.jpg` must not overwrite the first one: the reader asked to
    ADD a file, and silently replacing a library row's bytes is data loss that no
    confirmation could repair. The suffix is short and stable so the filename
    stays readable in the wall's tile title.
    """
    target = os.path.join(directory, name)
    if not os.path.exists(target):
        return target
    stem, ext = os.path.splitext(name)
    return os.path.join(directory, f'{stem}_{uuid.uuid4().hex[:8]}{ext}')


async def _stream_to_tmp(file: UploadFile, tmp_path: str) -> int | None:
    """Stream the upload to `tmp_path` under `_MAX_UPLOAD_BYTES`.

    Returns the byte count, or `None` when the cap was crossed. The partial file
    is removed by the caller on both failure paths, so a refused upload leaves
    nothing behind.
    """
    written = 0
    with open(tmp_path, 'wb') as out:
        while True:
            chunk = await file.read(_CHUNK)
            if not chunk:
                break
            written += len(chunk)
            if written > _MAX_UPLOAD_BYTES:
                return None
            out.write(chunk)
    return written


@upload_router.post('/api/admin/upload', response_model=LibraryUploadResult)
async def api_upload_to_library(
    file: UploadFile = File(...),
    folder: str = Form(''),
    user: dict = Depends(require_permission('download')),
):
    """Add one uploaded file to the media library and index it.

    Гейт: `download` — the permission that means "this account may put bytes into
    the library" (god/admin/moderator by default; a plain `user` lacks it, as it
    lacks the downloader for the same reason).

    Order of checks is deliberate: the cheap refusals (extension, folder, name)
    run BEFORE a byte is read, and the containment proof runs after the write
    because `_safe_media_path` resolves the realpath on disk — that is what
    catches a symlink planted between the check and the write.
    """
    filename = _sanitize_filename(file.filename or '')
    if filename is None:
        return JSONResponse(status_code=400, content={'error': 'invalid_filename'})

    ext = os.path.splitext(filename)[1].lower()
    if ext not in _MEDIA_EXTS:
        return JSONResponse(status_code=400, content={'error': 'disallowed_extension'})

    settings = app_state.settings
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return JSONResponse(status_code=400, content={'error': 'media_dir_not_set'})

    subfolder = _sanitize_folder(folder)
    if subfolder is None:
        return JSONResponse(status_code=400, content={'error': 'invalid_folder'})

    rel_dir = os.path.join(settings.get('gallery_dir', 'Gallery'), subfolder) if subfolder else \
        settings.get('gallery_dir', 'Gallery')
    directory = os.path.realpath(os.path.join(media_dir, rel_dir))
    root = os.path.realpath(media_dir)
    if not directory.startswith(root.rstrip(os.sep) + os.sep):
        return JSONResponse(status_code=400, content={'error': 'invalid_folder'})
    os.makedirs(directory, exist_ok=True)

    target = _unique_target(directory, filename)
    tmp_path = f'{target}.upload_tmp'
    try:
        written = await _stream_to_tmp(file, tmp_path)
    except OSError:
        log.warning('library upload: write failed', filename=filename)
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return JSONResponse(status_code=500, content={'error': 'write_failed'})
    finally:
        await file.close()

    if written is None:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return JSONResponse(status_code=400, content={'error': 'file_too_large'})
    if written == 0:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return JSONResponse(status_code=400, content={'error': 'empty_file'})

    # One rename publishes the file: a reader can never see a half-written
    # upload at the final name, and a failed rename leaves the temp path for the
    # `except` below rather than a truncated library file.
    try:
        os.replace(tmp_path, target)
    except OSError:
        log.warning('library upload: publish failed', filename=filename)
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        return JSONResponse(status_code=500, content={'error': 'write_failed'})

    proven = _safe_media_path(target, settings)
    if proven != target:
        # The bytes are outside the media root or behind a symlink that resolves
        # out of it. There is nowhere legitimate to move them to, so they are
        # removed rather than left in the library.
        if os.path.exists(target):
            os.remove(target)
        log.warning('library upload: containment failed', filename=filename)
        return JSONResponse(status_code=400, content={'error': 'invalid_path'})

    try:
        info = await index_download(target_path=target, settings=settings, source=None, tags='')
    except ValueError:
        log.warning('library upload: index refused', filename=filename)
        if os.path.exists(target):
            os.remove(target)
        return JSONResponse(status_code=400, content={'error': 'outside_media_dir'})

    rel_path = str(info.get('path', '')).replace(os.sep, '/')
    log.info('library upload', path=rel_path, size=info.get('size', 0))
    return {
        'path': rel_path,
        'name': os.path.basename(target),
        'folder': rel_path.rsplit('/', 1)[0] if '/' in rel_path else '',
        'type': str(info.get('type', 'image')),
        'size': int(info.get('size', 0) or 0),
        'width': int(info.get('width', 0) or 0),
        'height': int(info.get('height', 0) or 0),
    }


@upload_router.post('/api/admin/upload/tags', response_model=SaveFileResult)
async def api_upload_copy_tags(
    request: Request,
    user: dict = Depends(require_permission('tag')),
):
    """Copy a source's tags onto a file already in the library.

    The uploaded file is indexed with no tags (`index_download(..., tags='')`),
    and the reader picks them from a source search AFTER the upload. This
    endpoint is that second step, and it is a thin door onto the EXISTING
    `services.tagfetch_save.save_file`: the same merge, the same aspect-ratio
    auto tag, the same dual write into `files.tags` and the category tables. A
    fresh implementation would be a second definition of "what a saved tag is".

    `source='tag_editor'` selects `save_file`'s branch that persists the supplied
    CSV verbatim (its default branch reads a cached tagfetch answer, which is not
    what a completed upload has). MERGE, not replace: the reader may have added
    tags in the lightbox while the search was open, and silently dropping them
    would be data loss.

    Гейт: `tag` — the permission that owns writing tags anywhere in this app.
    """
    try:
        data = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_data'})
    rel_path = data.get('path')
    tags = data.get('tags')
    if not isinstance(rel_path, str) or not rel_path.strip():
        return JSONResponse(status_code=400, content={'error': 'missing_path'})
    if not isinstance(tags, str):
        return JSONResponse(status_code=400, content={'error': 'missing_tags'})
    result = await save_file(rel_path, tags, 'tag_editor')

    # Carry the source's category map for the copied tags. Without it the CSV is
    # saved but `tag_category_members` has no row for a brand-new tag, so the
    # lightbox falls back to "uncategorized" (or a stale/wrong DB row wins) and
    # author/character tags look misfiled. Best-effort: the tags are already saved.
    by_cat = data.get('tags_by_category')
    if isinstance(by_cat, dict) and isinstance(result, dict) and result.get('ok'):
        await _apply_tag_categories(by_cat, tags)

    return result


# Real categories only. "uncategorized" is the lightbox's rendering bucket, not a
# taxonomy row, and anything outside this set is not a category we own.
_KNOWN_CATEGORIES: dict[str, str] = {
    'artist': '#ff4444',
    'character': '#44cc44',
    'copyright': '#4488ff',
    'translator': '#ff8800',
    'meta': '#999999',
    'general': '#cccccc',
}


async def _apply_tag_categories(by_cat: dict, tags_csv: str) -> None:
    """Persist category membership for tags the client just copied.

    Only tags present in `tags_csv` are written, and only into known categories,
    so a crafted payload cannot invent categories or retag unrelated names. A tag
    that already belongs to a category is updated to the source's category, because
    the source search is the authority the reader explicitly chose.
    """
    wanted = {t.strip() for t in tags_csv.split(',') if t.strip()}
    if not wanted:
        return
    rows: list[tuple[str, str]] = []
    seen: set[str] = set()
    for cat_name, tag_list in by_cat.items():
        if not isinstance(cat_name, str) or cat_name not in _KNOWN_CATEGORIES:
            continue
        if not isinstance(tag_list, list):
            continue
        for tag in tag_list:
            if not isinstance(tag, str):
                continue
            name = tag.strip()
            if not name or name not in wanted or name in seen:
                continue
            seen.add(name)
            rows.append((name, cat_name))
    if not rows:
        return
    try:
        import time as _time

        from sqlalchemy import text as _text

        from ..database import get_async_session as _get_async_session

        ts = int(_time.time())
        async with _get_async_session() as session:
            for tag_name, cat_name in rows:
                await session.execute(
                    _text("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (:name, :color)"),
                    {'name': cat_name, 'color': _KNOWN_CATEGORIES[cat_name]},
                )
                await session.execute(
                    _text(
                        """
                        INSERT INTO tag_category_members (tag_name, category, source, last_updated, site_id)
                        VALUES (:tag, :cat, 'tag_editor', :ts, '')
                        ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category,
                            source = 'tag_editor',
                            last_updated = excluded.last_updated
                        """
                    ),
                    {'tag': tag_name, 'cat': cat_name, 'ts': ts},
                )
            await session.commit()
    except Exception as exc:
        log.warning('upload_copy_tags: category apply failed', error=str(exc))
