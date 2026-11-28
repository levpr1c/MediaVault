"""Media file serving: SafeFileResponse/SafeStreamingResponse + serve_media_file.

Экспорт: SafeFileResponse, SafeStreamingResponse, serve_media_file,
         library_cache_control
"""

import os
import re

from fastapi import Request
from fastapi.responses import Response, StreamingResponse
from starlette.responses import FileResponse
from starlette.types import Receive, Scope, Send

from ..config import _IMAGE_EXTS, _VIDEO_EXTS
from ..logging_setup import get_logger
from .media_helpers import _cache_control_header

log = get_logger(__name__)

# ── Content-Type allow-list (I1) ──────────────────────────────────────────
# The media tree is a download target: `download_original` used to take the
# extension from a REMOTE URL, so a hostile booru could plant `x.html` or
# `x.svg` there. Served from the app origin, such a document runs with the
# session's authority (it can read the non-HttpOnly `csrf` cookie). Never let
# `mimetypes.guess_type` decide for an arbitrary extension: it maps `.html` to
# `text/html` and `.svg` to `image/svg+xml` (scriptable). Only the project's
# own media extensions get their real type and render INLINE; everything else
# is an opaque download (`application/octet-stream` + attachment).
_INLINE_MIME_BY_EXT: dict[str, str] = {
    **dict.fromkeys(('.jpg', '.jpeg'), 'image/jpeg'),
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
}

# The allow-list is intentionally tied to the project's own extension sets, so
# adding an image/video/audio format stays a one-place change in config.py.
assert set(_INLINE_MIME_BY_EXT).issuperset(_IMAGE_EXTS | _VIDEO_EXTS)

# `X-Content-Type-Options: nosniff` is ALSO emitted by the global security-headers
# middleware (`app/__init__.py`), which is what makes it land on every response.
# It is repeated HERE because this module is the one that hands library bytes out:
# the guarantee must hold for a caller that assembles a response outside the app
# (service-level use, a future mount), not only for traffic that crossed the
# middleware. With nosniff the declared type is final — a browser may not
# re-interpret an opaque `application/octet-stream` as HTML or as an image.
_NOSNIFF = {'X-Content-Type-Options': 'nosniff'}

#: Session-dependent bytes: a shared cache MUST NOT reuse this response for
#: another user, so every library-byte response carries `Vary: Cookie`.
_VARY_COOKIE = {'Vary': 'Cookie'}


def _is_vault_content(settings: dict, safe_path: str) -> bool:
    """True when the file lives on the Cryptomator mount point.

    Vault bytes exist only while the vault is unlocked; a stored copy would
    outlive the thing that made it readable, so they are `no-store` outright.
    """
    if not (settings.get('vault_path') or '').strip():
        return False
    mount = (settings.get('vault_mountpoint') or settings.get('media_dir') or '').strip()
    if not mount:
        return False
    try:
        return os.path.realpath(safe_path).startswith(os.path.realpath(mount).rstrip('/') + '/')
    except OSError:
        return False


def library_cache_control(settings: dict, safe_path: str) -> str:
    """`Cache-Control` for AUTHENTICATED library bytes — never `public`.

    The library sits behind a session, so `public, immutable` (`_cache_control_header`'s
    default) invites a shared proxy to hand one user's file to the next caller. The
    operator's `browser_cache` choice still applies, only downgraded to `private`;
    vault content is `no-store`. Anonymous assets (`/static/**`) keep their public
    caching — they are not served through this function.
    """
    if _is_vault_content(settings, safe_path):
        return 'no-store'
    base = _cache_control_header(settings)
    if base.startswith('public'):
        return 'private' + base[len('public'):]
    return f'private, {base}'


def _attachment_disposition(path: str) -> str:
    """`Content-Disposition` that forces a download for a non-media file.

    Header values must be latin-1 encodable, so a non-ASCII basename is
    replaced by a synthetic name; the extension is kept because the download
    destination uses it. Quotes/CR/LF are stripped — they would otherwise
    allow header injection through a filename.
    """
    name = os.path.basename(path).replace('"', '_').replace('\\', '_')
    name = name.replace('\r', '').replace('\n', '')
    ext = os.path.splitext(name)[1].lower()
    if not name.isascii():
        name = f'download{ext}'
    return f'attachment; filename="{name}"'


class SafeFileResponse(FileResponse):
    """FileResponse that catches client disconnect errors."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except Exception as e:
            if 'ASGI' in str(e) or 'send' in str(e):
                log.debug('SafeFileResponse: client disconnected during send', error=e)
            else:
                raise


class SafeStreamingResponse(StreamingResponse):
    """StreamingResponse that catches client disconnect errors."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except Exception as e:
            if 'ASGI' in str(e) or 'send' in str(e):
                log.debug('SafeStreamingResponse: client disconnected during stream', error=e)
            else:
                raise


