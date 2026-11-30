"""Единственный способ менять process-wide бюджет декодирования Pillow.

`Image.MAX_IMAGE_PIXELS` — настройка БИБЛИОТЕКИ на процесс, а не локальная
константа вызова. Модуль, который пишет ей `None`, выключает защиту от
decompression-бомб для всех потоков сразу: с этого момента любой `Image.open`
где угодно (миниатюра, проверка замены, классификатор) декодирует заявленные
гигапиксели, а исключение внутри такого вызова оставляет её выключенной
навсегда. Поэтому запись здесь одна — `with bomb_guard(): …`: значение
сохраняется, подменяется явным бюджетом и восстанавливается в `finally`, в том
числе на исключении.

Гард — ВТОРОЙ барьер, а не замена собственной проверке. Каждый вызывающий
(`thumbnail`, `replace_original`, `sfw_classify`, `content_kind`, `rating_model`,
`iqdb`) по-прежнему отказывает по РАЗМЕРУ ИЗ ЗАГОЛОВКА до `load()`; порог
Pillow нужен, чтобы формат, который эту проверку обходит, всё равно не
развернулся в полный кадр.

`thumbnail._bomb_guard` — ре-экспорт ЭТОГО объекта, второй реализации нет.
"""

import contextlib
import warnings

from PIL import Image

from ..config import _THUMB_MAX_SOURCE_PIXELS


@contextlib.contextmanager
def bomb_guard(max_pixels: int | None = None, *, warn_as_error: bool = True):
    """Прижать `Image.MAX_IMAGE_PIXELS` к бюджету и вернуть прежнее значение.

    Pillow предупреждает (`DecompressionBombWarning`) на `MAX_IMAGE_PIXELS` и
    падает (`DecompressionBombError`) на 2x от него. `warn_as_error=True`
    (путь миниатюр и проверки замены) делает предупреждение отказом; вызывающие
    со своей проверкой заголовка вправе выключить это, чтобы их собственное
    исключение было единственным сигналом.

    `max_pixels=None` — общий бюджет `config._THUMB_MAX_SOURCE_PIXELS` (150 МП),
    который выше потолков классификаторов (40 МП) и IQDB, поэтому их проверки
    заголовка срабатывают ПЕРВЫМИ и остаются единственным отказом.
    """
    previous = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = _THUMB_MAX_SOURCE_PIXELS if max_pixels is None else max_pixels
    try:
        with warnings.catch_warnings():
            warnings.simplefilter(
                'error' if warn_as_error else 'ignore',
                Image.DecompressionBombWarning,
            )
            yield
    finally:
        # `finally`, not just the success line: a crash inside the decode must not
        # leave the whole process unprotected.
        Image.MAX_IMAGE_PIXELS = previous
