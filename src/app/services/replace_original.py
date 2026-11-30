"""Local `sample_<HASH>.<ext>` previews → full-quality originals from the source site.

The domain fact this module is built on (owner-provided, measured, do not re-derive):
a local file named `sample_<HASH>.<ext>` is a DOWNSCALED PREVIEW the source served,
and `HASH` in the filename is the **source's cache token for the ORIGINAL** — an md5
for rule34. The local preview's own md5 differs (it is a different resolution), so
hashing the local file matches nothing. The only path that works is:

    HASH from the filename → source API `tags=md5:<HASH>` → post → full-size URL + tags

Endpoints are deliberately split (see `routes/samples.py`): listing is local-only, the
remote lookup is its own call per row, and the replacement is an explicit POST.

Boundaries that must not be loosened:
  * the preview is NEVER deleted — it moves into `<media_dir>/.mv-trash/` through
    `services/trash.trash_file` (reason `replaced_by_original`), the only removal path
    in the project;
  * the remote URL must be http(s) and must resolve to a public address (SSRF gate
    reused from `services/download_original`), and the download is capped at
    `_MAX_DOWNLOAD_BYTES` (64 MiB) — a booru original is a few megabytes, and an
    unbounded stream into `media_dir` is how a disk fills;
  * verification happens on a temp file inside the media root BEFORE anything moves:
    non-zero size, a DECLARED pixel count inside the shared decode budget
    (`config._THUMB_MAX_SOURCE_PIXELS`, read from the header before `load()`),
    actually decodes as an image, and neither dimension smaller than the preview's.
    A failed verification removes the temp file and changes NOTHING;
  * credentials come from `ApiRawBackend._creds('rule34', settings)`, the same helper
    `src/backends/api_raw.py` uses — not re-implemented here.

Экспорт: SampleCandidate, OriginalInfo, LookupResult, ReplaceOutcome, parse_sample_name,
         sample_name_hash, sample_id_for, sample_id_well_formed, find_samples,
         lookup_original, replace_with_original
"""

import asyncio
import contextlib
import hashlib
import os
import re
import tempfile
from dataclasses import dataclass, field

import httpx
from PIL import Image
from sqlalchemy import text

# api_raw owns booru HTTP and the credential shape; only its credential helper and
# its tag_info normalizer are reused here. `_fetch_rule34` cannot be reused as-is:
# its success dict is pinned byte-identical by tests/test_booru_fetch_status.py, so
# it cannot grow the width/height/file_size the right-hand side of the modal shows.
from backends.api_raw import ApiRawBackend

from ..config import (
    BACKEND_REQUEST_TIMEOUT,
    HTTP_TIMEOUT_LONG,
    UA,
    SSRFBlocked,
    _norm_path,
    _safe_media_path,
    load_settings,
    pinned_transport,
    proxy_client_kwargs,
)
from ..database import get_async_session
from ..logging_setup import get_logger
from .download_original import _url_may_be_proxied, _validate_download_url
from .media_helpers import compute_dhash, get_image_dimensions
from .thumbnail import _SourceTooLarge, _bomb_guard, _check_declared_pixels
from .trash import restore as restore_from_trash
from .trash import trash_file

log = get_logger(__name__)

# `sample_` + exactly 32 hex + an optional browser-duplicate suffix `(N)` + a dot and
# an extension. The suffix is real on the live corpus — `sample_<md5>(1).jpg` is what
# Firefox writes when the same preview is downloaded twice, and its token IS a valid
# md5. Refusing it would hide a replacable file behind a dead row, so it is stripped.
# 40-hex siblings (23 of the 27 live rows) are NOT matched: that token is a SOURCE-side
# SHA-1 identity, not an md5, so there is nothing to send to `tags=md5:`.
_SAMPLE_RE = re.compile(r'^sample_([0-9a-fA-F]{32})(?:\(\d+\))?\.([A-Za-z0-9]{1,8})$')

