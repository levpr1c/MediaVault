"""Flask app factory: create_app().

Экспорт: create_app
"""

import os
import secrets

from flask import Flask, jsonify, request, render_template

from .config import _basedir, _DB_DIR, _DB_PATH, SETTINGS_DIR, SETTINGS_FILE
from .helpers import LOG, _set_log_level, log_info, log_debug
from .database import _ensure_db_schema, get_db
from .auth import admin_required, auth_required, api_error_handler
from .i18n import inject_i18n, _t
from .plugins import init_plugins, get_plugin_site_folders
from .routes import auth_bp, admin_bp
from .routes.misc import misc_bp
from .routes.media import media_bp
from .routes.pages import pages_bp
from .routes.tags import tags_bp
from .routes.tagfetch import tagfetch_bp
from .routes.content_search import content_search
from .routes.db_mgmt import db_mgmt_bp
from .routes.dedup import dedup_bp
from .routes.comics import comics_bp

import logging


def create_app(settings: dict | None = None) -> Flask:
    """Создаёт и конфигурирует Flask-приложение MediaVault.

    Args:
        settings: dict с настройками (опционально, для тестов).

    Returns:
        Настроенное Flask-приложение.
    """
    app = Flask(
        __name__,
        template_folder=os.path.join(_basedir, 'templates'),
        static_folder=os.path.join(_basedir, 'static'),
        static_url_path='/static',
    )
    app.secret_key = secrets.token_hex(32)
    app.permanent_session_lifetime = 86400  # 24h

    logging.getLogger('werkzeug').setLevel(logging.WARNING)

    # Сохраняем пути для доступа из других модулей
    app.config['DB_DIR'] = _DB_DIR
    app.config['DB_PATH'] = _DB_PATH
    app.config['SETTINGS_DIR'] = SETTINGS_DIR
    app.config['SETTINGS_FILE'] = SETTINGS_FILE

    if settings:
        app.settings = settings
    else:
        app.settings = _load_default_settings()

    # ── Context processors ──
    app.context_processor(inject_i18n)
    app.context_processor(_inject_media_vars)

    # ── Error handlers ──
    @app.errorhandler(404)
    def handle_404(e):
        if request.path.startswith('/api/'):
            return jsonify({'error': 'not found'}), 404
        return render_template('404.html'), 404

    @app.errorhandler(500)
    def handle_500(e):
        if request.path.startswith('/api/'):
            return jsonify({'error': 'internal server error'}), 500
        return render_template('500.html'), 500

    # ── Static folders (thumbs, downloads) ──
    media_dir = app.settings.get('media_dir', '')
    if media_dir and os.path.isdir(media_dir):
        thumbs_dir = os.path.join(media_dir, 'thumbs')
        if os.path.isdir(thumbs_dir):
            app.add_url_rule(
                '/thumbs/<path:filename>',
                endpoint='thumbs',
                view_func=lambda filename: app.send_static_file(os.path.join(media_dir, 'thumbs', filename)),
            )

    # ── Инициализация плагинов ──
    init_plugins(app)

    # ── Blueprints ──
    app.register_blueprint(auth_bp)
    app.register_blueprint(admin_bp)
    app.register_blueprint(misc_bp)
    app.register_blueprint(media_bp)
    app.register_blueprint(pages_bp)
    app.register_blueprint(tags_bp)
    app.register_blueprint(tagfetch_bp)
    app.register_blueprint(content_search)
    app.register_blueprint(db_mgmt_bp)
    app.register_blueprint(dedup_bp)
    app.register_blueprint(comics_bp)

    return app


def _inject_media_vars():
    """Context processor: media_dir_exists, media_dir_empty, lang."""
    from flask import current_app

    try:
        s = current_app.settings if hasattr(current_app, 'settings') else {}
    except RuntimeError:
        s = {}

    md = s.get('media_dir', '')
    media_dir_exists = bool(md) and os.path.isdir(md)
    media_dir_empty = media_dir_exists and _is_dir_empty(md)
    lang = request.cookies.get('mediavault_lang', 'en')
    return dict(media_dir_exists=media_dir_exists, media_dir_empty=media_dir_empty, lang=lang)


def _is_dir_empty(path: str) -> bool:
    """Quick check if directory has no files at all (max depth=2)."""
    try:
        for entry in os.scandir(path):
            if entry.is_file(follow_symlinks=False) and not entry.name.startswith('.'):
                return False
            if entry.is_dir(follow_symlinks=False) and not entry.name.startswith('.'):
                for sub in os.scandir(entry.path):
                    if sub.is_file(follow_symlinks=False) and not sub.name.startswith('.'):
                        return False
        return True
    except Exception:
        return True


def _load_default_settings() -> dict:
    """Загружает настройки из файла, или возвращает defaults."""
    try:
        with open(SETTINGS_FILE) as f:
            import json
            s = json.load(f)
    except Exception:
        s = {
            'media_dir': '', 'theme': 'dark', 'effects': True, 'three_bg': True,
            'cache_buster': 0, 'startup_scan_count': 0, 'startup_scan_dir': '',
            'fetch_backend': {}, 'browser_cache': 'default',
            'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
            'downloads_dir': 'Downloads', 'log_level': 'info',
        }
    s.setdefault('fetch_backend', {})
    s.setdefault('browser_cache', 'default')
    s.setdefault('three_bg', True)
    s.setdefault('gallery_dir', 'Gallery')
    s.setdefault('comics_dir', 'Comics')
    s.setdefault('downloads_dir', 'Downloads')
    s.setdefault('log_level', 'info')
    return s
