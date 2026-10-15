"""Настройка show_gallery_tags — режим тегов галереи.

Ключа `show_gallery_tags` нет ни в одном из четырёх мест, которые обязаны его знать:

  1. src/app/services/settings_ops.py:22  _USER_EDITABLE_SETTINGS_KEYS — иначе
     не-админский POST будет отфильтрован целиком (misc.py → apply_settings_update,
     settings_ops.py:91-92) и значение молча потеряется;
  2. src/app/services/settings_ops.py:31-33 _SETTINGS_DIRECT_KEYS — иначе ключ
     не пишется вовсе, даже админу;
  3. src/app/config.py:167-183 _DEFAULT_SETTINGS;
  4. src/app/config.py:221-240 setdefault-блок load_settings — он и есть
     единственный источник дефолта для УЖЕ СУЩЕСТВУЮЩЕГО settings.json
     (`load_settings` падает в `_DEFAULT_SETTINGS` только когда файл не читается,
     config.py:216-220), то есть пункт 3 без пункта 4 не работает.

Тонкость D6, которую тест обязан зафиксировать: не-админский POST /api/settings
возвращает 200 и `{'ok': true}`, admin-only поля при этом МОЛЧА отбрасываются.
Никакого 403 нет и быть не должно — см. tests/test_account.py:129-144 и
tests/test_settings_metrics.py:48-61. Поэтому `ok: true` НЕ является
доказательством того, что значение применилось: единственное доказательство —
это GET и сам settings.json.
"""

import contextlib
import json
import os
import re
from pathlib import Path

import pytest

import app.state as _app_state
from app.config import _DEFAULT_SETTINGS, SETTINGS_FILE, load_settings
from app.services.settings_ops import normalize_gallery_tag_style


@pytest.fixture(autouse=True)
def _restore_settings():
    """Снимок и восстановление settings.json + содержимого _state.settings.

    Сьют делит один временный settings.json и один state.settings со всеми
    остальными тестами (conftest.py:34 и :49-50), а POST /api/settings
    переписывает файл целиком через save_settings. Утечка отсюда — известная
    причина order-dependent падений.

    Восстановление содержимого делается НА МЕСТЕ (clear + update), а не
    переприсваиванием: settings_ops.py:135-136 держит ту же дисциплину, потому
    что `from ..state import settings` оставляет у модулей ссылки на этот dict.
    Переприсваивание оставило бы их со старым содержимым.
    """
    state_ref = _app_state.settings
    orig_state = dict(state_ref)
    orig_file = None
    with contextlib.suppress(FileNotFoundError), open(SETTINGS_FILE) as f:
        orig_file = f.read()
    yield
    state_ref.clear()
    state_ref.update(orig_state)
    if orig_file is None:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(SETTINGS_FILE)
    else:
        with open(SETTINGS_FILE, 'w') as f:
            f.write(orig_file)


def _write_settings(payload: dict) -> None:
    """Записать settings.json целиком (пробелов нет, indent=2 как у save_settings)."""
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(payload, f)


def _read_settings() -> dict:
    with open(SETTINGS_FILE) as f:
        return json.load(f)


# ── (a) не-админ переключает и значение переживает перезагрузку ──────────
def test_show_gallery_tags_non_admin_can_toggle(user_client):
    """(a) user POST {show_gallery_tags: False} → 200, значение применено и лежит в файле.

    И обратно: False → True → False: значение обязано переживать перезагрузку
    страницы (его выбирает тулбар, «На плитке» / «По наведению»).
    """
    _write_settings({'show_gallery_tags': False})

    resp = user_client.post('/api/settings', json={'show_gallery_tags': True})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'scan_needed': False}

    # Значение применено — а не просто принято хендлером без записи.
    assert user_client.get('/api/settings').json()['show_gallery_tags'] is True
    assert _read_settings()['show_gallery_tags'] is True

    back = user_client.post('/api/settings', json={'show_gallery_tags': False})
    assert back.status_code == 200, back.text
    assert user_client.get('/api/settings').json()['show_gallery_tags'] is False
    assert _read_settings()['show_gallery_tags'] is False


