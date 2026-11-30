"""IQDB reverse-image lookup: a local file → booru posts, matched by the IMAGE.

Why this exists: `services/replace_original.py` can only find a post by the md5 the
SOURCE wrote into the preview's filename. A local file we never got from a booru has
no such token, and tag search is useless against a picture whose tags we want in the
first place. IQDB (`https://iqdb.org/`) indexes danbooru, gelbooru, yande.re,
konachan, e-shuushuu, zerochan… by perceptual hash and answers an upload with a list
of similar posts — from which their tags can be read.

THE WIRE SHAPE (measured on the live site 2026-11-08, not guessed)
------------------------------------------------------------------
There is no JSON API; the answer is HTML built around `div.pages`:

    <div class='pages' id='pages'>
      <div><table><tr><th>Your image</th></tr>          ← the upload echoed back
        <tr><td class='image'><img src='/thu/thu_<hash>.jpg'></td></tr>
        <tr><td><span title='probe.jpg'>probe.jpg</span></td></tr>
        <tr><td>850×1204</td></tr></table></div>
      <div><table><tr><th>Best match</th></tr>          ← section heading, in a <th>
        <tr><td class='image'>
          <a href='//danbooru.donmai.us/posts/10668596'>
            <img alt='Rating: s Score: 1 Tags: 1boy 1girl …' src='/danbooru/4/5/1/…jpg'></a>
        </td></tr>
        <tr><td><img class='service-icon' src='/icon/danbooru.ico'> Danbooru
                 <span class='el'><a href='//gelbooru.com/…md5=…'><img …>Gelbooru</a></span></td></tr>
        <tr><td>1771×2508 [Safe]</td></tr>
        <tr><td>78% similarity</td></tr></table></div>
      …
    </div>

Details that are easy to get wrong and are pinned by the tests:
  * the service is named in a row holding `img.service-icon`, **not** in the table's
    first row, and that row may also carry a cross-reference link to another booru
    (`gelbooru … md5=…` is a SEARCH url, never the match);
  * the post URL is the anchor around the `td.image` thumbnail; the post id has to be
    read out of it (`/posts/10668596`, `/post/show/318223`);
  * the tags are NOT a text row — they ride in the thumbnail's `alt`/`title` as
    `Rating: s Score: 1 Tags: 1boy 1girl …`, space-separated;
  * `Your image` is the first table of the same container and must not become a match;
  * the 13 weaker candidates live in a hidden `<div id='more1'>` under its own
    `div.pages`, with no section heading of their own — they are `Other results`;
  * **`No relevant matches` is a PER-TIER answer, not an empty page.** A query the
    index knows nothing about still gets its nearest neighbours appended below that
    table as `Possible match` rows (35-37% similarity for a synthetic noise image,
    measured). So `no_matches` means "the page carried no candidate rows at all", and
    `section` — `Best match` / `Additional match` / `Possible match` / `Other results`
    — is what lets a caller tell a real hit from a hash neighbour. The parser never
    drops the weak rows silently: inventing a similarity cutoff would hide the one
    case where the right post sits at 60%;
  * thumbnails are IQDB-local (`/danbooru/4/5/1/<md5>.jpg`), so they stay reachable
    even when the booru refuses hotlinks.

Operational facts that shape the transport:
  * **`service[]` is mandatory.** A POST with only `file` is answered with HTTP 200
    and `Can't read query result! Please try again.` — the checkboxes are what tell
    IQDB which indexes to search. We always send every service.
  * **it is a volunteer service under heavy load.** Queries queue (`queue('N','M')`
    script lines streamed into the page, seen 100–580 deep) and the answer arrives in
    2–140 s. One request per call, no retries.
  * **it gates clients with a cookie handshake.** `GET /` answers `307 → /?ckatt=1`
    with a `iqdb_bcc` cookie; the cookie must ride along with the POST. The preflight
    below does that GET so the multipart upload is never replayed through a redirect.
  * **be polite.** One file per request, downscaled to `MAX_SIDE` px and re-encoded
    as JPEG before it leaves the machine (IQDB accepts JPEG/PNG/GIF, ≤8 MB, ≤7500 px).

`no exceptions escape`: every failure is a reason on `IqdbResult` — `unreachable`,
`blocked`, `no_matches`, `bad_response`, plus `iqdb_error` for the service's own
"please try again" page and `unreadable_image` when the LOCAL file cannot be decoded
(that one never opens a socket).

Экспорт: IqdbMatch, IqdbResult, REASON_UNREACHABLE, REASON_BLOCKED,
         REASON_NO_MATCHES, REASON_BAD_RESPONSE, REASON_IQDB_ERROR,
         REASON_UNREADABLE_IMAGE, lookup_iqdb, prepare_upload, parse_results
"""

