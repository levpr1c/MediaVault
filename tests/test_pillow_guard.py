"""Один process-wide бюджет декодирования Pillow: поставить, вернуть, не оставить выключенным.

Находка (coverage sweep, 2026-11-30): «A process-global library safety setting is
treated as a local constant: `rating_model._decode_bounded` assigns
`Image.MAX_IMAGE_PIXELS = None` and never restores it». `sfw_classify` и
`content_kind` делали то же самое. `thumbnail._bomb_guard` уже сохранял и
восстанавливал значение — и именно поэтому с первого вызова классификатора
любой другой декод в процессе (миниатюра, проверка замены) терял защиту Pillow,
а падение внутри вызова оставляло её выключенной навсегда.

Что закреплено здесь, каждый тест написан так, чтобы СТАРОЕ поведение было
красным:

1. `bomb_guard` возвращает прежнее значение и на успехе, и на исключении
   (мутация: убрать `finally` → второй тест красный).
2. Ни один декодер классификаторов/`iqdb` не оставляет `MAX_IMAGE_PIXELS`
   изменённым после вызова (мутация: вернуть `= None` в любом из них → красный).
3. Заголовок на 200 МП отказывается КАЖДЫМ классификатором до `load()`
   (мутация: снять гард со стороны Pillow → 200 МП-заголовок проходит проверку
   библиотеки и `_TooLarge` приходит уже из своего потолка, но `load` spy
   остаётся пустым — поэтому тест держит ещё и `MAX != None` после отказа).
4. `iqdb.prepare_upload` отказывает по ЗАЯВЛЕННОМУ размеру, а не по дефолту
   процесса: 72 МП (между бюджетом IQDB и потолком гарда) → `ValueError`,
   `load()` не позван.
5. В `src/` нет ни одной записи `MAX_IMAGE_PIXELS = None` — класс ошибки закрыт
   статически, а не только по месту.
"""

import io
import pathlib
import re
import struct

import pytest
from PIL import Image

from app import config as app_config
from app.services import content_kind, iqdb, rating_model, sfw_classify, thumbnail
from app.services.pillow_guard import bomb_guard

_SRC = pathlib.Path(__file__).resolve().parents[1] / 'src'


