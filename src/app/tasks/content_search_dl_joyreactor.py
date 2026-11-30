"""bg_download_joyreactor: загрузка поста JoyReactor через GraphQL-клиент.

Мульти-файловый случай: пост — это КАТАЛОГ и N файлов, поэтому здесь остаются
только те шаги, которых нет и не может быть у одиночной загрузки — каталог
поста, ограниченный параллельный пул (общий с manga-загрузчиком) и
``metadata.json``. Побайтовая загрузка и запись строки идут через общий путь
``services.download_post`` (``_fetch_page`` / ``index_download``), чтобы третьей
копии не было.
"""

import json
import os
import re
import time

from backends.joyreactor.factory import get_joyreactor_client

from ..logging_setup import get_logger
from ..services.content_search_joyreactor import (
    JOYREACTOR_CONTENT_CONCURRENCY,
    MAX_JOYREACTOR_CONTENTS,
    download_contents,
    make_content_client,
)
from ..services.download_post import index_download, require_storage

log = get_logger(__name__)

# Числовой id поста — только цифры. `int()` для этого не годится: он принимает
# пробелы, `+`/`-`, `1_0` и юникод-цифры, а id попадает в путь каталога.
_POST_ID_RE = re.compile(r'[0-9]+')


def _numeric_post_id(post_id, fallback_numeric):
    """Числовой id поста, пригодный для пути и имени файла.

    Роут валидирует id (routes/content_search.py), но задача не доверяет
    вызывающему: `post_id` идёт и в имя каталога поста, и в имена файлов.
    Поэтому строка принимается только если это сплошные цифры, иначе берётся
    числовой id уже загруженного поста.
    """
    text = str(post_id).strip() if post_id is not None else ''
    if _POST_ID_RE.fullmatch(text):
        return int(text)
    try:
        return int(fallback_numeric)
    except (TypeError, ValueError):
        raise ValueError(f'No numeric post id (got {post_id!r})') from None


def _contained_path(root, candidate):
    """`candidate` обязан лежать внутри `root`, иначе ``ValueError``.

    Сравниваются realpath'ы (сегменты `..`, абсолютные компоненты и симлинки
    уже разрешены), а не сырые строки: префиксная проверка без разделителя
    пропустила бы `/vault/JoyReactor-evil` мимо `/vault/JoyReactor`.
    """
    real_root = os.path.realpath(root)
    real_path = os.path.realpath(candidate)
    if real_path != real_root and not real_path.startswith(real_root + os.sep):
        raise ValueError(
            f'Refusing to write outside JoyReactor directory: {candidate!r} '
            f'is not inside {root!r}'
        )
    return candidate


def _joyreactor_slug(client, post, title=''):
    """Build a CDN-compatible filename slug from post tags/author.

    Prefers client._build_slug(post) (author username + tag names), which both
    JoyReactor clients implement; falls back to a slug derived from the post
    title. Output is sanitized to filename-safe characters and truncated.
    """
    slug = ''
    build = getattr(client, '_build_slug', None)
    if callable(build):
        try:
            slug = str(build(post))
        except Exception:
            slug = ''
    if not slug and title:
        slug = re.sub(r'[^a-zA-Z0-9-]', '-', title.lower()).strip('-')
    slug = re.sub(r'[^a-zA-Z0-9-]', '-', slug).strip('-')
    slug = re.sub(r'-+', '-', slug)
    return slug[:80].rstrip('-')


