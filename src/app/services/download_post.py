"""ONE path for «скачать ОРИГИНАЛ поста и проиндексировать его».

До этого модуля одна и та же работа была выписана в четырёх местах и разъехалась
(планировщик «Что нового» качал в никуда, а `files.width/height` у оригиналов
оставались нулями):

==============================================  ==============================
место                                            что делало
==============================================  ==============================
``tasks/content_search_dl_file.py``              один файл → `Downloads/<Site>/`
``services/download_original.py``                sample → оригинал по md5
``tasks/content_search_dl_joyreactor.py``        все файлы поста JoyReactor
``tasks/content_search_dl_manga.py``             все страницы nhentai-галереи
==============================================  ==============================

Публичная поверхность — три функции, и это НЕ три копии одной:

``download_post_original``
    Полный вход для ОДНОГО файла: каталог назначения → имя → скачать (если файла
    ещё нет) → определить личность поста → записать строку → вернуть что вышло.
    Его зовут ``tasks/content_search_dl_file`` (живой путь поиска), обёртка
    ``services/download_original.download_and_store_original`` (sample→оригинал)
    и `tasks/new_feed_download` (кнопка «Что нового»).
``fetch_original``
    Единственная HTTP-загрузка тела файла: потоковое письмо на диск, UA,
    Referer, опциональный SSRF-гард. Вынесен отдельно, потому что два
    мульти-файловых сайта КАЧАЮТ ПАРАЛЛЕЛЬНО (``asyncio.gather``), а пишут в БД
    последовательно — если бы они звали ``download_post_original`` на каждый
    файл, транзакции пошли бы параллельно, чего в живом приложении не было.
``index_download``
    Единственная запись строки ``files`` для файла, уже лежащего на диске:
    ``find_file_in_db`` → ``db_index.index_downloaded_file`` → commit.

Сверх этого: ``require_storage`` (один страж «библиотека смонтирована»),
``source_folder`` (единственная карта «сырой source → ``Downloads/<Folder>``»)
и ``is_downloadable_source`` (чем вообще можно качать файл).

## Что РАЗЛИЧАЕТСЯ у вызывающих — намеренно, и где это записано

* **правило определения даты/номера поста.** `dl_file` для r34 зовёт
  ``_ensure_r34_download_categories`` — то же обращение, что уже делает
  категоризацию, поэтому личность поста приходит «бесплатно»; sample→оригинал
  зовёт ``resolve_post_stamp`` только когда не знает ни даты, ни номера;
  JoyReactor/nhentai знают пост заранее. Поэтому ``stamp_resolver`` — параметр:
  общая функция не гадает, какой lookup уместен, а зовёт тот, что передали.
* **мульти-файловость.** Пост JoyReactor/nhentai — это каталог и N файлов,
  параллельная загрузка и (у JR) ``metadata.json``, (у манги) строка ``comics``.
  Они берут ``fetch_original`` + ``index_download`` по отдельности; общий вход
  ``download_post_original`` описывает РОВНО ОДИН файл.
* **очистка sample-строк.** Только sample→оригинал удаляет (в корзину!) строки
  ``sample_<md5>%`` перед вставкой — это смысл того пути, а не общая работа.
* **классификация после записи** (sfw/content_kind) и сохранение
  ``tags_by_category`` — то, что делает живой путь поиска; остальные не делали
  этого и продолжают не делать.

## Индексация

Строка всегда пишется через канонический ``db_index.index_downloaded_file``:
``source_site`` (канонизированный), ``post_date``/``post_id`` (COALESCE на UPDATE,
никогда из ``mtime``), реальные ``width``/``height`` (PIL/ffprobe — поэтому у
видео они больше не нулевые), ``folder_type`` из каталога назначения и теги,
слитые с автоматическими. Коммит — здесь, один на файл.
"""

import asyncio
import contextlib
import os
import re
import tempfile
from collections.abc import Awaitable, Callable, Iterable
from urllib.parse import urlparse

