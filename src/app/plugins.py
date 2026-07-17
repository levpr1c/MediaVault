"""PluginManager инициализация: загрузка плагинов, реестр в app.extensions.

Экспорт: init_plugins, get_plugin_site_folders, get_plugin_download_folder, get_plugin_for_site
"""

import os

from .helpers import log_info, log_info_green, log_error


def init_plugins(app) -> None:
    """Загружает плагины и регистрирует в app.extensions['plugins_loaded'].

    Плагины — универсальный код, не упоминает названия конкретных плагинов.
    """
    from plugins import PluginManager

    settings = getattr(app, 'settings', {})
    plugins_dir = os.path.join(app.config.get('DB_DIR', ''), 'plugins')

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

    app.extensions['plugins_loaded'] = loaded
    app.extensions['plugin_manager'] = pm


def get_plugin_site_folders() -> dict[str, str]:
    """Build dict {site_name: download_folder} from all loaded plugins.

    Универсальный — не упоминает названия конкретных плагинов.
    Читает из app.extensions['plugins_loaded'].
    """
    from flask import current_app
    result = {}
    loaded_plugins = current_app.extensions.get('plugins_loaded', {})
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


def get_plugin_for_site(site_name: str):
    """Найти плагин по имени сайта.

    Возвращает (name, instance) или (None, None).
    Универсальный — не упоминает названия конкретных плагинов.
    """
    from flask import current_app
    loaded_plugins = current_app.extensions.get('plugins_loaded', {})
    pm = current_app.extensions.get('plugin_manager')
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


def get_plugin_download_folder(site_name: str) -> str:
    """Get download subfolder name for a plugin site.

    Универсальный — не упоминает названия конкретных плагинов.
    """
    _, instance = get_plugin_for_site(site_name)
    if instance:
        try:
            return instance.get_metadata().get('download_folder', '') or ''
        except Exception:
            pass
    return ''
