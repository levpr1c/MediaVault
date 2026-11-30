"""Media routes: gallery, browse, media file, thumbnail, fileinfo, fetch_file.

Экспорт: media_router
"""

import asyncio
import contextlib
import ipaddress
import os
import socket
import time
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import text

from ..auth import require_admin, require_auth
from ..config import _THUMB_BLUR_RADII
from ..config import HTTP_TIMEOUT_SHORT, UA, _norm_path, _safe_media_path, is_restricted_path, proxy_client_kwargs
from ..config import load_settings as _get_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from ..schemas import (
    BrowseResponse,
    FetchFileResponse,
    FileInfoResponse,
    GalleryResponse,
    PickFolderResponse,
)
from ..services.media_fetch import fetch_file_tags
from ..services.media_gallery import query_gallery
from ..services.media_helpers import (
    _list_dir_sync,
    file_info,
    pick_folder,
)
from ..services.media_serve import SafeStreamingResponse, library_cache_control, serve_media_file
from ..services.thumbnail import get_thumbnail, get_thumbnail_blurred
from .admin import has_permission, require_any_permission

log = get_logger(__name__)

media_router = APIRouter()

# ── Права на библиотеку: ПЕРЕЧИСЛЕНИЕ и БАЙТЫ (codex-security MEDIUM, 2026-11-29) ──
#
# Гейт `view` стоял только на HTML-оболочке `/mediavault/gallery`
# (`routes/pages.py`), а САМИ данные отдавались по `require_auth`. Скрыть UI —
# не значит защитить данные: любой аутентифицированный пользователь без `view`
# мог позвать `/api/gallery`, `/api/media`, `/api/thumbnail` и `/api/fileinfo`
# напрямую и получить всю библиотеку.
#
# Первая правка (2026-11-28) закрыла это ОБЪЕДИНЕНИЕМ прав всех страниц, что
# читают библиотеку. Объединение оказалось слишком широким для ОДНОГО из
# двух разных вопросов, которые тут задаются:
#
#   * «показать мне БАЙТЫ файла, который я и так знаю» — чтение одного
#     известного пути (превью, страница комикса, файл из результатов поиска);
#   * «перечислить мне ВСЮ библиотеку» — список всех строк `files`.
#
# Второй вопрос — это и есть ПЕРЕЧИСЛЕНИЕ, и оно не нужен ни одной странице,
# кроме тех, что сами являются списком библиотеки:
#
#   view        — /mediavault/gallery: стена (всё дерево, 15 страниц по 200)
#   tag         — content-mgmt: вкладка «Файлы» и теггер (`/api/gallery`)
#   comics-edit — content-mgmt: ComicsEditorView, пикер обложек (`/api/gallery`)
#   admin       — пресет admin содержит `view`, но право `admin` в наборе
#                 оставлено явно: роль админа управляет всей установкой
#
# НЕ перечисляют:
#   search      — /mediavault/search ищет по САЙТАМ (`/api/content-mgmt/search`),
#                 а его оверлей читает ПРЕВЬЮ известных файлов (`/api/thumbnail`).
#                 Списка библиотеки эта страница не рисует.
#   comics      — /mediavault/comics читает страницы комикса (`/api/media`,
#                 `/api/thumbnail`), каталог — из `/api/comics/*`. Списка
#                 библиотеки эта страница тоже не рисует.
#
# Именно эти два права и давали отчёт: аккаунт только с `search` получал
# ВСЮ библиотеку из `/api/gallery` (2832 строки с путями и тегами), хотя его
# страница показывает только превью конкретных файлов.
#
# Вторая правка (codex-security MEDIUM, 2026-11-29) закрыла остаток того же
# круга, и вот её доказательство, а не осторожность:
#
#   * `/api/media` отдаёт ОРИГИНАЛ файла, а не превью. Поверхность `search`
#     (`/mediavault/search`, `/mediavault/new`) его не зовёт вообще: её
#     локальные превью идут через `/api/thumbnail` (`SearchSamplesOverlay.vue`),
#     а удалённые картинки — через `proxiedCdnUrl` (`/api/cdn`) или прямой
#     remote-URL (`shared/cdnProxy.ts`, `views/new/lightbox.ts`). Поэтому
#     `search` вынесен из набора `/api/media` и остаётся на `/api/thumbnail` —
#     «только превью», ровно как просит находка.
#   * `Comics/` и `nhentai/` (`config._RESTRICTED_FOLDERS`) — это не «ещё одна
#     папка», это ОРИГИНАЛЫ комиксов. Их читает тот, чья страница работает с
#     комиксами: `comics` (ридер `/mediavault/comics`) или `comics-edit`
#     (редактор). Поэтому для restricted-пути `/api/media` дополнительно требует
#     одно из этих прав; превью остаётся доступным всем читателям, иначе у
#     view-only аккаунта плитка комикса в галерее стала бы битой.
#     admin/god проходят по роли, как и везде.
#
# Чтение НЕ-restricted байтов по известному пути остаётся у всех прав набора:
# это и есть работа этих страниц, и путь каждая из них знает из своих данных.
_LIBRARY_ENUMERATE_PERMS = ('view', 'tag', 'comics-edit', 'admin')
_LIBRARY_READ_PERMS = ('view', 'comics', 'search', 'tag', 'comics-edit', 'admin')
#: `/api/media` = ОРИГИНАЛ. Без `search`: его страница просит только превью.
_LIBRARY_ORIGINAL_PERMS = ('view', 'comics', 'tag', 'comics-edit', 'admin')
#: Права страниц, которые РАБОТАЮТ С КОМИКСАМИ (ридер и редактор).
_COMICS_ORIGINAL_PERMS = ('comics', 'comics-edit')


def _forbidden_to_detail(dep_name: str):
    """Обёртка Depends-фабрики, выравнивающая ТЕЛО 403 до `{'error': 'forbidden'}`.

    Глобальный обработчик делает `str(exc.detail)` (`app/__init__.py:508`),
    поэтому dict-деталь FastAPI уехала бы клиенту как
    `{"error": "{'error': 'forbidden', ...}"}`. Строковая деталь даёт
    документированную форму `{"error": "forbidden"}` — и это осознанно 403, а
    не редирект на логин: пользователь аутентифицирован, ему запрещено право.
    """

    def _wrap(check):
        async def _dep(request: Request) -> dict:
            try:
                return await check(request)
            except HTTPException as exc:
                if exc.status_code == 403:
                    log.debug(
                        'library gate: FORBIDDEN',
                        gate=dep_name,
                        path=request.url.path,
                    )
                    raise HTTPException(status_code=403, detail='forbidden') from exc
                raise

        return _dep

    return _wrap


