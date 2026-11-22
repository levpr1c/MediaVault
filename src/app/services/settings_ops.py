"""Settings update + effects-level normalization helpers.

Business logic extracted from routes/misc.py api_settings_post / api_effects
as part of F-28 monolith split.
"""

import os
from typing import Any

from fastapi.responses import JSONResponse

from .. import state as _state
from ..config import (
    DEFAULT_DEVICE_DOWNLOAD_PRESET,
    DEFAULT_SERVER_DOWNLOAD_ROLES,
    load_settings,
    save_settings,
)
from ..helpers import _set_log_level
from ..logging_setup import get_logger

log = get_logger(__name__)

_SETUP_DEPLOYMENT_MODES = frozenset({'personal', 'public'})

# Пути/бэкенды/метрики/креды меняет только admin; это косметика (D6).
# show_gallery_tags — переключатель «теги по наведению» в галерее; имя без
# префикса gallery_ уже занят подпапкой gallery_dir (media_dir/gallery_dir).
_USER_EDITABLE_SETTINGS_KEYS = frozenset({
    'theme', 'effects_level', 'effects', 'three_bg', 'browser_cache', 'show_gallery_tags',
})

# backward compat: accept old flat keys, convert to per-site
_OLD_FLAT_KEYS = [
    ('r34_uid', 'rule34', 'uid'), ('r34_key', 'rule34', 'key'),
    ('dan_login', 'danbooru', 'login'), ('dan_key', 'danbooru', 'key'),
    ('nh_key', 'nhentai', 'key'), ('eh_key', 'ehentai', 'key'),
]

_SETTINGS_DIRECT_KEYS = ('media_dir', 'theme', 'fetch_backend', 'browser_cache', 'gallery_dir', 'comics_dir', 'downloads_dir',
                         'proxy_url', 'show_gallery_tags', 'sfw_auto_classify', 'content_kind_auto', 'pipeline_auto',
                         'vault_path', 'vault_mountpoint', 'cryptomator_cli_path', 'vault_idle_minutes', 'vault_grace_seconds')

_DOWNLOAD_ROLES = ('user', 'moderator', 'admin', 'god')

# ── Значения, которые пишутся «как есть» и потому обязаны быть проверены ──
# `/setup` уже проверяет тему (`misc.py:117`); без той же границы здесь два входа
# в одну настройку расходятся во мнениях, и мусорный theme рендерит shell без
# переменных темы.
_THEME_MODES = ('dark', 'light')
_LOG_LEVELS = ('info', 'warning', 'debug')

# ── show_gallery_tags: bool | 'card' | 'simple' | 'below' ─────────────────────
# ОДИН ключ, три режима. `True`/`False` — прежнее представление и оно обязано
# продолжать круг-в-круг ходить: settings.json у миллионов установок хранит bool,
# и `bool()` поверх строки здесь и убил бы третий режим (`bool('below') is True`).
#
# `_DEFAULT_SETTINGS['show_gallery_tags']` (config.py:186) остаётся False —
# False уже означает 'simple', а смена дефолта ломает четыре теста без выгоды.
# Режимы читает фронт: `mediavault/views/gallery/useGalleryCardStyle.styleModeFor`.
_GALLERY_TAG_STYLE_MODES = frozenset({'card', 'simple', 'below'})


def normalize_gallery_tag_style(raw: object) -> bool | str | None:
    """Нормализовать `show_gallery_tags`; None = значение отвергнуто.

    bool хранится БЕЗ ИЗМЕНЕНИЙ (это legacy-представление), строка из известного
    множества — ДОСЛОВНО, всё остальное отвергается, и вызывающий оставляет
    прежнее значение как есть. `bool()` неприменим принципиально: непустая строка
    всегда истинна, поэтому 'below' превратился бы в 'card', а мусорный
    `'true'`/`'1'` — в 'card' же.
    """
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str) and raw in _GALLERY_TAG_STYLE_MODES:
        return raw
    return None


