"""SFW/NSFW классификация: таксономия тегов, задача, стартовый триггер, контракт галереи.

Четыре вещи, которые здесь заморожены:

1. `classify_tags` — единственный рейтинг, доступный БЕЗ модели, поэтому его
   границы (explicit / questionable / general) — это контракт fallback'а.
2. Частичная запись: отменённый прогон обязан оставить уже посчитанное в
   `files.content_rating`, иначе «Отменить» на 2952 файлах выбрасывает работу.
3. Отсутствие extra: `mode=model` отвечает 400 `tagger_not_installed` с
   подсказкой, `mode=auto` честно едет на тегах и помечает `source: 'tags'`.
4. `GET /api/gallery` отдаёт построчный `rating` (SFW-режим будет на него
   смотреть), и `None` для пустого `content_rating`, а не ''.

Плюс порядок проверок стартового триггера: на полностью классифицированной
библиотеке модель не должна даже пробоваться (`tagger_status` не вызывается).
"""

import os
import sqlite3

import pytest

from app import config as app_config
from app.config import _DB_PATH
from app.services import sfw_classify
from app.state import settings as live_settings
from app.tasks import sfw_classify as job

_JOB_PREFIX = 'sfwjob_dir/'
_API_PREFIX = 'sfwapi_dir/'
_GALLERY_PREFIX = 'sfwgallery_dir/'
_PENDING_PREFIX = 'sfwpending_dir/'
_DISTRIB_PREFIX = 'sfwdistrib_dir/'


def _seed(prefix: str, rows: list[tuple[str, str, str]]) -> None:
    """rows: (name, tags, content_rating). Путь = prefix + name.

    `content_kind` здесь не пишется и остаётся NULL — то есть строка уходит в
    НОВЫЙ модельный путь (`anime_rating`), а не в WD. Тесты, которым нужна
    WD-половина, ставят вид явно через `_set_kind`.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        for name, tags, rating in rows:
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, content_rating) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                (f'{prefix}{name}', f'{prefix.strip("/")}-{name}', 'image', 10, 1_700_000_000, tags, rating),
            )
        conn.commit()
    finally:
        conn.close()


def _set_kind(prefix: str, kind: str) -> None:
    """Проставить `content_kind` всем строкам префикса: от него зависит модель."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('UPDATE files SET content_kind = ? WHERE path LIKE ?', (kind, f'{prefix}%'))
        conn.commit()
    finally:
        conn.close()


def _cleanup(prefix: str) -> None:
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{prefix}%',))
        conn.commit()
    finally:
        conn.close()


def _ratings(prefix: str) -> dict[str, str]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        rows = conn.execute(
            'SELECT name, COALESCE(content_rating, \'\') FROM files WHERE path LIKE ?', (f'{prefix}%',),
        ).fetchall()
    finally:
        conn.close()
    return dict(rows)


@pytest.fixture
def reset_job():
    """Сбросить модульные синглтоны задачи: тесты не должны видеть флаги друг друга."""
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


@pytest.fixture
def auto_on(monkeypatch):
    """conftest выключает авто-прогон для всех тестов; здесь он включается явно."""
    monkeypatch.setitem(live_settings, 'sfw_auto_classify', True)
    yield


@pytest.fixture
def media_files(reset_job, tmp_path, monkeypatch):
    """Настоящие файлы в tmp_path + подменённый `_safe_media_path`.

    Задача берёт абсолютный путь из `_safe_media_path`, а он пускает только
    существующие файлы внутри media_dir. Привязываться к живому `media_dir`
    нельзя: его значение к этому моменту зависит от порядка тестов в сьюте, и
    файлы уехали бы в корень репозитория. Поэтому контейнмент-границу здесь
    заменяет tmp_path — SSRF-гард проверяют свои тесты (test_security_fixes).
    """
    created = []
    for index in range(6):
        path = tmp_path / f'{index}.jpg'
        path.write_bytes(b'\xff\xd8\xff\xd9')  # содержимое не читается: модель подменена
        created.append(path)
    monkeypatch.setattr(job, '_safe_media_path',
                        lambda rel_path, _settings=None, **_kw: str(tmp_path / os.path.basename(rel_path)))
    yield created


# ── 1. Таксономия тегов ─────────────────────────────────────────────────────