# Any `sample_<hex>(N).<ext>`, md5 or not — used to CLASSIFY (and to list) the rows
# that can never be replaced, never to address one.
_SAMPLE_ANY_RE = re.compile(r'^sample_([0-9a-fA-F]+)(?:\(\d+\))?\.([A-Za-z0-9]{1,8})$')

RULE34_API = 'https://api.rule34.xxx/index.php'
RULE34_SITE = 'rule34'
TRASH_REASON = 'replaced_by_original'

#: Why a lookup produced no original. The modal needs these apart: "the site does not
#: have it" and "my proxy timed out" look identical when both collapse into `None`,
#: and that is exactly how the feature read as broken on 2026-11-06.
REASON_NO_CREDENTIALS = 'no_credentials'
REASON_NETWORK = 'network_error'
REASON_NOT_ON_SITE = 'not_on_site'
REASON_BAD_PAYLOAD = 'bad_payload'

#: Transport retries. Three attempts with a 0.5 s / 1 s backoff is the same shape as
#: `_proxy_with_retry` in `routes/media.py` (five attempts, growing timeout) but kept
#: short because the modal is waiting: 3 x 15 s worst case, and a SOCKS handshake that
#: failed once usually succeeds on the immediate retry. A blank 200 is NOT retried —
#: that is rule34's honest miss, and asking again only makes the answer slower.
_LOOKUP_ATTEMPTS = 3
_LOOKUP_BACKOFF_SEC = 0.5

#: Hard cap on one REPLACED original — deliberately TIGHTER than the shared default.
#: `config.MAX_DOWNLOAD_BYTES` (1 GiB) is sized for the other writer, which must be
#: able to store the library's largest real file (504_969_031 bytes). This path is
#: different: it fetches a booru ORIGINAL for a `sample_*` PREVIEW, and that is an
#: image of a few megabytes. Keeping 64 MiB here is a second, stricter bound on a
#: narrower path — not a second copy of the same number. `fetch_original` still
#: enforces the 1 GiB aggregate for every caller; this one refuses far earlier.
_MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
_DOWNLOAD_CHUNK = 1 << 16


@dataclass(frozen=True)
class SampleCandidate:
    """One local preview found on disk (and, at route level, indexed in `files`)."""

    rel_path: str
    abs_path: str
    hash: str
    size: int
    width: int
    height: int
    mtime: int


@dataclass(frozen=True)
class OriginalInfo:
    """What the source API says about the original behind one preview."""

    url: str
    tags: tuple[str, ...] = ()
    tag_info: dict[str, str] = field(default_factory=dict)
    preview_url: str | None = None
    post_id: str | None = None
    file_size: int | None = None
    width: int | None = None
    height: int | None = None
    site: str = RULE34_SITE


@dataclass(frozen=True)
class LookupResult:
    """One remote lookup: the original, or the reason there is none.

    `attempts` is how many HTTP requests were actually made — 1 on a clean hit or an
    honest blank 200, `_LOOKUP_ATTEMPTS` when the network kept failing. An `original`
    and a `reason` are mutually exclusive.
    """

    original: OriginalInfo | None = None
    reason: str | None = None
    attempts: int = 0

    @property
    def ok(self) -> bool:
        return self.original is not None


@dataclass(frozen=True)
class ReplaceOutcome:
    """Result of a replacement. `ok=False` carries a snake_case reason, nothing moved."""

    ok: bool
    error: str | None = None
    path: str = ''
    size: int = 0
    width: int = 0
    height: int = 0
    tags: str = ''
    trash_id: int | None = None


# ── Имена и идентификаторы ──


def parse_sample_name(name: str) -> str | None:
    """Lowercase HASH out of `sample_<32-hex>(N).<ext>`, or None when not that shape.

    Basename in, hash out — never a path. Case-insensitive in, lowercase out, because
    the value is fed to `tags=md5:<hash>` and every other md5 in the project is lower.
    A trailing `(1)`-style browser-duplicate suffix is stripped: it belongs to the
    local download, not to the source token.
    """
    m = _SAMPLE_RE.match(os.path.basename(name or ''))
    return m.group(1).lower() if m else None


