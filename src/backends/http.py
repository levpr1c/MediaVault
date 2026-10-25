"""Unified outgoing HTTP layer for backends (P2: redaction, one line per request).

Every fetch through this module writes one ``fetch.response`` event with
redacted fields (no ``api_key``, ``token``, ``user_id``, ``password``,
``Authorization``, ``Cookie`` in the log).

Usage (replacing per-call ``httpx.AsyncClient`` in ``api_raw.py``):

    from backends.http import fetch_redacted
    log = get_logger(__name__)
    result = await fetch_redacted(
        'GET', url, log=log, timeout=15,
        headers={'User-Agent': UA},
    )
"""

from typing import Any

import httpx


async def fetch_redacted(
    method: str,
    url: str,
    log,
    timeout: float = 15.0,
    headers: dict[str, str] | None = None,
    **kwargs: Any,
) -> dict[str, Any]:
    """Perform one outgoing request; log exactly one ``fetch.response`` line."""
    start = __import__('time').perf_counter()
    # Redact secrets from headers and kwargs before they can leak into logs.
    safe_headers = dict(headers or {})
    for secret_key in ('authorization', 'cookie', 'api-key', 'x-api-key'):
        if secret_key in safe_headers:
            safe_headers[secret_key] = '***'
    # Log only safe fields: method, host (not full URL with query secrets), path, status, duration.
    host_part = __import__('urllib.parse').urlparse(url).netloc
    path_part = __import__('urllib.parse').urlparse(url).path
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.request(method, url, headers=safe_headers, **kwargs)
            status = resp.status_code
            duration_ms = round((__import__('time').perf_counter() - start) * 1000, 1)
            log.info(
                'fetch.response',
                method=method,
                host=host_part,
                path=path_part,
                status=status,
                duration_ms=duration_ms,
            )
            # Return the parsed response body (same contract as api_raw clients).
            try:
                return resp.json()
            except Exception:
                return {'text': resp.text, 'status': status, 'headers': dict(resp.headers)}
    except Exception as exc:
        duration_ms = round((__import__('time').perf_counter() - start) * 1000, 1)
        log.error(
            'fetch.response',
            method=method,
            host=host_part,
            path=path_part,
            status=0,
            duration_ms=duration_ms,
            error=str(type(exc).__name__),
            exc_info=exc,
        )
        raise