@pytest.mark.parametrize(('tags', 'expected'), [
    ('sex', 'explicit'),
    ('1girl, nude, solo', 'explicit'),
    ('NSFW', 'explicit'),
    ('nude_female', 'explicit'),   # боорный вариант той же обнажённости
    ('breasts_out, smile', 'explicit'),
    # Одежда больше не даёт промежуточного вердикта (2026-11-16): в тег-режиме
    # без модели «ничего явного» — это `general`, и это единственный ответ.
    ('  Bikini ,  smile ', 'general'),
    ('lingerie', 'general'),
    ('ass, thighs, sweat', 'general'),
    ('1girl, solo, smile', 'general'),
    ('photo', 'general'),          # мета-тег ничего не говорит о содержании
    ('', 'general'),
    (None, 'general'),
    (['nude'], 'explicit'),  # список, не только CSV-строка
])
def test_tag_fallback_taxonomy(tags, expected):
    result = sfw_classify.classify_tags(tags)
    assert result['rating'] == expected
    assert result['source'] == 'tags'
    # score в тег-режиме — «сработал ли термин», а не вероятность.
    assert result['score'] == (0.0 if expected == 'general' else 1.0)


def test_tag_fallback_prefers_explicit_over_suggestive():
    """Оба набора сразу → explicit: более сильное свидетельство побеждает."""
    assert sfw_classify.classify_tags('bikini, sex')['rating'] == 'explicit'


# ── 2. Задача: частичная запись при отмене ──────────────────────────────────


async def test_job_keeps_work_when_cancelled(media_files, monkeypatch):
    """Отмена после двух файлов оставляет ровно два рейтинга — не ноль и не шесть.

    `_load_rows` подменён: в общей temp-БД лежат `image`-строки других тестов, и
    без подмены задача забрала бы их тоже. Проверяем именно цикл записи.
    """
    rows = [(f'{_JOB_PREFIX}{i}.jpg', '', 'real') for i in range(6)]
    _seed(_JOB_PREFIX, [(f'{i}.jpg', '', '') for i in range(6)])
    _set_kind(_JOB_PREFIX, 'real')
    monkeypatch.setattr(job, '_load_rows', _rows_of(rows))
    calls = {'n': 0}

    def fake_classify(path: str, tags: str = '') -> dict:
        calls['n'] += 1
        # Отменяем ПОСЛЕ второго файла: третий уже не должен записаться.
        if calls['n'] == 2:
            assert job.request_cancel() is True
        return {'rating': 'sensitive', 'score': 0.9, 'source': 'model'}

    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': True, 'extra': True, 'model_present': True,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})
    monkeypatch.setattr(sfw_classify, 'classify_file', fake_classify)

    result = await job.start(limit=0, mode='model', force=True, trigger='manual')
    assert result['ok'] is True
    assert result['total'] == 6
    await job._task

    ratings = _ratings(_JOB_PREFIX)
    written = [name for name, rating in ratings.items() if rating]
    assert len(written) == 2, ratings
    assert set(ratings.values()) == {'sensitive', ''}

    status = job.get_status()
    assert status['status'] == job.STATUS_CANCELLED
    assert status['classified'] == 2
    assert status['counts']['sensitive'] == 2
    assert status['sources']['model'] == 2
    # Отмена — не флаг, а событие с памятью: авто-старт обязан её увидеть.
    assert job.cancel_commands() is True
    _cleanup(_JOB_PREFIX)


async def test_job_without_model_uses_tags_and_marks_source(media_files, monkeypatch):
    """extra не стоит, mode=auto → рейтинг по тегам, source='tags', БД заполнена."""
    rows = [(f'{_JOB_PREFIX}{i}.jpg', 'nude', '') for i in range(3)]
    _seed(_JOB_PREFIX, [(f'{i}.jpg', 'nude', '') for i in range(3)])
    monkeypatch.setattr(job, '_load_rows', _rows_of(rows))
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': sfw_classify.INSTALL_HINT,
                                 'reason': 'dependency_missing:ModuleNotFoundError'})

    result = await job.start(limit=0, mode='auto', force=True, trigger='manual')
    assert result['source'] == 'tags'
    await job._task
    # Прогон без отмены НЕ должен оставлять память об отмене: иначе следующий
    # авто-старт навсегда получит skipped_after_cancel.
    assert job.cancel_commands() is False

    assert set(_ratings(_JOB_PREFIX).values()) == {'explicit'}
    status = job.get_status()
    assert status['status'] == job.STATUS_DONE
    assert status['sources'] == {'model': 0, 'tags': 3}
    assert status['counts']['explicit'] == 3
    _cleanup(_JOB_PREFIX)