def sample_name_hash(name: str) -> tuple[str, bool] | None:
    """`(hash, replaceable)` for ANY `sample_<hex>(N).<ext>` name, or None.

    `replaceable` is True only for the 32-hex md5 shape. The 40-hex siblings are named
    samples too, yet their token is a source-side SHA-1 identity — nothing to send to
    `tags=md5:` and no site recorded on the row — so they are surfaced as
    "cannot be replaced" instead of being silently dropped (which is why the modal
    used to show 3 rows out of 27).
    """
    m = _SAMPLE_ANY_RE.match(os.path.basename(name or ''))
    if m is None:
        return None
    token = m.group(1).lower()
    return token, len(token) == 32


def sample_id_for(rel_path: str) -> str:
    """Stable opaque id for a sample row.

    The URL must not carry a path (a path in a URL invites traversal, and the route
    resolves the path from the DB anyway). `files` has no `id` column — `path` is the
    PRIMARY KEY — so the alternative would be SQLite's implicit `rowid`, which
    `VACUUM` is allowed to renumber and this project vacuums (backup via `VACUUM INTO`,
    and the DELETE + VACUUM convention). A digest of the path is therefore the only
    identifier that is both stable and non-navigable.

    The emitted shape is EXACTLY 16 lowercase hex characters —
    `sha256(path)[:16]`, not 32, not 40. `sample_id_well_formed` is the one
    predicate for that shape and callers check it BEFORE resolving.
    """
    return hashlib.sha256(rel_path.encode('utf-8', 'surrogatepass')).hexdigest()[:16]


#: The exact shape `sample_id_for` emits. Deliberately NOT `[0-9a-f]{32,40}`:
#: the 40-hex strings that appear in sample FILENAMES are a source-side SHA-1
#: identity, not an id this module ever produces, so a 40-hex request id can
#: never match and must be refused instead of paid for.
SAMPLE_ID_RE = re.compile(r'[0-9a-f]{16}')


def sample_id_well_formed(sample_id: str) -> bool:
    """True iff `sample_id` is exactly what `sample_id_for` returns.

    Cheap, allocation-free and total: this is the guard that keeps a bogus URL
    segment from turning into a DB read or a filesystem walk.
    """
    return isinstance(sample_id, str) and SAMPLE_ID_RE.fullmatch(sample_id) is not None


# ── Локальный поиск ──


def _is_inside(path: str, root: str) -> bool:
    return path.startswith(root.rstrip(os.sep) + os.sep)


def _media_roots(settings: dict) -> list[str]:
    """Configured media roots that exist: `media_dir`, plus an absolute `downloads_dir`.

    A nested downloads dir is NOT walked twice; a relative one is already inside
    media_dir. `.mv-trash` and every dot-directory are pruned by the walker, so files
    that were already replaced never come back as candidates.
    """
    roots: list[str] = []
    media_dir = str(settings.get('media_dir', '') or '')
    media = _norm_path(media_dir) if media_dir else ''
    if media and os.path.isdir(media):
        roots.append(media)
    downloads = str(settings.get('downloads_dir', '') or '')
    if downloads and os.path.isabs(downloads):
        dl = _norm_path(downloads)
        if os.path.isdir(dl) and not (media and _is_inside(dl, media)):
            merged = False
            for existing in roots:
                if _is_inside(dl, existing):
                    merged = True
                    break
            if not merged:
                roots.append(dl)
    return roots