import httpx

from .. import state as _state
from ..config import HTTP_TIMEOUT_LONG, MAX_DOWNLOAD_BYTES, SSRFBlocked, UA, pinned_transport
from ..database import _ensure_categories, get_async_session
from ..logging_setup import get_logger
from .content_search_download import _SOURCE_FOLDER, safe_download_extension
from .db_index import (
    canonical_source_site,
    coerce_post_date,
    coerce_post_id,
    index_downloaded_file,
)
from .media_helpers import find_file_in_db, get_file_type

log = get_logger(__name__)

class DownloadError(Exception):
    """A body fetch that failed. Wrappers decide: raise (task) or count (fanout)."""


# ── Пути и имена ──────────────────────────────────────────────────────────


def source_folder(source: str | None) -> str:
    """``Downloads/<folder>`` for a raw *source* token — one mapping, no copies.

    ``r34``/``dan`` keep their historical Title-case folders, the canonical ids
    (``rule34``/``danbooru``/``ehentai``) resolve to the SAME folder so a post
    downloaded from the search page («dan») and from the wall («danbooru») do
    not split into two directories. Anything token-shaped passes through
    lowercased (a source id the map does not know); nothing else is allowed
    into a path — an empty/hostile source becomes ``unknown``.
    """
    raw = str(source or '').strip().lower()
    if raw in _SOURCE_FOLDER:
        return _SOURCE_FOLDER[raw]
    site = canonical_source_site(raw)
    if site and site in _SOURCE_FOLDER:
        return _SOURCE_FOLDER[site]
    if site:
        return site
    return 'unknown'


def is_downloadable_source(source: str | None) -> bool:
    """True when *source* names a site whose FILES this app downloads by URL.

    joyreactor is excluded on purpose: there the unit is a post, fetched through
    the GraphQL client, not a single ``file_url``.
    """
    raw = str(source or '').strip().lower()
    if raw in _SOURCE_FOLDER:
        return True
    site = canonical_source_site(raw)
    return bool(site and site in _SOURCE_FOLDER)


def default_filename(file_url: str, md5: str = '') -> str:
    """Name on disk for a remote file: the remote basename, extension clamped.

    The extension comes from a REMOTE url (third-party JSON) and decides what
    ``/api/media`` later renders, so it goes through ``safe_download_extension``.
    A known *md5* names the file after it instead — that is the
    ``sample_<md5>`` → original convention, and it keeps
    ``artist_feed_posts.mark_already_local``'s ``files.name`` digest match
    working for any URL whose basename is not already the hash.
    """
    ext = safe_download_extension(file_url)
    if md5:
        # The md5 comes from a request body; only token characters may reach a
        # filename (a `../` there would walk out of the library directory).
        safe_md5 = re.sub(r'[^0-9a-zA-Z_-]', '', str(md5))
        if safe_md5:
            return f'{safe_md5}{ext}'
    base = os.path.basename(urlparse(str(file_url or '')).path) or 'download'
    stem, _raw = os.path.splitext(os.path.basename(base))
    return (stem or 'download') + ext


def require_storage(settings: dict) -> str:
    """Return ``media_dir`` or raise the historical ValueError of the tasks.

    The same two sentences ``tasks/content_search_dl_{file,manga,joyreactor}``
    have always raised, so their routes and callers keep their messages; an
    unmounted vault is NOT "nothing to do", it is a refusal to write.
    """
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')
    return media_dir


def default_referer(source: str | None, file_url: str) -> str | None:
    """Referer a site demands for its own files, or ``None`` (send none).

    Two measured rules, kept here so every downloader asks the same way:
    danbooru's CDN wants danbooru, HentaiChan's CDN wants hentaichan.
    """
    if 'donmai.us' in (urlparse(str(file_url or '')).netloc or ''):
        return 'https://danbooru.donmai.us/'
    site = canonical_source_site(source)
    if site == 'hentaichan':
        from backends.hentaichan.transport import DEFAULT_BASE_URL as _HENTAICHAN_BASE_URL

        return f'{_HENTAICHAN_BASE_URL}/'
    return None


