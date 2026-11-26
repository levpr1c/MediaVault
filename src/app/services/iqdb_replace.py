"""IQDB hit → replace a local sample preview with the site's original.

The owner's flow, in his words: «Если по сэмплу нашли картинку на сайте — при
нажатии удалит этот сэмпл с диска, закинет в корзину, удалит из базы, потом
скачает оригинал в лучшем качестве с тегами, и прогонит гейты (NSFW/SFW)».

This module is that flow, and it is deliberately NOT a second downloader:

* the post is resolved through the site clients this app already has
  (`ApiRawBackend` for rule34/danbooru, `services.booru_client` for
  gelbooru/realbooru/e621, `backends.yandere` for yande.re);
* the body is fetched by ``services.download_post.download_post_original`` — the
  ONE download path — with ``validate_url=True``, so the SSRF gate in
  ``services.download_original`` runs before and after the request;
* the row is written by the same indexer tagfetch uses, so ``source_site`` and
  ``post_id`` are stamped;
* the rating is produced by the same classifier the post-download hook runs
  (``tasks.sfw_classify._classify_row``) and the same four-column UPDATE.

A site IQDB indexes but this app cannot fetch (konachan, sankaku, e-shuushuu,
zerochan, anime-pictures) answers ``unsupported_site`` — never a raw fetch.

Failure shape is per STEP, because the destructive step is irreversible-ish (the
sample goes to trash): ``trashed``, ``downloaded`` and ``classified`` are
reported independently, each with its own ``error``. A download failure after a
successful trash is therefore a PARTIAL SUCCESS, not a lie that nothing
happened.

Экспорт: SUPPORTED_SITES, TRASH_REASON, Hit, LookupResult, ReplaceOutcome,
         normalize_site, is_supported_site, replace_sample
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
from dataclasses import dataclass, field

from sqlalchemy import text

from ..config import _safe_media_path, load_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from . import download_original as _download_original
from . import rating_model, sfw_classify
from .db_index import canonical_source_site, coerce_post_date, coerce_post_id
from .download_post import download_post_original
from .replace_original import find_samples, sample_id_for
from .trash import restore as restore_from_trash
from .trash import trash_file

log = get_logger(__name__)

#: Sites this flow can actually fetch a post from through an existing client.
#: IQDB also indexes gelbooru, konachan, sankaku, e-shuushuu, zerochan and
#: anime-pictures; the gelbooru client in this tree currently answers 401 (its
#: API needs credentials the client does not send), and the rest have no client
#: at all. Those hits are refused with ``unsupported_site`` rather than fetched
#: by a new downloader.
SUPPORTED_SITES = frozenset({'danbooru', 'rule34', 'yande.re'})

#: The one reason a preview leaves the library.
TRASH_REASON = 'replaced_by_iqdb_original'

#: IQDB names the same site several ways; `db_index.canonical_source_site` does
#: not know `yande.re` (its raw map is download tokens), so the alias table lives
#: here, at the boundary where the name arrives.
_SITE_ALIASES = {
    'dan': 'danbooru',
    'danbooru': 'danbooru',
    'r34': 'rule34',
    'rule34': 'rule34',
    'yandere': 'yande.re',
    'yande.re': 'yande.re',
}

_POST_ID_RES = (
    re.compile(r'/posts?/(?:show/)?(\d+)'),
    re.compile(r'/post/(?:show/)?(\d+)'),
    re.compile(r'[?&](?:id|p)=(\d+)'),
    re.compile(r'/(\d{2,})(?:[/?#]|$)'),
)


@dataclass(frozen=True)
class Hit:
    """A post resolved through an existing site client."""

    site: str
    post_id: str
    file_url: str
    tags: tuple[str, ...] = ()
    tags_by_category: dict[str, list[str]] = field(default_factory=dict)
    post_date: int | None = None
    preview_url: str = ''


@dataclass(frozen=True)
class LookupResult:
    """Either a hit or a snake_case reason, never both."""

    hit: Hit | None = None
    error: str | None = None


@dataclass(frozen=True)
class ReplaceOutcome:
    """Per-step result. ``steps`` is None only when nothing was attempted."""

    ok: bool
    error: str | None = None
    sample_id: str = ''
    site: str = ''
    post_id: str = ''
    post_url: str = ''
    trashed: bool = False
    row_removed: bool = False
    trash_id: int | None = None
    downloaded: bool = False
    path: str = ''
    source_site: str = ''
    source_id: str = ''
    tags: str = ''
    classified: bool = False
    content_rating: str = ''
    rating_source: str = ''
    steps: dict[str, dict[str, object]] | None = None

    def as_dict(self) -> dict[str, object]:
        return {
            'ok': self.ok,
            'error': self.error,
            'sample_id': self.sample_id,
            'site': self.site,
            'post_id': self.post_id,
            'post_url': self.post_url,
            'trashed': self.trashed,
            'row_removed': self.row_removed,
            'trash_id': self.trash_id,
            'downloaded': self.downloaded,
            'path': self.path,
            'source_site': self.source_site,
            'source_id': self.source_id,
            'tags': self.tags,
            'classified': self.classified,
            'content_rating': self.content_rating,
            'rating_source': self.rating_source,
            'steps': self.steps,
        }


def normalize_site(raw: object) -> str:
    """Canonical site name from IQDB's service label, or ''."""
    token = str(raw or '').strip().lower()
    if not token:
        return ''
    if token in _SITE_ALIASES:
        return _SITE_ALIASES[token]
    return token if token in SUPPORTED_SITES else ''


