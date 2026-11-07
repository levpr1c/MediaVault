"""Content classifier: определение content_class по source_site + rating + tag heuristics.

Экспорт: classify_content, classify_content_full, infer_site_from_path
"""

from __future__ import annotations

# ── Tag heuristics ──

NSFW_TAGS: frozenset[str] = frozenset({
    'sex', 'porn', 'nsfw', 'hentai', 'xxx', 'nude', 'naked',
    'masturbation', 'penis', 'vagina', 'anal', 'oral', 'cum',
    'sextoy', 'dildo', 'fetish', 'bondage', 'bdsm',
})

SUGGESTIVE_TAGS: frozenset[str] = frozenset({
    'bikini', 'swimsuit', 'underwear', 'lingerie', 'bra', 'panties',
    'cleavage', 'upskirt', 'sideboob', 'underboob', 'revealing',
    'erect_nipples', 'pantyshot', 'ass', 'thighs', 'legs',
})

# ── Source site mappings ──

# Папка под Downloads/ → канонический source_site (нижний регистр, без дефиса).
# Дом: content_search_download._SOURCE_FOLDER (+ tasks/content_search_dl_file.py):
#   Rule34/Danbooru/nHentai/E-Hentai/Realbooru/Gelbooru/E621/HentaiChan/Yandere, tasks пишут
#   Downloads/JoyReactor/. Сравнение регистронезависимо — на диске лежат
#   варианты 'nHentai' и 'nhentai', в media_gallery.py — 'Rule34'/'Danbooru'.
PATH_FOLDER_TO_SITE: dict[str, str] = {
    'rule34': 'rule34',
    'danbooru': 'danbooru',
    'nhentai': 'nhentai',
    'e-hentai': 'ehentai',
    'ehentai': 'ehentai',
    'realbooru': 'realbooru',
    'gelbooru': 'gelbooru',
    'e621': 'e621',
    'joyreactor': 'joyreactor',
    'hentaichan': 'hentaichan',
    'yandere': 'yandere',
}

# Hentai source sites → content_class 'hentai'
HENTAI_SITES: frozenset[str] = frozenset({
    'rule34', 'danbooru', 'nhentai', 'ehentai', 'e-hentai', 'hentaichan',
    # yande.re is a moe booru: overwhelmingly explicit/questionable artwork, so
    # it belongs with the same set as rule34/danbooru rather than with the
    # real-photo sources. Its own `rating` field is what content_rating carries.
    'yandere',
})

# Real photo source sites → content_class 'real'
REAL_SITES: frozenset[str] = frozenset({
    'realbooru',
})

# ── Rating mappings ──

RATING_NSFW: frozenset[str] = frozenset({
    'questionable', 'explicit',
})

RATING_SUGGESTIVE: frozenset[str] = frozenset({
    'sensitive', 'suggestive',
})

RATING_SFW: frozenset[str] = frozenset({
    'general', 'safe',
})


def classify_content(
    source_site: str | None,
    rating: str | None,
    tags: list[str] | str,
) -> str:
    """Определить content_class по source_site + rating + tags.

    Приоритет:
      1. Source site override (rule34/danbooru/nhentai → 'hentai', realbooru → 'real')
      2. Rating mapping (general → 'sfw', sensitive/suggestive → 'suggestive', questionable/explicit → 'nsfw')
      3. Tag heuristics (NSFW_TAGS → 'nsfw', SUGGESTIVE_TAGS → 'suggestive')
      4. 'unknown'

    Args:
        source_site: Источник (rule34, danbooru, nhentai, realbooru, local, ...).
        rating: Рейтинг от источника (general, sensitive, suggestive, questionable, explicit).
        tags: Список тегов или строка через запятую.

    Returns:
        content_class: 'hentai' | 'real' | 'nsfw' | 'suggestive' | 'sfw' | 'unknown'
    """
    site = (source_site or '').lower().strip()
    rate = (rating or '').lower().strip()

    # 1. Source site override
    if site in HENTAI_SITES:
        return 'hentai'
    if site in REAL_SITES:
        return 'real'

    # 2. Rating mapping
    if rate in RATING_NSFW:
        return 'nsfw'
    if rate in RATING_SUGGESTIVE:
        return 'suggestive'
    if rate in RATING_SFW:
        return 'sfw'

    # 3. Tag heuristics (when no explicit rating)
    tag_set = _parse_tags(tags)
    if tag_set & NSFW_TAGS:
        return 'nsfw'
    if tag_set & SUGGESTIVE_TAGS:
        return 'suggestive'

    # 4. Default
    return 'unknown'


def classify_content_full(
    source_site: str | None,
    rating: str | None,
    tags: list[str] | str,
) -> dict[str, str | None]:
    """Полная классификация: возвращает content_class + content_rating + source_site.

    Returns:
        dict: {
            'content_class': str,      # результат classify_content()
            'content_rating': str|None, # нормализованный rating или None
            'source_site': str|None,    # исходный source_site
        }
    """
    content_class = classify_content(source_site, rating, tags)
    rate = (rating or '').lower().strip() or None
    return {
        'content_class': content_class,
        'content_rating': rate,
        'source_site': source_site or None,
    }


def infer_site_from_path(path: str | None) -> str | None:
    """Вывести source_site из пути вида Downloads/<Site>/... (регистронезависимо).

    Возвращает канонический site ('rule34', 'danbooru', 'nhentai', 'ehentai',
    'realbooru', 'gelbooru', 'e621', 'joyreactor', 'yandere') или None, если путь вне
    конвенции. Используется backfill-миграцией source_site и переиспользована
    авто-сплитом (W5 todo 21).
    """
    if not path or not isinstance(path, str):
        return None
    segments = path.replace('\\', '/').split('/')
    for i, seg in enumerate(segments):
        if seg.lower() == 'downloads' and i + 1 < len(segments):
            return PATH_FOLDER_TO_SITE.get(segments[i + 1].lower())
    return None


def _parse_tags(tags: list[str] | str) -> set[str]:
    """Привести теги к множеству нижнего регистра."""
    if isinstance(tags, str):
        return {t.strip().lower() for t in tags.split(',') if t.strip()}
    return {t.strip().lower() for t in tags if t and isinstance(t, str)}