async def test_restricted_folders_are_resolved_not_skipped(reset_job, tmp_path, monkeypatch):
    """`nhentai/` и `comics/` — гейт ОТДАЧИ, а не запрет чтения из задачи.

    Регрессия, измеренная на живой библиотеке: 488 из 491 строк без рейтинга
    лежали в `Downloads/nHentai/...`; `_safe_media_path` без
    `allow_restricted=True` возвращал `None`, задача писала `skipped not_found`
    и не заполняла `content_rating` НИКОГДА. Файлы при этом были на диске.
    """
    page = tmp_path / 'nhentai' / '1.jpg'
    page.parent.mkdir(parents=True)
    page.write_bytes(b'\xff\xd8\xff\xd9')

    monkeypatch.setitem(live_settings, 'media_dir', str(tmp_path))
    monkeypatch.setitem(live_settings, 'downloads_dir', '')

    assert job._resolve_media('nhentai/1.jpg', live_settings) == str(page)
    # Абсолютный путь внутри того же корня разрешается так же.
    assert job._resolve_media(str(page), live_settings) == str(page)
    # Пустой путь — не файл, а не «корень media_dir».
    assert job._resolve_media('', live_settings) is None


async def test_unrated_filter_selects_only_empty_ratings(reset_job):
    """Без force берутся только строки с пустым content_rating — повтор продолжает."""
    _seed(_JOB_PREFIX, [('0.jpg', '', 'general'), ('1.jpg', '', ''), ('2.jpg', '', '')])
    try:
        picked = {row[0] for row in await job._load_rows(force=False, limit=0)}
        mine = {p for p in picked if p.startswith(_JOB_PREFIX)}
        assert mine == {f'{_JOB_PREFIX}1.jpg', f'{_JOB_PREFIX}2.jpg'}

        forced = {row[0] for row in await job._load_rows(force=True, limit=0)}
        assert {p for p in forced if p.startswith(_JOB_PREFIX)} == {
            f'{_JOB_PREFIX}0.jpg', f'{_JOB_PREFIX}1.jpg', f'{_JOB_PREFIX}2.jpg',
        }
        # limit режет ВЫБОРКУ, а не пост-фильтр: 2 строки — ровно 2.
        assert len(await job._load_rows(force=False, limit=2)) == 2
    finally:
        _cleanup(_JOB_PREFIX)


# ── 3. Ошибки и стартовый триггер ───────────────────────────────────────────


def test_extra_not_installed_error(auth_client, monkeypatch):
    """mode=model без extra → 400 tagger_not_installed + подсказка установки."""
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': sfw_classify.INSTALL_HINT,
                                 'reason': 'dependency_missing:ModuleNotFoundError'})
    resp = auth_client.post('/api/admin/sfw-classify', json={'mode': 'model', 'limit': 1})
    assert resp.status_code == 400
    body = resp.json()
    assert body['error'] == 'tagger_not_installed'
    assert body['hint'] == 'uv sync --extra tagger'


def test_status_reports_tagger_availability(auth_client, monkeypatch):
    """UI узнаёт про отсутствие модели ДО нажатия — из статуса, а не из 500."""
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': sfw_classify.INSTALL_HINT,
                                 'reason': 'dependency_missing:ModuleNotFoundError'})
    body = auth_client.get('/api/admin/sfw-classify/status').json()
    assert body['tagger']['available'] is False
    assert body['tagger']['hint'] == 'uv sync --extra tagger'
    assert body['status'] in ('idle', 'done', 'cancelled', 'error', 'running')
    assert set(body['counts']) == set(sfw_classify.RATING_CLASSES)


def test_invalid_mode_and_limit(auth_client):
    assert auth_client.post('/api/admin/sfw-classify', json={'mode': 'nope'}).status_code == 400
    assert auth_client.post('/api/admin/sfw-classify', json={'limit': 'many'}).status_code == 400


def test_sfw_routes_require_admin(user_client):
    """Кнопка живёт в админке: обычному пользователю — 403 на всех трёх."""
    assert user_client.get('/api/admin/sfw-classify/status').status_code == 403
    assert user_client.post('/api/admin/sfw-classify', json={}).status_code == 403
    assert user_client.post('/api/admin/sfw-classify/cancel').status_code == 403