def _scan_roots(roots: list[str], media: str) -> list[SampleCandidate]:
    """Sync walk + measurement. Runs in a worker thread (`os.walk` + PIL are blocking).

    Matches EVERY `sample_<hex>(N).<ext>` name, not only the md5-shaped ones: the UI
    must be able to say why 23 of 27 rows cannot be looked up, and a file the walker
    cannot see is a file the modal cannot explain.
    """

    found: list[SampleCandidate] = []
    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith('.'))
            for filename in sorted(filenames):
                parsed = sample_name_hash(filename)
                if parsed is None:
                    continue
                sample_hash, _replaceable = parsed
                full = os.path.join(dirpath, filename)
                try:
                    st = os.stat(full)
                except OSError as e:
                    log.warning('samples: could not stat', full=full, error=e)
                    continue
                if not os.path.isfile(full):
                    continue
                rel = os.path.relpath(full, media) if media and _is_inside(full, media) else full
                width, height = get_image_dimensions(full)
                found.append(
                    SampleCandidate(
                        rel_path=rel,
                        abs_path=full,
                        hash=sample_hash,
                        size=st.st_size,
                        width=width,
                        height=height,
                        mtime=int(st.st_mtime),
                    )
                )
    found.sort(key=lambda c: c.rel_path)
    return found


async def find_samples(settings: dict | None = None) -> list[SampleCandidate]:
    """Every `sample_<hash>(N).<ext>` file under the configured media roots.

    Walks the filesystem, not the DB: a preview that exists on disk but was never
    indexed still shows up, and so do the 40-hex (SHA-1-named) previews that cannot be
    looked up — the route labels those instead of pretending they do not exist.
    `candidate.hash` is the token from the name; `len(hash) == 32` is the only shape
    that can be queried (`tags=md5:`). Returns `[]` — never raises — when the library
    is unconfigured or unreadable.
    """
    if settings is None:
        settings = load_settings()
    roots = _media_roots(settings)
    if not roots:
        log.warning('samples: no media root configured')
        return []
    media_dir = str(settings.get('media_dir', '') or '')
    media = _norm_path(media_dir) if media_dir else ''
    try:
        return await asyncio.to_thread(_scan_roots, roots, media)
    except Exception as e:  # a broken mount must not 500 the admin page
        log.error('samples: scan failed', error=e)
        return []


# ── Удалённый lookup ──


def _as_int(value) -> int | None:
    """Non-negative int from a wire value, else None (rule34 sends strings sometimes)."""
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n >= 0 else None


def _is_http_url(url: str) -> bool:
    return isinstance(url, str) and url.lower().startswith(('http://', 'https://'))


async def _request_with_retry(
    params: dict[str, str], settings: dict, label: str
) -> tuple[httpx.Response | None, str | None, int]:
    """One rule34 query, retried on transport failures and 5xx/429.

    Returns `(response, reason, attempts)`; `reason` is set only when every attempt
    failed, and `response` is set for anything the API actually answered (a 200, or a
    4xx that is an answer rather than a hiccup). Backoff is exponential from
    `_LOOKUP_BACKOFF_SEC` — a proxy that dropped one TLS handshake is back in ~0.5 s.
    """
    reason: str | None = None
    for attempt in range(1, _LOOKUP_ATTEMPTS + 1):
        try:
            async with httpx.AsyncClient(**proxy_client_kwargs(settings)) as client:
                response = await client.get(
                    RULE34_API, params=params, headers={'User-Agent': UA},
                    timeout=BACKEND_REQUEST_TIMEOUT,
                )
        except httpx.TransportError as e:
            # Timeouts, DNS, and the SOCKS5 `start_tls.failed ConnectTimeout` the owner
            # hit through his local proxy — all of them are transient by nature.
            reason = REASON_NETWORK
            log.warning(
                'samples: rule34 lookup attempt failed',
                label=label,
                attempt=attempt,
                max_attempts=_LOOKUP_ATTEMPTS,
                error=e,
            )
        except Exception as e:  # an unusable proxy URL, a bug in httpx — retrying is pointless
            log.error('samples: rule34 lookup could not be attempted', label=label, error=e)
            return None, REASON_NETWORK, attempt
        else:
            if response.status_code == 200:
                return response, None, attempt
            if response.status_code != 429 and response.status_code < 500:
                # 401/403 are the API refusing the key, not a network failure: report
                # them as `no_credentials` further down rather than hammering it.
                return response, None, attempt
            reason = REASON_NETWORK
            log.warning(
                'samples: rule34 lookup attempt returned HTTP',
                label=label,
                attempt=attempt,
                max_attempts=_LOOKUP_ATTEMPTS,
                status_code=response.status_code,
            )
        if attempt < _LOOKUP_ATTEMPTS:
            await asyncio.sleep(_LOOKUP_BACKOFF_SEC * (2 ** (attempt - 1)))
    return None, reason, _LOOKUP_ATTEMPTS


