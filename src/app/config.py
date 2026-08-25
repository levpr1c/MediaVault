"""Настройки приложения: пути к БД, конфигам, расширения файлов.

Экспорт: _DB_PATH, _DB_DIR, SETTINGS_DIR, SETTINGS_FILE, _basedir,
         _IMAGE_EXTS, _VIDEO_EXTS, _AUDIO_EXTS, _MEDIA_EXTS,
         _AUTO_TAG_MAP, _THUMB_LARGE, _THUMB_XL, _THUMB_RATIO_LIMIT,
         META_TAGS, ASPECT_RATIO_RE, API_DELAY, UA,
         DEFAULT_ROLE_PRESETS,
         load_settings, save_settings
"""

import contextlib
import hashlib
import json
import os
import re
import sys

from PIL import Image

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

# ── HTTP timeouts (seconds) ──
HTTP_TIMEOUT_SHORT = 10
HTTP_TIMEOUT_MEDIUM = 30
HTTP_TIMEOUT_LONG = 120
BACKEND_REQUEST_TIMEOUT = 15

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

# ── Лимиты загрузки комиксов (task 21) ──

_COMICS_UPLOAD_MAX_BYTES = 20 * 1024 * 1024   # cap одного изображения (upload-file)
_CBZ_MAX_ENTRIES = 500                        # максимум записей в архиве
_CBZ_MAX_TOTAL_BYTES = 200 * 1024 * 1024      # суммарный uncompressed-размер архива
_CBZ_MAX_ENTRY_BYTES = 20 * 1024 * 1024       # uncompressed-размер одной записи


# ── Настройки (load/save) ──

_DEFAULT_SETTINGS = {
    'media_dir': '', 'theme': 'dark', 'effects': True, 'three_bg': True,
    'effects_level': 3,
    'cache_buster': 0, 'startup_scan_count': 0, 'startup_scan_dir': '',
    'fetch_backend': {}, 'browser_cache': 'default',
    'gallery_dir': 'Gallery', 'comics_dir': 'Comics',
    'downloads_dir': 'Downloads', 'log_level': 'info',
    'prefetch_jr_gallery': True,
    'metrics_snapshot_interval_sec': 300, 'metrics_retention_days': 7,
    'metrics_token': '',
    'session_https_only': False,
    # Режим развёртывания (выбирается на /setup): 'personal' | 'public' (binding run.py не меняет)
    'deployment': 'personal',
}

# ── Пресеты ролей по умолчанию ─────────────────────────────────────────

DEFAULT_ROLE_PRESETS: dict[str, list[str]] = {
    'god': ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'],
    'admin': ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download', 'admin'],
    'moderator': ['view', 'comics', 'search', 'settings', 'tag', 'comics-edit', 'download'],
    'user': ['view', 'comics', 'search', 'settings'],
}


_settings_cache: dict | None = None
_settings_cache_mtime: float = 0.0
_settings_cache_time: float = 0.0
_SETTINGS_CACHE_TTL: float = 5.0


def load_settings() -> dict:
    """Загружает настройки из файла или возвращает defaults."""
    global _settings_cache, _settings_cache_mtime, _settings_cache_time  # noqa: PLW0603

    import time as _time

    now = _time.monotonic()
    try:
        current_mtime = os.path.getmtime(SETTINGS_FILE)
    except OSError:
        current_mtime = 0.0

    if _settings_cache is not None and current_mtime == _settings_cache_mtime and (now - _settings_cache_time) < _SETTINGS_CACHE_TTL:
        return dict(_settings_cache)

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
    s.setdefault('prefetch_jr_gallery', True)
    s.setdefault('metrics_snapshot_interval_sec', 300)
    s.setdefault('metrics_retention_days', 7)
    s.setdefault('metrics_token', '')
    s.setdefault('session_https_only', False)
    s.setdefault('deployment', 'personal')
    s.setdefault('effects_level',
                 1 if s.get('effects') is False
                 else 2 if s.get('three_bg') is False
                 else 3)

    _settings_cache = dict(s)
    _settings_cache_mtime = current_mtime
    _settings_cache_time = now
    return s


