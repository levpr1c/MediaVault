"""Settings update + effects-level normalization helpers.

Business logic extracted from routes/misc.py api_settings_post / api_effects
as part of F-28 monolith split.
"""

import os
from typing import Any

from .. import state as _state
from ..config import load_settings, save_settings
from ..helpers import _set_log_level

_SETUP_DEPLOYMENT_MODES = frozenset({'personal', 'public'})

# Пути/бэкенды/метрики/креды меняет только admin; это косметика (D6).
# show_gallery_tags — переключатель «теги по наведению» в галерее.
# Имя без префикса gallery_ уже занят подпапкой gallery_dir.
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
                         'vault_path', 'vault_mountpoint', 'cryptomator_cli_path', 'vault_idle_minutes', 'vault_grace_seconds')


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


def apply_settings_update(data: dict[str, Any], *, is_admin: bool) -> dict[str, object]:
    """Apply a settings update payload to the persisted settings.

    Returns ``{'ok': True, 'scan_needed': bool}``. Non-admin payloads are
    filtered to cosmetic keys only.
    """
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
        if k in data:
            s[k] = os.path.expanduser(data[k]) if k == 'media_dir' else data[k]
    if 'show_gallery_tags' in data:
        s['show_gallery_tags'] = bool(data['show_gallery_tags'])
    if 'deployment' in data:
        s['deployment'] = data['deployment'] if data['deployment'] in _SETUP_DEPLOYMENT_MODES else 'personal'
    if 'effects_level' in data or 'effects' in data or 'three_bg' in data:
        apply_effects_level(s, normalize_effects_level(data, s))
    if 'log_level' in data:
        s['log_level'] = data['log_level']
        _set_log_level(data['log_level'])
    if 'metrics_snapshot_interval_sec' in data:
        s['metrics_snapshot_interval_sec'] = max(30, int(data['metrics_snapshot_interval_sec']))
    if 'metrics_retention_days' in data:
        s['metrics_retention_days'] = max(1, int(data['metrics_retention_days']))
    if 'metrics_token' in data:
        s['metrics_token'] = str(data['metrics_token']).strip()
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
    return {'ok': True, 'scan_needed': scan_needed}