def is_supported_site(raw: object) -> bool:
    return normalize_site(raw) in SUPPORTED_SITES


def _post_id_from_url(url: str) -> str:
    for pattern in _POST_ID_RES:
        found = pattern.search(url or '')
        if found:
            return found.group(1)
    return ''


def _tags_by_category(payload: dict, site: str) -> dict[str, list[str]]:
    if site == 'danbooru':
        return {
            'artist': list(payload.get('tag_artist') or []),
            'character': list(payload.get('tag_character') or []),
            'copyright': list(payload.get('tag_copyright') or []),
            'general': list(payload.get('tag_general') or []),
            'meta': list(payload.get('tag_meta') or []),
        }
    return {}


# ── Resolve the post through an existing client ──


async def _fetch_rule34(post_id: str, settings: dict) -> LookupResult:
    from backends.api_raw import ApiRawBackend

    creds = ApiRawBackend._creds('rule34', settings)
    uid, key = str(creds.get('uid') or ''), str(creds.get('key') or '')
    if not uid or not key:
        return LookupResult(error='no_credentials')
    payload = await ApiRawBackend()._fetch_rule34_by_id(post_id, uid, key)
    if payload.get('error'):
        return LookupResult(error='network_error')
    file_url = str(payload.get('file_url') or '')
    if not file_url:
        return LookupResult(error='not_on_site')
    return LookupResult(
        hit=Hit(
            site='rule34',
            post_id=str(payload.get('post_id') or post_id),
            file_url=file_url,
            tags=tuple(str(tag) for tag in (payload.get('tags') or []) if tag),
            post_date=coerce_post_date(payload.get('created_at') or payload.get('changed_at')),
            preview_url=str(payload.get('preview_url') or ''),
        )
    )


async def _fetch_danbooru(post_id: str, settings: dict) -> LookupResult:
    from backends import search_tags

    try:
        data = await search_tags('danbooru', f'id:{post_id}', 1, settings)
    except Exception as error:
        log.warning('iqdb-replace: danbooru lookup failed', error=error)
        return LookupResult(error='network_error')
    results = data.get('results') if isinstance(data, dict) else None
    if not results or not isinstance(results[0], dict):
        return LookupResult(error='not_on_site')
    first = results[0]
    file_url = str(first.get('file_url') or '')
    if not file_url:
        return LookupResult(error='bad_payload')
    return LookupResult(
        hit=Hit(
            site='danbooru',
            post_id=str(first.get('id') or post_id),
            file_url=file_url,
            tags=tuple(str(tag) for tag in (first.get('tags') or []) if tag),
            tags_by_category=_tags_by_category(first, 'danbooru'),
            post_date=coerce_post_date(first.get('created_at')),
            preview_url=str(first.get('preview_url') or ''),
        )
    )


async def _fetch_yandere(post_id: str, settings: dict) -> LookupResult:
    from backends.yandere.factory import get_yandere_client

    client = get_yandere_client(settings)
    try:
        page = await client.search(f'id:{post_id}', 1, 1)
        results = list(page.results or [])
        if not results:
            return LookupResult(error='not_on_site')
        post = results[0]
        file_url = client.download_url(post)
        if not file_url:
            return LookupResult(error='bad_payload')
        return LookupResult(
            hit=Hit(
                site='yande.re',
                post_id=str(post.id or post_id),
                file_url=file_url,
                tags=tuple(str(tag) for tag in (post.tags or ()) if tag),
                post_date=coerce_post_date(post.created_at),
                preview_url=str(post.preview_url or ''),
            )
        )
    except Exception as error:
        log.warning('iqdb-replace: yande.re lookup failed', error=error)
        return LookupResult(error='network_error')
    finally:
        with contextlib.suppress(Exception):
            await client.aclose()