async def test_autostart_does_nothing_when_nothing_to_classify(reset_job, auto_on, monkeypatch):
    """pending == 0 → ни пробы модели, ни задачи. Это и есть «нулевая работа»."""
    monkeypatch.setattr(job, 'count_pending', _zero_pending)
    monkeypatch.setattr(sfw_classify, 'tagger_status', _explode)

    assert await job.maybe_autostart() == 'skipped_nothing_to_classify'
    assert job.get_status()['status'] == job.STATUS_IDLE


async def test_autostart_scheduled_string_when_pending_and_extra(reset_job, auto_on, monkeypatch):
    monkeypatch.setattr(job, 'count_pending', _three_pending)
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': True, 'extra': True, 'model_present': True,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})
    monkeypatch.setattr(job, '_load_rows', _three_missing_rows)

    decision = await job.maybe_autostart()
    assert decision == 'scheduled'
    await job._task
    # Все три строки не существуют на диске → пропущены, ничего не записано.
    assert job.get_status()['skipped'] == 3


async def test_autostart_skips_when_extra_missing(reset_job, auto_on, monkeypatch):
    monkeypatch.setattr(job, 'count_pending', _three_pending)
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})
    assert await job.maybe_autostart() == 'skipped_tagger_missing'


async def test_autostart_respects_the_setting(reset_job, monkeypatch):
    """`sfw_auto_classify: false` → выключено до COUNT (владелец гасит авто-прогон)."""
    monkeypatch.setitem(live_settings, 'sfw_auto_classify', False)
    monkeypatch.setattr(job, 'count_pending', _explode_async)
    assert await job.maybe_autostart() == 'disabled'
    # Решение записано для лога и для отладки панели.
    assert job.last_decision() == 'disabled'


async def test_autostart_does_not_relaunch_after_cancel(reset_job, auto_on, monkeypatch):
    """Отмена живёт до перезапуска процесса: иначе «Отменить» ничего не отменяет."""
    job._cancel_happened = True
    monkeypatch.setattr(job, 'count_pending', _three_pending)
    assert await job.maybe_autostart() == 'skipped_after_cancel'


async def test_second_start_joins_instead_of_spawning(reset_job, monkeypatch):
    """Один прогон на процесс: второй вызывающий получает `skipped`, а не вторую задачу."""
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})
    job._progress['status'] = job.STATUS_RUNNING
    job._progress['task_id'] = 'already-going'
    result = await job.start(mode='tags', trigger='manual')
    assert result['ok'] is True
    assert result['already_running'] is True
    assert result['reason'] == 'sfw_classify_in_progress'
    assert result['task_id'] == 'already-going'
    assert job._task is None


# ── 4. Контракт галереи ─────────────────────────────────────────────────────


def test_gallery_payload_carries_rating(auth_client):
    """`rating` в строке `/api/gallery`; пустой content_rating → None, не ''."""
    _seed(_GALLERY_PREFIX, [('a.jpg', '', 'explicit'), ('b.jpg', '', '')])
    try:
        payload = auth_client.get('/api/gallery?q=sfwgallery&per_page=200').json()
        by_name = {row['name']: row for row in payload['files']}
        assert by_name[f'{_GALLERY_PREFIX.strip("/")}-a.jpg']['rating'] == 'explicit'
        assert by_name[f'{_GALLERY_PREFIX.strip("/")}-b.jpg']['rating'] is None
    finally:
        _cleanup(_GALLERY_PREFIX)


# ── helpers ─────────────────────────────────────────────────────────────────


async def _zero_pending(force: bool = False, limit: int = 0) -> int:
    return 0


async def _three_pending(force: bool = False, limit: int = 0) -> int:
    return 3


async def _explode_async(force: bool = False, limit: int = 0) -> int:
    raise AssertionError('count_pending must not run when the setting is off')


def _explode(*args, **kwargs):
    raise AssertionError('tagger_status must not run when there is nothing to classify')


def _rows_of(rows):
    """Фейк очереди. 3-tuple достаточно: override дописывается пустым.

    `_load_rows` отдаёт (path, tags, kind, override) с 2026-11-22 — четвёртым
    элементом идёт решение владельца из `rating_override`.
    """
    async def _fake(force: bool = False, limit: int = 0):
        return [(r[0], r[1], r[2], r[3] if len(r) > 3 else '') for r in rows]

    return _fake


