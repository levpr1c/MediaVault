"""Настройка show_gallery_tags — переключатель «теги по наведению».

Красный контракт (RED). Ключа `show_gallery_tags` нет ни в одном из четырёх
мест, которые обязаны его знать:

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

import pytest

import app.state as _app_state
from app.config import SETTINGS_FILE, load_settings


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

    И обратно: True → False → True. Требование S2 плана — «после перезагрузки
    страницы карточки чистые. И обратно».
    """
    _write_settings({'show_gallery_tags': True})

    resp = user_client.post('/api/settings', json={'show_gallery_tags': False})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {'ok': True, 'scan_needed': False}

    # Значение применено — а не просто принято хендлером без записи.
    assert user_client.get('/api/settings').json()['show_gallery_tags'] is False
    assert _read_settings()['show_gallery_tags'] is False

    back = user_client.post('/api/settings', json={'show_gallery_tags': True})
    assert back.status_code == 200, back.text
    assert user_client.get('/api/settings').json()['show_gallery_tags'] is True
    assert _read_settings()['show_gallery_tags'] is True


# ── (b) дефолт при отсутствии ключа в settings.json = True ───────────────
def test_show_gallery_tags_defaults_true_when_key_absent(auth_client):
    """(b) отсутствие ключа → show_gallery_tags == True. Два случая: файла нет и файл есть.

    Второй случай важен отдельно: при существующем settings.json дефолт даёт
    ТОЛЬКО setdefault-блок load_settings (config.py:221-240), потому что
    `_DEFAULT_SETTINGS` там не участвует. Запись только в _DEFAULT_SETTINGS
    этот тест не пройдёт.
    """
    with contextlib.suppress(FileNotFoundError):
        os.unlink(SETTINGS_FILE)
    assert load_settings()['show_gallery_tags'] is True
    assert auth_client.get('/api/settings').json()['show_gallery_tags'] is True

    # settings.json существует, ключа в нём нет.
    _write_settings({'theme': 'dark'})
    assert load_settings()['show_gallery_tags'] is True
    assert auth_client.get('/api/settings').json()['show_gallery_tags'] is True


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