from __future__ import annotations

import io
import os
import re
from dataclasses import dataclass

import httpx
from bs4 import BeautifulSoup
from PIL import Image, UnidentifiedImageError

from ..config import UA, proxy_client_kwargs
from ..logging_setup import get_logger
from .pillow_guard import bomb_guard

log = get_logger(__name__)

#: The only URL this module ever requests. It is a module constant on purpose: no
#: part of it is client-supplied, so there is no SSRF surface to gate here.
IQDB_URL = 'https://iqdb.org/'

#: IQDB's own service ids, from the upload form's `service[]` checkboxes. Sending
#: them is not optional: without them the site answers `Can't read query result`.
SERVICE_IDS = (1, 2, 3, 4, 5, 6, 11, 13)  # danbooru konachan yande.re gelbooru sankaku e-shuushuu zerochan anime-pictures

#: Longest side of the copy we upload. IQDB hashes perception, not resolution, and a
#: 1500 px JPEG is ~10x smaller than a typical original — faster to send from this
#: machine and cheaper for a volunteer server to process.
MAX_SIDE = 1500

#: IQDB takes files up to 7500 px per side (module docstring), so the DECLARED area
#: of that square is the local decode budget: a header claiming more is refused
#: before `load()`, independently of whatever `Image.MAX_IMAGE_PIXELS` happens to be
#: at the moment. It sits below the shared guard's 150 MP ceiling on purpose, so this
#: check — not a library default — is the barrier that answers for normal files.
MAX_DECLARED_PIXELS = 7500 * 7500

JPEG_QUALITY = 85

#: A queued query can take minutes; the default is generous but finite. The caller
#: may pass its own, which is what the live probe script does.
DEFAULT_TIMEOUT = 150.0

#: Result pages are 5-25 KiB. Anything far past that is not an IQDB result page.
MAX_BODY_BYTES = 4 * 1024 * 1024

#: Reason taxonomy. `no_matches` is an ANSWER (IQDB understood the image and knows
#: nothing like it); the rest are failures and must not be reported as an empty hit.
REASON_UNREACHABLE = 'unreachable'
REASON_BLOCKED = 'blocked'
REASON_NO_MATCHES = 'no_matches'
REASON_BAD_RESPONSE = 'bad_response'
REASON_IQDB_ERROR = 'iqdb_error'
REASON_UNREADABLE_IMAGE = 'unreadable_image'

#: Substrings (lower-cased) that mean "a challenge/protection page answered instead
#: of IQDB". IQDB itself is plain nginx, so a Cloudflare-shaped body is a man in the
#: middle, and so is an explicit 403/429.
_BLOCK_MARKERS = (
    'cloudflare',
    'cf-challenge',
    'cf_chl',
    '__cf_bm',
    'just a moment',
    'attention required',
    'checking your browser',
    'enable javascript and cookies',
    'ddos protection',
    'captcha',
    'access denied',
    'too many requests',
)

#: IQDB's own "I could not serve this query" page. Distinct from an empty result:
#: the image was never compared to anything.
_IQDB_ERROR_MARKERS = (
    "can't read query result",
    'cannot read query result',
)

#: The label IQDB prints next to `img.service-icon`, lower-cased → the name the API
#: returns. An unknown label falls back to the post URL's host, never to ''.
_SERVICE_LABELS = {
    'danbooru': 'danbooru',
    'gelbooru': 'gelbooru',
    'yande.re': 'yande.re',
    'konachan': 'konachan',
    'e-shuushuu': 'e-shuushuu',
    'zerochan': 'zerochan',
    'anime-pictures': 'anime-pictures',
    'sankaku channel': 'sankaku',
    'sankaku': 'sankaku',
    'sankaku complex': 'sankaku',
}