async def _three_missing_rows(force: bool = False, limit: int = 0):
    return [(f'{_JOB_PREFIX}{index}.jpg', '', '', '') for index in range(3)]


# ── Память: слишком большой кадр не должен ронять процесс ────────────────────
#
# Регрессия, стоившая падения воркера Granian: прежний `_prepare_image`
# декодировал картинку в полном размере и строил RGBA-canvas ЕЁ ЖЕ размера, а
# потом квадрат max(w,h)^2. На ~95 МП это ~1 ГБ поверх 2 ГБ модели, и процесс
# умирал до любого `except` — в логе `Unexpected exit from worker-1` сразу после
# `DecompressionBombWarning`. Эти два теста держат бюджет памяти.


def test_prepare_image_refuses_oversized_frame(tmp_path, monkeypatch):
    """Кадр выше бюджета не читается вовсе: `_TooLarge`, а не OOM."""
    from PIL import Image

    path = tmp_path / 'huge.png'
    Image.new('RGB', (200, 200), (255, 255, 255)).save(path)

    # Не создаём настоящий 95-мегапиксельный файл: проверяем ПОЛИТИКУ, опустив
    # бюджет ниже реального размера кадра.
    monkeypatch.setattr(sfw_classify, '_MAX_PIXELS', 100)

    with pytest.raises(sfw_classify._TooLarge):
        sfw_classify._prepare_image(str(path), 448)


def test_classify_file_reports_too_large_instead_of_raising(tmp_path, monkeypatch):
    """`classify_file` не бросает и не подменяет вердикт: rating None + причина."""
    from PIL import Image

    path = tmp_path / 'huge.png'
    Image.new('RGB', (200, 200), (0, 0, 0)).save(path)
    monkeypatch.setattr(sfw_classify, '_MAX_PIXELS', 100)

    result = sfw_classify.classify_file(str(path), 'photo')

    assert result['rating'] is None, 'too_large не должен выдавать себя за вердикт'
    assert result['reason'] == 'too_large'


# ── 5. Контракты, которые держит остальная панель ───────────────────────────
#
# Дописано 2026-11-18 по замеру `scripts/mutation_gate.py`: эти функции
# переживали `return None` в теле, потому что ни один тест их не читал.


def test_tagger_status_extra_vs_model_on_disk(monkeypatch, tmp_path):
    """`available` = «extra стоит», `model_present` = «файлы на диске» — не одно и то же.

    На чистой установке кнопка обязана РАЗРЕШИТЬ прогон (модель скачается при
    первом запуске), а панель обязана видеть, что модели ещё нет. Каталог модели
    читается из `_config` В МОМЕНТ ВЫЗОВА — подмена `_DB_DIR` делает тест
    детерминированным независимо от `/tmp/models`.
    """
    monkeypatch.setattr(app_config, '_DB_DIR', str(tmp_path))

    status = sfw_classify.tagger_status()
    assert status['available'] is True
    assert status['extra'] is True
    assert status['model_present'] is False
    assert status['model_dir'] == str(tmp_path / 'models' / sfw_classify.MODEL_REPO.replace('/', '_'))
    assert status['hint'] == sfw_classify.INSTALL_HINT

    directory = tmp_path / 'models' / sfw_classify.MODEL_REPO.replace('/', '_')
    directory.mkdir(parents=True)
    half = directory / 'model.onnx'
    half.write_bytes(b'x' * 512)  # полуфайл «моделью на месте» не считается
    assert sfw_classify.tagger_status()['model_present'] is False

    for name in ('model.onnx', 'selected_tags.csv'):
        (directory / name).write_bytes(b'x' * 2048)
    assert sfw_classify.tagger_status()['model_present'] is True


def test_reset_runtime_clears_the_session_cache():
    """Смена `model_dir` между тестами требует чистого кеша сессий."""
    sfw_classify._runtime['stale'] = object()
    try:
        sfw_classify.reset_runtime()
        assert sfw_classify._runtime == {}
    finally:
        sfw_classify._runtime.clear()


