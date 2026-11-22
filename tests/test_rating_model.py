"""Рейтинг после смены модели (2026-11-16): правила, развилка задачи, четыре колонки, сухой прогон.

Заморожено здесь ровно то, что владелец утвердил словами «окей делай»:

1. **Зазор 0.15** — `top1 − top2 < MARGIN_UNKNOWN` значит «метки нет» (`unknown`),
   и порог берётся из константы, а не из литерала в теле функции.
2. **NudeNet 0.80 сильнее зазора и сильнее классификатора** — детектор увидел
   явный класс → `r18`, даже если модель сказала `safe`. Не увидел → решает
   модель.
3. **`R15_AS` — единственная строка отображения** 3 классов в 4-классовый
   словарь: меняется константа, меняется вердикт везде.
4. **Фотографии (`content_kind='real'`) остаются на WD** — новая модель их не
   считает вовсе.
5. **Четыре колонки пишутся ВМЕСТЕ** (`content_rating`, `content_rating3`,
   `content_rating_score`, `content_rating_gap`) и пере-прогон перезаписывает
   всё: модель сменилась, старый вердикт не священ.
6. **Сухой прогон ничего не пишет** — БД открывается `mode=ro`, и это проверяется
   снимком строки до/после.
"""

import importlib.util
import os
import sqlite3
import sys
import types
from pathlib import Path

import pytest

from app import config as app_config
from app.config import _DB_PATH
from app.services import rating_model, sfw_classify
from app.state import settings as live_settings
from app.tasks import sfw_classify as job

_PREFIX = 'rating3_dir/'

#: Точные в двоичной дроби зазоры: 5/32 = 0.15625 (решает модель) и
#: 19/128 = 0.1484375 (не решает) — вокруг порога 0.15 без погрешности float.
_GAP_CLEAR = 0.15625
_GAP_TIGHT = 0.1484375


def _scores(top: float, second: float, label: str = 'safe') -> dict[str, float]:
    """Три вероятности с заданным зазором top1−top2 (третий класс — остаток)."""
    others = [name for name in ('safe', 'r15', 'r18') if name != label]
    scores = {label: top, others[0]: second, others[1]: max(0.0, 1.0 - top - second)}
    return scores


def _region(hit: bool, score: float = 0.0, label: str = 'FEMALE_BREAST_EXPOSED') -> dict:
    return {'hit': hit, 'label': label if hit else '', 'score': score, 'available': True}


class _FakeSession:
    """Сессия-пустышка: вход в `_region` подменён, важен только вызов `run`."""

    def run(self, *_args, **_kwargs):
        return [[0]]


# ── 1. Зазор ────────────────────────────────────────────────────────────────


def test_margin_boundary_is_the_constant():
    """0.15625 > 0.15 → метка есть; 0.1484375 < 0.15 → метки нет."""
    clear = rating_model.decide(_scores(0.70, 0.70 - _GAP_CLEAR))
    assert clear['label'] == 'safe'
    # Зазор округляется до 4 знаков — как все вероятности в этом сервисе.
    assert clear['gap'] == pytest.approx(round(_GAP_CLEAR, 4))
    assert clear['reason'] == ''

    tight = rating_model.decide(_scores(0.70, 0.70 - _GAP_TIGHT))
    assert tight['label'] is None
    assert tight['reason'] == rating_model.REASON_UNKNOWN
    # Вероятности при этом сохранены — «не решил» не значит «стёр ответ».
    assert tight['scores']['safe'] > 0.69


def test_margin_boundary_moves_with_the_constant(monkeypatch):
    """Порог — константа, а не литерал: подняли до 0.2 — тот же файл стал unknown."""
    scores = _scores(0.70, 0.70 - _GAP_CLEAR)
    assert rating_model.decide(scores)['label'] == 'safe'
    monkeypatch.setattr(rating_model, 'MARGIN_UNKNOWN', 0.2)
    assert rating_model.decide(scores)['label'] is None


# ── 2. NudeNet ──────────────────────────────────────────────────────────────


def test_nudenet_forces_r18_over_a_confident_safe_classifier():
    """Детектор увидел явный класс → r18, даже когда модель уверена в safe."""
    scores = _scores(0.97, 0.02)
    assert rating_model.decide(scores)['label'] == 'safe'

    forced = rating_model.decide(scores, _region(True, 0.24))
    assert forced['label'] == 'r18'
    assert forced['reason'] == rating_model.REASON_NUDENET
    # score описывает ТОГО, кто решил: здесь это детектор, а не классификатор.
    assert forced['score'] == pytest.approx(0.24)
    assert forced['scores']['safe'] > 0.9


def test_nudenet_silent_leaves_the_classifier_verdict():
    quiet = rating_model.decide(_scores(0.80, 0.10, 'r15'), _region(False))
    assert quiet['label'] == 'r15'
    assert quiet['reason'] == ''
    assert quiet['region']['hit'] is False


def test_confident_r18_never_asks_the_detector(tmp_path, monkeypatch):
    """Классификатор уверен в `r18` (≥ 0.60) — 46 мс детектора не тратятся.

    Детектор умеет только добавлять `r18`, поэтому на таком файле он не может
    изменить вердикт, и владелец велел звать его лишь там, где модель мягкая.
    `region['available'] is False` здесь значит «не смотрели», а не «не нашли».
    """
    image = tmp_path / 'confident.jpg'
    image.write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(rating_model, '_predict',
                        lambda _p: {'safe': 0.05, 'r15': 0.15, 'r18': 0.80})
    monkeypatch.setattr(rating_model, '_region',
                        lambda _p: pytest.fail('детектор не должен спрашиваться'))

    result = rating_model.classify_file(str(image))
    assert result['label'] == 'r18'
    assert result['region']['available'] is False
    assert result['reason'] == ''


