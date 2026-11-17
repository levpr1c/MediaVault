"""Art/real классификация: словарь колонки, задача, частичная запись, контракт галереи.

Четыре вещи заморожены здесь, и каждая — по замеренной причине:

1. `content_kind` — ОТДЕЛЬНАЯ колонка со своим словарём
   (`art|real|comic|unknown`). `content_class` уже занят другой таксономией
   (`unknown|hentai`), и смешать их значит испортить оба признака молча.
2. NULL остаётся NULL: файл, который не влез в бюджет памяти или не нашёлся,
   НЕ получает ни `unknown`, ни пустую строку — иначе следующий прогон считал бы
   его размеченным. `unknown` пишется только там, где модель файл видела.
3. Отмена после двух файлов оставляет ровно два значения — как у SFW: «Отменить»
   на 2891 файлах не имеет права выбрасывать работу.
4. `GET /api/gallery` отдаёт построчный `content_kind` (None для NULL): поле,
   которое сервер отправляет, а тип/маппер выбрасывает, не может прочитать ни
   один фильтр — ровно этот баг уже был у `rating`.
"""

import os
import sqlite3

import pytest

from app.config import _DB_PATH
from app.services import content_kind
from app.services.content_kind import decide_kind, effective_kind
from app.state import settings as live_settings
from app.tasks import content_kind_job as job

_JOB_PREFIX = 'kindjob_dir/'
_API_PREFIX = 'kindapi_dir/'
_GALLERY_PREFIX = 'kindgallery_dir/'


def _seed(prefix: str, rows: list[tuple[str, str]]) -> None:
    """rows: (name, content_kind или ''). Остальные колонки — дефолты `files`.

    Префикс сначала очищается: если предыдущий тест упал до `_cleanup`, строки
    остались бы в общей temp-БД и следующий `INSERT` упал бы на UNIQUE(path) —
    падение одного теста не должно превращаться в падение соседнего.
    """
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{prefix}%',))
        for name, kind in rows:
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, content_kind) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                (f'{prefix}{name}', f'{prefix.strip("/")}-{name}', 'image', 10, 1_700_000_000, '', kind or None),
            )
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