async def resolve_hit(site: object, post_id: object, post_url: object, settings: dict) -> LookupResult:
    """Resolve a chosen IQDB hit through the existing per-site client."""
    canonical = normalize_site(site)
    if not canonical:
        return LookupResult(error='unsupported_site')
    pid = str(post_id or '').strip() or _post_id_from_url(str(post_url or ''))
    if not pid.isdigit():
        return LookupResult(error='invalid_post_id')
    if canonical == 'rule34':
        return await _fetch_rule34(pid, settings)
    if canonical == 'danbooru':
        return await _fetch_danbooru(pid, settings)
    return await _fetch_yandere(pid, settings)


# ── Local sample ──


@dataclass(frozen=True)
class _SampleRef:
    rel_path: str
    abs_path: str
    row_exists: bool


async def _resolve_sample(sample_id: str, settings: dict) -> _SampleRef | None:
    """The opaque id is a digest of a path; resolve it, never trust it as a path.

    Mirrors `routes/samples.py` so an UNINDEXED preview (on disk, no row) is
    addressable too — the id is all this flow needs to find the file.
    """
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text('SELECT path, name FROM files WHERE lower(name) LIKE :pattern'),
                {'pattern': 'sample%'},
            )
        ).fetchall()
    for path, _name in rows:
        if sample_id_for(path) != sample_id:
            continue
        abs_path = _safe_media_path(path, settings, allow_restricted=True)
        if abs_path and os.path.isfile(abs_path):
            return _SampleRef(rel_path=path, abs_path=abs_path, row_exists=True)
        return _SampleRef(rel_path=path, abs_path='', row_exists=True)
    for candidate in await find_samples(settings):
        if sample_id_for(candidate.rel_path) == sample_id:
            return _SampleRef(rel_path=candidate.rel_path, abs_path=candidate.abs_path, row_exists=False)
    return None


# ── Classify the fresh row ──


async def _classify_downloaded(rel_path: str, abs_path: str, tags: str) -> dict[str, object]:
    """Run the post-download SFW/NSFW path and write the same four columns.

    The classifier is `tasks.sfw_classify._classify_row` — the exact function a
    normal download's hook ends up in — so this cannot drift into a second
    rating model. The UPDATE is the one from `_run` (four columns together).
    """
    from ..tasks import sfw_classify as job
    from ..tasks.sfw_classify import _classify_row, _gap_of

    async with get_async_session() as session:
        row = (
            await session.execute(
                text('SELECT COALESCE(content_kind, \'\') FROM files WHERE path = :path'),
                {'path': rel_path},
            )
        ).fetchone()
    kind = str(row[0] or '') if row else ''
    use_model = bool(sfw_classify.tagger_status().get('available'))
    try:
        result, model_used = await _classify_row(abs_path, tags, kind, use_model)
    except Exception as error:
        log.warning('iqdb-replace: classification failed', path=rel_path, error=error)
        return {'ok': False, 'error': 'classify_failed', 'detail': type(error).__name__}

    rating = result.get('rating') if result.get('rating') in sfw_classify.RATING_CLASSES else ''
    raw3 = result.get('rating3')
    if raw3 not in rating_model.RATING3_LABELS:
        raw3 = None
    reason = str(result.get('reason') or '')
    if not rating and reason != rating_model.REASON_UNKNOWN:
        log.warning(
            'iqdb-replace: classifier produced no usable rating',
            path=rel_path,
            rating=result.get('rating'),
            reason=reason,
        )
        return {
            'ok': False,
            'error': reason or 'unusable_rating',
            'rating': '',
            'rating3': raw3,
            'source': str(result.get('source') or ''),
            'model': model_used,
        }
    try:
        async with get_async_session() as session:
            await session.execute(
                text(
                    'UPDATE files SET content_rating = :rating,'
                    ' content_rating3 = :raw3, content_rating_score = :score,'
                    ' content_rating_gap = :gap WHERE path = :path'
                ),
                {
                    'rating': rating,
                    'raw3': raw3,
                    'score': result.get('score') if result.get('score') is not None else None,
                    'gap': _gap_of(result),
                    'path': rel_path,
                },
            )
            await session.commit()
    except Exception as error:
        log.error('iqdb-replace: rating write failed', path=rel_path, error=error)
        return {
            'ok': False,
            'error': 'rating_write_failed',
            'rating': rating,
            'rating3': raw3,
            'source': str(result.get('source') or ''),
            'model': model_used,
        }
    return {
        'ok': True,
        'error': None,
        'rating': rating,
        'rating3': raw3,
        'score': result.get('score'),
        'source': str(result.get('source') or ''),
        'reason': reason,
        'model': model_used or job.MODEL_NAME_ART,
    }