# ── Загрузка тела ─────────────────────────────────────────────────────────


def _new_partial_path(dest_path: str) -> str:
    """Dot-prefixed temp file NEXT TO the destination (same filesystem).

    The leading dot is load-bearing, not cosmetic: every walker in this app skips
    names that start with ``.`` (``tasks/scan_helpers``, ``scan_full``,
    ``scan_quick``, ``services/workers``, ``tasks/tagfetch_*``), so a temp file
    left behind by a hard kill can never be indexed as a medium. The same
    directory is what makes the closing ``os.replace`` atomic.
    """
    directory = os.path.dirname(os.path.abspath(dest_path))
    fd, tmp_path = tempfile.mkstemp(prefix='.mvdl-', suffix='.part', dir=directory)
    os.close(fd)
    return tmp_path


def _discard_partial(tmp_path: str | None) -> None:
    """Remove the temp file, if one was created. Never raises."""
    if not tmp_path:
        return
    with contextlib.suppress(OSError):
        os.remove(tmp_path)


def is_complete_download(path: str) -> bool:
    """True when *path* is a finished body, not the leftover of an aborted one.

    ``fetch_original`` streams into ``.mvdl-*.part`` and renames onto the final
    name only after the response was fully consumed, so a partial body can no
    longer appear under the final name on any path that goes through it. What can
    still be there is a zero-byte file: an older direct-write build died between
    ``open`` and the first chunk, or somebody ran ``touch``. Existence alone
    therefore is NOT proof of a completed download — a regular file with at least
    one byte is the cheapest surviving sanity check, and it is enough because the
    writer never publishes an empty stream under the final name.
    """
    try:
        return os.path.isfile(path) and os.path.getsize(path) > 0
    except OSError:
        return False


