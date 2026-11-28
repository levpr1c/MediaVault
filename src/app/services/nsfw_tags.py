"""Реестр NSFW-тегов: два списка — «закрыть сразу» и «проверить моделью».

Решение владельца (2026-11-22): «давай сделаем 2 таблицы — теги СТО ПРОЦЕНТОВ,
которые закрываются, и те, которые надо проверить».

ПОЧЕМУ ДВА СПИСКА, А НЕ ОДИН. Прогон по живой библиотеке показал, что теги
неодинаковы по силе. Модель подтверждает `nude`/`sex`/`penis_in_pussy` в 87-98%
случаев — это прямое описание того, что видно, и проверять его нечем. А
`nipples_visible_through_clothing` стоит на 39 разных файлах, где грудь может быть
и обнажена, и укрыта: там тег говорит о СКВОЗЬ-ТКАНЬ, и решать должен кадр.

Поэтому:

* :data:`ALWAYS_TAGS` — закрыть сразу, модель не спрашиваем. Анатомия и акты:
  `nude`, `sex`, `pussy`, `penis_in_pussy`, `cum_*`, `spread_legs`… Плюс
  прозрачная ткань (`see-through`), потому что она значит «видно тело».
* :data:`VERIFY_TAGS` — вердикт `explicit`, но модель обязана подтвердить: если
  она говорит `safe`/`r15` и детектор молчит, файл открывается. Здесь живут теги
  «сквозь одежду» и всё, что описывает состояние ОДЕЖДЫ, а не кожи.

Расширять: добавить слово в нужный frozenset и поднять `REGISTRY_VERSION`.
Граница между списками — вопрос вкуса владельца там, где данные не различают, и
это записано, чтобы следующий читатель не «чинил» её по своему усмотрению.

**КАК РАСШИРИТЬ.** Токен — как в `files.tags` (нижний регистр, `_` вместо
пробелов: `spread_legs`). Наборы читаются на лету, переиндексация не нужна.

**ЧЕГО НЕЛЬЗЯ ДОБАВЛЯТЬ.** Размерные теги (`large_breasts` 313 строк,
`huge_breasts` 483, `curvy`, `thick_thighs`) — их ставят ОДЕТЫМ персонажам.

Экспорт: rating_for_tags, needs_model_check, has_through_clothing, tag_tokens,
         ALWAYS_TAGS, VERIFY_TAGS, THROUGH_CLOTHING_TAGS, RATING_EXPLICIT,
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
#: 4 — 2026-11-22: добавлены `*_visible_through_clothing` и `erect_nipples`
#: (случай владельца «соски выпирают из одежды»). Механизм «иммунитета к
#: проверке» прожил один прогон и удалён в тот же день: владелец сформулировал
#: очередь прямо — «если тег 18+ ЕСТЬ, то ВСЁ РАВНО ИДЁТ ДОП ПРОВЕРКА НЕЙРОНКОЙ».
#: 5 — 2026-11-22: два списка, `ALWAYS_TAGS` и `VERIFY_TAGS`.
#: 6 — 2026-11-28: `pussy` и `genitalia*` переехали из VERIFY в ALWAYS по живому
#: случаю `Danbooru/d592990…`: модель уверенно говорила r15, детектор молчал, и
#: файл с видимым `pussy` оставался `sensitive`. `nipples`/`topless`/`vagina`
#: остались в VERIFY — они бывают мягкими по его же разметке.
REGISTRY_VERSION = 6

#: База классификатора — анатомия и акты, закрываем сразу.
ALWAYS_TAGS: frozenset[str] = (frozenset(NSFW_TAGS) - {'dildo', 'bondage', 'vagina'}) | frozenset({
    # ── акты и жидкости ─────────────────────────────────────────────────────
    'sex_toy', 'penetration', 'genitals', 'pubic_hair', 'spread_legs',
    'presenting', 'uncensored', 'cum_in_pussy', 'cum_on_body', 'cum_inside',
    'cum_in_mouth', 'cum_on_breasts', 'orgasm', 'peeing', 'futanari',
    'yaoi', 'after_sex', 'clothed_sex', 'vaginal_sex',
    'vaginal_penetration', 'sex_from_behind', 'penis_in_pussy',
    'female_penetrated', 'male_penetrating_female', 'paizuri', 'blowjob',
    'fellatio', 'pussy_juice',
    # ── обнажённость: боор пишет её десятком вариантов ──────────────────────
    # `PUSSY` И `GENITALIA` ПЕРЕВЕДЕНЫ СЮДА ВЛАДЕЛЬЦЕМ 2026-11-28. Причина —
    # живой случай: `Downloads/Danbooru/d592990…jpg` с тегами `pussy, nipples,
    # large_breasts` получал `sensitive`, потому что оба VERIFY-подтверждения
    # молчали: модель уверенно говорила r15 (0.877, gap 0.807 — она обучена на
    # рейтингах Danbooru, где обнажённая анатомия без акта = questionable), а
    # NudeNet не нашёл регион (`hit = False`). Тег `pussy` при этом есть на
    # картинке не случайно, поэтому теперь он закрывает файл сам.
    # `nipples`, `topless`, `topless_female` и `vagina` ОСТАЛИСЬ в `VERIFY_TAGS`:
    # по его же разметке 2026-11-22 они бывают «мягкими».
    'pussy', 'genitalia', 'female_genitalia', 'male_genitalia',
    'pussy_close-up', 'pussy_focus',
    'nude_female', 'naked_female', 'completely_nude', 'completely_nude_female',
    'nude_male', 'naked_male', 'bottomless',
    'breasts_out', 'exposed_breasts', 'bare_breasts',
    'spread_pussy',
    # ── гениталии крупным планом ────────────────────────────────────────────
    'erection', 'erect_penis', 'big_penis', 'huge_penis', 'large_penis',
    'veiny_penis',
    # ── прозрачная ткань: видно ТЕЛО, а не рельеф ───────────────────────────
    'see-through', 'see-through_clothing', 'transparent_clothing',
})

#: Теги, которым нужна проверка моделью: они описывают ОДЕЖДУ, а не кожу.
#:
#: `nipples_visible_through_clothing` — 39 живых строк, и содержание там разное:
#: `Rule34/8ca144b3…` (прозрачный лифон — видно тело) против `Rule34/eab3b926…`
#: («тут грудь в одежде»). Первый закрывается ещё и `see-through_clothing`, а
#: второй обязан открыться — модель говорит r15 0.81, детектор молчит.
VERIFY_TAGS: frozenset[str] = frozenset({
    # «сквозь одежду» — состояние ОДЕЖДЫ, а не кожи
    'nipples_visible_through_clothing',
    'areolae_visible_through_clothing',
    'erect_nipples',
    'covered_nipples',
    'areola_slip',
    # ── перенесены владельцем 2026-11-22 ────────────────────────────────────
    # Его вердикты на четырёх файлах: `6bf1a499…` (pussy, vagina, nipples),
    # `1c54144a…` (topless, nipples) и `38371a09…` (nipples) — «мягкое, открыть».
    # При этом `19d0ebbc…` (breasts_out) и `8c387672…` (penis_in_pussy, sex) —
    # «порно, закрыть». Токены ниже разводят эти два набора; данные этого не
    # различают (pussy 95% r18 против breasts_out 94%), так что граница — вкус.
    'nipples', 'vagina', 'topless', 'topless_female',
})

#: Все токены, дающие `explicit` — объединение (для `rating_for_tags`).
EXPLICIT_TAGS: frozenset[str] = ALWAYS_TAGS | VERIFY_TAGS


def needs_model_check(tags: str | list[str] | tuple[str, ...] | None) -> bool:
    """Обязан ли `explicit` от реестра подтвердиться моделью.

    True — если сработали ТОЛЬКО «проверяемые» токены. Если рядом есть токен из
    :data:`ALWAYS_TAGS` (`nude`, `sex`, `pussy`…), проверка не нужна: он сильнее.
    """
    fired = tag_tokens(tags) & EXPLICIT_TAGS
    if not fired:
        return False
    return not (fired & ALWAYS_TAGS)


#: Теги, означающие «сквозь одежду» — рельеф или тело под тканью.
#:
#: Роль узкая и измеренная: файл с таким тегом — это НЕ обязательно голая кожа,
#: поэтому детектор, ищущий обнажённую грудь, на нём ошибается в сторону
#: «exposed». Гасим ТОЛЬКО его принуждение; модель и проверка реестра работают.
#:
#: Живой случай (владелец, 2026-11-22): `Rule34/eab3b926…` — «тут грудь в
#: одежде», при этом детектор дал FEMALE_BREAST_EXPOSED 0.577 и держал файл под
#: плашкой, хотя модель говорила r15 0.81.
THROUGH_CLOTHING_TAGS: frozenset[str] = frozenset({
    'nipples_visible_through_clothing',
    'areolae_visible_through_clothing',
    'see-through', 'see-through_clothing', 'transparent_clothing',
})


def has_through_clothing(tags: str | list[str] | tuple[str, ...] | None) -> bool:
    """Одежда просвечивает? Тогда детектору обнажённой груди верить нельзя."""
    return bool((tag_tokens(tags) & EXPLICIT_TAGS) & THROUGH_CLOTHING_TAGS)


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