async def _lookup_by_tag_query(tag_query: str, settings: dict, label: str) -> LookupResult:
    """Shared body of the two API lookups: `tags=md5:<hash>` and `tags=id:<n>`.

    Never raises. Every failure carries a reason the modal can print —

    * `no_credentials` — settings has no rule34 uid/key, or the API answered 401/403;
    * `network_error` — transport failure (or 5xx/429) after `_LOOKUP_ATTEMPTS` tries;
    * `not_on_site` — rule34's miss: a blank 200 or an empty `[]`;
    * `bad_payload` — a 200 that is not JSON, not a list, or has no usable `file_url`.
    """
    creds = ApiRawBackend._creds(RULE34_SITE, settings)
    uid = str(creds.get('uid') or '')
    key = str(creds.get('key') or '')
    if not uid or not key:
        log.warning('samples: rule34 credentials missing, cannot look up', label=label)
        return LookupResult(reason=REASON_NO_CREDENTIALS)

    params = {
        'page': 'dapi', 's': 'post', 'q': 'index', 'json': '1', 'limit': '1',
        'tags': tag_query,
        'user_id': uid, 'api_key': key, 'fields': 'tag_info',
    }
    response, reason, attempts = await _request_with_retry(params, settings, label)
    if reason is not None:
        log.error(
            'samples: rule34 lookup failed after attempts',
            label=label,
            attempts=attempts,
            reason=reason,
        )
        return LookupResult(reason=reason, attempts=attempts)
    if response is None:  # defensive: the helper only returns None with a reason
        return LookupResult(reason=REASON_NETWORK, attempts=attempts)

    if response.status_code in (401, 403):
        log.error(
            'samples: rule34 refused the credentials for',
            status_code=response.status_code,
            label=label,
        )
        return LookupResult(reason=REASON_NO_CREDENTIALS, attempts=attempts)
    if response.status_code != 200:
        log.error(
            'samples: rule34 lookup returned HTTP',
            label=label,
            status_code=response.status_code,
        )
        return LookupResult(reason=REASON_BAD_PAYLOAD, attempts=attempts)
    if not response.text.strip():
        log.info('samples: no rule34 post for (blank 200 = a miss)', label=label)
        return LookupResult(reason=REASON_NOT_ON_SITE, attempts=attempts)
    try:
        data = response.json()
    except ValueError:
        log.error('samples: rule34 lookup returned a non-JSON body', label=label)
        return LookupResult(reason=REASON_BAD_PAYLOAD, attempts=attempts)
    if not isinstance(data, list) or not data or not isinstance(data[0], dict):
        log.info('samples: no rule34 post for', label=label)
        return LookupResult(reason=REASON_NOT_ON_SITE, attempts=attempts)

    post = data[0]
    url = str(post.get('file_url') or '')
    if not _is_http_url(url):
        log.warning('samples: rule34 post for has no usable file_url', label=label)
        return LookupResult(reason=REASON_BAD_PAYLOAD, attempts=attempts)

    raw_tag_info = post.get('tag_info')
    tag_info = ApiRawBackend._parse_r34_tag_info(raw_tag_info) if raw_tag_info else {}
    post_id = str(post.get('id') or '')
    original = OriginalInfo(
        url=url,
        tags=tuple(str(post.get('tags') or '').split()),
        tag_info=tag_info,
        preview_url=str(post.get('preview_url') or '') or None,
        post_id=post_id or None,
        file_size=_as_int(post.get('file_size')),
        width=_as_int(post.get('width')),
        height=_as_int(post.get('height')),
    )
    log.info(
        'samples: → rule34 post',
        label=label,
        post_id=original.post_id or '?',
        count=len(original.tags),
    )
    return LookupResult(original=original, attempts=attempts)