async def fetch_original(
    file_url: str,
    dest_path: str,
    *,
    settings: dict,
    referer: str | None = None,
    timeout: float | None = None,
    validate_url: bool = False,
) -> int:
    """Stream *file_url* into *dest_path*; return the number of bytes written.

    Raises :class:`DownloadError` for every remote failure (non-200, blocked
    URL, transport error) — a caller that fans out counts them, a caller that
    is one task raises them further.

    *validate_url* is opt-in because it is not free (a DNS resolution before
    and after the request) and because the pre-existing single-file downloads
    never asked for it; the sample→original path and the wall button do pass
    it, exactly as ``/api/download-original`` always did.

    The connection itself is always pinned (`config.PinnedAsyncTransport`): the
    host is resolved once, every answer must be public, and *file_url*'s host is
    replaced by that address before the socket is opened. That — not the
    boolean above — is what makes a rebinding answer unable to redirect the
    fetch; the boolean is only the cheap pre-check that yields `blocked_url`
    instead of a transport error.

    With an http(s) proxy the NAME has to reach the proxy (the CONNECT target
    is the name, and httpcore takes the TLS server name from the same host),
    so the proxy resolves it itself. The gate then refuses any host outside
    `app.config.TRUSTED_PROXY_HOSTS` — an honest `blocked_url`, never a hang.

    The body is bounded by ``config.MAX_DOWNLOAD_BYTES`` — the SAME aggregate
    cap `services.replace_original` applies, imported from one place. A declared
    `Content-Length` above it is refused before the destination is opened; a
    chunked body (no declared length) is counted as it streams and aborted the
    moment it crosses the cap. Either way the partial file is deleted and the
    caller sees ``too_large``, so an authenticated request can never fill the
    media disk with one response.

    The body is written to a dot-prefixed temp file in the destination directory
    and renamed onto *dest_path* with ``os.replace`` only after the response has
    been fully consumed and closed. So *dest_path* is either absent, the previous
    content, or the complete new body — never a prefix of one. Every failure path
    (``too_large``, a transport error, an OS error, and cancellation) removes the
    temp file, so an interrupted download leaves nothing behind at either path.
    """
    if validate_url and not await _url_allowed(file_url, settings):
        raise DownloadError('blocked_url')
    headers = {'User-Agent': UA}
    if referer:
        headers['Referer'] = referer
    written = 0
    partial_path: str | None = None
    try:
        async with httpx.AsyncClient(
            timeout=timeout or HTTP_TIMEOUT_LONG,
            follow_redirects=False,
            transport=pinned_transport(settings),
        ) as client:
            async with client.stream('GET', file_url, headers=headers) as response:
                if response.status_code != 200:
                    raise DownloadError(f'HTTP {response.status_code}')
                # No post-request URL re-check here on purpose: it resolved the
                # name a third time and answered about the name, not about the
                # socket that was opened. Every hop — including a redirect
                # target, if `follow_redirects` is ever switched on — passes
                # through the same transport, which validates and pins it.
                # A declared length is an early refusal, not the bound: the
                # counter below enforces the cap whatever the headers say, and
                # a response with no header mapping simply declares nothing.
                headers_map = getattr(response, 'headers', None) or {}
                declared = headers_map.get('content-length', '')
                if declared.isdigit() and int(declared) > MAX_DOWNLOAD_BYTES:
                    raise DownloadError('too_large')
                partial_path = _new_partial_path(dest_path)
                with open(partial_path, 'wb') as handle:
                    async for chunk in response.aiter_bytes(chunk_size=8192):
                        written += len(chunk)
                        if written > MAX_DOWNLOAD_BYTES:
                            # Stop reading before the next chunk is written: the
                            # loop aborts, `with open` closes the handle and the
                            # cleanup below deletes what was written so far.
                            raise DownloadError('too_large')
                        handle.write(chunk)
        # The response is fully consumed AND closed at this point: only now may
        # the complete body take the destination's name (same filesystem).
        os.replace(partial_path, dest_path)
        partial_path = None
    except DownloadError:
        _discard_partial(partial_path)
        raise
    except SSRFBlocked as exc:
        _discard_partial(partial_path)
        raise DownloadError('blocked_url') from exc
    except Exception as exc:  # noqa: BLE001 — transport/OS errors share one outcome
        _discard_partial(partial_path)
        raise DownloadError(f'download_failed: {type(exc).__name__}') from exc
    except BaseException:
        # Cancellation (shutdown, aborted request) is not an Exception: the temp
        # file must go anyway, and the cancellation itself must still propagate.
        _discard_partial(partial_path)
        raise
    return written


async def _url_allowed(url: str, settings: dict | None = None) -> bool:
    """Run the project's one SSRF gate in a thread (it resolves DNS).

    Imported lazily because ``services/download_original`` imports this module:
    the gate keeps living there (that file is the security boundary and three
    other modules import it from there), the *call* is shared here.

    Two questions, two answers: the gate asks "is the NAME public", and the
    proxy policy asks "may the configured PROXY resolve that name itself" —
    an http(s) proxy does, and then the name must be one the app trusts.
    """
    from .download_original import _url_may_be_proxied, _validate_download_url

    if not await asyncio.to_thread(_validate_download_url, url):
        return False
    return _url_may_be_proxied(url, settings)

# ── Запись строки ─────────────────────────────────────────────────────────


def _tags_csv(tags: str | Iterable[str] | None) -> str:
    """Normalise the tag payload to the CSV the indexer merges (order kept).

    A *string* is split on commas AND whitespace: booru tags never contain a
    space, and the two producers of this app disagree on the separator — the
    search page sends CSV, the «Что нового» wall sends space-joined tags
    (``artist_feed_posts._post``). One separator conversion, here, instead of a
    second tag dialect in ``files.tags``.
    """
    if tags is None:
        return ''
    if isinstance(tags, str):
        tokens: Iterable[str] = re.split(r'[,\s]+', tags)
    else:
        tokens = tags
    out: list[str] = []
    for token in tokens:
        token = str(token).strip()
        if token and token not in out:
            out.append(token)
    return ','.join(out)