def require_library_enumerate():
    """Depends: require_auth + право ПЕРЕЧИСЛИТЬ библиотеку.

    Список строк `files` целиком (`/api/gallery`). Держат те, чья страница
    САМА является списком библиотеки: стена галереи (`view`), вкладка «Файлы» и
    теггер (`tag`), пикер обложек редактора комиксов (`comics-edit`), админ.
    """
    return _forbidden_to_detail('enumerate')(
        require_any_permission(*_LIBRARY_ENUMERATE_PERMS)
    )


def require_library_read():
    """Depends: require_auth + ЛЮБОЕ право страницы, читающей байты библиотеки.

    Чтение ОДНОГО известного пути: `/api/thumbnail`, `/api/fileinfo`. Набор —
    объединение прав всех страниц, которые библиотеку рендерят (см. комментарий
    выше). `/api/media` (оригинал) держит более узкий
    `require_library_original()`.
    """
    return _forbidden_to_detail('read')(
        require_any_permission(*_LIBRARY_READ_PERMS)
    )


def require_library_original():
    """Depends: require_auth + право читать ОРИГИНАЛ файла библиотеки.

    `/api/media` отдаёт полный файл, поэтому `search` (страница которого просит
    только превью) в набор не входит. Restricted-папки дополнительно проверяются
    в самом хендлере — там известен РАЗРЕШЁННЫЙ путь.
    """
    return _forbidden_to_detail('original')(
        require_any_permission(*_LIBRARY_ORIGINAL_PERMS)
    )


async def _may_read_restricted_original(request: Request, user: dict) -> bool:
    """True, когда вызывающий вправе читать ОРИГИНАЛ из `Comics/`/`nhentai/`.

    Роль admin/god проходит без запроса, как и в `require_admin`. Остальным нужен
    `comics` или `comics-edit` — права страниц, которые с комиксами работают.
    Один `SELECT users.permissions` на запрос, и только для restricted-пути:
    именно столько же, сколько уже делает `require_any_permission` для гейта.
    """
    if user.get('role') in ('god', 'admin'):
        return True
    permissions = None
    uid = request.session.get('user_id')
    if uid is not None:
        try:
            async with get_async_session() as session:
                row = (
                    await session.execute(
                        text('SELECT permissions FROM users WHERE id = :id'),
                        {'id': uid},
                    )
                ).fetchone()
                permissions = row[0] if row else None
        except Exception:
            permissions = None
    return any(has_permission(user.get('role'), permissions, p) for p in _COMICS_ORIGINAL_PERMS)

# ── HTTP proxy constants ──
PROXY_HEADERS = {
    "User-Agent": UA,
    "Accept": "image/webp,image/apng,image/*,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.5",
    "Accept-Encoding": "gzip, deflate, br",
}

# ── Per-site referers for CDN hosts ──
# CDN отдаёт контент только с referer основного сайта (img*.joyreactor.cc
# → https://joyreactor.cc/, эталон: tasks/content_search.py). Ключ — суффикс hostname (endswith).
REFERER_MAP = {
    '.joyreactor.cc': 'https://joyreactor.cc/',
}

# ── SSRF hardening (R1b) ──
_MAX_REDIRECTS = 5

# ── External media proxy (`/api/media?path=http…`) ──
# The MOST bytes one proxied external object may put in this process's RAM.
# Enforced while streaming (routes/media.py `_read_bounded`), never by a slice
# applied after the fact: `content[:cap]` on a fully read body bounded nothing.
_EXTERNAL_PROXY_MAX_BYTES = 10 * 1024 * 1024
_EXTERNAL_PROXY_CHUNK_BYTES = 64 * 1024

# ── Danbooru CDN display proxy ──
# Browser <img> bytes bypass the server-side outbound proxy, and cdn.donmai.us
# is IP-blocked for direct clients — so Danbooru card/lightbox images go
# through GET /api/cdn?url=<absolute-cdn-url>. STRICT allowlist: exact
# hostname match only (parsed.hostname, so userinfo/subdomain tricks like
# danbooru.donmai.us@evil.test or cdn.donmai.us.evil.test never match).
# codebase grep 2026-09-25: no other donmai.us image hosts in use.
_CDN_PROXY_ALLOWED_HOSTS = frozenset({'cdn.donmai.us', 'danbooru.donmai.us'})
_CDN_PROXY_MAX_BYTES = 50 * 1024 * 1024
_CDN_PROXY_MAX_VIDEO_BYTES = 500 * 1024 * 1024
_CDN_PROXY_CHUNK_BYTES = 64 * 1024
_CDN_PROXY_REFERER = 'https://danbooru.donmai.us/'

# ── Proxied response content-type allow-list (I2) ─────────────────────────
# An upstream `image/svg+xml` is a same-origin SCRIPT when navigated to, not
# an image; `Content-Disposition` cannot save it because browsers render SVG
# inline. Only these types may be relayed inline; any other `image/*` is
# downgraded to an opaque attachment, and non-media types are rejected by the
# caller (they always were). video/* passes as-is (playback needs inline).
_PROXY_INLINE_IMAGE_TYPES = frozenset({
    'image/jpeg', 'image/png', 'image/webp', 'image/gif',
    'image/apng', 'image/bmp', 'image/avif',
})

# The external branch of /api/media (`?path=http…`) shares /api/cdn's exact
# host allow-list: without it any authenticated user could make the server
# fetch arbitrary public URLs (SSRF guard only blocks private ranges). A new
# legitimate flow must add its host HERE, explicitly, with the caller named.
_EXTERNAL_MEDIA_ALLOWED_HOSTS = _CDN_PROXY_ALLOWED_HOSTS


