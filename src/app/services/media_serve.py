"""Media file serving: SafeFileResponse/SafeStreamingResponse + serve_media_file.

Экспорт: SafeFileResponse, SafeStreamingResponse, serve_media_file
"""

import mimetypes
import os
import re

from fastapi import Request
from fastapi.responses import Response, StreamingResponse
from starlette.responses import FileResponse
from starlette.types import Receive, Scope, Send

from ..config import _VIDEO_EXTS
from ..logging_setup import get_logger
from .media_helpers import _cache_control_header

log = get_logger(__name__)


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
    cache_control = _cache_control_header(settings)
    is_head = request.method == 'HEAD'
    # Read file and serve with proper headers
    # For video, support Range requests via StreamingResponse
    if ext in _VIDEO_EXTS:
        if is_head:
            return Response(
                content=b'',
                media_type=f'video/{ext[1:]}',
                headers={
                    'Content-Length': str(fsize),
                    'Accept-Ranges': 'bytes',
                    'Cache-Control': cache_control,
                    'ETag': etag,
                },
            )
        range_header = request.headers.get('range')
        if range_header:
            # Parse Range header
            range_match = re.match(r'bytes=(\d+)-(\d*)', range_header)
            if range_match:
                start = int(range_match.group(1))
                end = int(range_match.group(2)) if range_match.group(2) else fsize - 1
                end = min(end, fsize - 1)
                content_length = end - start + 1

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
                    media_type=f'video/{ext[1:]}',
                    headers={
                        'Content-Range': f'bytes {start}-{end}/{fsize}',
                        'Accept-Ranges': 'bytes',
                        'Content-Length': str(content_length),
                        'Cache-Control': cache_control,
                        'ETag': etag,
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
            media_type=f'video/{ext[1:]}',
            headers={
                'Accept-Ranges': 'bytes',
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
            },
        )
    # Non-video: serve full file
    log.debug('api_media: →', path=filepath, safe=safe, fsize=fsize)
    if is_head:
        ct = mimetypes.guess_type(safe)[0] or 'application/octet-stream'
        return Response(
            content=b'',
            media_type=ct,
            headers={
                'Content-Length': str(fsize),
                'Cache-Control': cache_control,
                'ETag': etag,
            },
        )
    return SafeFileResponse(
        safe,
        headers={
            'Cache-Control': cache_control,
            'ETag': etag,
        },
    )