def clean_device_download_preset(raw: object, current: dict) -> dict[str, bool]:
    """Merge a device-preset patch over stored values; unknown roles dropped."""
    merged = dict(current) if isinstance(current, dict) else dict(DEFAULT_DEVICE_DOWNLOAD_PRESET)
    if isinstance(raw, dict):
        for role, val in raw.items():
            if role in _DOWNLOAD_ROLES:
                merged[role] = bool(val)
    for role in _DOWNLOAD_ROLES:
        merged.setdefault(role, True)
    return {role: merged[role] for role in _DOWNLOAD_ROLES}


def clean_server_download_roles(raw: object) -> list[str]:
    """Full-replace server-roles list; unknown roles dropped (empty = god-only)."""
    if not isinstance(raw, list):
        return list(DEFAULT_SERVER_DOWNLOAD_ROLES)
    return [r for r in raw if r in _DOWNLOAD_ROLES]


def normalize_effects_level(data: dict[str, Any], s: dict[str, Any]) -> int:
    """Compute effects_level 0..3 from effects_level or legacy effects/three_bg.

    effects_level — источник истины; legacy effects/three_bg переводятся
    в уровень, после чего bool-производные пересчитываются всегда.
    """
    if 'effects_level' in data:
        try:
            level = int(data['effects_level'])
        except (TypeError, ValueError):
            level = 3
        return max(0, min(3, level))
    effects = data.get('effects', s.get('effects', True))
    three_bg = data.get('three_bg', s.get('three_bg', True))
    if not effects:
        return 1
    if not three_bg:
        return 2
    return 3


def apply_effects_level(s: dict[str, Any], level: int) -> None:
    """Write effects_level + bool-производные effects/three_bg into settings."""
    s['effects_level'] = level
    s['effects'] = level >= 2
    s['three_bg'] = level >= 3


def _coerce_int(raw: object, key: str, rejected: dict[str, str]) -> int | None:
    """int(raw) or record a refusal and return None.

    Ключевая деталь: `None` — это «непригодно», а не «записать None». Смешать
    эти два значения в одном типе нельзя, иначе отвергнутое значение уехало бы
    в settings.json как JSON null.
    """
    try:
        return int(raw)  # type: ignore[call-overload]
    except (TypeError, ValueError):
        rejected[key] = 'not_an_integer'
        return None