async def lookup_original(candidate: SampleCandidate, settings: dict | None = None) -> LookupResult:
    """Ask the source API for the post whose md5 is the preview's filename token."""
    if settings is None:
        settings = load_settings()
    return await _lookup_by_tag_query(f'md5:{candidate.hash}', settings, f'md5:{candidate.hash}')


# ── Замена ──


class _Refused(Exception):
    """Internal: a refusal carrying its snake_case reason out of the download block."""


def _verify_download(tmp_path: str, preview_width: int, preview_height: int) -> str | None:
    """Check a downloaded temp file. Returns a snake_case reason, or None when it passes.

    Four rules, in order: non-zero size, a DECLARED pixel count inside the decode
    budget, the pixels actually decode, and neither dimension smaller than the
    preview's. An unmeasurable preview (0/0, which is normal for a handful of live
    rows) skips only the dimension rule.

    ── THE BODY CAP DOES NOT BOUND THE DECODER (codex-security MEDIUM, 2026-11-30)
    `_MAX_DOWNLOAD_BYTES` counts what arrived on the wire; it says nothing about
    what the decoder is about to allocate. A compressed original is exactly the
    shape a decompression bomb takes — a few hundred kilobytes that DECLARE
    20000x10000 — and `img.load()` on it materialises 600 MB (RGB) inside the
    thread this replacement runs on. So the declared size is checked from the
    HEADER, before `load()`, against the SAME budget the thumbnail generator uses
    (`config._THUMB_MAX_SOURCE_PIXELS`), and the decode runs inside the SAME
    `_bomb_guard` — imported from `services/thumbnail.py`, not re-implemented, so
    there is still one number and one meaning for "too many pixels".

    A refusal is the EXISTING verification failure — same `'not_an_image'` token,
    same `ReplaceOutcome(ok=False, error=...)` shape, same "temp file removed,
    nothing moved" path. A new token would surface raw in the modal: its
    `errorText` prints `data.error` verbatim. The log line names the real cause.
    """
    try:
        size = os.path.getsize(tmp_path)
    except OSError as e:
        log.error('samples: could not stat downloaded file', error=e)
        return 'download_failed'
    if size <= 0:
        return 'empty_file'
    try:
        with _bomb_guard(), Image.open(tmp_path) as img:
            # Header only: `Image.open` has read the dimensions and nothing else,
            # so this refuses BEFORE a single bitmap is allocated.
            _check_declared_pixels(img, tmp_path)
            img.load()
    except (_SourceTooLarge, Image.DecompressionBombError, Image.DecompressionBombWarning) as e:
        log.warning(
            'samples: refusing — downloaded image declares more pixels than the decode budget',
            error=e,
        )
        return 'not_an_image'
    except Exception as e:
        log.warning('samples: downloaded file does not decode as an image', error=e)
        return 'not_an_image'
    width, height = get_image_dimensions(tmp_path)
    if width <= 0 or height <= 0:
        return 'not_an_image'
    if preview_width > 0 and preview_height > 0 and (width < preview_width or height < preview_height):
        log.warning(
            'samples: refusing — smaller than the preview',
            width=width,
            height=height,
            preview_width=preview_width,
            preview_height=preview_height,
        )
        return 'smaller_than_preview'
    return None


def _silent_unlink(path: str) -> None:
    """Remove a temp file; a missing/already-moved file is not an error."""
    with contextlib.suppress(OSError):
        os.unlink(path)


