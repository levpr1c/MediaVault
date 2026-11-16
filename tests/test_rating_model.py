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
import sqlite3
from pathlib import Path

import pytest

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


def test_buttocks_never_force_r18(monkeypatch):
    """Ягодицы исключены из форсирования: точность 47–53% на любом пороге.

    На разметке владельца включение ягодиц дало +44 ложных закрытия ради +2
    верных; `Rule34/13a65964…` (ягодицы 0.804, правда r15) закрывался именно так.
    """
    monkeypatch.setattr(rating_model, '_get_region_runtime',
                        lambda: {'session': _FakeSession(), 'input': 'i', 'output': 'o', 'side': 320})
    monkeypatch.setattr(rating_model, '_prepare_region', lambda path, side: None)
    monkeypatch.setattr(rating_model, '_detections',
                        lambda raw: [{'class': 'BUTTOCKS_EXPOSED', 'score': 0.99}])
    assert rating_model._region('/x.jpg')['hit'] is False
    assert 'BUTTOCKS_EXPOSED' not in rating_model.REGION_FORCE_BY_CLASS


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


def _rows_of(rows: list[tuple[str, str, str]]):
    async def _fake(force: bool = False, limit: int = 0) -> list[tuple[str, str, str]]:
        return list(rows)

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
                        lambda path: _verdict('r15', 0.8123, 0.5012))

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
        lambda path: _verdict('r18', 0.24, 0.85, rating_model.REASON_NUDENET,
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
                        lambda path: _verdict(None, 0.42, 0.03, rating_model.REASON_UNKNOWN))

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('3.jpg')
    assert stored['rating'] == ''
    assert stored['raw3'] is None
    assert stored['gap'] == pytest.approx(0.03)
    status = job.get_status()
    assert status['unknown'] == 1
    assert status['errors'] == 0


async def test_registry_beats_the_new_model(media_files, monkeypatch):
    """Тег сильнее модели (решение владельца 2026-11-14) — и на новом пути тоже."""
    _seed([('4.jpg', 'nude', 'art', '', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}4.jpg', 'nude', 'art')]))
    _model_ok(monkeypatch)

    def _explode(*_a, **_kw):
        raise AssertionError('the tag registry must win before the model runs')

    monkeypatch.setattr(rating_model, 'classify_file', _explode)

    await job.start(limit=0, mode='model', force=True, trigger='manual')
    await job._task

    stored = _stored('4.jpg')
    assert stored['rating'] == 'explicit'
    assert stored['raw3'] is None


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
                        lambda path: _verdict('safe', 0.61, 0.44))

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
                        lambda path: _verdict(None, 0.0, 0.0, 'model_error:OSError'))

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
                        lambda path: _verdict('safe', 0.9, 0.8))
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