def _forged_jpeg_header(path, width: int, height: int) -> None:
    """~60-байтный JPEG, который ЗАЯВЛЯЕТ `width x height` и не несёт scan data."""

    def seg(marker: int, payload: bytes) -> bytes:
        return b'\xff' + bytes([marker]) + struct.pack('>H', len(payload) + 2) + payload

    sof = seg(
        0xC0,
        bytes([8])
        + struct.pack('>HH', height, width)
        + bytes([3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    )
    app0 = seg(0xE0, b'JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00')
    path.write_bytes(b'\xff\xd8' + app0 + sof + b'\xff\xd9')


def _load_spy(monkeypatch):
    calls = []
    real_load = Image.Image.load

    def _spy(self, *args, **kwargs):
        calls.append(1)
        return real_load(self, *args, **kwargs)

    monkeypatch.setattr(Image.Image, 'load', _spy)
    return calls


def _decoders():
    """Три входа, которые раньше писали `Image.MAX_IMAGE_PIXELS = None`."""
    return [
        pytest.param(sfw_classify, sfw_classify._prepare_image, sfw_classify._TooLarge, id='sfw_classify'),
        pytest.param(content_kind, content_kind._prepare_image, content_kind._TooLarge, id='content_kind'),
        pytest.param(
            rating_model,
            lambda path, side: rating_model._decode_bounded(path, side, white_alpha=True),
            rating_model._TooLarge,
            id='rating_model',
        ),
    ]


# ── 1. Сам гард ──────────────────────────────────────────────────────────────


def test_guard_restores_the_previous_value_after_success():
    before = Image.MAX_IMAGE_PIXELS
    seen = []

    with bomb_guard():
        seen.append(Image.MAX_IMAGE_PIXELS)

    assert seen == [app_config._THUMB_MAX_SOURCE_PIXELS]
    assert before == Image.MAX_IMAGE_PIXELS


def test_guard_restores_the_previous_value_after_an_exception():
    before = Image.MAX_IMAGE_PIXELS

    with pytest.raises(RuntimeError), bomb_guard():
        raise RuntimeError('crash inside the decode')

    assert before == Image.MAX_IMAGE_PIXELS
    # Главное, что проверяет находка: выключенным («None») он остаться не может.
    assert Image.MAX_IMAGE_PIXELS is not None


def test_guard_can_lower_the_threshold_for_a_caller():
    with bomb_guard(1234):
        assert Image.MAX_IMAGE_PIXELS == 1234


# ── 2. Вызывающие: значение восстановлено после КАЖДОГО вызова ───────────────


@pytest.mark.parametrize(('_module', 'decode', '_too_large'), _decoders())
def test_a_successful_decode_leaves_the_global_as_it_was(tmp_path, monkeypatch, _module, decode, _too_large):
    path = tmp_path / 'ok.png'
    Image.new('RGB', (16, 12), (7, 7, 7)).save(path)

    before = Image.MAX_IMAGE_PIXELS
    monkeypatch.setattr(_module, '_MAX_PIXELS', 10_000_000)

    decode(str(path), 32)

    assert before == Image.MAX_IMAGE_PIXELS
    assert Image.MAX_IMAGE_PIXELS is not None


@pytest.mark.parametrize(('_module', 'decode', 'too_large'), _decoders())
def test_a_200mp_header_is_refused_without_decoding(
    tmp_path, monkeypatch, _module, decode, too_large,
):
    path = tmp_path / 'bomb.jpg'
    _forged_jpeg_header(path, 20000, 10000)  # 200 МП
    assert path.stat().st_size < 1024, 'фикстура обязана быть header-only'

    calls = _load_spy(monkeypatch)
    monkeypatch.setattr(_module, '_MAX_PIXELS', 40_000_000)

    before = Image.MAX_IMAGE_PIXELS
    with pytest.raises(too_large):
        decode(str(path), 32)

    assert calls == [], 'кадр был декодирован до отказа'
    assert before == Image.MAX_IMAGE_PIXELS, 'отказ не имеет права оставить гард выключенным'


# ── 3. IQDB: заявленный размер проверяется до декода ────────────────────────


def test_iqdb_refuses_an_oversized_declaration_before_decoding(tmp_path, monkeypatch):
    """72 МП: выше бюджета IQDB, ниже потолка гарда — отказывает СВОЯ проверка."""
    path = tmp_path / 'bomb.jpg'
    _forged_jpeg_header(path, 12000, 6000)
    assert iqdb.MAX_DECLARED_PIXELS < 12000 * 6000

    calls = _load_spy(monkeypatch)
    before = Image.MAX_IMAGE_PIXELS

    with pytest.raises(ValueError, match='declared'):
        iqdb.prepare_upload(str(path))

    assert calls == [], 'заголовок обязан отказывать до load()'
    assert before == Image.MAX_IMAGE_PIXELS


def test_iqdb_refuses_a_header_above_the_pillow_budget_before_decoding(tmp_path, monkeypatch):
    """200 МП: срабатывает второй барьер (сам Pillow), но наружу — тот же ValueError."""
    path = tmp_path / 'bomb.jpg'
    _forged_jpeg_header(path, 20000, 10000)

    calls = _load_spy(monkeypatch)
    before = Image.MAX_IMAGE_PIXELS

    with pytest.raises(ValueError):
        iqdb.prepare_upload(str(path))

    assert calls == []
    assert before == Image.MAX_IMAGE_PIXELS


def test_iqdb_still_uploads_a_normal_image(tmp_path):
    path = tmp_path / 'ok.jpg'
    Image.new('RGB', (900, 600), (30, 60, 90)).save(path)

    assert Image.open(io.BytesIO(iqdb.prepare_upload(str(path)))).format == 'JPEG'


# ── 4. Класс ошибки закрыт в исходниках ─────────────────────────────────────


def test_no_module_turns_the_process_wide_guard_off():
    pattern = re.compile(r'MAX_IMAGE_PIXELS\s*=\s*None')
    offenders = [
        str(path.relative_to(_SRC))
        for path in _SRC.rglob('*.py')
        if pattern.search(path.read_text(encoding='utf-8'))
    ]

    assert offenders == [], f'эти модули выключают защиту всего процесса: {offenders}'


def test_thumbnail_still_exports_the_one_implementation():
    """`replace_original` импортирует `_bomb_guard` из `thumbnail` — это ТОТ ЖЕ объект."""
    assert thumbnail._bomb_guard is bomb_guard
