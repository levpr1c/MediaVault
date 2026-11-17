"""Реестр NSFW-тегов: проверяется ПЕРЕД моделью (владелец, 2026-11-14).

Реестр — `services/nsfw_tags`; расширяется одним словом в `EXPLICIT_TAGS`
(инструкция в его docstring). Здесь приколоты два свойства, ради которых он
вообще переставлен вперёд модели:

1. явный тег бьёт модель — и модель при этом даже не спрашивается;
2. неизвестный тег реестр не трогает: решение остаётся за моделью.

Третье свойство добавлено 2026-11-16 и тоже приколото: **«мягких» вердиктов у
реестра больше нет.** `ass`, `thighs`, `sweat`, `bikini` и прочая одежда с
телосложением обязаны проваливаться к модели, а не ставить плашку.
"""

import pytest

from app.services import nsfw_tags, sfw_classify

# ── Реестр как словарь ──────────────────────────────────────────────────────


@pytest.mark.parametrize(('tags', 'expected'), [
    ('sex', nsfw_tags.RATING_EXPLICIT),
    ('1girl, nude, solo', nsfw_tags.RATING_EXPLICIT),
    ('  NSFW ', nsfw_tags.RATING_EXPLICIT),
    # Обнажённость в боорном словаре пишется вариантами: база знала `nude`,
    # а корпус — `nude_female`, `breasts_out`, `nipples`. Все три обязаны
    # срабатывать, иначе плашка стоит только у двух слов из десяти.
    ('nude_female', nsfw_tags.RATING_EXPLICIT),
    ('breasts_out, smile', nsfw_tags.RATING_EXPLICIT),
    ('nipples', nsfw_tags.RATING_EXPLICIT),
    ('pussy', nsfw_tags.RATING_EXPLICIT),
    # Одежда, телосложение и поза — НЕ повод закрывать (замер в шапке реестра).
    ('bikini', None),
    ('ass, thighs, sweat', None),
    ('cleavage, panties, navel, pose', None),
    ('1girl, solo, smile', None),
    ('photo', None),      # мета-тег ничего не говорит о содержании
    ('', None),
    (None, None),
    (['nude'], nsfw_tags.RATING_EXPLICIT),
])
def test_registry_taxonomy(tags, expected):
    assert nsfw_tags.rating_for_tags(tags) == expected


def test_silence_is_not_general():
    """`None` — «реестр молчит», а не «файл безопасен». Разница решает всё."""
    assert nsfw_tags.rating_for_tags('1girl, solo') is None


def test_registry_is_the_single_dictionary():
    """Слова живут в реестре, а `sfw_classify` держит только псевдоним."""
    assert sfw_classify._EXPLICIT_HINTS is nsfw_tags.EXPLICIT_TAGS


# ── Реестр в решающем пути ─────────────────────────────────────────────────


def test_explicit_tag_beats_the_model(monkeypatch):
    """Явный тег — вердикт, и модель для него не поднимается вовсе."""
    def _forbidden(*_args, **_kwargs):
        raise AssertionError('модель не должна спрашиваться: реестр уже ответил')

    monkeypatch.setattr(sfw_classify, '_predict', _forbidden)

    result = sfw_classify.classify_file('/nowhere/ignored.jpg', '1girl, sex')
    assert result['rating'] == nsfw_tags.RATING_EXPLICIT
    assert result['source'] == sfw_classify.SOURCE_TAGS
    assert result['reason'] == sfw_classify.REASON_REGISTRY


def test_clothing_tag_does_not_beat_the_model(monkeypatch):
    """Одежда и телосложение больше не ставят плашку: решение уходит модели.

    Это и есть правка 2026-11-16. Раньше `bikini`/`thighs` давали `questionable`
    без единого пикселя инференса — 462 живые строки закрывались так, и одна из
    них закрылась одним токеном `thighhighs`.
    """
    calls = {'n': 0}

    def fake_predict(_path: str):
        calls['n'] += 1
        return 'sensitive', 0.71, {'general': 0.12, 'sensitive': 0.71,
                                   'questionable': 0.13, 'explicit': 0.04}

    monkeypatch.setattr(sfw_classify, '_predict', fake_predict)

    result = sfw_classify.classify_file('/nowhere/ignored.jpg', 'bikini, thighs')
    assert calls['n'] == 1
    assert result['rating'] == 'sensitive'
    assert result['source'] == sfw_classify.SOURCE_MODEL


def test_unknown_tag_falls_through_to_the_model(monkeypatch):
    """Тег не из реестра — решение за моделью, и `source` это честно говорит."""
    calls = {'n': 0}

    def fake_predict(path: str):
        calls['n'] += 1
        return 'explicit', 0.93, {'general': 0.0, 'sensitive': 0.02,
                                  'questionable': 0.05, 'explicit': 0.93}

    monkeypatch.setattr(sfw_classify, '_predict', fake_predict)

    result = sfw_classify.classify_file('/nowhere/ignored.jpg', '1girl, solo, smile')
    assert calls['n'] == 1
    assert result['rating'] == 'explicit'
    assert result['source'] == sfw_classify.SOURCE_MODEL
    assert result['scores']['explicit'] == 0.93


def test_missing_model_still_answers_from_the_registry(monkeypatch):
    """Без extra реестр молчит и модель недоступна → честный tags-fallback.

    Теги НЕ из реестра (`1girl, solo`), поэтому путь обязан пройти через
    `TaggerUnavailable` — и его `reason` доходит до результата: панель видит,
    ЧТО модель не поднялась, а не только то, что ответ пришёл с тегов.
    """
    def _unavailable(_path: str):
        raise sfw_classify.TaggerUnavailable('dependency_missing')

    monkeypatch.setattr(sfw_classify, '_predict', _unavailable)
    result = sfw_classify.classify_file('/nowhere/ignored.jpg', '1girl, solo')
    assert result['rating'] == 'general'
    assert result['source'] == sfw_classify.SOURCE_TAGS
    assert result['reason'] == 'dependency_missing'


def test_tag_mode_still_reports_general_for_silence():
    """`classify_tags` — режим БЕЗ модели: там молчание обязано давать `general`."""
    assert sfw_classify.classify_tags('1girl, solo')['rating'] == 'general'
    assert sfw_classify.classify_tags('1girl, solo')['score'] == 0.0