#: Hostname IQDB links to → the same labels, for when the icon row is unreadable.
_SERVICE_HOSTS = {
    'danbooru.donmai.us': 'danbooru',
    'gelbooru.com': 'gelbooru',
    'yande.re': 'yande.re',
    'konachan.com': 'konachan',
    'konachan.net': 'konachan',
    'e-shuushuu.net': 'e-shuushuu',
    'zerochan.net': 'zerochan',
    'anime-pictures.net': 'anime-pictures',
    'chan.sankakucomplex.com': 'sankaku',
    'sankakucomplex.com': 'sankaku',
}

_SIMILARITY_RE = re.compile(r'(\d{1,3})\s*%\s*similarity', re.IGNORECASE)
_SIZE_RE = re.compile(r'(\d{1,6})\s*[x×]\s*(\d{1,6})')
_RATING_RE = re.compile(r'\[([A-Za-z]{2,12})\]')
_TAGS_RE = re.compile(r'\bTags:\s*(.+)$', re.IGNORECASE | re.DOTALL)

#: How a post id looks in the services IQDB indexes, tried against the post URL.
_POST_ID_RES = (
    re.compile(r'/posts?/(?:show/)?(\d+)'),
    re.compile(r'/post/(?:show/)?(\d+)'),
    re.compile(r'[?&](?:id|p)=(\d+)'),
    re.compile(r'/(\d{2,})(?:[/?#]|$)'),
)


@dataclass(frozen=True)
class IqdbMatch:
    """One post IQDB considers similar to the file we sent.

    `similarity` is IQDB's own percentage (0-100), `None` when the row was absent —
    the parser never invents a number. `tags` come from the thumbnail's own
    `alt`/`title` (`… Tags: 1boy 1girl …`), so they are the BOORU's tags, which is
    exactly what this feature exists to read.
    """

    service: str
    post_url: str
    post_id: str = ''
    similarity: int | None = None
    thumbnail: str = ''
    section: str = ''
    tags: tuple[str, ...] = ()
    size: str = ''
    rating: str = ''

    def as_dict(self) -> dict[str, object]:
        return {
            'service': self.service,
            'post_url': self.post_url,
            'post_id': self.post_id,
            'similarity': self.similarity,
            'thumbnail': self.thumbnail,
            'section': self.section,
            'tags': list(self.tags),
            'size': self.size,
            'rating': self.rating,
        }


@dataclass(frozen=True)
class IqdbResult:
    """The answer, or the reason there is none. Both are mutually exclusive.

    `reason == REASON_NO_MATCHES` with an empty `matches` is a SUCCESS: IQDB compared
    the image and knows nothing like it. Any other reason means we never got a
    comparison, which is why `ok` is keyed on the reason and not on the count.
    """

    matches: tuple[IqdbMatch, ...] = ()
    reason: str | None = None
    sent_bytes: int = 0

    @property
    def ok(self) -> bool:
        return self.reason in (None, REASON_NO_MATCHES)


# ── The local half: one small JPEG ──


def prepare_upload(abs_path: str) -> bytes:
    """Downscale `abs_path` into a JPEG suitable for upload. Raises on a bad file.

    `draft()` is the JPEG-only fast path (libjpeg decodes at 1/2, 1/4, 1/8 scale, so
    a 6000 px original never materialises in full); `thumbnail()` is the general
    path. `convert('RGB')` is mandatory, not cosmetic: JPEG cannot carry alpha, and
    `save()` on an RGBA/P/LA image raises `OSError: cannot write mode RGBA as JPEG`.

    The DECLARED size is checked from the header first (`MAX_DECLARED_PIXELS`), so a
    file that only claims gigapixels never reaches a decode; the decode itself runs
    inside `bomb_guard`, which restores `Image.MAX_IMAGE_PIXELS` on the way out. A
    bomb that trips Pillow's own check is reported as `ValueError`, which is what
    `lookup_iqdb` already turns into `unreadable_image`.
    """
    with bomb_guard():
        try:
            with Image.open(abs_path) as image:
                width, height = image.size
                if width > 0 and height > 0 and width * height > MAX_DECLARED_PIXELS:
                    raise ValueError(
                        f'declared {width}x{height} px exceeds {MAX_DECLARED_PIXELS}'
                    )
                image.draft('RGB', (MAX_SIDE, MAX_SIDE))
                image.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
                frame = image if image.mode == 'RGB' else image.convert('RGB')
                buffer = io.BytesIO()
                frame.save(buffer, format='JPEG', quality=JPEG_QUALITY, optimize=True)
        except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
            raise ValueError('declared image is too large') from error
    return buffer.getvalue()