def serve_media_file(request: Request, filepath: str, safe: str, settings: dict) -> Response:
    """Serve a resolved media file with Range support for video (api_media helper)."""
    ext = os.path.splitext(safe)[1].lower()
    fsize = os.path.getsize(safe)
    mtime = os.path.getmtime(safe)
    etag = f'"{int(mtime)}-{fsize}"'
    cache_control = library_cache_control(settings, safe)
    is_head = request.method == 'HEAD'
    # Inline only for the allow-list above; anything else (`.html`, `.svg`, an
    # unknown/absent extension) is forced to download as opaque bytes.
    # `.svg` is deliberately ABSENT from `_INLINE_MIME_BY_EXT` and must stay out:
    # an SVG is a document that can carry `<script>` and same-origin fetches, so
    # `image/svg+xml` served inline would be a script URL on this origin. It gets
    # `application/octet-stream` + `Content-Disposition: attachment` + nosniff,
    # i.e. bytes on disk, never a document.
    inline_media_type = _INLINE_MIME_BY_EXT.get(ext)
    disposition_headers = (
        {} if inline_media_type else {'Content-Disposition': _attachment_disposition(safe)}
    )
    # Read file and serve with proper headers
    # For video, support Range requests via StreamingResponse
    if ext in _VIDEO_EXTS:
        video_type = inline_media_type or 'application/octet-stream'
        range_header = request.headers.get('range')
        range_match = re.match(r'bytes=(\d+)-(\d*)', range_header) if range_header else None
        if range_match:
            start = int(range_match.group(1))
            end = int(range_match.group(2)) if range_match.group(2) else fsize - 1
            end = min(end, fsize - 1)
            content_length = end - start + 1
            range_headers = {
                'Content-Range': f'bytes {start}-{end}/{fsize}',
                'Accept-Ranges': 'bytes',
                'Content-Length': str(content_length),
                'Cache-Control': cache_control,
                'ETag': etag,
                **_NOSNIFF,
                **_VARY_COOKIE,
                **disposition_headers,
            }
            if is_head:
                # HEAD advertises the same 206 the GET would return, so a
                # Range probe (`curl -I -H 'Range: …'`) sees the real answer.
                return Response(
                    content=b'',
                    status_code=206,
                    media_type=video_type,
                    headers=range_headers,
                )

            def iter_range():
                with open(safe, 'rb') as f:
                    f.seek(start)
                    remaining = content_length
                    while remaining > 0:
                        try:
                            chunk_size = min(65536, remaining)
                            data = f.read(chunk_size)
                            if not data:
                                break
                            remaining -= len(data)
                            yield data
                        except GeneratorExit:
                            log.debug('api_media: client disconnected during video range stream')
                            return

            return SafeStreamingResponse(
                iter_range(),
                status_code=206,
                media_type=video_type,
                headers=range_headers,
            )
        if is_head:
            return Response(
                content=b'',
                media_type=video_type,
                headers={
                    'Content-Length': str(fsize),
                    'Accept-Ranges': 'bytes',
                    'Cache-Control': cache_control,
                    'ETag': etag,
                    **_NOSNIFF,
                    **_VARY_COOKIE,
                    **disposition_headers,
                },
            )
        # No range request — serve full video
        def iter_file():
            with open(safe, 'rb') as f:
                while True:
                    try:
                        data = f.read(65536)
                        if not data:
                            break
                        yield data
                    except GeneratorExit:
                        log.debug('api_media: client disconnected during video stream')
                        return

        return SafeStreamingResponse(
            iter_file(),
            media_type=video_type,
            headers={
                'Accept-Ranges': 'bytes',
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
                **_NOSNIFF,
                **_VARY_COOKIE,
                **disposition_headers,
            },
        )
    # Non-video: serve full file. Images/audio from the allow-list render
    # inline with their real type; everything else is an octet-stream
    # attachment — never a `mimetypes` guess.
    log.debug('api_media: →', path=filepath, safe=safe, fsize=fsize)
    if is_head:
        ct = inline_media_type or 'application/octet-stream'
        return Response(
            content=b'',
            media_type=ct,
            headers={
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
                **_NOSNIFF,
                **_VARY_COOKIE,
                **disposition_headers,
            },
        )
    return SafeFileResponse(
        safe,
        media_type=inline_media_type or 'application/octet-stream',
        headers={
            'Cache-Control': cache_control,
            'ETag': etag,
            **_NOSNIFF,
            **_VARY_COOKIE,
            **disposition_headers,
        },
    )
