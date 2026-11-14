"""Источник → вид: теги → ИСТОЧНИК → модель (владелец, 2026-11-14).

Таблица владельца: art — rule34/danbooru/nhentai/hentaichan/gelbooru/e621/yandere;
real photo — realbooru; both — ehentai/joyreactor (по тегам), неизвестный источник
— тоже по тегам/модели. Тег сильнее источника, источник сильнее модели.
"""

import os
import sqlite3

import pytest

from app.config import _DB_PATH
from app.services import content_kind
from app.services.content_kind import KIND_ART, KIND_REAL, effective_kind, source_kind, tag_kind
from app.tasks import content_kind_job as job

_ART_SOURCES = ('rule34', 'danbooru', 'nhentai', 'hentaichan', 'gelbooru', 'e621', 'yandere')
_PREFIX = 'kind_source_dir/'


def _seed(rows: list[tuple[str, str, str]]) -> None:
    """rows: (имя, теги, source_site). Остальные колонки — дефолты `files`."""
    conn = sqlite3.connect(_DB_PATH)
    try:
        conn.execute('DELETE FROM files WHERE path LIKE ?', (f'{_PREFIX}%',))
        for name, tags, site in rows:
            conn.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, source_site) '
                'VALUES (?, ?, ?, ?, ?, ?, ?)',
                (f'{_PREFIX}{name}', f'kind-source-{name}', 'image', 10, 1_700_000_000,
                 tags, site or None),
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


def _kinds() -> dict[str, str]:
    conn = sqlite3.connect(_DB_PATH)
    try:
        return dict(conn.execute(
            "SELECT name, COALESCE(content_kind, '') FROM files WHERE path LIKE ?",
            (f'{_PREFIX}%',),
        ).fetchall())
    finally:
        conn.close()


@pytest.fixture(autouse=True)
def _isolate():
    _cleanup()
    yield
    _cleanup()


# ── Таблица источник → вид ─────────────────────────────────────────────────


@pytest.mark.parametrize('site', _ART_SOURCES)
def test_art_sources_map_to_art(site):
    assert source_kind(site) == KIND_ART
    # Источник сильнее вердикта модели: «real» от модели на rule34-файле — art.
    assert effective_kind('', KIND_REAL, set(), site) == KIND_ART


def test_realbooru_maps_to_real():
    assert source_kind('realbooru') == KIND_REAL
    assert effective_kind('', KIND_ART, set(), 'realbooru') == KIND_REAL


@pytest.mark.parametrize('site', ['ehentai', 'e-hentai', 'joyreactor', 'manual', '', None, 'nonsense'])
def test_undecided_sources_fall_through_to_the_model(site):
    """`ehentai`/`joyreactor` — «both»: решают теги, иначе модель. `manual` — тоже."""
    assert source_kind(site) is None
    assert effective_kind('', KIND_ART, set(), site) == KIND_ART
    assert effective_kind('', KIND_REAL, set(), site) == KIND_REAL


def test_source_is_case_insensitive():
    """В живой базе оба регистра: `nHentai`/`nhentai`, `Rule34`/`rule34`."""
    assert source_kind('Rule34') == KIND_ART
    assert source_kind('  RealBooru ') == KIND_REAL


def test_unseen_row_stays_null():
    """`NULL` не получает вердикта даже от источника: «не смотрели» — не вердикт."""
    assert effective_kind('', None, set(), 'rule34') is None
    assert effective_kind('3d', None, set(), 'realbooru') is None


def test_comic_rows_are_never_re_verdicted():
    assert effective_kind('3d', 'comic', set(), 'rule34') == 'comic'


def test_unknown_is_overridden_by_tag_then_source():
    """`unknown` = «смотрели и не поняли»; тег и источник вправе дать вердикт."""
    assert effective_kind('3d', 'unknown', set(), 'realbooru') == KIND_ART
    assert effective_kind('', 'unknown', set(), 'realbooru') == KIND_REAL
    assert effective_kind('', 'unknown', set(), 'joyreactor') == 'unknown'


# ── Прецеденция ────────────────────────────────────────────────────────────