def save_settings(s: dict) -> None:
    """Сохраняет настройки в файл."""
    global _settings_cache, _settings_cache_mtime, _settings_cache_time  # noqa: PLW0603
    os.makedirs(SETTINGS_DIR, exist_ok=True)
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(s, f, indent=2)
    with contextlib.suppress(OSError):
        os.chmod(SETTINGS_FILE, 0o600)
    _settings_cache = None


# ── Утилиты путей ──

def _norm_path(path: str) -> str:
    return os.path.abspath(os.path.realpath(path))


_RESTRICTED_FOLDERS = ['nhentai', 'comics']


def _is_restricted_path(path: str) -> bool:
    parts = path.replace('\\', '/').lower().split('/')
    return any(folder in parts for folder in _RESTRICTED_FOLDERS)


def _safe_media_path(requested_path: str, settings: dict | None = None, allow_restricted: bool = False, allowed_roots: list[str] | None = None) -> str | None:
    """Resolve a path (relative or absolute) to an existing file within allowed roots.

    Security: only paths contained within computed roots (media_dir, downloads_dir,
    and optionally allowed_roots) are accepted. Empty media_dir + empty downloads_dir
    means no roots → no path resolves (closes C2a arbitrary file READ and C2c fileinfo leak).
    """
    if settings is None:
        settings = load_settings()

    # Compute allowed roots
    roots: list[str] = []
    media_dir = settings.get('media_dir', '')
    if media_dir:
        roots.append(_norm_path(media_dir))
    downloads_dir = settings.get('downloads_dir', '')
    if downloads_dir:
        if os.path.isabs(downloads_dir):
            roots.append(_norm_path(downloads_dir))
        elif media_dir:
            roots.append(_norm_path(os.path.join(media_dir, downloads_dir)))
    if allowed_roots:
        for r in allowed_roots:
            if r:
                roots.append(_norm_path(r))
    # Deduplicate preserving order
    seen: set[str] = set()
    unique_roots: list[str] = []
    for r in roots:
        if r not in seen:
            seen.add(r)
            unique_roots.append(r)
    roots = unique_roots

    def _is_contained(path: str) -> bool:
        """Check if path is strictly inside at least one root."""
        return any(path.startswith(root.rstrip('/') + '/') for root in roots)

    result = None
    if os.path.isabs(requested_path):
        c = _norm_path(requested_path)
        if os.path.exists(c) and _is_contained(c):
            result = c
    else:
        # Relative path: try resolving from each root
        for root in roots:
            parts = requested_path.replace('\\', '/').split('/')
            for i in range(len(parts) + 1):
                suffix = '/'.join(parts[i:])
                if not suffix:
                    continue
                candidate = _norm_path(os.path.join(root, suffix))
                if os.path.exists(candidate) and candidate.startswith(root.rstrip('/') + '/'):
                    result = candidate
                    break
            if result:
                break

    if result and not allow_restricted and _is_restricted_path(result):
        return None
    return result


# ── Типы файлов и размеры ──

def _get_file_type(ext: str) -> str:
    """Returns 'image', 'video', 'audio', or 'other' based on file extension."""
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'


def _get_image_dimensions(filepath: str) -> tuple[int, int]:
    """Returns (width, height) tuple or (0, 0) for non-image files."""
    try:
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0


# ── Хеширование ──

def compute_md5(filepath: str) -> str:
    h = hashlib.md5()
    with open(filepath, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def _md5_from_filename(filename: str) -> str | None:
    """Extract MD5 hash from filename if it starts with a 32-char hex string."""
    m = re.match(r'^([0-9a-fA-F]{32})', filename)
    return m.group(1).lower() if m else None