async def bg_download_joyreactor(post_id, title, tags_str, settings, mode='set'):
    """Background task: download all files from a JoyReactor post.

    1. Fetches post via GraphQLClient.get_post()
    2. mode='set': creates {media_dir}/Downloads/JoyReactor/{safe_title}_{post_id}/
       and writes a metadata.json; mode='files': downloads straight into
       {media_dir}/Downloads/JoyReactor/ without a post folder or metadata.json
    3. Downloads each content file (images, videos) as {slug}-{post_id+offset}.{ext}
    4. Indexes all downloaded files in the DB with tags
    """
    if mode not in ('files', 'set'):
        raise ValueError(f'Invalid JoyReactor download mode "{mode}"')
    media_dir = require_storage(settings)

    # ── Fetch post details via GraphQL ──
    client = await get_joyreactor_client(settings)

    details = await client.get_post(post_id)
    if not details or not details.post:
        raise ValueError(f'Post {post_id} not found')

    contents = details.contents or []
    if not contents:
        raise ValueError(f'Post {post_id} has no downloadable content')

    # The remote owns the length of this list, so the WORK is capped before any
    # gather: one entry = one file + one `files` row. Live corpus max is 5; 200 is
    # a 40× margin, and 200 × 6-in-flight is 34 waves, not 200 sockets.
    if len(contents) > MAX_JOYREACTOR_CONTENTS:
        log.warning(
            '[BgTask] joyreactor: contents capped',
            post=post_id,
            total=len(contents),
            cap=MAX_JOYREACTOR_CONTENTS,
        )
        contents = contents[:MAX_JOYREACTOR_CONTENTS]

    # Числовой id выводится ДО построения пути: `post_id` приходит от
    # вызывающего и в каталог попадать не должен (см. `_numeric_post_id`).
    post_numeric = _numeric_post_id(post_id, details.post.numeric_id)

    # ── Create target directory ──
    dl_dir = settings.get('downloads_dir', 'Downloads')
    # Slug from post tags (CDN-compatible), fallback to title / post id
    slug = _joyreactor_slug(client, details.post, title)
    if not slug:
        slug = str(post_numeric)
    joy_dir = os.path.join(media_dir, dl_dir, 'JoyReactor')
    if mode == 'set':
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80] if title else ''
        # В имя каталога идёт ЧИСЛОВОЙ id, а не строка вызывающего: по ней уже
        # проходила валидация в роуте, но обход роута не должен давать `..`.
        folder_name = f'{safe_title}_{post_numeric}' if safe_title else str(post_numeric)
        target_dir = _contained_path(joy_dir, os.path.join(joy_dir, folder_name))
    else:
        target_dir = _contained_path(joy_dir, joy_dir)
    # metadata.json лежит там же и проверяется той же границей до записи в ФС.
    metadata_path = _contained_path(joy_dir, os.path.join(target_dir, 'metadata.json'))
    os.makedirs(target_dir, exist_ok=True)

    # ── Build tags ──
    all_tags = set()
    if tags_str:
        all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
    if details.post.tags:
        for tag in details.post.tags:
            if tag.name:
                all_tags.add(tag.name)

    downloaded = {}
    errors = 0

    dl_jobs = []
    dl_meta = []
    for i, content in enumerate(contents):
        url = content.url
        if not url:
            log.error(
                '[BgTask] joyreactor: content has no url, skipping',
                post=post_id,
                index=i + 1,
            )
            errors += 1
            continue

        ext = url.rsplit('.', 1)[-1].split('?')[0] if '.' in url else ''
        if not ext or len(ext) > 6:
            if content.content_type == 'video':
                ext = 'webm'
            else:
                ext = 'jpg'

        filename = f'{slug}-{post_numeric + i}.{ext}'
        target_path = os.path.join(target_dir, filename)

        if os.path.exists(target_path):
            downloaded[i] = (target_path, filename, ext)
            continue

        dl_jobs.append((url, target_path))
        dl_meta.append((i, filename, ext))

    # ONE client for the whole post, and the shared manga pool bounds the fan-out
    # (semaphore) while the budget bounds the aggregate bytes. `download_pages`
    # turns a failed item into a result entry, so one bad file never aborts the
    # rest; `peak_in_flight` is the concurrency it actually measured.
    peak_in_flight = 0
    if dl_jobs:
        async with make_content_client(settings) as http_client:
            dl_results, peak_in_flight = await download_contents(
                dl_jobs,
                settings=settings,
                client=http_client,
                concurrency=JOYREACTOR_CONTENT_CONCURRENCY,
            )
    else:
        dl_results = []

    for (n, filename, ext), result in zip(dl_meta, dl_results, strict=True):
        target_path = os.path.join(target_dir, filename)
        if isinstance(result, Exception):
            log.error('[BgTask] joyreactor: file FAILED', post=post_id, file_number=n + 1, error=result)
            errors += 1
        else:
            downloaded[n] = (target_path, filename, ext)
            log.debug(
                '[BgTask] joyreactor: file downloaded',
                post=post_id,
                file_number=n + 1,
                count_1=len(contents),
            )

    log.info(
        '[BgTask] joyreactor: content batch done',
        post=post_id,
        total_contents=len(contents),
        fetched=len(dl_jobs),
        concurrency=JOYREACTOR_CONTENT_CONCURRENCY,
        peak_in_flight=peak_in_flight,
        errors=errors,
    )

    # ── Index downloaded files in DB ──
    # Sequentially, in post order, one commit per file: the fanout above is the
    # parallelism, the writes are not (`download_post`'s note on why).
    count = 0
    log.debug('[BgTask] joyreactor: saving files to DB', post=post_id, count=len(downloaded))
    for n in sorted(downloaded):
        target_path, _filename, _ext = downloaded[n]
        await index_download(
            target_path=target_path,
            settings=settings,
            source='joyreactor',
            tags=all_tags,
            include_mtime=False,
            post_id=str(post_numeric),
            # `Post.created_at` is an aware datetime parsed by the GraphQL
            # parser (backends/joyreactor/models.py); coerce_post_date turns
            # it into epoch seconds. `getattr` keeps duck-typed posts (tests,
            # older parsers) working — a missing date stays NULL, never mtime.
            post_date=getattr(details.post, 'created_at', None),
        )
        count += 1

    # ── metadata.json for set mode ──
    if mode == 'set':
        try:
            files = [filename for _, (_, filename, _) in sorted(downloaded.items())]
            metadata = {
                'version': 1,
                'post_id': str(post_numeric),
                'slug': slug,
                'title': title or (details.post.title or f'JoyReactor post {post_numeric}'),
                'source': 'joyreactor',
                'source_id': str(post_numeric),
                'source_url': f'https://joyreactor.cc/post/{post_numeric}',
                'tags': sorted(all_tags),
                'count': len(downloaded),
                'files': files,
                'cover': files[0] if files else None,
                'download_date': int(time.time()),
            }
            with open(metadata_path, 'w', encoding='utf-8') as mf:
                json.dump(metadata, mf, ensure_ascii=False, indent=2)
            log.info('[BgTask] joyreactor: metadata.json created', post=post_id)
        except Exception as e:
            log.error('[BgTask] joyreactor: metadata.json creation failed', post=post_id, error=e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': '' if mode == 'files' else target_dir}