# ── HTML → matches ──


def _absolute(url: str) -> str:
    """IQDB writes protocol-relative and site-relative URLs; make them usable."""
    url = (url or '').strip()
    if not url:
        return ''
    if url.startswith('//'):
        return 'https:' + url
    if url.startswith('/'):
        return IQDB_URL.rstrip('/') + url
    return url


def _host_of(url: str) -> str:
    if '//' not in url:
        return ''
    host = url.split('//', 1)[1].split('/', 1)[0].split('?', 1)[0].lower()
    return host[4:] if host.startswith('www.') else host


def _service_for(url: str, label: str = '', icon: str = '') -> str:
    """Booru name from IQDB's own label, then the href, then the icon filename."""
    key = ' '.join((label or '').lower().split())
    if key in _SERVICE_LABELS:
        return _SERVICE_LABELS[key]

    host = _host_of(url)
    if host in _SERVICE_HOSTS:
        return _SERVICE_HOSTS[host]
    if host:
        return host

    stem = os.path.splitext(os.path.basename(icon or ''))[0].lower()
    return _SERVICE_LABELS.get(stem, stem or 'unknown')


def _post_id(url: str) -> str:
    """The service's own post number, read out of the post URL."""
    for pattern in _POST_ID_RES:
        found = pattern.search(url or '')
        if found:
            return found.group(1)
    return ''


def _cell_text(cell) -> str:
    return ' '.join(cell.get_text(' ', strip=True).split())


def _service_row_label(row) -> str:
    """The booru name from the row that carries `img.service-icon`, else ''.

    Only the cell's OWN text counts: the row may also hold a `<span class='el'>` with
    a cross-reference to another booru (a `gelbooru … md5=…` SEARCH link), and that
    name must not be mistaken for the service of the match.
    """
    cell = row.find('td') or row
    if cell.find('img', class_='service-icon') is None:
        return ''
    own = [text.strip() for text in cell.find_all(string=True, recursive=False)]
    return ' '.join(part for part in own if part).strip()


def _image_cell(img) -> tuple[str, str, str]:
    """`(post_url, thumbnail, alt)` for a thumbnail inside `td.image`."""
    parent = img.find_parent('a', href=True)
    if parent is None:
        return '', '', ''
    href = parent['href']
    if 'iqdb.org' in href or (href.startswith('/') and not href.startswith('//')):
        return '', '', ''  # a site-local helper link or the "Your image" echo
    alt = img.get('alt') or ''
    if not alt or alt.startswith('[IMG]'):
        alt = img.get('title') or ''
    return _absolute(href), _absolute(img.get('src', '')), alt


def _tags_from_alt(alt: str) -> tuple[tuple[str, ...], str]:
    """`alt`/`title` carry `Rating: s Score: 1 Tags: 1boy 1girl …`; split the tags."""
    if not alt:
        return (), ''
    found = _TAGS_RE.search(alt)
    if not found:
        return (), ''
    raw = found.group(1).strip()
    return tuple(tag for tag in raw.split() if tag), raw


# ── Parsing one table ──