def _is_external_media_url_allowed(url: str) -> bool:
    """True only for http(s) URLs on an explicitly allow-listed host."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    if parsed.scheme not in ('http', 'https'):
        return False
    return (parsed.hostname or '').lower() in _EXTERNAL_MEDIA_ALLOWED_HOSTS


# ── Relocation on the request path: bounded, budgeted, memoised ──────────────
#
# The fallback exists because paths move (`scan_quick` / startup `scan_full`
# rewrite `files.path` in the background, but a link can be stale for a while).
# It used to run a COMPLETE `os.walk` over `media_dir` for every miss, and its
# only reuse control was a negative memo keyed by the caller's basename — so
# `/api/thumbnail?path=no-such-<n>` forced one full tree walk per request for an
# authenticated reader. Three controls now bound the cost, cheapest first:
#
#   1. the negative memo is keyed by the FULL requested path IN ADDITION to the
#      basename, so a request that just missed is answered from the memo and two
#      distinct paths sharing a basename do not each pay for a walk;
#   2. the walk itself is BOUNDED — at most `_RELOCATE_WALK_MAX_ENTRIES` visited
#      entries and `_RELOCATE_WALK_MAX_SECONDS` wall time — so even the one walk
#      that is allowed can never become a hang on a slow FUSE mount;
#   3. a token bucket (`_relocate_walk_tokens`) allows a burst of
#      `_RELOCATE_WALK_BURST` walks and refills one token per
#      `_RELOCATE_WALK_REFILL_SECONDS`, i.e. a steady-state cap of
#      `60 / REFILL` walks per minute across the process. A walk that FINDS the
#      file refunds its token: the budget meters misses, which are the only
#      outcome that costs a full walk and produces no bytes. Past the budget the
#      answer is the same cheap 404 it would have been, relocation is simply not
#      attempted, and nothing is memoised (a request refused for budget reasons
#      must not teach the next caller that the file is gone); the background
#      reconcilers remain the authoritative repair.
#
# Why not reuse the `files` index (`ix_files_name`) instead of walking? It
# cannot answer this question: the row for a moved file still carries the STALE
# path until a reconciler rewrites it (that is the very path that just failed
# containment), `files.name` is not unique, and the route's relocation is pinned
# by `tests/test_media_serving_guards.py` to issue NO SQL at all on a GET. So the
# bounded walk is the cheapest correct control here; the persistent half stays
# with `tasks/scan_quick.quick_scan()`.
_RELOCATE_WALK_BURST = 6
_RELOCATE_WALK_REFILL_SECONDS = 10.0
_RELOCATE_WALK_MAX_ENTRIES = 50_000
_RELOCATE_WALK_MAX_SECONDS = 2.0
_relocate_walk_tokens: float = float(_RELOCATE_WALK_BURST)
_relocate_walk_refilled_at: float = 0.0


def _relocate_walk_charge(now: float) -> bool:
    """Take one walk from the bucket; False when the rate is exhausted."""
    global _relocate_walk_tokens, _relocate_walk_refilled_at  # noqa: PLW0603
    if _relocate_walk_refilled_at == 0.0:
        _relocate_walk_refilled_at = now
    elapsed = max(0.0, now - _relocate_walk_refilled_at)
    if elapsed > 0.0:
        _relocate_walk_tokens = min(
            float(_RELOCATE_WALK_BURST),
            _relocate_walk_tokens + elapsed / _RELOCATE_WALK_REFILL_SECONDS,
        )
        _relocate_walk_refilled_at = now
    if _relocate_walk_tokens < 1.0:
        return False
    _relocate_walk_tokens -= 1.0
    return True


def _relocate_walk_refund() -> None:
    """Return the token of a walk that found the file — hits never consume budget."""
    global _relocate_walk_tokens  # noqa: PLW0603
    _relocate_walk_tokens = min(float(_RELOCATE_WALK_BURST), _relocate_walk_tokens + 1.0)


def _walk_find_bounded(media_dir: str, basename: str) -> str | None:
    """`os.walk` capped by entry count and wall time — a miss stays finite."""
    visited = 0
    deadline = time.monotonic() + _RELOCATE_WALK_MAX_SECONDS
    for root, _dirs, files in os.walk(media_dir):
        for name in files:
            visited += 1
            if name == basename:
                return os.path.join(root, name)
            if visited >= _RELOCATE_WALK_MAX_ENTRIES:
                log.warning(
                    'relocation walk hit the entry cap — giving up on this miss',
                    media_dir=media_dir,
                    entries=visited,
                )
                return None
        if time.monotonic() > deadline:
            log.warning(
                'relocation walk hit the time cap — giving up on this miss',
                media_dir=media_dir,
                entries=visited,
            )
            return None
    return None


async def _relocate_readonly(old_rel_path: str, settings: dict) -> str | None:
    """Найти файл по basename для ОТВЕТА — без единой записи в БД.

    GET обязан быть read-only (codex-security MEDIUM, 2026-11-29). Прежний
    `media_helpers._relocate_or_clean` на этом пути ещё и `UPDATE files.path`
    либо `DELETE FROM files/file_tags` для устаревшей строки, то есть
    кросс-сайтовая навигация на `/api/media?path=…` могла переписать или удалить
    строку библиотеки (сессионная кука едет на GET).

    Персистентная половина уже живёт в фоновых реконсиляторах — стартовый
    `tasks/pipeline` (`full_scan`, `tasks/scan_full.py:159`) и админский
    `scan-quick` (`tasks/scan_quick.quick_scan()`, пост-хуки импорта/экспорта):
    каждый за ОДИН обход дерева делает и relocation, и удаление устаревших строк
    в одной транзакции. Здесь остаётся только нахождение кандидата для ответа,
    и оно ограничено тремя контролями выше: memo по полному пути + basename,
    обход с потолком записей и времени, и token-bucket на обходы. См.
    комментарий у `_RELOCATE_WALK_BURST`.
    """
    from ..services import media_helpers as _mh

    md = settings.get('media_dir', '')
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    base_key = (md, basename)
    # The `full:` prefix keeps a literal relative path from colliding with a
    # bare basename in the shared memo (which `_relocate_or_clean` also fills).
    full_key = (md, f'full:{old_rel_path}')
    now = time.monotonic()
    ttl = _mh._RELOCATE_NEGATIVE_TTL
    if now - _mh._relocate_negative_cache.get(full_key, 0.0) < ttl:
        return None
    if now - _mh._relocate_negative_cache.get(base_key, 0.0) < ttl:
        return None
    if not _relocate_walk_charge(now):
        log.warning(
            'relocation walk budget exhausted — answering 404 without walking',
            media_dir=md,
        )
        return None
    found = await asyncio.to_thread(_walk_find_bounded, md, basename)
    if found:
        _relocate_walk_refund()
        _mh._relocate_negative_cache.pop(base_key, None)
        _mh._relocate_negative_cache.pop(full_key, None)
        return found
    if len(_mh._relocate_negative_cache) > 1024:
        _mh._relocate_negative_cache.clear()
    _mh._relocate_negative_cache[base_key] = time.monotonic()
    _mh._relocate_negative_cache[full_key] = time.monotonic()
    return None


def _relocated_within_roots(found: str | None, settings: dict) -> str | None:
    """Re-validate a relocation candidate AFTER resolving it.

    `_relocate_readonly` (and the background `_relocate_or_clean`) matches a
    BASENAME during `os.walk` and returns
    ``os.path.join(root, name)`` — the LINK, not its target. `os.walk` lists
    symlinked files, so a symlink planted inside ``media_dir`` (say
    ``escape.jpg → /etc/passwd``) makes relocation happily return a path that
    resolves OUTSIDE the root. The direct `_safe_media_path` call that would
    have caught this is exactly the call that FAILED, which is why the request
    reached relocation in the first place.

    So the same containment contour runs a second time on the resolved path:
    `_safe_media_path` realpaths the candidate, re-checks it against the same
    roots and refuses a path that no longer exists. Anything that resolves
    outside the approved roots is refused instead of being served.

    ``allow_restricted=True`` mirrors BOTH call sites: `/api/media` and
    `/api/thumbnail` already serve `Comics`/`nhentai` content, and relocation
    must not be a narrower door than the direct path. The security-relevant
    half here is containment AFTER realpath — a project file may live in a
    restricted folder, but nothing may live outside the roots.
    """
    if not found:
        return None
    resolved = os.path.realpath(found)
    safe = _safe_media_path(resolved, settings, allow_restricted=True)
    if safe is None:
        log.warning(
            'relocated candidate resolves outside the media roots — refusing',
            candidate=found,
            resolved=resolved,
        )
        return None
    return safe


def _sanitize_proxy_content_type(raw: str) -> tuple[str | None, bool]:
    """Map an upstream content-type to what we are willing to relay.

    Returns ``(media_type, inline)``. ``media_type`` is None when the type is
    not media at all (caller decides the error); an unsafe ``image/*`` such as
    ``image/svg+xml`` comes back as ``application/octet-stream`` with
    ``inline=False`` so the caller adds ``Content-Disposition: attachment``.
    """
    ct = (raw or '').split(';')[0].strip().lower()
    if ct.startswith('video/') or ct in _PROXY_INLINE_IMAGE_TYPES:
        return ct, True
    if ct.startswith('image/'):
        return 'application/octet-stream', False
    return None, False



def _cdn_cap_for_content_type(content_type: str) -> int:
    """Per-type upstream cap enforced without buffering: video/* → 500 MB, else 50 MB."""
    if content_type.startswith('video/'):
        return _CDN_PROXY_MAX_VIDEO_BYTES
    return _CDN_PROXY_MAX_BYTES


class _BlockedAddressError(httpx.HTTPError):
    """Raised when a proxy target resolves to a non-global (not publicly routable) address."""


class _UpstreamTooLargeError(httpx.HTTPError):
    """Upstream declared a body above the proxy cap — refused before a single byte is read."""


class _BoundedUpstream:
    """Snapshot of one upstream response whose body is capped at construction time.

    The previous code returned a live ``httpx.Response`` and sliced ``.content``
    in the caller, i.e. only AFTER the whole object (a multi-GB CDN file
    included) had been materialised in RAM. This type cannot hold more than
    ``_EXTERNAL_PROXY_MAX_BYTES``, so the limit holds on every path.
    """

    __slots__ = ('status_code', 'headers', 'content', 'reason_phrase')

    def __init__(
        self,
        status_code: int,
        headers: httpx.Headers,
        content: bytes,
        reason_phrase: str = '',
    ) -> None:
        self.status_code = status_code
        self.headers = headers
        self.content = content
        self.reason_phrase = reason_phrase


def _resolve_host(hostname: str) -> list[str]:
    """Resolve hostname to list of IP strings via socket.getaddrinfo. Returns [] on failure."""
    try:
        results = socket.getaddrinfo(hostname, None)
        return list({str(r[4][0]) for r in results})
    except (socket.gaierror, OSError):
        return []


def _is_private_ip(ip: str) -> bool:
    """True unless the address is globally routable unicast; ValueError → True (fail closed).

    ``is_global`` replaces the hand-picked flag list because that list LEAKED
    shared address space: ``ipaddress`` reports ``is_private is False`` for
    CGNAT ``100.64.0.0/10``, so ``http://100.64.0.1/...`` used to pass this gate.
    It also covers the old cases (private, loopback, link-local, unspecified)
    plus reserved / benchmarking ranges (``192.0.0.0/24``, ``198.18.0.0/15``).

    Multicast is checked SEPARATELY: ``is_global`` is True for ``224.0.0.1``, so
    ``not is_global`` alone would re-open a range the old predicate blocked.

    Семантика ОБЯЗАНА совпадать с копией в ``services/download_original.py`` —
    это два гейта одного SSRF-контура, и они держатся в синхроне.
    """
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return addr.is_multicast or not addr.is_global


def _compute_referer(netloc: str, scheme: str) -> str:
    if 'donmai.us' in netloc:
        return 'https://danbooru.donmai.us/'
    referer = f'{scheme}://{netloc}/'
    for suffix, site_referer in REFERER_MAP.items():
        if netloc.endswith(suffix):
            return site_referer
    return referer


async def _read_bounded(upstream: httpx.Response, url: str) -> _BoundedUpstream:
    """Drain a streaming upstream response, holding at most ``_EXTERNAL_PROXY_MAX_BYTES``.

    Two oversize policies, both bounded:

    * a declared ``Content-Length`` above the cap is REFUSED before reading a
      byte (``_UpstreamTooLargeError`` → 502 by the caller) — the size is known
      up front, so downloading any of it would be pure waste;
    * an undeclared body (chunked upstream) is TRUNCATED at the cap with a
      warning, which keeps the observable contract the old ``.content[:cap]``
      slice had. Turning that case into an error would be a behaviour change
      for upstreams that simply omit Content-Length.

    Отказ вместо усечения там, где размер ИЗВЕСТЕН заранее: 502 честнее
    обрезанного 200, потому что усечённый JPEG/MP4 не декодируется, а браузер
    ещё и закэширует «битый» ответ. Ту же политику «отказ, а не усечение»
    держит `/api/cdn` (`api_cdn_proxy` → `response_too_large`).
    """
    declared = upstream.headers.get('content-length', '')
    if declared.isdigit() and int(declared) > _EXTERNAL_PROXY_MAX_BYTES:
        log.warning(
            'api_media: upstream declared body above proxy cap — refusing',
            url=url,
            declared=int(declared),
            cap=_EXTERNAL_PROXY_MAX_BYTES,
        )
        raise _UpstreamTooLargeError(
            f'upstream body declared {declared} bytes, proxy cap is {_EXTERNAL_PROXY_MAX_BYTES}',
        )
    body = bytearray()
    async for chunk in upstream.aiter_bytes(_EXTERNAL_PROXY_CHUNK_BYTES):
        if not chunk:
            continue
        remaining = _EXTERNAL_PROXY_MAX_BYTES - len(body)
        if len(chunk) > remaining:
            body.extend(chunk[:remaining])
            log.warning(
                'api_media: upstream body crossed proxy cap — truncating',
                url=url,
                cap=_EXTERNAL_PROXY_MAX_BYTES,
            )
            break
        body.extend(chunk)
    return _BoundedUpstream(
        upstream.status_code,
        upstream.headers,
        bytes(body),
        upstream.reason_phrase,
    )


async def _fetch_once(url: str, referer: str, timeout: float) -> _BoundedUpstream:
    """One upstream GET, streamed and bounded — the body is never fully buffered.

    ``client.stream`` keeps the body lazy, so the first over-cap chunk ends the
    read instead of the whole object having been loaded into memory already.
    The context manager closes the response (and its connection) on EVERY exit:
    success, cap, upstream error and cancellation alike.
    """
    async with httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=False,
        headers=PROXY_HEADERS,
        **proxy_client_kwargs(),
    ) as client, client.stream(
        'GET',
        url,
        headers={**PROXY_HEADERS, 'Referer': referer},
    ) as upstream:
        return await _read_bounded(upstream, url)


async def _proxy_with_retry(url: str, max_retries: int = 5) -> _BoundedUpstream:
    timeouts = [5, 10, 15, 20, 30]  # seconds — total budget ~80s
    current_url = url
    for _redirect_idx in range(_MAX_REDIRECTS + 1):
        parsed = urlparse(current_url)
        if parsed.scheme not in ('http', 'https'):
            raise _BlockedAddressError(f'unsupported scheme: {parsed.scheme}')
        hostname = parsed.hostname
        if not hostname:
            raise _BlockedAddressError(f'no hostname in URL: {current_url}')
        ips = await asyncio.to_thread(_resolve_host, hostname)
        if not ips or any(_is_private_ip(ip) for ip in ips):
            raise _BlockedAddressError(f'blocked private address: {hostname} -> {ips}')
        referer = _compute_referer(parsed.netloc, parsed.scheme)
        for attempt in range(max_retries):
            timeout = timeouts[attempt]
            try:
                resp = await _fetch_once(current_url, referer, timeout)
                if resp.status_code == 200:
                    log.debug(
                        'api_media: proxy success for',
                        current_url=current_url,
                        attempt=attempt + 1,
                        timeout=timeout,
                    )
                    return resp
                if resp.status_code in (301, 302, 303, 307, 308):
                    location = resp.headers.get('location')
                    if location:
                        current_url = urljoin(current_url, location)
                        break
                log.debug(
                    'api_media: upstream returned for',
                    status_code=resp.status_code,
                    current_url=current_url,
                )
                return resp
            except _BlockedAddressError:
                raise
            except (httpx.TimeoutException, httpx.ConnectError, httpx.ReadTimeout) as e:
                if attempt < max_retries - 1:
                    log.debug(
                        'api_media: retry for',
                        attempt=attempt + 1,
                        max_retries=max_retries,
                        current_url=current_url,
                        timeout=timeout,
                        error=e,
                    )
                else:
                    log.debug(
                        'api_media: all retries failed for',
                        max_retries=max_retries,
                        current_url=current_url,
                        error=e,
                    )
                    raise
            except httpx.HTTPError:
                raise
        else:
            continue
    raise _BlockedAddressError(f'too many redirects (>{_MAX_REDIRECTS}) for {url}')


async def _proxy_external(filepath: str, is_head: bool) -> Response:
    """Proxy an external HTTP URL through the SSRF-guarded client (api_media helper)."""
    # F1: the SSRF guard below only blocks private ranges; without a host
    # allow-list /api/media?path=http… is an authenticated open relay.
    if not _is_external_media_url_allowed(filepath):
        log.warning(
            'api_media: external URL host not allow-listed',
            host=(urlparse(filepath).hostname or ''),
        )
        raise HTTPException(404)
    try:
        upstream = await _proxy_with_retry(filepath)
        if upstream.status_code != 200:
            if upstream.status_code in (403, 404):
                # Pass through CDN blocks / not found as a plain Response
                # (cannot return httpx.Response — FastAPI jsonable_encoder hits TransportSocket).
                # Never relay the upstream document type: an error page served
                # inline on our origin is the same hazard as I1.
                # `content` is already capped by `_read_bounded`, so no extra slice.
                return Response(
                    content=upstream.content,
                    status_code=upstream.status_code,
                    media_type='text/plain',
                    headers={'X-Content-Type-Options': 'nosniff'},
                )
            log.warning(
                'api_media: upstream returned for',
                status_code=upstream.status_code,
                reason_phrase=upstream.reason_phrase,
                filepath=filepath,
            )
            raise HTTPException(502, detail=f'Upstream returned {upstream.status_code}')
        raw_ct = upstream.headers.get('content-type', 'application/octet-stream')
        ct, inline = _sanitize_proxy_content_type(raw_ct)
        if ct is None:
            log.debug('api_media: upstream content-type is not an image or video', ct=raw_ct)
            if 'text/html' in raw_ct:
                log.warning(
                    'api_media: upstream returned non-image content (text/html) for',
                    status_code=upstream.status_code,
                    reason_phrase=upstream.reason_phrase,
                    filepath=filepath,
                )
                raise HTTPException(502, detail='Upstream returned non-image content (text/html)')
            raise HTTPException(404)
        headers = {'X-Content-Type-Options': 'nosniff'}
        if not inline:
            headers['Content-Disposition'] = 'attachment'
        # `_proxy_with_retry` already returned a body bounded at
        # `_EXTERNAL_PROXY_MAX_BYTES`; slicing here again would only hide a
        # future regression in that guarantee.
        body = upstream.content
        if is_head:
            return Response(
                content=b'',
                media_type=ct,
                headers={
                    'Content-Length': str(len(body)),
                    **headers,
                },
            )
        return Response(content=body, media_type=ct, headers=headers)
    except httpx.HTTPError as e:
        log.debug('api_media: proxy error for', filepath=filepath, error=e)
        raise HTTPException(502, detail=f'Proxy error: {e}') from e


# ══════════════════════════════════════════════════════════════
# Routes
# ══════════════════════════════════════════════════════════════


@media_router.get('/api/gallery', response_model=GalleryResponse)
async def api_gallery(request: Request, user: dict = Depends(require_library_enumerate())):
    """Return files from DB with pagination for MediaVault gallery.

    ГЕЙТ: ``require_library_enumerate()`` — ПЕРЕЧИСЛЕНИЕ библиотеки, а не
    чтение байтов. Держат ``view`` (стена галереи), ``tag`` (вкладка «Файлы» и
    теггер), ``comics-edit`` (пикер обложек редактора комиксов) и ``admin``.
    ``search`` и ``comics`` — не держат: их страницы библиотеку не
    перечисляют (см. комментарий над наборами прав выше).

    Query params:
        page: 1-based page number (default 1); <1, не-integer или выше
            `_GALLERY_PAGE_CAP` → 400.
        per_page: элементов на страницу; >200 клампится до 200 (документированный
            выбор вместо 400). ``per_page=0`` (и отрицательные) сохраняют LEGACY
            fetch-all поведение — DEPRECATED, поддерживается до переезда фронта
            на серверную пагинацию (plan task 7).
        from_date / to_date: unix-секунды (mtime). Не-целое, отрицательное или
            from_date > to_date → 400 (раньше — 500 с текстом исключения или
            молча пустая страница).
        q: case-insensitive подстрока по name ИЛИ tags (паритет со старым
            клиентским предикатом TagManagerView.applyFilters()).
        untagged: 'true'/'1'/'yes' → только строки без реальных тегов, т.е.
            NOT _has_non_meta_tags(tags) (мета-теги и N:N аспекты не считаются).
        tagged: 'true'/'1'/'yes' → только строки с реальными тегами, т.е.
            _has_non_meta_tags(tags) — «показывать только с тегами». Инверсия
            untagged на том же предикате; total/pages отражают отфильтрованный
            набор, т.к. WHERE общий для выборки и COUNT.
        sort: 'name' (COLLATE NOCASE ASC), 'newest' (mtime DESC),
            'oldest' (mtime ASC); неизвестное/пустое → fallback 'name'.
        comics_scope: 'all' (default, прежнее поведение) | 'exclude' | 'only'.
            Вторая комикс-ось, отдельная от чипов `folder`/`folders`: те отвечают
            «с какого сайта строка» (``source_site``), эта — «страница ли это
            комикса вообще», и потому включает членство в ``comic_pages``.
            ``exclude`` убирает 1251 страницу, которая лежит под
            ``Downloads/HentaiChan/…``/``Downloads/JoyReactor/…`` и по
            ``source_site`` комиксом не считается; ``only`` оставляет
            объединение ``source_site ∈ comics_source_ids()`` и ``comic_pages``.
            Применяется в общем WHERE, поэтому ``total``/``pages`` её видят.
            Неизвестное значение трактуется как 'all'.

    Ответ сохраняет все прежние ключи и добавляет ``pages`` =
    ceil(total/per_page) (1 в legacy fetch-all режиме).
    """
    settings = _get_settings()
    return await query_gallery(request, settings)


@media_router.post('/api/pick_folder', response_model=PickFolderResponse)
async def api_pick_folder(request: Request, user: dict = Depends(require_admin)):
    """Open system folder picker dialog.

    Hybrid (F-7): try zenity → kdialog as before, but when neither is available
    (FileNotFoundError, timeout, or empty stdout) return ``{'path': None}`` so the
    frontend can fall back to a manual-input modal instead of failing with 400.
    """
    try:
        data = await request.json()
    except Exception:
        data = {}
    return pick_folder(data.get('type', 'folder'))


@media_router.get('/api/browse', response_model=BrowseResponse)
async def api_browse(request: Request, user: dict = Depends(require_admin)):
    """Browse filesystem directories, confined to the media_dir root (F-2).

    Browse works ONLY inside ``settings['media_dir']`` (the root chosen in the
    admin DatabaseView). Any requested path that resolves outside that root —
    e.g. ``/etc``, ``/home``, ``/`` — is rejected with 403. The resolved path is
    also run through ``_safe_media_path()`` (the SSRF containment contour).
    """
    settings = _get_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        # No media_dir configured → nothing to browse.
        return {'path': None, 'parent': None, 'entries': []}
    root = _norm_path(media_dir)
    path = request.query_params.get('path', '')
    if not path:
        safe_path = root
    else:
        requested = _norm_path(path)
        if requested == root:
            # The root itself is not "inside" itself for _safe_media_path, so
            # allow it explicitly.
            safe_path = root
        else:
            # Resolve through the SSRF containment contour, then enforce strict
            # media_dir-root containment (browse must not escape media_dir).
            safe_path = _safe_media_path(path, settings, allow_restricted=True)
            if safe_path is None or not safe_path.startswith(root.rstrip('/') + '/'):
                return JSONResponse(status_code=403, content={'error': 'forbidden'})
    try:
        entries = await asyncio.to_thread(_list_dir_sync, safe_path, media_dir)
        parent = os.path.dirname(safe_path) if safe_path != root else None
        return {'path': safe_path, 'parent': parent, 'entries': entries}
    except OSError as e:
        return JSONResponse(status_code=400, content={'error': str(e)})


@media_router.api_route('/api/media', methods=['GET', 'HEAD'])
async def api_media(request: Request, user: dict = Depends(require_library_original())):
    """Serve media file with Range support for video.

    ГЕЙТ: ``require_library_original()`` — ОРИГИНАЛ одного известного пути.
    Без ``search`` (его страница просит только превью, см. комментарий над
    наборами прав), и для ``Comics/``/``nhentai/`` дополнительно нужно право
    страницы, которая с комиксами работает (``comics`` или ``comics-edit``).

    GET НЕ ПИШЕТ. Файл, найденный по basename, отдаётся из памяти; персистентный
    relocation и чистка устаревших строк — работа фонового
    ``tasks/scan_quick.quick_scan()``, а не побочный эффект чтения.
    """
    from .. import state as _state
    _vm = _state.vault_manager
    if _vm is not None:
        _gate = await _vm.gate()
        if _gate is not None:
            return _gate
    is_head = request.method == 'HEAD'
    filepath = request.query_params.get('path', '')
    if not filepath:
        log.debug('api_media: missing path')
        raise HTTPException(404)
    settings = _get_settings()
    safe = _safe_media_path(filepath, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        # HTTP URLs should skip relocation — it does os.walk across entire media_dir
        if not filepath.startswith('http'):
            # Relocation matches a basename, so the candidate must be re-checked
            # after realpath: a symlink inside media_dir may point outside it.
            safe = _relocated_within_roots(await _relocate_readonly(filepath, settings), settings)
        if not safe:
            if filepath.startswith('http'):
                log.debug('api_media: proxying external', url=filepath)
                return await _proxy_external(filepath, is_head)
            log.debug('api_media: not found', path=filepath)
            raise HTTPException(404)
        log.debug('api_media: relocated →', path=filepath, safe=safe)
    if is_restricted_path(safe) and not await _may_read_restricted_original(request, user):
        log.debug(
            'api_media: restricted original without a comics permission — refusing',
            path=safe,
        )
        raise HTTPException(status_code=403, detail='forbidden')
    return serve_media_file(request, filepath, safe, settings)


@media_router.get('/api/cdn')
async def api_cdn_proxy(request: Request, user: dict = Depends(require_auth)):
    raw = request.query_params.get('url', '')
    if not raw:
        return JSONResponse(status_code=400, content={'error': 'missing_url'})
    try:
        parsed = urlparse(raw)
    except Exception:
        return JSONResponse(status_code=400, content={'error': 'invalid_url'})
    host = (parsed.hostname or '').lower()
    if parsed.scheme not in ('http', 'https') or host not in _CDN_PROXY_ALLOWED_HOSTS:
        return JSONResponse(status_code=400, content={'error': 'url_not_allowed'})
    headers = {
        'User-Agent': UA,
        'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8',
        'Referer': _CDN_PROXY_REFERER,
    }
    range_header = request.headers.get('range')
    if range_header:
        headers['Range'] = range_header
    client = httpx.AsyncClient(timeout=HTTP_TIMEOUT_SHORT, headers=headers, **proxy_client_kwargs())
    stream_ctx = client.stream('GET', raw, headers=headers)
    try:
        upstream = await stream_ctx.__aenter__()
    except httpx.HTTPError as e:
        await client.aclose()
        log.debug('api_cdn: proxy error', host=host, error_type=type(e).__name__)
        return JSONResponse(status_code=502, content={'error': 'proxy_error'})

    async def _aclose_upstream() -> None:
        with contextlib.suppress(Exception):
            await stream_ctx.__aexit__(None, None, None)
        with contextlib.suppress(Exception):
            await client.aclose()

    if upstream.status_code not in (200, 206):
        await _aclose_upstream()
        log.debug('api_cdn: upstream', status_code=upstream.status_code, host=host)
        return JSONResponse(status_code=502, content={'error': 'upstream_error'})
    ct = upstream.headers.get('content-type', '').split(';')[0].strip().lower()
    relay_ct, inline = _sanitize_proxy_content_type(ct)
    if relay_ct is None:
        await _aclose_upstream()
        return JSONResponse(status_code=502, content={'error': 'unsupported_content_type'})
    cap = _cdn_cap_for_content_type(ct)
    clen = upstream.headers.get('content-length', '')
    if clen.isdigit() and int(clen) > cap:
        await _aclose_upstream()
        return JSONResponse(status_code=413, content={'error': 'response_too_large'})

    status = 206 if upstream.status_code == 206 else 200
    out_headers = {
        'Cache-Control': 'public, max-age=86400',
        'Accept-Ranges': upstream.headers.get('accept-ranges', 'bytes'),
        'X-Content-Type-Options': 'nosniff',
    }
    if not inline:
        # image/svg+xml (and any non-allow-listed image type) must never
        # render as a same-origin document.
        out_headers['Content-Disposition'] = 'attachment'
    if 'content-length' in upstream.headers:
        out_headers['Content-Length'] = upstream.headers['content-length']
    if status == 206 and 'content-range' in upstream.headers:
        out_headers['Content-Range'] = upstream.headers['content-range']

    async def _cdn_body():
        seen = 0
        try:
            async for chunk in upstream.aiter_bytes(_CDN_PROXY_CHUNK_BYTES):
                if not chunk:
                    continue
                seen += len(chunk)
                if seen > cap:
                    log.debug('api_cdn: mid-stream cap exceeded', host=host, cap=cap)
                    break
                yield chunk
        except (asyncio.CancelledError, GeneratorExit):
            log.debug('api_cdn: client disconnected', host=host)
        except httpx.HTTPError as e:
            log.debug('api_cdn: mid-stream error', host=host, error_type=type(e).__name__)
        finally:
            await _aclose_upstream()

    log.debug('api_cdn: streaming', host=host, ct=relay_ct, status=status)
    return SafeStreamingResponse(
        _cdn_body(),
        status_code=status,
        media_type=relay_ct,
        headers=out_headers,
    )


@media_router.get('/api/thumbnail')
async def api_thumbnail(request: Request, user: dict = Depends(require_library_read())):
    """Serve the AVIF thumbnail this endpoint produced, or an honest 415.

    Same auth (`require_library_read`, the union of the permissions of every page
    that renders library bytes), same containment (`_safe_media_path`,
    `allow_restricted=True`), same vault gate. `require_library_read` is the
    BYTES set: one known path in, that file's bytes out — unlike
    `/api/gallery`, which is the ENUMERATION set and answers with the whole
    `files` table. Auth is TRI-state through `require_auth` → `auth._users_state()`:
    a database failure is `unknown` and answers 503 `auth_unavailable`, never
    anonymous; zero users is the only intentional anonymous case. If the blurred
    variant cannot be
    produced the handler falls through to the ordinary thumbnail — and if THAT
    fails there is no third step any more. It used to serve the untouched
    original for images / 404 for video; the original came out of a bare
    `FileResponse`, which types itself from the extension, so `.svg`/`.html`/`.js`
    in the library shipped inline as `image/svg+xml` / `text/html` on the app
    origin — a script executor wearing an image URL. Now: AVIF or
    `415 {'error': 'thumbnail_unavailable'}`. Nothing else is reachable.

    `?blur=<px>` — a PRE-BAKED defocused variant of the same crop, served small
    (`services/thumbnail.py:get_thumbnail_blurred`). It exists because a live
    `filter: blur()` costs this engine a rasterisation per frame inside any box
    that animates; a decoded bitmap costs nothing. The set of accepted radii is
    closed (`config._THUMB_BLUR_RADII`), anything else is `400 invalid_blur`.
    """
    from .. import state as _state
    _vm = _state.vault_manager
    if _vm is not None:
        _gate = await _vm.gate()
        if _gate is not None:
            return _gate
    filepath = request.query_params.get('path', '')
    if not filepath:
        log.debug('api_thumbnail: missing path')
        raise HTTPException(404)
    blur = 0
    blur_raw = request.query_params.get('blur')
    if blur_raw is not None:
        try:
            blur = int(blur_raw)
        except (TypeError, ValueError):
            return JSONResponse(status_code=400, content={'error': 'invalid_blur'})
        if blur not in _THUMB_BLUR_RADII:
            return JSONResponse(status_code=400, content={'error': 'invalid_blur'})
    settings = _get_settings()
    safe = _safe_media_path(filepath, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        # A relocated candidate is matched by basename; re-run containment on the
        # RESOLVED path so a symlink inside media_dir cannot point outside it.
        safe = _relocated_within_roots(await _relocate_readonly(filepath, settings), settings)
        if not safe:
            log.debug('api_thumbnail: not found', path=filepath)
            raise HTTPException(404)
    if blur:
        data = await asyncio.to_thread(get_thumbnail_blurred, safe, blur)
        if not data:
            # The SAME fallback the plain call has, not a new failure mode.
            data = await asyncio.to_thread(get_thumbnail, safe)
    else:
        data = await asyncio.to_thread(get_thumbnail, safe)
    if data:
        # AUTHENTICATED bytes: `private`, never `public` (and `no-store` on the
        # vault mount) — a shared cache must not relay one session's preview to
        # the next. `Vary: Cookie` states the same thing to the cache.
        cache_control = library_cache_control(settings, safe)
        # The radius is part of the ETag because it is part of the entity: the same
        # path answers two different byte streams, and a shared validator would let
        # a proxy hand the sharp file to a request that asked for the blurred one.
        suffix = f'-b{blur}' if blur else ''
        etag = f'"{int(os.path.getmtime(safe))}-{len(data)}{suffix}"'
        return Response(
            content=data,
            media_type='image/avif',
            headers={
                'Cache-Control': cache_control,
                'ETag': etag,
                'Content-Length': str(len(data)),
                'Vary': 'Cookie',
            },
        )
    # ── NO ORIGINAL FALLBACK: this endpoint answers only with bytes IT produced ──
    # It used to hand the untouched original to `SafeFileResponse`, which guesses
    # the type from the extension — so a `.svg`/`.html`/`.js` file in the library
    # came back as `image/svg+xml` / `text/html` INLINE on the app origin, and a
    # cross-site link to `/api/thumbnail?path=…` ran attacker script with the
    # victim's session authority (the `csrf` cookie is not HttpOnly).
    #
    # A thumbnail is AVIF or nothing. 415 is the honest answer: the client asked
    # for a preview and this file has no preview. The wall does not lose a picture
    # it ever had — an `<img>` cannot decode HTML/JS and never rendered those
    # files, and for the handful of images PIL cannot open the old full-size
    # original was already a different frame inside a fixed box.
    log.debug('api_thumbnail: no thumbnail producible', path=safe)
    return JSONResponse(status_code=415, content={'error': 'thumbnail_unavailable'})


@media_router.get('/api/fileinfo', response_model=FileInfoResponse)
async def api_fileinfo(request: Request, user: dict = Depends(require_library_read())):
    """File info: size, dimensions, DB tags.

    ГЕЙТ: ``require_library_read()`` — чтение ОДНОГО известного пути, а не
    перечисление: за один запрос приходит ровно один файл, списка тут нет и
    быть не может. ``/api/gallery`` — единственный эндпоинт, который отдаёт
    перечисление, и он за ``require_library_enumerate()``.

    Держат ``tag`` (теггер и ручной tagfetch читают теги файла через него) и
    остальные, кто читает байты.
    """
    settings = _get_settings()
    raw_path = request.query_params.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not media_dir or not raw_path:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    safe = _safe_media_path(raw_path, settings, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        return JSONResponse(status_code=404, content={'error': 'file not found'})
    return await file_info(raw_path, safe, settings)


@media_router.get('/api/fetch_file', response_model=FetchFileResponse)
async def api_fetch_file(request: Request, user: dict = Depends(require_admin)):
    """Fetch tags by MD5 from Rule34 and Danbooru."""
    settings = _get_settings()
    rel_path = request.query_params.get('path', '')
    media_dir = settings.get('media_dir', '')
    log.debug('[FetchFile] entry', rel_path=rel_path, media_dir=media_dir)
    if not rel_path or not media_dir:
        return JSONResponse(status_code=400, content={'error': 'bad params'})
    filepath = _safe_media_path(rel_path, settings, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return JSONResponse(status_code=404, content={'error': 'file not found'})
    return await fetch_file_tags(rel_path, filepath, settings)