def _kinds(prefix: str) -> dict[str, str]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        rows = conn.execute(
            "SELECT name, COALESCE(content_kind, '') FROM files WHERE path LIKE ?",
            (f'{prefix}%',),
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
    monkeypatch.setitem(live_settings, job.AUTO_SETTING, True)
    yield


@pytest.fixture
def media_files(reset_job, tmp_path, monkeypatch):
    """Настоящие файлы в tmp_path + подменённый `_safe_media_path`.

    Контейнмент-границу здесь заменяет tmp_path: привязываться к живому
    `media_dir` нельзя (его значение зависит от порядка тестов в сьюте). Сам
    SSRF-гард проверяют свои тесты.
    """
    for index in range(6):
        (tmp_path / f'{index}.jpg').write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(
        job, '_safe_media_path',
        lambda rel_path, _settings=None, **_kw: str(tmp_path / os.path.basename(rel_path)),
    )
    yield tmp_path


def _model_ok(monkeypatch) -> None:
    monkeypatch.setattr(content_kind, 'status',
                        lambda: {'available': True, 'extra': True, 'model_present': True,
                                 'model_dir': '/x', 'model': 'x', 'hint': '', 'reason': ''})


def _rows_of(paths: list[str]):
    """`_load_rows` отдаёт (path, tags, source_site) с 2026-11-14: тег и источник
    решают ДО модели, значит задача обязана их видеть."""
    rows = [(path, '', '') for path in paths]

    async def _fake(force: bool = False, limit: int = 0) -> list[tuple[str, str, str]]:
        return list(rows)

    return _fake


# ── 1. Словарь и отказоустойчивость классификатора ──────────────────────────


def test_kind_unavailable_carries_the_reason_and_the_detail():
    """`KindUnavailable` — машинный код отказа, а не просто текст исключения.

    Мутация заменяла `__init__` на `return None` и выживала: ни один тест не
    смотрел ни на `.reason` (его читает лог и `classify_file`), ни на форму
    строки (`reason: detail` против голого `reason`).
    """
    bare = content_kind.KindUnavailable('dependency_missing')
    assert bare.reason == 'dependency_missing'
    assert str(bare) == 'dependency_missing'

    detailed = content_kind.KindUnavailable('session_failed', 'InvalidGraph')
    assert detailed.reason == 'session_failed'
    assert str(detailed) == 'session_failed: InvalidGraph'


def test_reset_runtime_clears_the_session_cache():
    """`reset_runtime` существует ради тестов и смены `model_dir`.

    Мутация выживала, потому что кеш наполняется только живой сессией: без
    подкладки сравнивать было нечего.
    """
    with content_kind._runtime_lock:
        content_kind._runtime.update({'session': object(), 'input': 'i'})
    assert content_kind._runtime
    content_kind.reset_runtime()
    assert content_kind._runtime == {}


def test_vocabulary_is_separate_from_content_class():
    """Четыре значения колонки, и `art/real` — ровно метки модели (`anime`→`art`)."""
    assert content_kind.DB_KINDS == ('art', 'real', 'comic', 'unknown')
    assert content_kind.LABEL_TO_KIND == {'anime': 'art', 'real': 'real'}
    # `unclassified` — только ключ распределения (NULL), не значение колонки.
    assert 'unclassified' not in content_kind.DB_KINDS


def test_classify_file_skips_non_images_and_missing_paths(tmp_path):
    """Не-картинка и отсутствующий файл — причина, а не исключение."""
    video = tmp_path / 'a.mp4'
    video.write_bytes(b'\x00')
    assert content_kind.classify_file(str(video)) == {
        'kind': None, 'score': 0.0, 'reason': 'not_image',
    }
    assert content_kind.classify_file(str(tmp_path / 'nope.jpg'))['reason'] == 'not_found'
    assert content_kind.classify_file('')['reason'] == 'not_found'


def test_classify_file_reports_too_large_instead_of_raising(tmp_path, monkeypatch):
    """Кадр выше бюджета — `too_large` и `kind=None`, НЕ вердикт и не OOM."""
    from PIL import Image

    path = tmp_path / 'huge.png'
    Image.new('RGB', (200, 200), (0, 0, 0)).save(path)
    # Бюджет общий с SFW-классификатором: опускаем ниже реального размера кадра,
    # чтобы проверить ПОЛИТИКУ, а не создавать 95-мегапиксельный файл.
    monkeypatch.setattr(content_kind, '_MAX_PIXELS', 100)

    result = content_kind.classify_file(str(path))
    assert result['kind'] is None
    assert result['reason'] == 'too_large'
    assert result['score'] == 0.0


def test_pixel_budget_is_the_sfw_one():
    """Один потолок памяти на два классификатора — импорт, а не копия числа."""
    from app.services import sfw_classify

    assert content_kind._MAX_PIXELS == sfw_classify._MAX_PIXELS


# ── 2. Задача: частичная запись и политика NULL ─────────────────────────────


async def test_job_keeps_work_when_cancelled(media_files, monkeypatch):
    """Отмена после двух файлов оставляет ровно два значения — не ноль и не шесть."""
    _seed(_JOB_PREFIX, [(f'{index}.jpg', '') for index in range(6)])
    monkeypatch.setattr(job, '_load_rows', _rows_of([f'{_JOB_PREFIX}{i}.jpg' for i in range(6)]))
    _model_ok(monkeypatch)
    calls = {'n': 0}

    def fake_classify(path: str) -> dict:
        calls['n'] += 1
        if calls['n'] == 2:
            assert job.request_cancel() is True
        return {'kind': 'art', 'score': 0.99, 'reason': ''}

    monkeypatch.setattr(content_kind, 'classify_file', fake_classify)

    result = await job.start(force=True, trigger='manual')
    assert result['ok'] is True
    assert result['total'] == 6
    await job._task

    kinds = _kinds(_JOB_PREFIX)
    written = [name for name, kind in kinds.items() if kind]
    assert len(written) == 2, kinds
    assert set(kinds.values()) == {'art', ''}
    status = job.get_status()
    assert status['status'] == job.STATUS_CANCELLED
    assert status['classified'] == 2
    assert status['counts']['art'] == 2
    _cleanup(_JOB_PREFIX)


async def test_too_large_leaves_the_row_null(media_files, monkeypatch):
    """`too_large`/`not_found` НЕ пишут `unknown`: NULL значит «не смотрели»."""
    _seed(_JOB_PREFIX, [('0.jpg', ''), ('1.jpg', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([f'{_JOB_PREFIX}0.jpg', f'{_JOB_PREFIX}1.jpg']))
    _model_ok(monkeypatch)
    monkeypatch.setattr(content_kind, 'classify_file',
                        lambda path: {'kind': None, 'score': 0.0, 'reason': 'too_large'})

    await job.start(force=True, trigger='manual')
    await job._task

    assert set(_kinds(_JOB_PREFIX).values()) == {''}, 'NULL обязан остаться NULL'
    status = job.get_status()
    assert status['status'] == job.STATUS_DONE
    assert status['skipped'] == 2
    assert status['classified'] == 0
    _cleanup(_JOB_PREFIX)


async def test_model_error_writes_unknown(media_files, monkeypatch):
    """Битый файл — это РЕЗУЛЬТАТ «смотрели и не смогли», поэтому `unknown`."""
    _seed(_JOB_PREFIX, [('0.jpg', '')])
    monkeypatch.setattr(job, '_load_rows', _rows_of([f'{_JOB_PREFIX}0.jpg']))
    _model_ok(monkeypatch)
    monkeypatch.setattr(content_kind, 'classify_file',
                        lambda path: {'kind': None, 'score': 0.0,
                                      'reason': 'model_error:UnidentifiedImageError'})

    await job.start(force=True, trigger='manual')
    await job._task

    assert _kinds(_JOB_PREFIX) == {f'{_JOB_PREFIX.strip("/")}-0.jpg': 'unknown'}
    status = job.get_status()
    assert status['counts']['unknown'] == 1
    assert status['errors'] == 1
    _cleanup(_JOB_PREFIX)


async def test_model_level_failure_aborts_the_run(media_files, monkeypatch):
    """Модель не поднимается вообще → один ERROR, а не 2891 повтор загрузки."""
    _seed(_JOB_PREFIX, [(f'{index}.jpg', '') for index in range(6)])
    monkeypatch.setattr(job, '_load_rows', _rows_of([f'{_JOB_PREFIX}{i}.jpg' for i in range(6)]))
    _model_ok(monkeypatch)
    calls = {'n': 0}

    def fake_classify(path: str) -> dict:
        calls['n'] += 1
        return {'kind': None, 'score': 0.0, 'reason': 'dependency_missing'}

    monkeypatch.setattr(content_kind, 'classify_file', fake_classify)

    await job.start(force=True, trigger='manual')
    await job._task

    assert calls['n'] == 1, 'вторая строка не должна даже пробоваться'
    assert job.get_status()['status'] == job.STATUS_ERROR
    assert job.get_status()['error'] == 'dependency_missing'
    assert set(_kinds(_JOB_PREFIX).values()) == {''}
    _cleanup(_JOB_PREFIX)


async def test_unclassified_filter_selects_only_null(reset_job):
    """Без force берутся только `content_kind IS NULL` — повтор продолжает прогон."""
    _seed(_JOB_PREFIX, [('0.jpg', 'real'), ('1.jpg', ''), ('2.jpg', 'art')])
    try:
        picked = {row[0] for row in await job._load_rows(force=False, limit=0)}
        assert {p for p in picked if p.startswith(_JOB_PREFIX)} == {f'{_JOB_PREFIX}1.jpg'}
        forced = {row[0] for row in await job._load_rows(force=True, limit=0)}
        assert {p for p in forced if p.startswith(_JOB_PREFIX)} == {
            f'{_JOB_PREFIX}0.jpg', f'{_JOB_PREFIX}1.jpg', f'{_JOB_PREFIX}2.jpg',
        }
    finally:
        _cleanup(_JOB_PREFIX)


async def test_distribution_counts_the_live_column(reset_job):
    """Распределение — по БД, а не счётчики прогона; NULL → `unclassified`."""
    _seed(_JOB_PREFIX, [('0.jpg', 'art'), ('1.jpg', 'real'), ('2.jpg', '')])
    try:
        buckets = await job.distribution()
        assert set(buckets) == set(job.DISTRIBUTION_KEYS)
        assert buckets['art'] >= 1
        assert buckets['real'] >= 1
        assert buckets['unclassified'] >= 1
    finally:
        _cleanup(_JOB_PREFIX)


# ── 3. Эндпоинты и стартовый триггер ────────────────────────────────────────


def test_extra_not_installed_error(auth_client, monkeypatch):
    """Без extra кнопка говорит, как его включить, а не падает 500."""
    monkeypatch.setattr(content_kind, 'status',
                        lambda: {'available': False, 'extra': False, 'model_present': False,
                                 'model_dir': '/x', 'model': 'x',
                                 'hint': content_kind.INSTALL_HINT,
                                 'reason': 'dependency_missing:ModuleNotFoundError'})
    resp = auth_client.post('/api/admin/content-kind', json={})
    assert resp.status_code == 400
    body = resp.json()
    assert body['error'] == 'tagger_not_installed'
    assert body['hint'] == 'uv sync --extra tagger'


def test_status_reports_model_and_distribution(auth_client, monkeypatch):
    _model_ok(monkeypatch)
    body = auth_client.get('/api/admin/content-kind/status').json()
    assert body['model']['available'] is True
    assert body['auto_classify'] in (True, False)
    assert set(body['distribution']) == set(job.DISTRIBUTION_KEYS)


def test_invalid_limit(auth_client):
    assert auth_client.post('/api/admin/content-kind', json={'limit': 'many'}).status_code == 400


def test_routes_require_admin(user_client):
    """Кнопка живёт в админке: обычному пользователю — 403 на всех трёх."""
    assert user_client.get('/api/admin/content-kind/status').status_code == 403
    assert user_client.post('/api/admin/content-kind', json={}).status_code == 403
    assert user_client.post('/api/admin/content-kind/cancel').status_code == 403


async def test_autostart_does_nothing_when_nothing_to_classify(reset_job, auto_on, monkeypatch):
    """pending == 0 → ни пробы модели, ни задачи. Это и есть «нулевая работа»."""
    async def _zero(force: bool = False, limit: int = 0) -> int:
        return 0

    def _explode():
        raise AssertionError('status must not run when there is nothing to classify')

    monkeypatch.setattr(job, 'count_pending', _zero)
    monkeypatch.setattr(content_kind, 'status', _explode)

    assert await job.maybe_autostart() == 'skipped_nothing_to_classify'
    assert job.get_status()['status'] == job.STATUS_IDLE


async def test_autostart_respects_the_setting(reset_job, monkeypatch):
    monkeypatch.setitem(live_settings, job.AUTO_SETTING, False)

    async def _explode_async(force: bool = False, limit: int = 0) -> int:
        raise AssertionError('count_pending must not run when the setting is off')

    monkeypatch.setattr(job, 'count_pending', _explode_async)
    assert await job.maybe_autostart() == 'disabled'


async def test_autostart_does_not_relaunch_after_cancel(reset_job, auto_on, monkeypatch):
    """Отмена живёт до перезапуска процесса: иначе «Отменить» ничего не отменяет."""
    job._cancel_happened = True

    async def _pending(force: bool = False, limit: int = 0) -> int:
        return 3

    monkeypatch.setattr(job, 'count_pending', _pending)
    assert await job.maybe_autostart() == 'skipped_after_cancel'


async def test_second_start_joins_instead_of_spawning(reset_job, monkeypatch):
    job._progress['status'] = job.STATUS_RUNNING
    job._progress['task_id'] = 'already-going'
    result = await job.start(trigger='manual')
    assert result['ok'] is True
    assert result['already_running'] is True
    assert result['task_id'] == 'already-going'
    assert job._task is None


# ── 4. Контракт галереи ─────────────────────────────────────────────────────


def test_gallery_payload_carries_content_kind(auth_client):
    """`content_kind` в строке `/api/gallery`; NULL → None, а не ''.

    Тот же контракт, что у `rating`: колонка, которую сервер не отдаёт или тип
    выбрасывает, не может читать ни один клиентский фильтр.
    """
    _seed(_GALLERY_PREFIX, [('a.jpg', 'art'), ('b.jpg', 'real'), ('c.jpg', '')])
    try:
        payload = auth_client.get('/api/gallery?q=kindgallery&per_page=200').json()
        by_name = {row['name']: row for row in payload['files']}
        stem = _GALLERY_PREFIX.strip('/')
        assert by_name[f'{stem}-a.jpg']['content_kind'] == 'art'
        assert by_name[f'{stem}-b.jpg']['content_kind'] == 'real'
        assert by_name[f'{stem}-c.jpg']['content_kind'] is None
    finally:
        _cleanup(_GALLERY_PREFIX)


# ── Теги перебивают вердикт модели (владелец, 2026-11-11) ────────────────────
#
# «если у фото есть тег 3d, наверное это не real; я бы смотрел сначала на
# meta-tags, а потом на значение real/art». Измерено на живом корпусе: из 91
# строки `real` шесть переворачиваются в `art` — у всех шести нет тега `3d`,
# зато есть полный буровский набор (`asuka_langley`, `peterh_lewd`). Поэтому
# сигналов два, и второй (категории artist/character/copyright) — тот, который
# на этих данных реально сработал.


def test_3d_tag_overrides_a_real_verdict():
    assert effective_kind('1girl, 3d, solo', 'real') == 'art'
    assert effective_kind('3d_(artwork)', 'real') == 'art'
    assert effective_kind('blender_(software), render', 'real') == 'art'


def test_artist_and_character_tags_override_a_real_verdict():
    drawing = {'asuka_langley', 'peterh_lewd'}
    assert effective_kind('1girl, asuka_langley', 'real', drawing) == 'art'
    assert effective_kind('1girl, peterh_lewd', 'real', drawing) == 'art'
    # Совпадение по границе токена, а не по подстроке: `asuka_langley_alt`
    # не должен пользоваться чужим тегом.
    assert effective_kind('asuka_langley_alt', 'real', drawing) == 'real'


def test_a_plain_photo_stays_real():
    assert effective_kind('photo', 'real', {'asuka_langley'}) == 'real'
    assert effective_kind('', 'real', set()) == 'real'
    # Косплей — фотография живого человека и остаётся `real`: тег `cosplay`
    # лежит в категории `general`, поэтому в drawing-наборе его нет, а в
    # `TAG_DENIES_REAL` его нет тем более.
    assert effective_kind('cosplay', 'real', {'asuka_langley'}) == 'real'


def test_tags_never_invent_a_verdict_for_an_unclassified_row():
    # `None` — «модель не смотрела». Тег не имеет права выдать вердикт, иначе
    # фильтр `Real` показывал бы то, что никто не классифицировал.
    assert effective_kind('3d, asuka_langley', None, {'asuka_langley'}) is None


def test_only_real_is_overridden_never_art():
    assert effective_kind('photo', 'art', {'asuka_langley'}) == 'art'
    assert effective_kind('photo', 'unknown', set()) == 'unknown'


# ── Порог уверенности: `unknown`, а не уверенная ложь ────────────────────────


def test_a_confident_verdict_is_kept():
    assert decide_kind('real', 0.99) == 'real'
    assert decide_kind('art', 0.96) == 'art'
    assert decide_kind('real', 0.75) == 'real'


def test_an_unsure_verdict_becomes_unknown():
    assert decide_kind('real', 0.51) == 'unknown'
    assert decide_kind('art', 0.30) == 'unknown'
    assert decide_kind('real', None) == 'unknown'
    assert decide_kind('real', 'не число') == 'unknown'


def test_the_threshold_never_touches_a_non_verdict():
    # `None` — «не смотрели», и порог не имеет права превратить его в «не поняли».
    assert decide_kind(None, 0.1) is None
    assert decide_kind('unknown', 0.1) == 'unknown'