def _parse_table(table) -> tuple[IqdbMatch | None, bool]:
    """One candidate table → a match (or None), plus whether it declared 'no matches'."""
    rows = table.find_all('tr')
    if not rows:
        return None, False

    section = ''
    service_label = ''
    service_icon = ''
    post_url = ''
    thumbnail = ''
    alt = ''
    similarity: int | None = None
    size = ''
    rating = ''
    is_empty = False

    for row in rows:
        heading = row.find('th')
        if heading is not None and row.find('td') is None:
            text = _cell_text(heading)
            low = text.lower()
            if 'no relevant match' in low or low.startswith('no match'):
                is_empty = True
            elif low != 'your image':  # the upload echo is not a section
                section = text
            continue

        text = _cell_text(row)
        low = text.lower()
        if 'no relevant match' in low:
            is_empty = True
            continue

        label = _service_row_label(row)
        if label:
            service_label = label
            icon = row.find('img', class_='service-icon')
            service_icon = icon.get('src', '') if icon is not None else ''
            continue

        if 'similarity' in low:
            found = _SIMILARITY_RE.search(text)
            if found is not None:
                similarity = min(100, max(0, int(found.group(1))))
            continue

        if size == '' and ('×' in text or 'x' in low):
            found = _SIZE_RE.search(text)
            if found is not None:
                size = f'{found.group(1)}×{found.group(2)}'
                found_rating = _RATING_RE.search(text)
                if found_rating is not None:
                    rating = found_rating.group(1).lower()
            continue

        image = row.find('img')
        if image is not None and post_url == '' and 'service-icon' not in (image.get('class') or []):
            found_url, found_thumb, found_alt = _image_cell(image)
            if found_url:
                post_url, thumbnail, alt = found_url, found_thumb, found_alt

    if not post_url:
        return None, is_empty

    tags, raw_tags = _tags_from_alt(alt)
    if size == '' and raw_tags == '' and similarity is None:
        # A post anchor with none of the three traits of a result table: this is not
        # a match row (the upload echo can carry a link on some services).
        return None, is_empty

    return (
        IqdbMatch(
            service=_service_for(post_url, service_label, service_icon),
            post_url=post_url,
            post_id=_post_id(post_url),
            similarity=similarity,
            thumbnail=thumbnail,
            section=section,
            tags=tags,
            size=size,
            rating=rating,
        ),
        is_empty,
    )


def parse_results(html: str) -> IqdbResult:
    """Parse one IQDB response page into typed matches, or a typed reason.

    Never raises. Every `div.pages` is read: the first holds `Best match` /
    `Additional match`, the one under `#more1` holds the weaker `Other results`, and
    the latter carries no per-table heading of its own — so its matches are labelled
    with the section text IQDB prints above it.
    """
    if not isinstance(html, str) or not html.strip():
        return IqdbResult(reason=REASON_BAD_RESPONSE)

    low = html.lower()
    if any(marker in low for marker in _IQDB_ERROR_MARKERS):
        return IqdbResult(reason=REASON_IQDB_ERROR)

    try:
        soup = BeautifulSoup(html, 'lxml')
    except Exception as error:  # malformed markup must not become a 500
        log.warning('iqdb: markup unparsable', error=error)
        return IqdbResult(reason=REASON_BAD_RESPONSE)

    containers = soup.find_all('div', class_='pages')
    if not containers:
        return IqdbResult(reason=REASON_BAD_RESPONSE)

    matches: list[IqdbMatch] = []
    empty_blocks = 0
    seen: set[str] = set()
    for container in containers:
        other = container.find_parent('div', id='more1') is not None
        for table in container.find_all('table'):
            match, is_empty = _parse_table(table)
            if is_empty:
                empty_blocks += 1
            if match is None or match.post_url in seen:
                continue
            seen.add(match.post_url)
            if other and not match.section:
                match = IqdbMatch(
                    service=match.service,
                    post_url=match.post_url,
                    post_id=match.post_id,
                    similarity=match.similarity,
                    thumbnail=match.thumbnail,
                    section='Other results',
                    tags=match.tags,
                    size=match.size,
                    rating=match.rating,
                )
            matches.append(match)

    if matches:
        # Strongest first; IQDB lists the visible block first and it is also stronger
        # in practice, but the sort makes that a property rather than a coincidence.
        matches.sort(key=lambda match: match.similarity if match.similarity is not None else -1, reverse=True)
        return IqdbResult(matches=tuple(matches), reason=None)
    if empty_blocks:
        return IqdbResult(reason=REASON_NO_MATCHES)
    return IqdbResult(reason=REASON_BAD_RESPONSE)


