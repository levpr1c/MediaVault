"""Language bucket for comics in the MediaVault catalogue.

`comics.tags` is a comma-separated CSV already written by the download tasks
(``content_search_dl_manga``, ``tagfetch_comics``, ``pipeline``) and
``comics.source`` is an existing column, so the catalogue's language filter
needs no schema migration: this helper derives one of three buckets on read.

Rules, in order:

1. Explicit language tags win. Both nhentai's plain language tags
   (``english``, ``japanese``, ``russian`` …) and namespaced variants
   (``language:russian``, ``lang:en``, ``язык:русский``) are recognised.
2. nhentai's ``translated`` tag means an English translation and is mapped to
   ``english``.
3. With no explicit tag, source defaults apply: HentaiChan (including the
   legacy ``hentailive`` token still present in older rows) is Russian;
   nhentai is English.
4. Everything else — unknown/local comics or an unrecognised language — is
   ``other``.

The result is always one of ``russian`` / ``english`` / ``other`` so the three
filter states partition the whole catalogue.
"""

from __future__ import annotations

from collections.abc import Iterable

LANGUAGE_RUSSIAN = 'russian'
LANGUAGE_ENGLISH = 'english'
LANGUAGE_OTHER = 'other'

BUCKETS = (LANGUAGE_RUSSIAN, LANGUAGE_ENGLISH, LANGUAGE_OTHER)

#: Sources whose catalogue language is known without per-row language tags.
#: ``hentailive`` is the plugin-era token for hentaichan.live; old rows still
#: carry it (the current DB has 43 of them), so it maps to the same default.
SOURCE_DEFAULTS: dict[str, str] = {
    'hentaichan': LANGUAGE_RUSSIAN,
    'hentailive': LANGUAGE_RUSSIAN,
    'nhentai': LANGUAGE_ENGLISH,
}

# Full language names accepted as bare tags as well as after a namespace.
_ENGLISH_TOKENS = frozenset({
    'english', 'eng', 'translated', 'translation', 'english translation',
    'английский',
})

_RUSSIAN_TOKENS = frozenset({
    'russian', 'rus', 'русский', 'рус',
})

_OTHER_LANGUAGE_TOKENS = frozenset({
    'japanese', 'jpn', '日本語', 'японский',
    'chinese', '中文', 'китайский',
    'korean', '한국어', 'корейский',
    'spanish', 'español', 'испанский',
    'french', 'français', 'французский',
    'german', 'deutsch', 'немецкий',
    'italian', 'итальянский',
    'portuguese', 'português', 'португальский',
    'polish', 'polski', 'польский',
    'vietnamese', 'вьетнамский',
    'thai', 'тайский',
    'indonesian', 'индонезийский',
    'ukrainian', 'украинский',
    'arabic', 'turkish', 'dutch', 'swedish', 'czech', 'hungarian', 'romanian',
    'other',
})

# Short ISO-ish codes are only accepted when prefixed (``language:ru``),
# because bare two-letter strings are ordinary tags far too often.
_SHORT_CODES: dict[str, str] = {
    'en': LANGUAGE_ENGLISH, 'ru': LANGUAGE_RUSSIAN,
    'ja': LANGUAGE_OTHER, 'jp': LANGUAGE_OTHER, 'zh': LANGUAGE_OTHER,
    'ko': LANGUAGE_OTHER, 'es': LANGUAGE_OTHER, 'fr': LANGUAGE_OTHER,
    'de': LANGUAGE_OTHER, 'it': LANGUAGE_OTHER, 'pt': LANGUAGE_OTHER,
    'pl': LANGUAGE_OTHER, 'vi': LANGUAGE_OTHER, 'th': LANGUAGE_OTHER,
    'id': LANGUAGE_OTHER, 'uk': LANGUAGE_OTHER, 'ar': LANGUAGE_OTHER,
    'tr': LANGUAGE_OTHER, 'nl': LANGUAGE_OTHER, 'sv': LANGUAGE_OTHER,
    'cs': LANGUAGE_OTHER, 'hu': LANGUAGE_OTHER, 'ro': LANGUAGE_OTHER,
}

_PREFIXES = ('language', 'lang', 'язык')


def _normalise_tag(raw: str) -> str:
    return ' '.join(raw.strip().lower().replace('_', ' ').split())


def _bucket_for_token(raw: str) -> str | None:
    token = _normalise_tag(raw)
    if not token:
        return None

    # Namespaced form: ``language:russian``, ``lang:en``, ``language/ru``,
    # ``язык:русский``. Split only on the first separator and normalise the
    # remainder the same way.
    for sep in (':', '/'):
        if sep in token:
            prefix, _, rest = token.partition(sep)
            if prefix.strip() in _PREFIXES:
                suffix = _normalise_tag(rest)
                if not suffix:
                    return None
                if suffix in _ENGLISH_TOKENS:
                    return LANGUAGE_ENGLISH
                if suffix in _RUSSIAN_TOKENS:
                    return LANGUAGE_RUSSIAN
                if suffix in _OTHER_LANGUAGE_TOKENS:
                    return LANGUAGE_OTHER
                if suffix in _SHORT_CODES:
                    return _SHORT_CODES[suffix]
                return None

    if token in _ENGLISH_TOKENS:
        return LANGUAGE_ENGLISH
    if token in _RUSSIAN_TOKENS:
        return LANGUAGE_RUSSIAN
    if token in _OTHER_LANGUAGE_TOKENS:
        return LANGUAGE_OTHER
    return None


def split_tags(tags: str | Iterable[str] | None) -> list[str]:
    """Normalise the two shapes `comics.tags` can arrive in."""
    if tags is None:
        return []
    if isinstance(tags, str):
        return [part for part in (p.strip() for p in tags.split(',')) if part]
    return [str(part).strip() for part in tags if str(part).strip()]


def detect_comic_language(
    tags: str | Iterable[str] | None,
    source: str | None,
) -> str:
    """Return ``russian`` / ``english`` / ``other`` for one comics row."""
    buckets: set[str] = set()
    for tag in split_tags(tags):
        bucket = _bucket_for_token(tag)
        if bucket is not None:
            buckets.add(bucket)

    # A conflicting pair is rare (e.g. both a translation tag and an original
    # language tag); keep the order documented at the top: Russian, then
    # English (including ``translated``), then an explicit other language.
    if LANGUAGE_RUSSIAN in buckets:
        return LANGUAGE_RUSSIAN
    if LANGUAGE_ENGLISH in buckets:
        return LANGUAGE_ENGLISH
    if LANGUAGE_OTHER in buckets:
        return LANGUAGE_OTHER

    normalised_source = (source or '').strip().lower()
    return SOURCE_DEFAULTS.get(normalised_source, LANGUAGE_OTHER)


__all__ = [
    'BUCKETS',
    'LANGUAGE_ENGLISH',
    'LANGUAGE_OTHER',
    'LANGUAGE_RUSSIAN',
    'SOURCE_DEFAULTS',
    'detect_comic_language',
    'split_tags',
]