# ── The flow ──


async def replace_sample(
    sample_id: str,
    site: object,
    post_id: object = '',
    post_url: object = '',
    settings: dict | None = None,
) -> ReplaceOutcome:
    """Trash the sample, download the hit's original, then classify it.

    Order is the owner's: the sample leaves first, so a failed download is
    visible as a partial result rather than silently leaving a preview behind.
    """
    if settings is None:
        settings = load_settings()

    canonical = normalize_site(site)
    if not canonical:
        return ReplaceOutcome(ok=False, error='unsupported_site', sample_id=sample_id, site=str(site or ''))

    ref = await _resolve_sample(sample_id, settings)
    if ref is None:
        return ReplaceOutcome(ok=False, error='sample_not_found', sample_id=sample_id, site=canonical)
    if not ref.abs_path:
        return ReplaceOutcome(ok=False, error='sample_file_missing', sample_id=sample_id, site=canonical)

    lookup = await resolve_hit(canonical, post_id, post_url, settings)
    if lookup.hit is None:
        return ReplaceOutcome(
            ok=False,
            error=lookup.error or 'bad_payload',
            sample_id=sample_id,
            site=canonical,
            post_id=str(post_id or _post_id_from_url(str(post_url or ''))),
            post_url=str(post_url or ''),
        )
    hit = lookup.hit

    # The SSRF gate is the existing one, called before anything is moved. The
    # downloader validates again (pre-request and post-redirect), which is why
    # `validate_url=True` is not redundant.
    if not await asyncio.to_thread(_download_original._validate_download_url, hit.file_url):
        return ReplaceOutcome(
            ok=False,
            error='blocked_url',
            sample_id=sample_id,
            site=canonical,
            post_id=hit.post_id,
            post_url=str(post_url or ''),
        )

    steps: dict[str, dict[str, object]] = {}
    entry = await trash_file(ref.abs_path, reason=TRASH_REASON, settings=settings)
    if entry is None:
        steps['trashed'] = {'ok': False, 'file_moved': False, 'row_removed': False, 'error': 'trash_failed'}
        steps['downloaded'] = {'ok': False, 'error': 'not_attempted'}
        steps['classified'] = {'ok': False, 'error': 'not_attempted'}
        return ReplaceOutcome(
            ok=False,
            error='trash_failed',
            sample_id=sample_id,
            site=canonical,
            post_id=hit.post_id,
            post_url=str(post_url or ''),
            steps=steps,
        )

    row_removed = False
    trash_error: str | None = None
    try:
        async with get_async_session() as session:
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': ref.rel_path})
            await session.commit()
        row_removed = True
    except Exception as error:
        log.error('iqdb-replace: trashed sample but could not delete its row', path=ref.rel_path, error=error)
        # The bytes are in trash, so a surviving row would point at nothing.
        # Put the preview back if possible; if not, continue and report it.
        restored = await restore_from_trash(entry.id, settings=settings)
        if restored is not None:
            steps['trashed'] = {
                'ok': False,
                'file_moved': False,
                'row_removed': False,
                'restored': True,
                'error': 'row_delete_failed',
            }
            steps['downloaded'] = {'ok': False, 'error': 'not_attempted'}
            steps['classified'] = {'ok': False, 'error': 'not_attempted'}
            return ReplaceOutcome(
                ok=False,
                error='row_delete_failed',
                sample_id=sample_id,
                site=canonical,
                post_id=hit.post_id,
                post_url=str(post_url or ''),
                steps=steps,
            )
        trash_error = 'row_delete_failed'

    steps['trashed'] = {
        'ok': row_removed,
        'file_moved': True,
        'row_removed': row_removed,
        'trash_id': entry.id,
        'error': trash_error,
    }

    tags = ','.join(hit.tags)
    # `yande.re` is the site; `yandere` is the download source token the folder
    # map and `canonical_source_site` know (a dot is not a token character).
    download_source = 'yandere' if hit.site == 'yande.re' else hit.site
    download = await download_post_original(
        source=download_source,
        file_url=hit.file_url,
        tags=hit.tags,
        tags_by_category=hit.tags_by_category or None,
        post_id=hit.post_id,
        post_date=hit.post_date,
        settings=settings,
        validate_url=True,
    )
    if 'error' in download:
        reason = str(download.get('error') or 'download_failed')
        steps['downloaded'] = {'ok': False, 'error': reason}
        steps['classified'] = {'ok': False, 'error': 'not_attempted'}
        log.warning('iqdb-replace: download failed after trash', sample=ref.rel_path, error=reason)
        return ReplaceOutcome(
            ok=False,
            error='download_failed' if trash_error is None else trash_error,
            sample_id=sample_id,
            site=canonical,
            post_id=hit.post_id,
            post_url=str(post_url or ''),
            trashed=True,
            row_removed=row_removed,
            trash_id=entry.id,
            steps=steps,
        )

    rel_path = str(download.get('path') or '')
    abs_path = str(download.get('abs_path') or '')
    steps['downloaded'] = {
        'ok': True,
        'path': rel_path,
        'source_site': str(download.get('source_site') or canonical),
        'source_id': str(download.get('post_id') or hit.post_id),
        'tags': str(download.get('tags') or tags),
        'existed': bool(download.get('exists')),
        'width': download.get('width'),
        'height': download.get('height'),
        'error': None,
    }

    # rule34's typed categories are not persisted by `download_post` (it only
    # knows the danbooru/e621 buckets), so use the same helper the live
    # download path uses. Best effort: the file and its tags are already saved.
    if canonical == 'rule34':
        try:
            from .content_search_download import _ensure_r34_download_categories

            await _ensure_r34_download_categories(
                source='rule34',
                tags=tags,
                post_id=hit.post_id,
                settings=settings,
                target_path=abs_path,
            )
        except Exception as error:
            log.debug('iqdb-replace: rule34 categories failed', error=error)

    if not rel_path or not abs_path:
        steps['classified'] = {'ok': False, 'error': 'row_missing'}
        return ReplaceOutcome(
            ok=False,
            error=trash_error or 'row_missing',
            sample_id=sample_id,
            site=canonical,
            post_id=hit.post_id,
            post_url=str(post_url or ''),
            trashed=True,
            row_removed=row_removed,
            trash_id=entry.id,
            downloaded=True,
            path=rel_path,
            source_site=str(steps['downloaded'].get('source_site') or canonical),
            source_id=str(steps['downloaded'].get('source_id') or hit.post_id),
            tags=str(steps['downloaded'].get('tags') or tags),
            steps=steps,
        )

    classification = await _classify_downloaded(rel_path, abs_path, str(download.get('tags') or tags))
    steps['classified'] = dict(classification)

    all_ok = row_removed and bool(steps['downloaded'].get('ok')) and bool(classification.get('ok'))
    error = trash_error
    if not steps['downloaded'].get('ok'):
        error = error or 'download_failed'
    if not classification.get('ok'):
        error = error or 'classified_failed'
    outcome = ReplaceOutcome(
        ok=all_ok,
        error=error,
        sample_id=sample_id,
        site=canonical,
        post_id=hit.post_id,
        post_url=str(post_url or ''),
        trashed=True,
        row_removed=row_removed,
        trash_id=entry.id,
        downloaded=True,
        path=rel_path,
        source_site=str(steps['downloaded'].get('source_site') or canonical_source_site(download_source) or canonical),
        source_id=str(steps['downloaded'].get('source_id') or coerce_post_id(hit.post_id) or hit.post_id),
        tags=str(steps['downloaded'].get('tags') or tags),
        classified=bool(classification.get('ok')),
        content_rating=str(classification.get('rating') or ''),
        rating_source=str(classification.get('source') or ''),
        steps=steps,
    )
    log.info(
        'iqdb-replace: done',
        sample=ref.rel_path,
        site=canonical,
        post_id=hit.post_id,
        path=rel_path,
        trashed=outcome.trashed,
        row_removed=outcome.row_removed,
        classified=outcome.classified,
        rating=outcome.content_rating,
    )
    return outcome
