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

── СПИСОК ТОЛЬКО ОДИН, И ЭТО ПОРОГ ПО ЕГО ЗАМЕРУ (2026-11-16) ───────────────

Раньше рядом с `EXPLICIT_TAGS` жил второй набор, `SUGGESTIVE_TAGS` («намёк»),
который давал вердикт `questionable` и тем самым ставил ПЛАШКУ. Владелец велел
его удалить целиком, и вот на чём это основано.

Замер на его живой библиотеке (3001 строка, `mode=ro`): набор закрывал 462
строки, и по attribution на каждый токен вышло

* `ass` 187 · `thighs` 159 · `sweat` 124 · `cleavage` 101 · `bikini` 64 ·
  `swimsuit` 58 · `navel` 50 · `thighhighs` 50 · `panties` 46 · `underwear` 41 ·
  остальные ≤ 24;

то есть плашку ставили части тела, пот и одежда, а не содержание. Его случай из
первых рук — `Downloads/Rule34/f4571057968e70…png`, закрытый ОДНИМ токеном
`thighhighs`, при том что `cameltoe` и `white_panties` в реестре не значились
вовсе.

Правило, которое осталось: **плашку ставит порно, а не одежда и телосложение.**
Поэтому вердиктов теперь ровно два — `explicit` и «молчу»; `questionable` из
реестра не выдаётся никогда (его по-прежнему может дать голова рейтинга WD на
строках `content_kind='real'`, там свой словарь и это не этот модуль).

── БАЗА И РАСШИРЕНИЕ ────────────────────────────────────────────────────────

База — канонический набор `content_classifier.NSFW_TAGS` (ИМПОРТ, не копия).
Плюс пополнение под живой корпус: одних 18 слов классификатора мало, чтобы
`explicit` вообще когда-нибудь сработал.

**КАК РАСШИРИТЬ.** Добавить токен строкой в `EXPLICIT_TAGS` ниже. Написание —
как в `files.tags` (нижний регистр, пробелы через `_`: `spread_legs`, не
`spread legs`). Больше ничего не нужно: `rating_for_tags` — единственный
читатель, тег-fallback и решающий путь модели зовут именно его. Если тег уже
лежит в базе, правило сработает со следующего прогона; переиндексация не
требуется, потому что реестр читается на лету.

**ЧЕГО НЕЛЬЗЯ ДОБАВЛЯТЬ.** Размерные и оценочные теги: `large_breasts` (313
живых строк), `huge_breasts` (483), `big_breasts`, `curvy`, `thick_thighs`.
Их ставят ОДЕТЫМ персонажам просто за телосложение — они дали бы плашку
половине библиотеки. Обнажённость в боорном словаре пишется отдельно
(`nude_female`, `breasts_out`, `nipples`), и вот их добавлять надо.

Когда расширение станет настолько большим, что его захочет править владелец без
правки кода, сюда добавляется таблица `nsfw_tags(tag PRIMARY KEY, rating)` и
`rating_for_tags` читает её поверх констант — граница модуля уже подходящая,
менять вызывающих не придётся.

Экспорт: rating_for_tags, tag_tokens, EXPLICIT_TAGS, RATING_EXPLICIT,
         REGISTRY_VERSION
"""

from __future__ import annotations

from .content_classifier import NSFW_TAGS

#: Единственный вердикт, который умеет выдать реестр. `None` — «молчу».
RATING_EXPLICIT = 'explicit'

#: Версия реестра — растёт при каждом содержательном расширении, чтобы в логе
#: прогона было видно, ПО КАКОМУ словарю он считался. 2 — 2026-11-16, когда
#: `SUGGESTIVE_TAGS` удалён, а обнажённость дописана вариантами боорного словаря.
#: 3 — в тот же день: владелец вычел `yuri` и `bondage` (ориентация и верёвки
#: сами по себе не обнажённость, а `nude`/`bandage` рядом с ними обычно есть).
REGISTRY_VERSION = 3

#: Явное порно: база классификатора плюс то, что реально встречается в корпусе.
#: Вычтены по решению владельца (2026-11-16): `dildo`, `ahegao` и `bondage` —
#: предмет, мимика и верёвки, а не доказательство обнажённости; сам акт рядом с
#: ними описа́н точными тегами (`penetration`, `sex_toy`). `yuri` не добавляем:
#: это ориентация, а не содержание.
EXPLICIT_TAGS: frozenset[str] = (frozenset(NSFW_TAGS) - {'dildo', 'bondage'}) | frozenset({
    # ── акты и жидкости ─────────────────────────────────────────────────────
    'sex_toy', 'penetration', 'genitals', 'pubic_hair', 'spread_legs',
    'presenting', 'uncensored', 'cum_in_pussy', 'cum_on_body', 'cum_inside',
    'cum_in_mouth', 'cum_on_breasts', 'orgasm', 'peeing', 'futanari',
    'yaoi', 'after_sex', 'clothed_sex', 'vaginal_sex',
    'vaginal_penetration', 'sex_from_behind', 'penis_in_pussy',
    'female_penetrated', 'male_penetrating_female', 'paizuri', 'blowjob',
    'fellatio', 'pussy_juice',
    # ── обнажённость: боор пишет её десятком вариантов, база знает два ──────
    'nude_female', 'naked_female', 'completely_nude', 'completely_nude_female',
    'nude_male', 'naked_male', 'topless', 'topless_female', 'bottomless',
    'no_panties', 'nipples', 'breasts_out', 'exposed_breasts', 'bare_breasts',
    'pussy', 'spread_pussy',
    # ── гениталии крупным планом ────────────────────────────────────────────
    'erection', 'erect_penis', 'big_penis', 'huge_penis', 'large_penis',
    'veiny_penis',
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
    """Рейтинг по реестру: `explicit` или `None`.

    `None` — «реестр молчит», и это НЕ `general`: решение остаётся за моделью
    (или за вызывающим, если модели нет). Возвращать здесь `general` значило бы
    утверждать, что файл безопасен, на основании отсутствия свидетельств.

    Второго вердикта нет намеренно: `questionable` от реестра означал «мягко, но
    закрой», а замер 2026-11-16 показал, что так закрывались `ass`, `thighs` и
    `sweat` — см. шапку модуля.
    """
    tokens = tag_tokens(tags)
    if not tokens:
        return None
    if tokens & EXPLICIT_TAGS:
        return RATING_EXPLICIT
    return None