async def index_download(
    *,
    target_path: str,
    settings: dict,
    source: str | None = None,
    tags: str | Iterable[str] | None = '',
    post_id: object = None,
    post_date: object = None,
    ftype: str | None = None,
    include_mtime: bool = True,
    dims_always: bool = False,
) -> dict:
    """Index one on-disk downloaded file and commit. Returns what was written.

    ``include_mtime``: persist ``mtime`` on the UPDATE path — true only where the
    caller wants a re-download to look fresh (the single-file paths); the
    multi-file paths leave an existing row's mtime alone, as they always have.
    ``dims_always``: measure dimensions even for a non-image extension (the
    manga path hardcodes ``image`` for pages).
    """
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    target_path = os.path.abspath(str(target_path))
    rel_path = os.path.relpath(target_path, os.path.abspath(media_dir))
    if rel_path.startswith('..'):
        raise ValueError('outside_media_dir')
    ext = os.path.splitext(target_path)[1].lower()
    file_type = ftype or get_file_type(ext)
    site = canonical_source_site(source)
    existing = await find_file_in_db(rel_path, settings)
    folder_map = {
        settings.get('gallery_dir', 'Gallery'): 'gallery',
        settings.get('comics_dir', 'Comics'): 'comics',
        settings.get('downloads_dir', 'Downloads'): 'downloads',
    }
    async with get_async_session() as session:
        info = await index_downloaded_file(
            session,
            rel_path=rel_path,
            target_path=target_path,
            ftype=file_type,
            existing=existing,
            extra_tags=_tags_csv(tags),
            folder_map=folder_map,
            include_mtime=include_mtime,
            dims_always=dims_always,
            source=source,
            post_id=post_id,
            post_date=post_date,
        )
        await session.commit()
    return {
        'ok': True,
        'path': rel_path,
        'abs_path': target_path,
        'type': file_type,
        'source_site': site,
        'post_id': coerce_post_id(post_id),
        'post_date': coerce_post_date(post_date),
        'size': info.get('size', 0),
        'width': info.get('width', 0),
        'height': info.get('height', 0),
        'known_row': existing is not None,
    }


# ── Полный вход: один файл ────────────────────────────────────────────────