def test_tag_wins_over_source():
    """`3d` на realbooru — всё равно art: тег первее источника."""
    assert effective_kind('1girl, 3d', KIND_REAL, set(), 'realbooru') == KIND_ART
    assert tag_kind('1girl, 3d') == KIND_ART


def test_cosplay_is_not_art():
    """Косплей — фотография живого человека: тег не переворачивает realbooru."""
    assert effective_kind('cosplay', KIND_REAL, set(), 'realbooru') == KIND_REAL
    assert tag_kind('cosplay') is None


def test_drawing_tags_beat_the_source():
    """Тег категории character/artist — тот же тег-сигнал, и он тоже первее."""
    assert effective_kind('asuka_langley', KIND_REAL, {'asuka_langley'}, 'realbooru') == KIND_ART


def test_source_from_path_counts_as_source():
    """`Downloads/Rule34/…` → `rule34` → art: источник берётся и из ПУТИ."""
    from app.services.content_classifier import infer_site_from_path

    site = infer_site_from_path('Downloads/Rule34/123.jpg')
    assert site == 'rule34'
    assert source_kind(site) == KIND_ART
    assert effective_kind('', KIND_REAL, set(), site) == KIND_ART


# ── Задача: правило источника стоит ПЕРЕД моделью ──────────────────────────


async def _run_job(monkeypatch, tmp_path, rows: list[tuple[str, str, str]]) -> None:
    (tmp_path / 'a.jpg').write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(job, '_safe_media_path',
                        lambda rel_path, _settings=None, **_kw: str(tmp_path / os.path.basename(rel_path)))
    monkeypatch.setattr(job, '_load_rows', _rows_of(rows))

    def _forbidden(*_args, **_kwargs):
        raise AssertionError('модель не должна спрашиваться: вердикт уже известен')

    monkeypatch.setattr(content_kind, 'classify_file', _forbidden)
    result = await job.start(force=True, trigger='manual')
    assert result['ok'] is True
    await job.wait_completion()


def _rows_of(rows: list[tuple[str, str, str]]):
    async def _fake(force: bool = False, limit: int = 0) -> list[tuple[str, str, str]]:
        return list(rows)

    return _fake


async def test_job_writes_source_verdict_without_the_model(tmp_path, monkeypatch):
    _seed([('a.jpg', '', 'rule34')])
    await _run_job(monkeypatch, tmp_path, [(f'{_PREFIX}a.jpg', '', 'rule34')])
    assert _kinds() == {'kind-source-a.jpg': KIND_ART}


async def test_job_prefers_tag_over_source(tmp_path, monkeypatch):
    """realbooru + `3d` → art: тег первым и в задаче, а не только на чтении."""
    _seed([('a.jpg', '1girl, 3d', 'realbooru')])
    await _run_job(monkeypatch, tmp_path, [(f'{_PREFIX}a.jpg', '1girl, 3d', 'realbooru')])
    assert _kinds() == {'kind-source-a.jpg': KIND_ART}


async def test_job_sends_undecided_source_to_the_model(tmp_path, monkeypatch):
    """`joyreactor` — «both»: задача обязана спросить модель, а не выдумать вид."""
    _seed([('a.jpg', '', 'joyreactor')])
    (tmp_path / 'a.jpg').write_bytes(b'\xff\xd8\xff\xd9')
    monkeypatch.setattr(job, '_safe_media_path',
                        lambda rel_path, _settings=None, **_kw: str(tmp_path / os.path.basename(rel_path)))
    monkeypatch.setattr(job, '_load_rows', _rows_of([(f'{_PREFIX}a.jpg', '', 'joyreactor')]))
    calls = {'n': 0}

    def fake_classify(path: str) -> dict:
        calls['n'] += 1
        return {'kind': KIND_REAL, 'score': 0.99, 'reason': ''}

    monkeypatch.setattr(content_kind, 'classify_file', fake_classify)
    result = await job.start(force=True, trigger='manual')
    assert result['ok'] is True
    await job.wait_completion()
    assert calls['n'] == 1
    assert _kinds() == {'kind-source-a.jpg': KIND_REAL}