# ── (b) дефолт при отсутствии ключа в settings.json = False ──────────────
def test_show_gallery_tags_defaults_false_when_key_absent(auth_client):
    """(b) отсутствие ключа → show_gallery_tags == False (режим «по наведению»).

    Два случая: файла нет и файл есть. Второй важен отдельно — при
    существующем settings.json дефолт даёт ТОЛЬКО setdefault-блок load_settings
    (config.py:221-240), потому что `_DEFAULT_SETTINGS` там не участвует, так
    что запись только в _DEFAULT_SETTINGS этот тест не пройдёт.

    Переключатель вернулся на страницу настроек (Todo 25): владелец ключа —
    `settings/components/GalleryCardStyleToggle.vue`, галерея его читает. Поэтому
    дефолт обязан совпадать с фронтовым CARD_STYLE_DEFAULT
    (mediavault/views/gallery/useGalleryCardStyle).
    """
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)
    assert load_settings()['show_gallery_tags'] is False
    assert auth_client.get('/api/settings').json()['show_gallery_tags'] is False

    # settings.json существует, ключа в нём нет.
    _write_settings({'theme': 'dark'})
    assert load_settings()['show_gallery_tags'] is False
    assert auth_client.get('/api/settings').json()['show_gallery_tags'] is False


# ── (c) admin-only ключи для не-админа по-прежнему отбрасываются ──────────
def test_show_gallery_tags_does_not_open_admin_only_keys(user_client):
    """(c) не-админ меняет show_gallery_tags, но media_dir/log_level/metrics_token — нет.

    Регрессия на границу фильтра: чтобы переключатель заработал, ключ добавляют
    в _USER_EDITABLE_SETTINGS_KEYS, и легко снять фильтр целиком. Здесь доказано,
    что фильтр остался: отброшены РОВНО admin-only поля, остальное применено.
    """
    _write_settings({
        'media_dir': '/tmp/mv-show-gallery-tags',
        'log_level': 'warning',
        'metrics_token': 'orig-token',
        'show_gallery_tags': True,
    })

    resp = user_client.post('/api/settings', json={
        'media_dir': '/tmp/evil-mediavault',
        'log_level': 'debug',
        'metrics_token': 'evil-token',
        'show_gallery_tags': False,
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()['ok'] is True

    saved = _read_settings()
    assert saved['media_dir'] == '/tmp/mv-show-gallery-tags', 'admin-only media_dir изменился'
    assert saved['log_level'] == 'warning', 'admin-only log_level изменился'
    assert saved['metrics_token'] == 'orig-token', 'admin-only metrics_token изменился'
    assert saved['show_gallery_tags'] is False, 'переключатель должен примениться, фильтр — не целиком'

    # metrics_token не-админу и в GET не отдаётся (misc.py:196-197 стрипает 4 ключа),
    # поэтому проверить его можно только файлом — что выше и сделано.
    assert 'metrics_token' not in user_client.get('/api/settings').json()


# ── (d) фронтовый дефолт обязан совпадать с бэкенд-дефолтом ──────────────
_CARD_STYLE_MODES = ('card', 'simple', 'below')


def test_frontend_default_matches_backend_default():
    """(d) `DEFAULT_CARD_STYLE` в галерее == режим, в который бэкенд-дефолт РЕЗОЛВИТСЯ.

    Ключ продублирован в двух языках намеренно (mediavault-чанк не тянет стор
    настроек), и разъехаться они могут молча: бэкенд отдаст `False`, фронт
    нарисует `card` на первом кадре, и чипы мигнут на 30-90 плитках. Поэтому
    проверяются обе части владения ключом: имя ключа (`CARD_STYLE_KEY`) и сам
    дефолт, а не UI.

    Сверка ИЗВЛЕКАЕТ дефолт из бэкенда и сравнивает не с текстом исходника, а с
    ПОВЕДЕНИЕМ резолвера. С 2026-10-12 дефолт — не булев литерал, а имя режима
    (`'simple'`), поэтому `== False` больше не выражает инвариант. Настоящий
    инвариант такой: значение, которое бэкенд отдаёт по умолчанию, обязано
    резолвиться ровно в `DEFAULT_CARD_STYLE`. Это проверяется по телу
    `resolveCardStyleMode`, а не по константе.

    TS-модуль НЕ импортируется: он тянет `vue` и алиас `@/shared/api`, то есть
    требует бандлера, а в pytest-моста (node/vitest/esbuild) в этом репозитории
    нет. Поэтому константы читаются из исходника. Прежний владелец
    `mediavault/composables/useGalleryTags.ts` удалён вместе с поколением
    галереи и восстанавливать его нельзя: у настройки должен быть ровно один
    владелец.
    """
    ts = (
        Path(__file__).resolve().parents[1]
        / 'static/vue/src/mediavault/views/gallery/ui/use-gallery-card-style.ts'
    )
    source = ts.read_text(encoding='utf-8')

    key = re.search(r"export const CARD_STYLE_KEY\s*=\s*'([^']+)'", source)
    assert key, f'не найден CARD_STYLE_KEY в {ts}'
    assert key.group(1) in _DEFAULT_SETTINGS, (
        f'фронт читает ключ {key.group(1)!r}, которого нет в _DEFAULT_SETTINGS'
    )

    m = re.search(r"export const DEFAULT_CARD_STYLE[^=]*=\s*'([^']+)'", source)
    assert m, f'не найден DEFAULT_CARD_STYLE в {ts}'
    frontend = m.group(1)
    assert frontend in _CARD_STYLE_MODES, f'DEFAULT_CARD_STYLE={frontend!r} — не один из {_CARD_STYLE_MODES}'

    # Резолвер: `true` → `card`, всё остальное → DEFAULT_CARD_STYLE. Именно
    # последняя строка определяет судьбу бэкенд-дефолта `False`, поэтому
    # сверяется тело функции, а не константа.
    resolver = re.search(
        r'export function resolveCardStyleMode\([^)]*\)[^{]*\{(.*?)\n\}',
        source,
        re.S,
    )
    assert resolver, f'не найден resolveCardStyleMode в {ts}'
    body = resolver.group(1)
    assert re.search(r'if\s*\(\s*raw\s*===\s*true\s*\)\s*return\s+\'card\'', body), (
        'resolveCardStyleMode больше не отображает legacy-true в card'
    )
    fallback = re.findall(r'return\s+(\'card\'|\'simple\'|\'below\'|DEFAULT_CARD_STYLE)', body)
    assert fallback[-1] == 'DEFAULT_CARD_STYLE', (
        f'фолбэк резолвера = {fallback[-1]!r}, а не DEFAULT_CARD_STYLE'
    )

    backend = _DEFAULT_SETTINGS['show_gallery_tags']
    # Бэкенд-дефолт обязан попадать в фолбэк, то есть НЕ быть ни `true`, ни
    # 'card'. Если разъедутся — фронт отрисует то, чего бэкенд не просил.
    assert backend is not True, 'бэкенд-дефолт True резолвится в card, а не в DEFAULT_CARD_STYLE'
    assert backend != 'card', 'бэкенд-дефолт card резолвится в card, а не в DEFAULT_CARD_STYLE'
    # Дефолт обязан быть ТИХИМ: 'card' рисует скрим и чипы на каждой плитке.
    assert frontend == 'simple', (
        f'DEFAULT_CARD_STYLE={frontend!r}: не-simple дефолт рисует чипы на всех '
        'плитках, где читатель их не просил'
    )


# ── (e) три состояния: 'card' | 'simple' | 'below' поверх того же bool ──────
def _stored_style() -> object:
    """Значение из settings.json, а не из памяти хендлера."""
    return _read_settings()['show_gallery_tags']


def _assert_stored(expected: object, what: str) -> None:
    """Сравнить ЗАПИСАННОЕ значение, различая bool и строку.

    `==` на `True` и `'true'` истина в Python? Нет — но `is` на строке,
    перечитанной из JSON, всегда False (json создаёт новый объект), поэтому
    тип проверяется явно, а значение сравнивается по `==`. Именно эта пара
    ловит регрессию `bool(...)`: мусорный `'false'` сохранился бы как `True`.
    """
    actual = _stored_style()
    assert type(actual) is type(expected), f'{what}: тип {type(actual).__name__} вместо {type(expected).__name__}'
    assert actual == expected, f'{what}: {actual!r} вместо {expected!r}'


def test_show_gallery_tags_tri_state_round_trips(user_client):
    """(e) каждая строка-режим проходит POST → GET → settings.json ДОСЛОВНО.

    Ключ не новый и не раздвоенный: режим — это то же самое поле, раньше
    хранившее bool. Поэтому проверяется полный круг, а не только «приняли»:
    200 на POST ничего не значит (см. D6 в шапке файла), единственное
    доказательство — GET плюс сам файл.
    """
    _write_settings({'show_gallery_tags': False})
    for mode in ('card', 'simple', 'below'):
        resp = user_client.post('/api/settings', json={'show_gallery_tags': mode})
        assert resp.status_code == 200, resp.text
        assert resp.json() == {'ok': True, 'scan_needed': False}
        assert user_client.get('/api/settings').json()['show_gallery_tags'] == mode
        _assert_stored(mode, f'режим {mode}')


def test_show_gallery_tags_legacy_bool_still_round_trips(user_client):
    """(e) bool — не «устаревший мусор», а живое представление: True ↔ False.

    Обратная совместимость здесь не вежливость, а условие задачи: settings.json
    уже содержит bool у всех существующих установок, и приведение к строке
    сломало бы их бесшумно. Режимы и bool — ОДИН ключ, поэтому чередование
    'below' → True → 'simple' → False обязано выживать в любом порядке.
    """
    _write_settings({'show_gallery_tags': 'below'})
    for value in (True, False, 'card', 'below', False, 'simple', True):
        resp = user_client.post('/api/settings', json={'show_gallery_tags': value})
        assert resp.status_code == 200, resp.text
        _assert_stored(value, f'значение {value!r}')
        assert user_client.get('/api/settings').json()['show_gallery_tags'] == value


def test_show_gallery_tags_rejects_junk_and_keeps_the_stored_value(user_client):
    """(e) мусор отвергается ЦЕЛИКОМ, прежнее значение остаётся, отказ ЗАМЕЧЕН.

    Ключевой момент — «остаётся», а не «не взрывается». Раньше `bool(payload)`
    писал мусорный `'false'` как True, и фронт получал карточки с чипами там,
    где владелец их выключил. Теперь отвергнутое значение просто не пишется,
    поэтому прежнее на месте.

    Статус-код при этом ИЗМЕНЁН намеренно (2026-10-13, аудит записи настроек).
    Раньше отказ был 200 + `{'ok': true}` — «успех» для записи, которой не было,
    и вызывающая сторона никогда не узнавала, что режим не сменился. Теперь
    отказ — 400 с названным ключом, поэтому здесь `400`, а не `200`. Инвариант
    «прежнее значение живо» проверяется как раньше — он и был настоящей ценностью
    теста. Полный контракт отказа: tests/test_settings_write_reports_rejections.py.
    """
    for stored in ('card', 'below', False):
        _write_settings({'show_gallery_tags': stored})
        for junk in ('true', 'false', '1', 'nonsense', 'CARD', 1, 0, None, [], {}, ['card']):
            resp = user_client.post('/api/settings', json={'show_gallery_tags': junk})
            assert resp.status_code == 400, f'{junk!r} над {stored!r}: {resp.text}'
            assert 'show_gallery_tags' in resp.json()['rejected'], f'{junk!r}: {resp.text}'
            _assert_stored(stored, f'мусор {junk!r} поверх {stored!r}')
            assert user_client.get('/api/settings').json()['show_gallery_tags'] == stored


def test_normalize_gallery_tag_style_contract():
    """(e) чистая функция: bool без изменений, режим дословно, мусор → None.

    Отдельным тестом, потому что `None` — это «отвергнуть», а не «записать
    None»: смешать эти два значения в одном типе нельзя, иначе отвергнутое
    значение записалось бы в settings.json как JSON null.
    """
    assert normalize_gallery_tag_style(True) is True
    assert normalize_gallery_tag_style(False) is False
    for mode in ('card', 'simple', 'below'):
        assert normalize_gallery_tag_style(mode) == mode
    for junk in ('true', 'false', '1', '', 'CARD', 'Below', 1, 0, -1, None, [], {}, {'card': 1}, 1.0):
        assert normalize_gallery_tag_style(junk) is None, f'{junk!r} не отвергнут'


# ── (f) allow-list: не-админ по-прежнему admitted по всем трём режимам ──────
def test_non_admin_allow_list_admits_every_mode(user_client):
    """(f) ключ остался в _USER_EDITABLE_SETTINGS_KEYS для каждого режима.

    Отдельный тест от (e): (e) идёт через `user_client` и потому доказывает
    allow-list лишь постфактум, а этот фиксирует его как решение — и что
    admin-only соседи при этом остались закрыты. Без этого пункта отвергнутое
    значение и «не сработавшая» allow-list выглядели бы одинаково: в обоих
    случаях POST вернул 200, а файл не изменился.
    """
    _write_settings({'show_gallery_tags': False, 'media_dir': '/tmp/mv-tri-state'})
    for mode in ('card', 'simple', 'below'):
        resp = user_client.post('/api/settings', json={'show_gallery_tags': mode})
        assert resp.json()['ok'] is True
        saved = _read_settings()
        assert saved['show_gallery_tags'] == mode, f'{mode} отфильтрован allow-list\'ом не-админа'
        assert saved['media_dir'] == '/tmp/mv-tri-state'