async def _download_to_temp(url: str, directory: str, settings: dict) -> str:
    """Stream *url* into a temp file inside *directory*. Raises `_Refused` on any refusal.

    The boolean gate below is a pre-check; the connection is pinned by
    `config.PinnedAsyncTransport` (resolve once, validate every answer, dial that
    address), so a DNS answer that flips to a private address between the gate
    and the socket cannot redirect this fetch. The second check is the PROXY
    one: with an http(s) proxy the NAME goes to the proxy and the proxy
    resolves it — such a host must be one the app trusts
    (`config.TRUSTED_PROXY_HOSTS`), otherwise the fetch is refused.
    """
    if not (await asyncio.to_thread(_validate_download_url, url)):
        raise _Refused('blocked_url')
    if not _url_may_be_proxied(url, settings):
        raise _Refused('blocked_url')

    fd, tmp_path = tempfile.mkstemp(dir=directory, prefix='.mv-original-', suffix='.part')
    os.close(fd)
    written = 0
    try:
        async with httpx.AsyncClient(
            timeout=HTTP_TIMEOUT_LONG, follow_redirects=False,
            transport=pinned_transport(settings),
        ) as client, client.stream('GET', url, headers={'User-Agent': UA}) as response:
            if response.status_code != 200:
                raise _Refused(f'http_{response.status_code}')
            # The transport pins every hop (resolve once, validate, dial that
            # address), so there is no post-request URL re-check here: it
            # resolved the name a third time and spoke about the name rather
            # than the socket.
            declared = response.headers.get('content-length')
            if declared and _as_int(declared) is not None and int(declared) > _MAX_DOWNLOAD_BYTES:
                raise _Refused('too_large')
            with open(tmp_path, 'wb') as handle:
                async for chunk in response.aiter_bytes(_DOWNLOAD_CHUNK):
                    written += len(chunk)
                    if written > _MAX_DOWNLOAD_BYTES:
                        raise _Refused('too_large')
                    handle.write(chunk)
    except _Refused:
        _silent_unlink(tmp_path)
        raise
    except SSRFBlocked as e:
        _silent_unlink(tmp_path)
        raise _Refused('blocked_url') from e
    except Exception as e:
        _silent_unlink(tmp_path)
        log.error('samples: download from failed', url=url, error=e)
        raise _Refused('download_failed') from e
    return tmp_path


def _merge_tags(existing: str | None, extra: tuple[str, ...]) -> str:
    merged = {t.strip() for t in (existing or '').split(',') if t.strip()}
    merged.update(t for t in extra if t and t.strip())
    return ','.join(sorted(merged))


async def _rescan_row(rel_path: str, target_path: str, extra_tags: tuple[str, ...]) -> dict[str, object]:
    """Rewrite size/mtime/width/height/tags/phash of the preview's row after the swap."""
    stat = os.stat(target_path)
    width, height = await asyncio.to_thread(get_image_dimensions, target_path)
    phash = await asyncio.to_thread(compute_dhash, target_path)
    async with get_async_session() as session:
        row = (
            await session.execute(text('SELECT tags FROM files WHERE path = :path'), {'path': rel_path})
        ).fetchone()
        existing_tags = row[0] if row else ''
        tags = _merge_tags(existing_tags, extra_tags)
        await session.execute(
            text(
                'UPDATE files SET size = :size, mtime = :mtime, width = :width, height = :height, '
                'tags = :tags, phash = :phash WHERE path = :path'
            ),
            {
                'size': stat.st_size,
                'mtime': int(stat.st_mtime),
                'width': width,
                'height': height,
                'tags': tags,
                'phash': phash or '',
                'path': rel_path,
            },
        )
        await session.commit()
    return {'size': stat.st_size, 'width': width, 'height': height, 'tags': tags}


