"""Реестр NSFW-тегов: рейтинг по ТЕГАМ, проверяется РАНЬШЕ модели.

Решение владельца (2026-11-14): «SFW/NSFW by TAGS: a registry of nsfw tags
checked BEFORE the model. Ship a base registry now, an extension mechanism
later». Это переставляет порядок в `services/sfw_classify`: раньше модель была
первой, а теги — fallback'ом («в первую очередь я бы юзал модельку»,
2026-11-08); теперь наоборот, и старый порядок сохраняется ровно там, где он
имеет смысл — тег-режим (`mode='tags'`) и отказ модели.

Почему тег раньше модели — не вкусовщина. Теги приходят с сайта-источника, то
есть тот, кто выложил файл, уже поставил `explicit`-теги вручную; модель же
обучена на боорном АРТЕ и на реальных фотографиях систематически занижает
(записанный failure mode в `sfw_classify.classify_file`). Там, где есть тег,
спрашивать модель — это разрешать ей переспорить более сильное свидетельство.

── БАЗА И РАСШИРЕНИЕ ────────────────────────────────────────────────────────
База — канонические наборы `content_classifier` (`NSFW_TAGS` /
`SUGGESTIVE_TAGS`, ИМПОРТ, не копия) плюс пополнение под живой корпус: одних
15 слов классификатора мало, чтобы `explicit` вообще когда-нибудь сработал.
Один словарь на два потребителя (`classify_tags` и `classify_file`), иначе
«sfw» и «nsfw» решались бы по разным границам.

**КАК РАСШИРИТЬ.** Добавить токен строкой в `EXPLICIT_TAGS` или
`SUGGESTIVE_TAGS` ниже. Написание — как в `files.tags` (нижний регистр,
пробелы через `_`: `spread_legs`, не `spread legs`). Больше ничего не нужно:
`rating_for_tags` — единственный читатель, тег-fallback и решающий путь модели
зовут именно его. Если тег уже лежит в базе, правило сработает со следующего
прогона; переиндексация не требуется, потому что реестр читается на лету.

Когда расширение станет настолько большим, что его захочет править владелец без
правки кода, сюда добавляется таблица `nsfw_tags(tag PRIMARY KEY, rating)` и
`rating_for_tags` читает её поверх констант — граница модуля уже подходящая,
менять вызывающих не придётся.

Экспорт: rating_for_tags, tag_tokens, EXPLICIT_TAGS, SUGGESTIVE_TAGS,
         RATING_EXPLICIT, RATING_QUESTIONABLE, REGISTRY_VERSION
"""

from __future__ import annotations

from .content_classifier import NSFW_TAGS, SUGGESTIVE_TAGS

#: Явное порно. Порядок проверок в `rating_for_tags`: explicit → suggestive.
RATING_EXPLICIT = 'explicit'
RATING_QUESTIONABLE = 'questionable'

#: Версия реестра — растёт при каждом содержательном расширении, чтобы в логе
#: прогона было видно, ПО КАКОМУ словарю он считался.
REGISTRY_VERSION = 1

EXPLICIT_TAGS: frozenset[str] = frozenset(NSFW_TAGS) | frozenset({
    'explicit', 'sex_toy', 'penetration', 'genitals', 'pubic_hair',
    'spread_legs', 'presenting', 'uncensored', 'cum_in_pussy', 'cum_on_body',
    'orgasm', 'peeing', 'ahegao', 'futanari', 'yaoi', 'yuri',
})

SUGGESTIVE_TAGS: frozenset[str] = frozenset(SUGGESTIVE_TAGS) | frozenset({
    'suggestive', 'seductive', 'midriff', 'navel', 'no_bra', 'see_through',
    'swimwear', 'bathing_suit', 'garter', 'thighhighs', 'pantyshot', 'undressing',
    'cleavage_cutout', 'sweat', 'wet', 'pose',
})


def tag_tokens(tags: str | list[str] | tuple[str, ...] | None) -> set[str]:
    """Теги → множество нижнего регистра. CSV-строка или последовательность."""
    if isinstance(tags, str):
        return {token.strip().lower() for token in tags.split(',') if token.strip()}
    if not tags:
        return set()
    return {
        str(token).strip().lower()
        for token in tags
        if str(token).strip()
    }


def rating_for_tags(tags: str | list[str] | tuple[str, ...] | None) -> str | None:
    """Рейтинг по реестру: `explicit` / `questionable` / `None`.

    `None` — «реестр молчит», и это НЕ `general`: решение остаётся за моделью
    (или за вызывающим, если модели нет). Возвращать здесь `general` значило бы
    утверждать, что файл безопасен, на основании отсутствия свидетельств.
    """
    tokens = tag_tokens(tags)
    if not tokens:
        return None
    if tokens & EXPLICIT_TAGS:
        return RATING_EXPLICIT
    if tokens & SUGGESTIVE_TAGS:
        return RATING_QUESTIONABLE
    return None
