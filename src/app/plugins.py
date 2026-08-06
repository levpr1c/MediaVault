"""PluginManager инициализация: загрузка плагинов, реестр в app.state.

Экспорт: init_plugins, get_plugin_site_folders, get_plugin_download_folder, get_plugin_for_site
"""

from __future__ import annotations

import logging
import os

from .helpers import log_error, log_info, log_info_green

# Module-level ref to FastAPI app, set by init_plugins()
_app = None

logger = logging.getLogger(__name__)


def init_plugins(app) -> None:
    """Загружает плагины и регистрирует в app.state.plugins_loaded / app.state.plugin_manager."""
    global _app
    _app = app

    from plugins import PluginManager

    settings = getattr(app.state, 'settings', {}) if hasattr(app, 'state') else getattr(app, 'settings', {})
    config = getattr(app.state, 'config', {}) if hasattr(app, 'state') else getattr(app, 'config', {})
    plugins_dir = os.path.join(config.get('DB_DIR', '') if config else '', 'plugins')

    loaded = {}
    pm = None

    if os.path.isdir(plugins_dir):
        try:
            pm = PluginManager(plugins_dir)
            enabled_map = settings.get('plugins_enabled', {})
            discovered = pm.discover()
            for meta in discovered:
                name = meta.get('name') or os.path.basename(meta['_path'])
                if enabled_map.get(name, True):
                    instance = pm.load_plugin(name)
                    if instance:
                        try:
                            instance.initialize(app)
                            loaded[name] = instance
                        except Exception as e:
                            log_error('Ошибка инициализации плагина \'%s\': %s', name, e)
            if loaded:
                log_info_green('Загружено плагинов: %s', ', '.join(loaded.keys()))
            else:
                log_info('Плагины не найдены в %s', plugins_dir)
        except Exception as e:
            log_error('Ошибка загрузки плагинов: %s', e)

    app.state.plugins_loaded = loaded
    app.state.plugin_manager = pm


def _get_extensions() -> dict:
    """Get extensions dict from the stored _app ref or fallback."""
    if _app is not None and hasattr(_app, 'state'):
        return {
            'plugins_loaded': getattr(_app.state, 'plugins_loaded', {}),
            'plugin_manager': getattr(_app.state, 'plugin_manager', None),
        }
    return {}


def get_plugin_site_folders(app=None) -> dict[str, str]:
    """Build dict {site_name: download_folder} from all loaded plugins.

    Универсальный — не упоминает названия конкретных плагинов.
    """
    if app is not None:
        loaded_plugins = getattr(getattr(app, 'state', None), 'plugins_loaded', {})
    else:
        ext = _get_extensions()
        loaded_plugins = ext.get('plugins_loaded', {})
    result = {}
    for _pname, instance in loaded_plugins.items():
        try:
            meta = instance.get_metadata()
            dl_folder = meta.get('download_folder', '')
            if dl_folder:
                for site in meta.get('search_sites', []):
                    result[site] = dl_folder
        except Exception:
            continue
    return result


def get_plugin_for_site(site_name: str, app=None):
    """Найти плагин по имени сайта.

    Возвращает (name, instance) или (None, None).
    Универсальный — не упоминает названия конкретных плагинов.
    """
    if app is not None:
        state = getattr(app, 'state', None)
        loaded_plugins = getattr(state, 'plugins_loaded', {})
        pm = getattr(state, 'plugin_manager', None)
    else:
        ext = _get_extensions()
        loaded_plugins = ext.get('plugins_loaded', {})
        pm = ext.get('plugin_manager')
    for pname, instance in loaded_plugins.items():
        try:
            meta = instance.get_metadata()
            if site_name in meta.get('search_sites', []):
                return pname, instance
            if pm:
                pm_meta = pm.get_metadata(pname)
                if site_name in pm_meta.get('search_sites', []):
                    return pname, instance
        except Exception:
            continue
    return None, None


def get_plugin_download_folder(site_name: str, app=None) -> str:
    """Get download subfolder name for a plugin site.

    Универсальный — не упоминает названия конкретных плагинов.
    """
    _, instance = get_plugin_for_site(site_name, app=app)
    if instance:
        try:
            return instance.get_metadata().get('download_folder', '') or ''
        except Exception:
            pass
    return ''


# Legacy aliases (underscore-prefixed, for routes transitioning from web_app)
_get_plugin_for_site = get_plugin_for_site
_get_plugin_download_folder = get_plugin_download_folder
_get_plugin_site_folders = get_plugin_site_folders