async def replace_with_original(
    candidate: SampleCandidate,
    original: OriginalInfo,
    settings: dict | None = None,
) -> ReplaceOutcome:
    """Download the original over the preview — with the preview going to trash first.

    Order of operations, and why:

    1. the local path is re-resolved through `_safe_media_path` (containment) and its
       basename must still carry the same hash — a candidate is not trusted;
    2. the URL is http(s) and resolves publicly (SSRF gate), the stream is capped;
    3. the temp file is verified — failing here removes it and changes nothing;
    4. the preview moves to `.mv-trash/` via `trash_file` (the ONLY removal path in the
       project), then the verified file is moved onto the preview's path; if that move
       fails the trashed preview is restored, so a refusal never loses bytes;
    5. the `files` row is re-scanned in the same request (size/dimensions/tags/phash).
    """
    if settings is None:
        settings = load_settings()

    abs_path = _safe_media_path(candidate.rel_path, settings, allow_restricted=True)
    if not abs_path or not os.path.isfile(abs_path):
        log.warning(
            'samples: refusing — path does not resolve inside the library',
            rel_path=candidate.rel_path,
        )
        return ReplaceOutcome(ok=False, error='path_not_allowed')
    if parse_sample_name(os.path.basename(abs_path)) != candidate.hash:
        log.warning(
            'samples: refusing — filename is not the sample',
            rel_path=candidate.rel_path,
            hash=candidate.hash,
        )
        return ReplaceOutcome(ok=False, error='name_mismatch')

    if not _is_http_url(original.url):
        log.warning('samples: refusing — non-http(s) original URL', url=original.url)
        return ReplaceOutcome(ok=False, error='blocked_url')

    tmp_path = ''
    try:
        tmp_path = await _download_to_temp(original.url, os.path.dirname(abs_path), settings)
        reason = await asyncio.to_thread(
            _verify_download, tmp_path, candidate.width, candidate.height
        )
        if reason is not None:
            return ReplaceOutcome(ok=False, error=reason)

        entry = await trash_file(abs_path, reason=TRASH_REASON, settings=settings)
        if entry is None:
            log.warning(
                'samples: could not move to trash, nothing replaced',
                rel_path=candidate.rel_path,
            )
            return ReplaceOutcome(ok=False, error='trash_failed')

        try:
            os.replace(tmp_path, abs_path)
            tmp_path = ''
        except OSError as e:
            log.error('samples: could not move onto', tmp_path=tmp_path, abs_path=abs_path, error=e)
            restored = await restore_from_trash(entry.id, settings=settings)
            if restored is None:
                log.error(
                    'samples: is in trash and could not be restored',
                    rel_path=candidate.rel_path,
                    id=entry.id,
                )
            return ReplaceOutcome(ok=False, error='replace_failed', trash_id=entry.id)

        try:
            row = await _rescan_row(candidate.rel_path, abs_path, original.tags)
        except Exception as e:
            # The bytes are already correct on disk; only the row is stale.
            log.error(
                'samples: replaced but could not re-scan its row',
                rel_path=candidate.rel_path,
                error=e,
            )
            return ReplaceOutcome(
                ok=True, error='row_not_rescanned', path=candidate.rel_path,
                size=os.path.getsize(abs_path), trash_id=entry.id,
            )

        log.info(
            'samples: replaced with, preview in trash',
            rel_path=candidate.rel_path,
            url=original.url,
            row_width=row['width'],
            row_height=row['height'],
            row_size=row['size'],
            id=entry.id,
        )
        return ReplaceOutcome(
            ok=True,
            path=candidate.rel_path,
            size=int(row['size']),
            width=int(row['width']),
            height=int(row['height']),
            tags=str(row['tags']),
            trash_id=entry.id,
        )
    except _Refused as e:
        log.warning('samples: replacement of refused', rel_path=candidate.rel_path, error=e)
        return ReplaceOutcome(ok=False, error=str(e))
    finally:
        if tmp_path and os.path.exists(tmp_path):
            _silent_unlink(tmp_path)