def apply_settings_update(data: dict[str, Any], *, is_admin: bool) -> dict[str, object] | JSONResponse:
    """Apply a settings update payload to the persisted settings.

    Returns ``{'ok': True, 'scan_needed': bool}`` when every submitted value was
    accepted, else an HTTP 400 naming the refused keys. Non-admin payloads are
    filtered to cosmetic keys only — that filter is PERMISSION, not validation,
    and is deliberately not reported (D6: no 403 for a role that cannot write
    admin-only keys).

    The two rules that were missing and cost the caller its ability to trust a
    200 (tests/test_settings_write_reports_rejections.py pins both):

    1. a refused value is NAMED, never answered with ``ok: True``;
    2. a refused value does not abort the payload — the valid keys beside it are
       still written. The coercions below used to run inline ABOVE
       ``save_settings``, so one bad key raised and took the whole batch with it.

    The report rides on a `JSONResponse` because `schemas.SettingsUpdateResult`
    is `ok` + `scan_needed` only and FastAPI strips undeclared keys through
    `response_model`; a Response instance bypasses serialisation, the same idiom
    `categories_post` / `save_file` already use.
    """
    rejected: dict[str, str] = {}
    applied: list[str] = []
    if not is_admin:
        data = {k: v for k, v in data.items() if k in _USER_EDITABLE_SETTINGS_KEYS}
    s = load_settings()
    old_media_dir = s.get('media_dir', '')
    if 'credentials' in data:
        s['credentials'] = data['credentials']
    if 'plugin_credentials' in data:
        s['plugin_credentials'] = data['plugin_credentials']
    for old_k, site, cred_k in _OLD_FLAT_KEYS:
        if old_k in data:
            s.setdefault('credentials', {}).setdefault(site, {})[cred_k] = data[old_k]
    for k in _SETTINGS_DIRECT_KEYS:
        if k not in data:
            continue
        if k == 'media_dir':
            if not isinstance(data[k], (str, os.PathLike)):
                rejected[k] = 'not_a_path'
                continue
            s[k] = os.path.expanduser(data[k])
        elif k == 'show_gallery_tags':
            # Отвергнутое значение НЕ пишется вовсе, поэтому прежнее
            # остаётся: json-ключ нельзя «сбросить» отсутствием в payload.
            style = normalize_gallery_tag_style(data[k])
            if style is None:
                rejected[k] = 'unknown_gallery_tag_style'
                continue
            s[k] = style
        elif k == 'theme':
            if data[k] not in _THEME_MODES:
                rejected[k] = 'unknown_theme'
                continue
            s[k] = data[k]
        elif k in ('sfw_auto_classify', 'content_kind_auto', 'pipeline_auto'):
            # Строгий bool: `bool('false') is True` — единственная причина, по
            # которой булев ключ нельзя писать «как есть».
            if not isinstance(data[k], bool):
                rejected[k] = 'not_a_bool'
                continue
            s[k] = data[k]
        else:
            s[k] = data[k]
        applied.append(k)
    if 'deployment' in data:
        s['deployment'] = data['deployment'] if data['deployment'] in _SETUP_DEPLOYMENT_MODES else 'personal'
        # `session_https_only` — производное от deployment (config.load_settings),
        # а `s` пришёл из load_settings уже с флагом ПРЕЖНЕГО режима; ниже словарь
        # пишется целиком, так что без пересчёта settings.json заморозил бы его и
        # вывод перестал бы действовать (cookie без `Secure` на публичной установке).
        s['session_https_only'] = s['deployment'] == 'public'
    eff_in: dict[str, Any] = dict(data)
    if 'effects_level' in data:
        level = _coerce_int(data['effects_level'], 'effects_level', rejected)
        if level is None:
            eff_in.pop('effects_level')
        else:
            eff_in['effects_level'] = level
    if 'effects_level' in eff_in or 'effects' in eff_in or 'three_bg' in eff_in:
        apply_effects_level(s, normalize_effects_level(eff_in, s))
        applied.append('effects_level')
    if 'log_level' in data:
        if data['log_level'] not in _LOG_LEVELS:
            rejected['log_level'] = 'unknown_log_level'
        else:
            s['log_level'] = data['log_level']
            _set_log_level(data['log_level'])
            applied.append('log_level')
    if 'metrics_snapshot_interval_sec' in data:
        interval = _coerce_int(data['metrics_snapshot_interval_sec'], 'metrics_snapshot_interval_sec', rejected)
        if interval is not None:
            s['metrics_snapshot_interval_sec'] = max(30, interval)
            applied.append('metrics_snapshot_interval_sec')
    if 'metrics_retention_days' in data:
        days = _coerce_int(data['metrics_retention_days'], 'metrics_retention_days', rejected)
        if days is not None:
            s['metrics_retention_days'] = max(1, days)
            applied.append('metrics_retention_days')
    if 'metrics_token' in data:
        s['metrics_token'] = str(data['metrics_token']).strip()
    if 'download_device_preset' in data:
        s['download_device_preset'] = clean_device_download_preset(
            data['download_device_preset'], s.get('download_device_preset', {}))
    if 'download_server_roles' in data:
        s['download_server_roles'] = clean_server_download_roles(data['download_server_roles'])
    save_settings(s)
    # In-place, НЕ переприсваивание: admin/dedup/tags/scan держат
    # `from ..state import settings` — rebind оставляет их со старым dict
    # (симптом: 'no media_dir' после сохранения настроек без рестарта).
    _state.settings.clear()
    _state.settings.update(load_settings())
    # .clear(), а не переприсваивание: tagfetch/media держат ссылки на эти dict
    # (from ..state import api_cache, md5_cache) — переприсваивание их не очистило бы.
    _state.api_cache.clear()
    _state.md5_cache.clear()
    scan_needed = bool(s.get('media_dir')) and s['media_dir'] != old_media_dir
    if scan_needed:
        s['startup_scan_count'] = 0
        save_settings(s)
    if rejected:
        for key in rejected:
            log.warning('settings: refused — previous value kept', setting=key, rejected=rejected[key])
        return JSONResponse(status_code=400, content={
            'error': 'invalid_setting_value',
            'rejected': rejected,
            'applied': sorted(set(applied)),
        })
    return {'ok': True, 'scan_needed': scan_needed}