def test_soft_verdict_does_ask_the_detector(tmp_path, monkeypatch):
    """Мягкий вердикт — ровно тот случай, ради которого страховка существует."""
    image = tmp_path / 'soft.jpg'
    image.write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(rating_model, '_predict',
                        lambda _p: {'safe': 0.10, 'r15': 0.62, 'r18': 0.28})
    calls = {'n': 0}

    def fake_region(_p: str):
        calls['n'] += 1
        return _region(True, 0.85)

    monkeypatch.setattr(rating_model, '_region', fake_region)

    result = rating_model.classify_file(str(image))
    assert calls['n'] == 1
    assert result['label'] == 'r18'
    assert result['reason'] == rating_model.REASON_NUDENET


def test_detections_below_the_force_threshold_never_fire(monkeypatch):
    """Порог груди 0.50 (замер на размеченных 980 файлах): 0.49 не принуждает."""
    monkeypatch.setattr(rating_model, '_get_region_runtime',
                        lambda: {'session': _FakeSession(), 'input': 'i', 'output': 'o', 'side': 320})
    monkeypatch.setattr(rating_model, '_prepare_region', lambda path, side: None)

    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'FEMALE_BREAST_EXPOSED', 'score': 0.49}])
    assert rating_model._region('/x.jpg')['hit'] is False

    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'FEMALE_BREAST_EXPOSED', 'score': 0.50}])
    region = rating_model._region('/x.jpg')
    assert region['hit'] is True
    assert region['label'] == 'FEMALE_BREAST_EXPOSED'


def test_buttocks_force_at_the_owners_threshold(monkeypatch):
    """Ягодицы форсируют только с 0.80 — это правило ВКУСА владельца, не точности.

    2026-11-22, дословно: «я бы лучше скрывал этот файл: там просто жопа настолько
    большая» (про `Rule34/13a65964…`, ягодицы 0.804) + «давай для всей галереи
    правило: если больше 80 процентов — скрыть». Замер при этом говорит, что
    точность класса 47–53% на любом пороге, и на разметке включение ягодиц дало
    +3 верных закрытия ценой ~80 ложных. Оба факта верны одновременно: тест держит
    ПОРОГ, а не оправдание.
    """
    monkeypatch.setattr(rating_model, '_get_region_runtime',
                        lambda: {'session': _FakeSession(), 'input': 'i', 'output': 'o', 'side': 320})
    monkeypatch.setattr(rating_model, '_prepare_region', lambda path, side: None)

    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'BUTTOCKS_EXPOSED', 'score': 0.79}])
    assert rating_model._region('/x.jpg')['hit'] is False

    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'BUTTOCKS_EXPOSED', 'score': 0.80}])
    assert rating_model._region('/x.jpg')['hit'] is True
    assert rating_model.REGION_FORCE_BY_CLASS['BUTTOCKS_EXPOSED'] == 0.80


def test_thresholds_are_per_class(monkeypatch):
    """У класса свой порог: 0.35 мало для груди, но достаточно для мужских гениталий."""
    monkeypatch.setattr(rating_model, '_get_region_runtime',
                        lambda: {'session': _FakeSession(), 'input': 'i', 'output': 'o', 'side': 320})
    monkeypatch.setattr(rating_model, '_prepare_region', lambda path, side: None)
    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'MALE_GENITALIA_EXPOSED', 'score': 0.35}])
    assert rating_model._region('/x.jpg')['hit'] is True
    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'FEMALE_BREAST_EXPOSED', 'score': 0.35}])
    assert rating_model._region('/x.jpg')['hit'] is False


def test_region_ignores_non_explicit_classes(monkeypatch):
    """`*_COVERED` и лица — не повод для r18, даже с уверенностью 0.99."""
    monkeypatch.setattr(rating_model, '_get_region_runtime',
                        lambda: {'session': _FakeSession(), 'input': 'i', 'output': 'o', 'side': 320})
    monkeypatch.setattr(rating_model, '_prepare_region', lambda path, side: None)
    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'BELLY_COVERED', 'score': 0.99},
                                     {'class': 'FACE_FEMALE', 'score': 0.99}])
    assert rating_model._region('/x.jpg')['hit'] is False


def test_region_failure_never_takes_the_classifier_down(monkeypatch):
    """Нет NudeNet — это `available: False`, а не потеря вердикта модели."""
    def _boom():
        raise rating_model.RatingUnavailable('dependency_missing')

    monkeypatch.setattr(rating_model, '_get_region_runtime', _boom)
    region = rating_model._region('/x.jpg')
    assert region['hit'] is False
    assert region['available'] is False


# ── 3. Отображение 3 → 4 ────────────────────────────────────────────────────


