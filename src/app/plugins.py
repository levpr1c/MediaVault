"""PluginManager инициализация: загрузка плагинов, реестр в app.state.

Экспорт: init_plugins, get_plugin_site_folders, get_plugin_download_folder, get_plugin_for_site
"""

from __future__ import annotations

import io
import json
import logging
import os
from collections.abc import Callable
from typing import Any

from fastapi import Request as StarletteRequest
from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse

from .helpers import log_error, log_info, log_info_green

# Module-level ref to FastAPI app, set by init_plugins()
_app = None

logger = logging.getLogger(__name__)

# Minimal Flask app for request context management (never serves)
_flask_shim: Any = None


def _get_flask_shim():
    """Lazy-init minimal Flask app for request context."""
    global _flask_shim
    if _flask_shim is None:
        from flask import Flask
        _flask_shim = Flask(__name__)
    return _flask_shim


def _build_wsgi_environ(starlette_req: StarletteRequest, body: bytes) -> dict:
    """Convert ASGI Starlette request to WSGI environ for Flask context."""
    environ = {
        'REQUEST_METHOD': starlette_req.method,
        'SCRIPT_NAME': '',
        'PATH_INFO': str(starlette_req.url.path),
        'QUERY_STRING': str(starlette_req.url.query or ''),
        'SERVER_NAME': 'localhost',
        'SERVER_PORT': '5050',
        'SERVER_PROTOCOL': 'HTTP/1.1',
        'wsgi.input': io.BytesIO(body),
        'wsgi.errors': io.StringIO(),
        'wsgi.url_scheme': starlette_req.url.scheme or 'http',
        'CONTENT_LENGTH': str(len(body)),
    }
    for key, value in starlette_req.headers.items():
        if key.lower() == 'content-type':
            environ['CONTENT_TYPE'] = value
        elif key.lower() == 'content-length':
            environ['CONTENT_LENGTH'] = value
        else:
            environ['HTTP_' + key.upper().replace('-', '_')] = value
    return environ


async def _run_flask_handler(starlette_req: StarletteRequest, handler: Callable) -> Any:
    """Execute a Flask-style handler with proper request context."""
    from flask.ctx import RequestContext

    body = await starlette_req.body()
    environ = _build_wsgi_environ(starlette_req, body)
    ctx = RequestContext(_get_flask_shim(), environ)
    ctx.push()
    try:
        return handler()
    finally:
        ctx.pop()


def _flask_response_to_starlette(result: Any) -> Any:
    """Convert Flask-style response (jsonify/send_file/tuple) to Starlette Response."""
    status = 200
    headers: dict = {}

    # Unpack Flask tuple returns
    if isinstance(result, tuple):
        if len(result) == 2:
            result, status = result
        elif len(result) == 3:
            result, status, headers = result

    # Flask Response object (from jsonify / send_file / flask.Response)
    if hasattr(result, 'status_code') and hasattr(result, 'data') and not isinstance(result, (dict, list)):
        status = result.status_code
        if hasattr(result, 'headers'):
            headers = {k: v for k, v in result.headers.items()}

        # send_file — has filename attribute
        if hasattr(result, 'filename') and result.filename:
            from starlette.responses import FileResponse
            return FileResponse(
                result.filename,
                status_code=status,
                media_type=getattr(result, 'mimetype', 'application/octet-stream'),
            )

        # Streaming response (generator)
        resp_inner = getattr(result, 'response', None)
        if resp_inner is not None and hasattr(resp_inner, '__iter__') and not isinstance(resp_inner, (str, bytes)):
            content_type = getattr(result, 'mimetype', 'application/octet-stream')
            return StreamingResponse(resp_inner, status_code=status, media_type=content_type, headers=headers)

        # jsonify / regular Response — decode .data
        try:
            data = json.loads(result.data)
            return JSONResponse(content=data, status_code=status, headers=headers)
        except (json.JSONDecodeError, UnicodeDecodeError):
            return HTMLResponse(
                content=result.data.decode('utf-8', errors='replace'),
                status_code=status,
                headers=headers,
            )

    # Plain dict/list
    if isinstance(result, (dict, list)):
        return JSONResponse(content=result, status_code=status, headers=headers)

    if isinstance(result, str):
        return HTMLResponse(content=result, status_code=status, headers=headers)

    return JSONResponse(content=str(result), status_code=status)


class FlaskCompatApp:
    """FastAPI wrapper providing Flask-compatible .route() for plugins.

    Plugins use @app.route() decorator with `from flask import request, jsonify`
    inside handlers. This wrapper:
    1. Translates @app.route() to FastAPI api_route()
    2. Sets up Flask RequestContext so flask.request works
    3. Converts Flask responses (jsonify/send_file/tuples) to Starlette Responses
    4. Exposes .settings property mapped to app.state.settings
    """

    def __init__(self, fastapi_app):
        self._app = fastapi_app

    @property
    def settings(self) -> dict:
        """Expose settings at app.settings (Flask compat — real location is app.state.settings)."""
        return getattr(self._app.state, 'settings', {})

    def route(self, path: str, methods: list[str] | None = None):
        """Flask-compatible @app.route() decorator.

        Registers an async FastAPI endpoint that wraps the Flask-style handler
        with request context setup and response conversion.
        """
        methods = methods or ['GET']

        def decorator(func: Callable):
            async def wrapped(starlette_req: StarletteRequest):
                result = await _run_flask_handler(starlette_req, func)
                return _flask_response_to_starlette(result)

            self._app.api_route(path, methods=methods)(wrapped)
            return func

        return decorator

    def __getattr__(self, name: str):
        """Forward attribute access to underlying FastAPI app."""
        return getattr(self._app, name)


def init_plugins(app) -> None:
    """Загружает плагины и регистрирует в app.state.plugins_loaded / app.state.plugin_manager.

    Для FastAPI: оборачивает app в FlaskCompatApp, чтобы плагины могли
    использовать Flask-style @app.route() и flask.request.
    """
    global _app
    _app = app

    from plugins import PluginManager

    settings = getattr(app.state, 'settings', {}) if hasattr(app, 'state') else getattr(app, 'settings', {})
    plugins_dir = os.path.join(app.config.get('DB_DIR', '') if hasattr(app, 'config') else '', 'plugins')

    plugin_app = FlaskCompatApp(app)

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
                            instance.initialize(plugin_app)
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
