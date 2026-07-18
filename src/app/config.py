"""Настройки приложения: пути к БД, конфигам, расширения файлов.

Экспорт: _DB_PATH, _DB_DIR, SETTINGS_DIR, SETTINGS_FILE, _basedir,
         _IMAGE_EXTS, _VIDEO_EXTS, _AUDIO_EXTS, _MEDIA_EXTS,
         _AUTO_TAG_MAP, _THUMB_LARGE, _THUMB_XL, _THUMB_RATIO_LIMIT,
         META_TAGS, ASPECT_RATIO_RE, API_DELAY, UA,
         load_settings, save_settings
"""

import contextlib
import json
import os
import re
import sys

# ── Основная директория проекта ──

if getattr(sys, 'frozen', False):
    _basedir = sys._MEIPASS  # type: ignore[attr-defined]
else:
    _basedir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# ── Путь к БД ──

_DB_DIR = os.path.expanduser('~/.local/share/MediaVault')
_DB_PATH = os.path.join(_DB_DIR, 'MediaVaultDataBase.db')


def _ensure_db_dir() -> None:
    """Создаёт директорию для БД, если её нет."""
    os.makedirs(_DB_DIR, exist_ok=True)


# ── Настройки ──

SETTINGS_DIR = os.path.expanduser('~/.config/MediaVault')
SETTINGS_FILE = os.path.join(SETTINGS_DIR, 'settings.json')

# ── Мета-теги ──

META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}
ASPECT_RATIO_RE = re.compile(r'^\d+:\d+$')

API_DELAY = 1.0
UA = 'curl/8.20.0'

# ── Расширения файлов ──

_IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'}
_VIDEO_EXTS = {'.mp4', '.webm', '.mov', '.avi', '.mkv'}
_AUDIO_EXTS = {'.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac'}
_MEDIA_EXTS = _IMAGE_EXTS | _VIDEO_EXTS | _AUDIO_EXTS

_AUTO_TAG_MAP = {
    '.gif': 'gif,animated',
    '.mp4': 'video,animated', '.webm': 'video,animated', '.mov': 'video,animated',
    '.avi': 'video,animated', '.mkv': 'video,animated',
    '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.webp': 'photo', '.bmp': 'photo',
    '.mp3': 'sound', '.wav': 'sound', '.flac': 'sound', '.ogg': 'sound',
    '.m4a': 'sound', '.aac': 'sound',
}

# ── Параметры превью ──

_THUMB_LARGE = 360            # normal aspect ratio thumbnails
_THUMB_XL = 600               # extra large for panoramic / very tall images
_THUMB_RATIO_LIMIT = 21 / 9   # images beyond this ratio get cropped to 21:9 and XL size


# ── Настройки (load/save) ──

_DEFAULT_SETTINGS = {
    'media_dir': '', 'theme': 'dark', 'effects': True, 'three_bg': True,
    'cache_buster': 0, 'startup_scan_count': 0, 'startup_scan_dir': '',
    'fetch_backend': {}, 'browser_cache': 'default',
    'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
    'downloads_dir': 'Downloads', 'log_level': 'info',
}


def load_settings() -> dict:
    """Загружает настройки из файла или возвращает defaults."""
    try:
        with open(SETTINGS_FILE) as f:
            s = json.load(f)
    except Exception:
        s = dict(_DEFAULT_SETTINGS)
    s.setdefault('fetch_backend', {})
    s.setdefault('browser_cache', 'default')
    s.setdefault('three_bg', True)
    s.setdefault('gallery_dir', 'Gallery')
    s.setdefault('comics_dir', 'Comics')
    s.setdefault('downloads_dir', 'Downloads')
    s.setdefault('log_level', 'info')
    return s


def save_settings(s: dict) -> None:
    """Сохраняет настройки в файл."""
    os.makedirs(SETTINGS_DIR, exist_ok=True)
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(s, f, indent=2)
    with contextlib.suppress(OSError):
        os.chmod(SETTINGS_FILE, 0o600)