def test_r15_mapping_is_exactly_one_constant(monkeypatch):
    """`R15_AS` — единственная строка решения: поменяли — поменялось везде."""
    assert rating_model.to_rating('safe') == 'general'
    assert rating_model.to_rating('r18') == 'explicit'
    assert rating_model.to_rating('r15') == 'sensitive'
    assert rating_model.to_rating('r15') == rating_model.R15_AS
    assert rating_model.to_rating(None) == ''

    monkeypatch.setattr(rating_model, 'R15_AS', 'questionable')
    assert rating_model.to_rating('r15') == 'questionable'
    # Остальные два класса решением владельца не двигаются.
    assert rating_model.to_rating('safe') == 'general'
    assert rating_model.to_rating('r18') == 'explicit'


def test_rating_map_has_no_second_literal_in_the_tree():
    """Второй копии отображения в пакете нет: `r15: 'sensitive'` встречается один раз."""
    source = Path(rating_model.__file__).read_text(encoding='utf-8')
    assert source.count("'r15': 'sensitive'") == 0  # собрано из R15_AS
    assert source.count("'r15': R15_AS") == 1


# ── Фикстуры задачи ─────────────────────────────────────────────────────────

def _seed(rows: list[tuple[str, str, str, str, str]]) -> None:
    """rows: (name, tags, content_kind, content_rating, content_rating3)."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        for name, tags, kind, rating, raw3 in rows:
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, content_rating,'
                ' content_kind, content_rating3) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', name, 'image', 10, 1_700_000_000, tags,
                 rating or None, kind or None, raw3 or None),
            )
        conn.commit()
    finally:
        conn.close()


def _cleanup() -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        conn.commit()
    finally:
        conn.close()


def _stored(name: str) -> dict:
    conn = sqlite3.connect(_DB_PATH)
    try:
        row = conn.execute(
            'SELECT COALESCE(content_rating, \'\'), content_rating3, content_rating_score,'
            ' content_rating_gap FROM files WHERE path = ?', (f'{_PREFIX}{name}',),
        ).fetchone()
    finally:
        conn.close()
    return {'rating': row[0], 'raw3': row[1], 'score': row[2], 'gap': row[3]}


@pytest.fixture
def reset_job():
    def _reset() -> None:
        job._progress.clear()
        job._progress.update(job._fresh_progress())
        job._cancel = False
        job._cancel_happened = False
        job._task = None
        job._last_decision = ''

    _reset()
    yield
    _reset()
    _cleanup()


@pytest.fixture
def media_files(reset_job, tmp_path, monkeypatch):
    """Настоящие файлы в tmp_path: содержимое не читается, модели подменены."""
    for index in range(8):
        (tmp_path / f'{index}.jpg').write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(
        job, '_safe_media_path',
        lambda rel_path, _settings=None, **_kw: str(tmp_path / Path(rel_path).name),
    )
    return tmp_path


def _model_ok(monkeypatch) -> None:
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': True, 'extra': True, 'model_present': True,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})


def _rows_of(rows):
    """Фейк очереди. Строки можно давать 3-tuple — override допишется пустым.

    `_load_rows` отдаёт (path, tags, kind, override) с 2026-11-22: таблица
    `rating_override` читается вместе с очередью. Третий элемент оставлен
    необязательным, чтобы старые тесты не переписывались ради формы кортежа.
    """
    async def _fake(force: bool = False, limit: int = 0):
        return [(r[0], r[1], r[2], r[3] if len(r) > 3 else '') for r in rows]

    return _fake


def _verdict(label, score, gap, reason='', region=None) -> dict:
    return {
        'label': label,
        'score': score,
        'gap': gap,
        'scores': {'safe': 0.1, 'r15': 0.2, 'r18': 0.7} if label == 'r18' else {},
        'region': region or _region(False),
        'reason': reason,
    }


# ── 4. Развилка по строке ──────────────────────────────────────────────────


async def test_real_rows_still_go_through_wd(media_files, monkeypatch):
    """`content_kind='real'` → WD-путь; новая модель не вызывается вовсе."""
    _seed([('0.jpg', '', 'real', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}0.jpg', '', 'real')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(sfw_classify, 'classify_file',
                        lambda path, tags='': {'rating': 'questionable', 'score': 0.77,
                                               'source': 'model',
                                               'scores': {'general': 0.1, 'sensitive': 0.13,
                                                          'questionable': 0.77, 'explicit': 0.0}})

    def _explode(*_a, **_kw):
        raise AssertionError('rating_model must not run on content_kind=real')

    monkeypatch.setattr(rating_model, 'classify_file', _explode)

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('0.jpg')
    assert stored['rating'] == 'questionable'
    # Сырой 3-классовый ответ WD не даёт — и NULL здесь честнее перевода обратно.
    assert stored['raw3'] is None
    assert stored['score'] == pytest.approx(0.77)
    assert stored['gap'] == pytest.approx(0.64)
    status = job.get_status()
    assert status['paths'][job.MODEL_NAME] == 1
    assert status['paths'][job.MODEL_NAME_ART] == 0


async def test_art_rows_use_the_new_model_and_write_four_columns(media_files, monkeypatch):
    _seed([('1.jpg', '', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}1.jpg', '', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda path, *_a, **_k: _verdict('r15', 0.8123, 0.5012))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('1.jpg')
    assert stored == {'rating': 'sensitive', 'raw3': 'r15',
                      'score': pytest.approx(0.8123), 'gap': pytest.approx(0.5012)}
    status = job.get_status()
    assert status['raw3']['r15'] == 1
    assert status['counts']['sensitive'] == 1
    assert status['paths'][job.MODEL_NAME_ART] == 1


async def test_nudenet_force_is_written_as_explicit(media_files, monkeypatch):
    _seed([('2.jpg', '', '', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}2.jpg', '', '')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(
        rating_model, 'classify_file',
        lambda path, *_a, **_k: _verdict('r18', 0.24, 0.85, rating_model.REASON_NUDENET,
                              _region(True, 0.24)),
    )

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('2.jpg')
    assert stored['rating'] == 'explicit'
    assert stored['raw3'] == 'r18'
    assert job.get_status()['forced'] == 1


async def test_unknown_keeps_the_row_in_the_queue_and_writes_gap(media_files, monkeypatch):
    """`unknown` — вердикт: пустой рейтинг + NULL сырого, но зазор записан."""
    _seed([('3.jpg', '', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}3.jpg', '', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda path, *_a, **_k: _verdict(None, 0.42, 0.03, rating_model.REASON_UNKNOWN))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('3.jpg')
    assert stored['rating'] == ''
    assert stored['raw3'] is None
    assert stored['gap'] == pytest.approx(0.03)
    status = job.get_status()
    assert status['unknown'] == 1
    assert status['errors'] == 0


async def test_through_clothing_tag_silences_the_detector_but_not_the_model(media_files, monkeypatch):
    """Тег «сквозь одежду» гасит принуждение детектора, модель по-прежнему решает.

    Живой случай (владелец, 2026-11-22): `Rule34/eab3b926…` — «тут грудь в
    одежде», детектор при этом дал FEMALE_BREAST_EXPOSED 0.577 и держал файл под
    плашкой, хотя модель говорила r15 0.81. Подавление узкое: только принуждение,
    не проверка реестра.
    """
    tags = 'nipples_visible_through_clothing,breasts'
    _seed([('0.jpg', tags, 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}0.jpg', tags, 'art')]))
    _model_ok(monkeypatch)
    seen = {}

    def _fake(path, allow_region=True):
        seen['allow_region'] = allow_region
        return _verdict('r15', 0.81, 0.6)

    monkeypatch.setattr(rating_model, 'classify_file', _fake)

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    assert seen['allow_region'] is False
    assert _stored('0.jpg')['rating'] == 'sensitive'


async def test_owner_override_wins_over_every_rule(media_files, monkeypatch):
    """`rating_override` проверяется ПЕРВОЙ — до реестра, модели и детектора.

    Ради этого таблица и существует: на четырёх файлах владельца (2026-11-22)
    правила дают противоположный ответ — модель и детектор молчат, а он видит
    порно. Ни теги, ни модель, ни детектор их не различают, поэтому решение
    хранится по пути и переживает переразметку.
    """
    _seed([('1.jpg', 'nude', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows',
                        _rows_of([(f'{_PREFIX}1.jpg', 'nude', 'art', 'sensitive')]))

    def _explode(*_a, **_kw):
        raise AssertionError('override должен решать до модели')

    monkeypatch.setattr(rating_model, 'classify_file', _explode)
    _model_ok(monkeypatch)

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('1.jpg')
    # `nude` дал бы explicit, но решение владельца — sensitive.
    assert stored['rating'] == 'sensitive'


async def test_registry_is_confirmed_when_the_model_agrees(media_files, monkeypatch):
    """Шаг проверки (2026-11-22): тег сработал, модель ТОЖЕ говорит r18 → explicit.

    Порядок «реестр первым» остался, но из непогрешимого он стал подтверждаемым:
    модель теперь спрашивают и на тег-строках, кроме непроверяемых тегов.
    """
    _seed([('4.jpg', 'nude', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}4.jpg', 'nude', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda _p, *_a, **_k: _verdict('r18', 0.91, 0.7))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('4.jpg')
    assert stored['rating'] == 'explicit'
    # raw3 пишется: теперь мы ЗНАЕМ, что сказала модель, и это часть вердикта.
    assert stored['raw3'] == 'r18'


async def test_registry_is_overruled_when_model_and_detector_see_nothing(media_files, monkeypatch):
    """Тег врёт, модель говорит r15, детектор молчит → sensitive, а не explicit.

    Именно эти строки владелец и просил открыть: 72 из 538, где реестр решал
    в одиночку и оба других источника не подтверждали (`topless` рядом с
    `clothed`, `pussy` рядом с `clothed`).
    """
    _seed([('5.jpg', 'topless,clothed', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}5.jpg', 'topless,clothed', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda _p, *_a, **_k: _verdict('r15', 0.82, 0.7))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('5.jpg')
    assert stored['rating'] == 'sensitive'
    assert stored['raw3'] == 'r15'


async def test_through_clothing_tag_is_verified_too(media_files, monkeypatch):
    """Тег «сквозь одежду» НЕ исключение: нейронка проверяет и его.

    Владелец, 2026-11-22, вторая редакция правила: «если тег 18+ ЕСТЬ, то ВСЁ
    РАВНО ИДЁТ ДОП ПРОВЕРКА НЕЙРОНКОЙ». Первая версия пропускала эти токены без
    проверки, и на `Rule34/38371a09…` (модель safe 0.835) файл оставался
    закрытым, хотя владелец этого не хотел.
    """
    tags = 'nipples_visible_through_clothing,nipples'
    _seed([('3.jpg', tags, 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}3.jpg', tags, 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda _p, *_a, **_k: _verdict('safe', 0.84, 0.7))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('3.jpg')
    assert stored['rating'] == 'general'
    assert stored['raw3'] == 'safe'


async def test_registry_stands_when_the_model_is_undecided(media_files, monkeypatch):
    """Модель не решилась (`unknown`) → реестр сильнее нерешительности, как и был."""
    _seed([('6.jpg', 'nude', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}6.jpg', 'nude', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda _p, *_a, **_k: _verdict(None, 0.5, 0.05, reason='unknown'))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('6.jpg')
    assert stored['rating'] == 'explicit'


async def test_rerun_overwrites_every_column(media_files, monkeypatch):
    """Старый вердикт не священ: второй прогон переписывает все четыре колонки."""
    _seed([('5.jpg', '', 'art', 'explicit', 'r18')])
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'UPDATE files SET content_rating_score = 0.99, content_rating_gap = 0.98'
            ' WHERE path = ?', (f'{_PREFIX}5.jpg',),
        )
        conn.commit()
    finally:
        conn.close()
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}5.jpg', '', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda path, *_a, **_k: _verdict('safe', 0.61, 0.44))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('5.jpg')
    assert stored == {'rating': 'general', 'raw3': 'safe',
                      'score': pytest.approx(0.61), 'gap': pytest.approx(0.44)}


async def test_model_failure_does_not_wipe_a_stored_rating(media_files, monkeypatch):
    """Сбой модели — «не смотрели»: строку не трогаем, иначе вердикт превратился бы в ''."""
    _seed([('6.jpg', '', 'art', 'explicit', 'r18')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}6.jpg', '', 'art')]))
    _model_ok(monkeypatch)
    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda path, *_a, **_k: _verdict(None, 0.0, 0.0, 'model_error:OSError'))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('6.jpg')
    assert stored['rating'] == 'explicit'
    assert stored['raw3'] == 'r18'
    assert job.get_status()['errors'] == 1


# ── 5. Сухой прогон не пишет ───────────────────────────────────────────────


def _load_script():
    root = Path(__file__).resolve().parent.parent
    path = root / 'scripts' / 'rating_migrate_diff.py'
    spec = importlib.util.spec_from_file_location('rating_migrate_diff', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_dry_run_reads_the_database_read_only():
    """Единственное подключение скрипта — `mode=ro`; ни UPDATE, ни INSERT, ни DELETE."""
    script = _load_script()
    source = Path(script.__file__).read_text(encoding='utf-8')
    assert "mode=ro" in source
    for forbidden in ('UPDATE files', 'INSERT INTO', 'DELETE FROM', 'session.commit'):
        assert forbidden not in source


def test_dry_run_leaves_the_row_untouched(monkeypatch):
    """Вердикт считается, строка в БД остаётся байт в байт прежней."""
    script = _load_script()
    _seed([('7.jpg', '', 'art', 'explicit', 'r18')])
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute(
            'UPDATE files SET content_rating_score = 0.5, content_rating_gap = 0.25'
            ' WHERE path = ?', (f'{_PREFIX}7.jpg',),
        )
        conn.commit()
        before = conn.execute(
            'SELECT * FROM files WHERE path = ?', (f'{_PREFIX}7.jpg',),
        ).fetchone()
    finally:
        conn.close()

    monkeypatch.setattr(rating_model, 'classify_file',
                        lambda path, *_a, **_k: _verdict('safe', 0.9, 0.8))
    monkeypatch.setitem(live_settings, 'media_dir', str(Path(_DB_PATH).parent))
    # Файла нет на диске → `not_found`, и это тоже ничего не пишет.
    verdict = script._verdict(f'{_PREFIX}7.jpg', '', 'art', live_settings, with_real=False)
    assert verdict['reason'] == 'not_found'

    conn = sqlite3.connect(_DB_PATH)
    try:
        after = conn.execute(
            'SELECT * FROM files WHERE path = ?', (f'{_PREFIX}7.jpg',),
        ).fetchone()
    finally:
        conn.close()
    assert before == after
    _cleanup()


# ── 6. Инфраструктура модели: пути, проба, загрузка, рантайм ────────────────
#
# Дописано 2026-11-18 по замеру `scripts/mutation_gate.py`: 21 функция этого
# модуля переживали `return None` в теле, потому что ни один тест их не читал.
# Контракты ниже взяты из docstring'ов модуля, а не придуманы.


@pytest.fixture
def fresh_runtime():
    """Песочница для ленивых сессий: каждый тест начинается и кончается пусто."""
    rating_model.reset_runtime()
    yield
    rating_model.reset_runtime()


def test_model_paths_are_read_from_config_at_call_time(tmp_path, monkeypatch):
    """Все четыре пути читаются из `_config._DB_DIR` В МОМЕНТ ВЫЗОВА.

    Иначе константа, снятая на импорте, уводит первый прогон в живой каталог
    пользователя из теста (та же причина, что в `sfw_classify.model_dir`).
    """
    monkeypatch.setattr(app_config, '_DB_DIR', str(tmp_path))
    model_root = tmp_path / 'models' / rating_model.MODEL_REPO.replace('/', '_')
    assert rating_model.model_dir() == str(model_root / rating_model.MODEL_VARIANT)
    assert rating_model.model_path() == str(model_root / rating_model.MODEL_VARIANT / 'model.onnx')
    assert rating_model.region_dir() == str(tmp_path / 'models' / 'nudenet')
    assert rating_model.region_model_path() == str(tmp_path / 'models' / 'nudenet' / '320n.onnx')


def test_status_available_means_extra_not_model_on_disk(tmp_path, monkeypatch):
    """`available` — «путь можно запустить», а НЕ «модель уже скачана».

    Иначе первая кнопка на чистой установке отказывает вместо того, чтобы
    скачать 16.8 МБ. Проба при этом дешёвая: файлы, не rантайм.
    """
    pytest.importorskip('onnxruntime')
    monkeypatch.setattr(app_config, '_DB_DIR', str(tmp_path))
    result = rating_model.status()
    assert result['available'] is True
    assert result['extra'] is True
    assert result['model_present'] is False
    assert result['region_present'] is False
    assert result['model'] == f'{rating_model.MODEL_REPO}/{rating_model.MODEL_VARIANT}'
    assert result['region'] == rating_model.REGION_MODEL
    assert result['hint'] == rating_model.INSTALL_HINT


def test_present_rejects_a_partial_model(tmp_path):
    """Полуфайл (и его отсутствие) — не «модель на месте»: порог строгий, >1024."""
    assert rating_model._present(str(tmp_path / 'nope.onnx')) is False
    partial = tmp_path / 'model.onnx'
    partial.write_bytes(b'x' * 1024)
    assert rating_model._present(str(partial)) is False
    partial.write_bytes(b'x' * 1025)
    assert rating_model._present(str(partial)) is True


def test_check_labels_rejects_a_foreign_label_order(tmp_path):
    """Порядок классов — часть контракта: чужой meta.json громко отказывает."""
    good = tmp_path / 'good'
    good.mkdir()
    (good / 'meta.json').write_text('{"labels": ["safe", "r15", "r18"]}', encoding='utf-8')
    rating_model._check_labels(str(good))  # правильный порядок — молчание

    empty = tmp_path / 'empty'
    empty.mkdir()
    rating_model._check_labels(str(empty))  # meta.json не обязателен

    foreign = tmp_path / 'foreign'
    foreign.mkdir()
    (foreign / 'meta.json').write_text('{"labels": ["r18", "safe", "r15"]}', encoding='utf-8')
    with pytest.raises(rating_model.RatingUnavailable) as exc:
        rating_model._check_labels(str(foreign))
    assert exc.value.reason == 'labels_mismatch'


class _FakeResponse:
    """urlopen-двойка: один `read()` отдаёт весь payload и закрывается."""

    def __init__(self, payload: bytes) -> None:
        self._payload = payload

    def read(self, _size: int) -> bytes:
        chunk, self._payload = self._payload, b''
        return chunk

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def test_download_failure_leaves_no_half_file(tmp_path, monkeypatch):
    """Сеть упала → `model_download_failed`, а `.part` не притворяется моделью."""
    def _boom(*_args, **_kwargs):
        raise OSError('network down')

    monkeypatch.setattr(rating_model.urllib.request, 'urlopen', _boom)
    dest = tmp_path / 'model.onnx'
    with pytest.raises(rating_model.RatingUnavailable) as exc:
        rating_model._download('http://example.invalid/x', str(dest))
    assert exc.value.reason == 'model_download_failed'
    assert not (tmp_path / 'model.onnx.part').exists()
    assert not dest.exists()


def test_download_writes_the_file_and_cleans_the_part(tmp_path, monkeypatch):
    monkeypatch.setattr(rating_model.urllib.request, 'urlopen',
                        lambda _req, timeout=None: _FakeResponse(b'ONNXBYTES'))
    dest = tmp_path / 'model.onnx'
    result = rating_model._download('http://example.invalid/x', str(dest))
    assert result == str(dest)
    assert dest.read_bytes() == b'ONNXBYTES'
    assert not (tmp_path / 'model.onnx.part').exists()


def test_ensure_model_downloads_once(tmp_path, monkeypatch):
    """Модель качается ОДИН раз; второй прогон на скачивание не ходит вовсе."""
    monkeypatch.setattr(app_config, '_DB_DIR', str(tmp_path))
    calls: list[str] = []

    def fake_download(_url: str, dest: str, *, timeout: int = 120) -> str:
        calls.append(os.path.basename(dest))
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_bytes(b'x' * 4096)
        return dest

    monkeypatch.setattr(rating_model, '_download', fake_download)
    dest = rating_model._ensure_model()
    assert dest == rating_model.model_path()
    assert Path(dest).exists()
    assert calls == ['model.onnx', 'meta.json']
    # Модель на месте: второй вызов не качает ничего.
    assert rating_model._ensure_model() == dest
    assert calls == ['model.onnx', 'meta.json']


def test_reset_runtime_clears_both_session_caches():
    """Смена `model_dir` между прогонами обязана уметь чистить ОБА кеша."""
    rating_model._runtime['stale'] = object()
    rating_model._region_runtime['stale'] = object()
    try:
        rating_model.reset_runtime()
        assert rating_model._runtime == {}
        assert rating_model._region_runtime == {}
    finally:
        rating_model._runtime.clear()
        rating_model._region_runtime.clear()


def test_nms_suppresses_overlaps_and_keeps_disjoint_boxes():
    """NMS как `cv2.dnn.NMSBoxes`: IoU 81/119 ≈ 0.68 > 0.45 → гасится сосед."""
    boxes = [[0, 0, 10, 10], [1, 1, 10, 10], [100, 100, 10, 10]]
    scores = [0.9, 0.8, 0.7]
    assert rating_model._nms(boxes, scores, 0.45) == [0, 2]


def _region_raw(rows: list[list[float]]):
    """Сырой выход 320n: (1, 1, 22, N), строка = x,y,w,h + 18 скор классов.

    N всегда ≥ 2: у настоящей модели это число якорей (2100), а `_detections`
    снимает размерность через `np.squeeze` — при N=1 squeeze схлопывает тензор
    до вектора, и «строки» становятся скалярами. Это свойство фикстуры, не кода:
    одного якоря у 320n не бывает. Поэтому пустая строка-заполнитель дописывается
    всегда, а порог 0.20 её всё равно отбрасывает.
    """
    import numpy as np

    width = max(2, len(rows))
    raw = np.zeros((1, 1, 22, width), dtype=np.float32)
    for index, row in enumerate(rows):
        raw[0, 0, :, index] = row
    return raw


def test_detections_decode_the_region_tensor():
    """Повтор `nudenet._postprocess`: центр→угол, порог 0.20, метка по argmax."""
    row_hit = [0.0] * 22
    row_hit[0:4] = [50, 60, 20, 20]
    row_hit[4 + 3] = 0.55  # FEMALE_BREAST_EXPOSED — третий в REGION_LABELS
    row_quiet = [0.0] * 22
    row_quiet[0:4] = [10, 10, 30, 30]
    row_quiet[4 + 3] = 0.19  # ниже REGION_DETECT — библиотека такого не отдаёт

    detections = rating_model._detections(_region_raw([row_hit, row_quiet]))
    assert detections == [{'class': 'FEMALE_BREAST_EXPOSED', 'score': 0.55}]


def test_decode_bounded_composites_alpha_and_caps_memory(tmp_path, monkeypatch):
    """Альфа на БЕЛОМ у классификатора, `convert('RGB')` у NudeNet; бюджет памяти."""
    import numpy as np
    from PIL import Image

    path = tmp_path / 'a.png'
    Image.new('RGBA', (4, 4), (255, 0, 0, 0)).save(path)  # прозрачный красный

    white = np.asarray(rating_model._decode_bounded(str(path), 8, white_alpha=True))
    assert white[0, 0].tolist() == [255, 255, 255]

    plain = np.asarray(rating_model._decode_bounded(str(path), 8, white_alpha=False))
    assert plain[0, 0].tolist() == [255, 0, 0]

    monkeypatch.setattr(rating_model, '_MAX_PIXELS', 4)  # 16 пикселей > 4
    with pytest.raises(rating_model._TooLarge):
        rating_model._decode_bounded(str(path), 8, white_alpha=True)


def test_prepare_classifier_stretches_to_square_and_normalizes(tmp_path):
    """Прямое растяжение (без letterbox) + `(x−0.5)/0.5`, CHW float32 384²."""
    import numpy as np
    from PIL import Image

    path = tmp_path / 'a.png'
    image = Image.new('RGB', (20, 10), (255, 0, 0))
    for x in range(10, 20):
        for y in range(10):
            image.putpixel((x, y), (0, 0, 255))
    image.save(path)

    arr = rating_model._prepare_classifier(str(path), 8)
    assert arr.shape == (1, 3, 8, 8)
    assert arr.dtype == np.float32
    # Растяжение, а не letterbox: и красный, и синий дошли до строки 0.
    assert float(arr[0, 0, 0, 0]) == pytest.approx(1.0)   # красный пиксель
    assert float(arr[0, 0, 0, 7]) == pytest.approx(-1.0)  # синий: красный канал 0
    assert float(arr[0, 2, 0, 7]) == pytest.approx(1.0)   # синий: синий канал 255


def test_prepare_region_pads_to_square_with_zeros(tmp_path):
    """Паддинг СПРАВА и СНИЗУ нулями (не по центру): `/255`, CHW, сторона 320."""
    from PIL import Image

    path = tmp_path / 'a.png'
    Image.new('RGB', (16, 8), (255, 0, 0)).save(path)

    arr = rating_model._prepare_region(str(path), 8)
    assert arr.shape == (1, 3, 8, 8)
    assert float(arr[0, 0, 0, 0]) == pytest.approx(1.0)  # внутри изображения
    assert float(arr[0, 0, 7, 0]) == pytest.approx(0.0)  # нижний паддинг — нули
    assert float(arr[0, 0, 7, 7]) == pytest.approx(0.0)


def _fake_ort(monkeypatch, session_cls) -> None:
    """onnxruntime-двойка в `sys.modules`: опции и сессия запоминают, что им дали."""
    fake = types.SimpleNamespace(
        SessionOptions=lambda: types.SimpleNamespace(),
        GraphOptimizationLevel=types.SimpleNamespace(ORT_ENABLE_ALL='all'),
        ExecutionMode=types.SimpleNamespace(ORT_SEQUENTIAL='seq'),
        InferenceSession=session_cls,
    )
    monkeypatch.setitem(sys.modules, 'onnxruntime', fake)


class _RecordingSession:
    """Сессия-пустышка: запоминает вход, отдаёт один тензор на каждый run."""

    fed: dict = {}
    outputs: list = []

    def __init__(self, *_args, **_kwargs) -> None:
        # Имена входов/выходов отдаются методами, как у настоящей сессии, а
        # `outputs` (атрибут класса) — это ПЕЙЛОАД `run`, который тест задаёт
        # под себя. Раньше они жили в одном имени, и `run` возвращал неймспейсы
        # вместо тензоров — тест падал на атрибуте, которого у фейка не было.
        self._inputs = [types.SimpleNamespace(name='pixels')]
        self._outputs = [types.SimpleNamespace(name='probs')]

    def get_inputs(self):
        return list(self._inputs)

    def get_outputs(self):
        return list(self._outputs)

    def run(self, _outputs, feed):
        self.fed.update(feed)
        return list(self.outputs)


def test_predict_maps_the_output_tensor_in_rating3_order(tmp_path, monkeypatch, fresh_runtime):
    """Индексы выхода модели — это `safe|r15|r18` по порядку; вход 384² float32.

    Подменён только onnxruntime и проба файла: препроцессинг настоящий, поэтому
    тест держит и форму входа (динамическая схема → 384), и нормировку.
    """
    import numpy as np
    from PIL import Image

    image = tmp_path / 'a.jpg'
    Image.new('RGB', (8, 8), (255, 0, 0)).save(image)

    _RecordingSession.fed = {}
    _RecordingSession.outputs = [np.array([[0.1, 0.2, 0.7]])]
    _fake_ort(monkeypatch, _RecordingSession)
    monkeypatch.setattr(rating_model, '_present', lambda _path: True)

    result = rating_model._predict(str(image))
    assert result == {'safe': pytest.approx(0.1), 'r15': pytest.approx(0.2),
                      'r18': pytest.approx(0.7)}
    (arr,) = _RecordingSession.fed.values()
    assert arr.shape == (1, 3, 384, 384)
    assert arr.dtype == np.float32
    assert float(arr.min()) >= -1.0 and float(arr.max()) <= 1.0


def test_region_runtime_decodes_an_explicit_detection(monkeypatch, fresh_runtime):
    """NudeNet поднимается из `_get_region_runtime`, и `_region` читает его выход.

    `available: True` здесь — «детектор посмотрел», что отличает это от отказа
    рантайма (`available: False`) — разницу, которую терять запрещено.
    """
    import numpy as np

    row_hit = [0.0] * 22
    row_hit[0:4] = [50, 60, 20, 20]
    row_hit[4 + 3] = 0.55  # выше порога груди 0.50
    _RecordingSession.fed = {}
    _RecordingSession.outputs = [_region_raw([row_hit])]
    _fake_ort(monkeypatch, _RecordingSession)
    monkeypatch.setattr(rating_model, '_present', lambda _path: True)
    monkeypatch.setattr(rating_model, '_prepare_region',
                        lambda _path, side: np.zeros((1, 3, side, side), dtype=np.float32))

    region = rating_model._region('/x.jpg')
    assert region == {'hit': True, 'label': 'FEMALE_BREAST_EXPOSED',
                      'score': 0.55, 'available': True}


def test_runtime_threads_is_capped_at_four(monkeypatch):
    """Потолок intra-op — 4 ядра, и никогда не ноль.

    Замер по мутации: это единственное, что стоит между `_runtime_threads` и её
    удалением. Смысл значения — не «производительность», а `run.py` форсит
    workers=1, поэтому intra-op и есть весь доступный параллелизм; ноль там
    означал бы, что ORT выбирает сам, и на 4-ядерной машине это лишние потоки.
    """
    monkeypatch.setattr(rating_model.os, 'cpu_count', lambda: 16)
    assert rating_model._runtime_threads() == 4
    monkeypatch.setattr(rating_model.os, 'cpu_count', lambda: 2)
    assert rating_model._runtime_threads() == 2
    monkeypatch.setattr(rating_model.os, 'cpu_count', lambda: None)
    assert rating_model._runtime_threads() == 1


def test_session_options_pin_the_thread_budget(monkeypatch):
    """Опции сессии: intra=потолок, inter=1, все оптимизации, последовательный режим.

    Без этого теста удаление тела `_session_options` не замечалось: обе сессии
    строятся через неё, но ни один ассерт не смотрел на значения.
    """
    class _Options:
        pass

    class _FakeOrt:
        class GraphOptimizationLevel:
            ORT_ENABLE_ALL = 'all'

        class ExecutionMode:
            ORT_SEQUENTIAL = 'seq'

        @staticmethod
        def SessionOptions():
            return _Options()

    monkeypatch.setattr(rating_model.os, 'cpu_count', lambda: 12)
    options = rating_model._session_options(_FakeOrt)
    assert options.intra_op_num_threads == 4
    assert options.inter_op_num_threads == 1
    assert options.graph_optimization_level == 'all'
    assert options.execution_mode == 'seq'


def test_classify_file_failure_envelope():
    """Отказ — конверт «не смотрели»: label None, пустые scores, region available=False.

    NULL в `content_rating3` обязан означать ровно это, иначе «модель не
    поднялась» и «модель ответила unknown» сливаются в одну строку.
    """
    result = rating_model.classify_file('/nowhere/nothing.jpg')
    assert result['label'] is None
    assert result['reason'] == 'not_found'
    assert result['scores'] == {}
    assert result['score'] == 0.0
    assert result['gap'] == 0.0
    assert result['region'] == {'hit': False, 'label': '', 'score': 0.0, 'available': False}