async def download_post_original(
    *,
    source: str,
    file_url: str,
    tags: str | Iterable[str] | None = '',
    tags_by_category: dict | None = None,
    post_id: object = None,
    post_date: object = None,
    settings: dict | None = None,
    target_dir: str | None = None,
    filename: str | None = None,
    md5: str = '',
    ftype: str | None = None,
    include_mtime: bool = True,
    dims_always: bool = False,
    overwrite: bool = False,
    referer: str | None = None,
    timeout: float | None = None,
    validate_url: bool = False,
    stamp_resolver: Callable[[str], Awaitable[dict]] | None = None,
    before_index: Callable[[], Awaitable[None]] | None = None,
) -> dict:
    """Download ONE remote original into the library and index it.

    Inputs are exactly what the call sites hold: the site (*source*), the file
    URL, its tags (CSV or iterable), the post identity (*post_id*,
    *post_date* — written to ``files``, NEVER replaced by ``mtime``), and where
    it belongs: *target_dir* defaults to ``<media_dir>/<downloads_dir>/<Site>``,
    *filename* to the remote basename (or ``<md5><ext>``).

    Behaviour kept from the four callers:
      * an existing COMPLETE file is NOT re-fetched unless *overwrite* is set —
        and it is still indexed (``exists`` in the result says which happened).
        "Complete" is ``is_complete_download``: a non-empty regular file. A
        zero-byte file is re-downloaded instead of being trusted;
      * the SSRF guard is opt-in (*validate_url*), because only two callers ever
        validated;
      * *stamp_resolver* is how the post identity is learned when the caller
        does not already know it (``path`` in → ``{post_id, post_date}`` out);
      * *before_index* is the single gap any caller ever needed between "bytes
        are on disk" and "the row is written" — today only the sample→original
        path uses it, to retire the preview it supersedes. It runs only after a
        successful fetch, so a failed download never costs the caller a sample.

    Returns ``{'ok': True, 'path', 'abs_path', 'exists', 'tags', 'type',
    'source_site', 'post_id', 'post_date', 'size', 'width', 'height',
    'known_row'}`` or ``{'error': snake}``.
    """
    s = settings if settings is not None else _state.settings
    media_dir = s.get('media_dir', '')
    if not media_dir:
        return {'error': 'media_dir_not_set'}
    dest_dir = target_dir or os.path.join(
        media_dir, s.get('downloads_dir', 'Downloads'), source_folder(source),
    )
    target_path = os.path.join(dest_dir, filename or default_filename(file_url, md5=md5))
    os.makedirs(dest_dir, exist_ok=True)
    # Existence alone is not proof: a zero-byte file is the shell an interrupted
    # download (or a stray `touch`) leaves behind, and indexing it would record a
    # completed download that has no bytes. A non-empty regular file IS proof,
    # because `fetch_original` publishes the final name only by renaming a fully
    # streamed temp body onto it.
    was_present = is_complete_download(target_path)
    tags_str = _tags_csv(tags)
    if overwrite or not was_present:
        try:
            await fetch_original(
                file_url,
                target_path,
                settings=s,
                referer=referer if referer is not None else default_referer(source, file_url),
                timeout=timeout,
                validate_url=validate_url,
            )
        except DownloadError as exc:
            log.warning(
                'download-post: fetch failed',
                source=source, url=str(file_url)[:120], reason=str(exc),
            )
            return {'error': str(exc)}
        except OSError as exc:
            log.warning('download-post: cannot write', path=target_path, error=exc)
            return {'error': 'write_failed'}
    if stamp_resolver is not None:
        stamp = (await stamp_resolver(target_path)) or {}
        post_id = post_id or stamp.get('post_id')
        if post_date is None:
            post_date = stamp.get('post_date')
    if before_index is not None:
        await before_index()
    result = await index_download(
        target_path=target_path,
        settings=s,
        source=source,
        tags=tags_str,
        post_id=post_id,
        post_date=post_date,
        ftype=ftype,
        include_mtime=include_mtime,
        dims_always=dims_always,
    )
    result['exists'] = was_present and not overwrite
    result['tags'] = tags_str
    await _persist_tag_categories(tags_by_category, source)
    log.info(
        'download-post: indexed',
        source=result.get('source_site'),
        path=result.get('path'),
        post_id=result.get('post_id'),
        post_date=result.get('post_date'),
        exists=result.get('exists'),
    )
    return result


async def _persist_tag_categories(tags_by_category: dict | None, source: str) -> None:
    """Store typed buckets (danbooru/e621 native shape) for the just-saved file.

    E621 ships the same ``tag_artist``/``tag_character``/… buckets as Danbooru,
    so the same dict shape persists with its own source value. Realbooru/
    Gelbooru have NO typed source anywhere, so they keep the untyped heuristic
    path (no fake category types are invented) — which is why this is a no-op
    for them rather than a downgrade.
    """
    if not tags_by_category:
        return
    site = canonical_source_site(source)
    if site not in ('danbooru', 'e621'):
        return
    buckets = {}
    for sc, tag_list in tags_by_category.items():
        if isinstance(tag_list, list):
            buckets['tag_' + sc] = tag_list
    await _ensure_categories(buckets, source=site)