# ── Transport ──


def _is_blocked(status_code: int, text: str) -> bool:
    if status_code in (403, 429, 451):
        return True
    low = text[:20000].lower()
    return any(marker in low for marker in _BLOCK_MARKERS)


async def _preflight(client: httpx.AsyncClient) -> None:
    """Acquire IQDB's `iqdb_bcc` cookie with the cheap GET it redirects to.

    IQDB answers `GET /` with `307 → /?ckatt=1` plus a cookie, and the search result
    is only served to a client that has it. Doing that first also keeps the
    multipart upload out of a redirect replay.
    """
    await client.get(IQDB_URL, follow_redirects=True)


def _service_fields() -> dict[str, list[str]]:
    """`data=` for the `service[]` checkboxes (see `SERVICE_IDS`).

    This MUST be a Mapping whose value is a list, not a list of pairs: httpx treats a
    non-Mapping `data=` as raw request content (`encode_request`, which then raises
    "Attempted to send an sync request with an AsyncClient instance"), while a list
    value is expanded into one repeated form field per item — which is what the
    checkbox array needs.
    """
    return {'service[]': [str(service_id) for service_id in SERVICE_IDS]}


async def lookup_iqdb(
    abs_path: str,
    settings: dict | None = None,
    *,
    timeout: float = DEFAULT_TIMEOUT,
) -> IqdbResult:
    """Upload ONE downscaled copy of `abs_path` to IQDB; return typed matches.

    No retries: a volunteer service under load is not something to hammer, and the
    caller can decide to press the button again. Nothing about the destination is
    parameterised — the URL is `IQDB_URL`, so no client input reaches the request.
    """
    name = os.path.basename(abs_path)
    try:
        payload = prepare_upload(abs_path)
    except (UnidentifiedImageError, OSError, ValueError) as error:
        log.warning('iqdb: local file is not a usable image', source=name, error=error)
        return IqdbResult(reason=REASON_UNREADABLE_IMAGE)

    log.info('iqdb: uploading', source=name, sent_bytes=len(payload), timeout=timeout)

    try:
        async with httpx.AsyncClient(
            **proxy_client_kwargs(settings),
            headers={'User-Agent': UA},
            follow_redirects=True,
            timeout=timeout,
        ) as client:
            await _preflight(client)
            response = await client.post(
                IQDB_URL,
                data=_service_fields(),
                files={'file': ('query.jpg', payload, 'image/jpeg')},
                headers={'User-Agent': UA, 'Referer': IQDB_URL},
            )
    except httpx.TimeoutException as error:
        log.warning('iqdb: timeout', source=name, error=type(error).__name__)
        return IqdbResult(reason=REASON_UNREACHABLE, sent_bytes=len(payload))
    except httpx.HTTPError as error:
        log.warning('iqdb: transport failed', source=name, error=type(error).__name__)
        return IqdbResult(reason=REASON_UNREACHABLE, sent_bytes=len(payload))

    text = response.text or ''
    if len(text) > MAX_BODY_BYTES:
        log.warning('iqdb: response too large', source=name, bytes=len(text))
        return IqdbResult(reason=REASON_BAD_RESPONSE, sent_bytes=len(payload))

    if _is_blocked(response.status_code, text):
        log.warning('iqdb: blocked', source=name, status=response.status_code)
        return IqdbResult(reason=REASON_BLOCKED, sent_bytes=len(payload))
    if response.status_code >= 500:
        log.warning('iqdb: server error', source=name, status=response.status_code)
        return IqdbResult(reason=REASON_UNREACHABLE, sent_bytes=len(payload))
    if response.status_code >= 400:
        log.warning('iqdb: unexpected status', source=name, status=response.status_code)
        return IqdbResult(reason=REASON_BAD_RESPONSE, sent_bytes=len(payload))

    parsed = parse_results(text)
    result = IqdbResult(matches=parsed.matches, reason=parsed.reason, sent_bytes=len(payload))
    log.info(
        'iqdb: answered',
        source=name,
        matches=len(result.matches),
        reason=result.reason,
        status=response.status_code,
    )
    return result