def test_looks_photo_is_a_coarse_photo_detector(monkeypatch):
    """`photo_weakness` честно называет известную слабость WD на реальных фото."""
    assert sfw_classify._looks_photo('photo', '/x/y.jpg') is True
    assert sfw_classify._looks_photo('1girl, solo', '/x/y.jpg') is False
    assert sfw_classify._looks_photo('', '/x/RealBooru/1.jpg') is True
    assert sfw_classify._looks_photo(None, '/x/y.jpg') is False

    path = '/nowhere/ignored.jpg'
    scores = {'general': 0.9, 'sensitive': 0.05, 'questionable': 0.03, 'explicit': 0.02}
    monkeypatch.setattr(sfw_classify, '_predict', lambda _p: ('general', 0.9, scores))
    photo = sfw_classify.classify_file(path, 'photo')
    assert photo['rating'] == 'general'
    assert photo['photo_weakness'] is True

    anime = sfw_classify.classify_file(path, '1girl, solo')
    assert 'photo_weakness' not in anime
    # На фотографиях не доверяют ТОЛЬКО general-вердикту: explicit не трогают.
    monkeypatch.setattr(sfw_classify, '_predict', lambda _p: ('explicit', 0.93, scores))
    assert 'photo_weakness' not in sfw_classify.classify_file(path, 'photo')


async def test_count_pending_counts_only_unrated_until_forced(reset_job):
    """COUNT ведёт по `files.content_rating`, как сама задача: delta, а не константа.

    Без force — только пустой рейтинг (продолжение); force берёт ВСЁ; limit режет
    ВЫБОРКУ. Дельты вокруг общего temp-DB (другие тесты пишут туда же) делают
    assertions независимыми от порядка тестов.
    """
    before = await job.count_pending(force=False, limit=0)
    _seed(_PENDING_PREFIX, [('a.jpg', '', ''), ('b.jpg', '', '')])
    try:
        assert await job.count_pending(force=False, limit=0) == before + 2
        # limit режет выборку, а не пост-фильтр.
        assert await job.count_pending(force=False, limit=1) == 1

        # force игнорирует состояние рейтинга: seed ничего не менял в тотале.
        forced_before = await job.count_pending(force=True, limit=0)
        conn = sqlite3.connect(_DB_PATH)
        try:
            conn.execute(
                'UPDATE files SET content_rating = ? WHERE path LIKE ?',
                ('general', f'{_PENDING_PREFIX}%'),
            )
            conn.commit()
        finally:
            conn.close()
        # Теперь оба размечены: unrated-выборка вернулась к before,
        # а force-выборка не сдвинулась ни на строку.
        assert await job.count_pending(force=False, limit=0) == before
        assert await job.count_pending(force=True, limit=0) == forced_before
    finally:
        _cleanup(_PENDING_PREFIX)


async def test_distribution_reads_the_database_not_the_run(reset_job):
    """`distribution()` — живая БД, а не счётчики прогона (те обнуляются на старте)."""
    _seed(_DISTRIB_PREFIX, [
        ('a.jpg', '', 'general'),
        ('b.jpg', '', ''),
        ('c.jpg', '', 'weird'),   # незнакомое значение честно уходит в unrated
    ])
    try:
        before = await job.distribution()
        assert before['unrated'] >= 2  # '' и 'weird' этого префикса в одном ведре
        _seed(_DISTRIB_PREFIX, [('d.jpg', '', 'explicit')])
        after = await job.distribution()
        # Ровно одна строка добавилась — и она видна в правильном ведре.
        assert after['explicit'] == before['explicit'] + 1
        assert after['unrated'] == before['unrated']
        assert after['general'] == before['general']
        # Прогресс пуст (_fixture только что сбросил его): значит цифры из БД.
        assert job.get_status()['counts'] == {name: 0 for name in sfw_classify.RATING_CLASSES}
        assert set(after) == set(job.DISTRIBUTION_KEYS)
    finally:
        _cleanup(_DISTRIB_PREFIX)


async def test_wait_completion_returns_the_final_status(reset_job, monkeypatch):
    """Пайплайн ждёт конца прогона и получает ЕГО статус, а не 'idle'."""
    monkeypatch.setattr(job, '_load_rows', _three_missing_rows)
    monkeypatch.setattr(sfw_classify, 'tagger_status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'hint': '', 'reason': ''})
    await job.start(limit=0, mode='tags', force=True, trigger='manual')
    assert await job.wait_completion() == job.STATUS_DONE
