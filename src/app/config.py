"""Настройки приложения: пути к БД, конфигам, расширения файлов.

Экспорт: _DB_PATH, _DB_DIR, SETTINGS_DIR, SETTINGS_FILE, _basedir,
         _IMAGE_EXTS, _VIDEO_EXTS, _AUDIO_EXTS, _MEDIA_EXTS,
         _AUTO_TAG_MAP, _THUMB_LARGE, _THUMB_LONG, _THUMB_RATIO_LIMIT,
         _THUMB_Q_NORMAL, _THUMB_Q_CROPPED,
         META_TAGS, ASPECT_RATIO_RE, API_DELAY, UA,
         DEFAULT_ROLE_PRESETS,
         is_restricted_path,
         safe_http_url,
         SSRFBlocked, blocked_address, resolve_public_addresses,
         PinnedAsyncTransport, pinned_transport,
         load_settings, save_settings,
         session_secret_path, load_session_secret, ensure_session_secret
"""

import asyncio
import contextlib
import ipaddress
import json
import os
import re
import secrets
import socket
import sys
import urllib.parse

import httpx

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

# Aspect-ratio auto tags exist in TWO shapes on this tree's data: the current
# `W:H` (`media_helpers.get_aspect_ratio_tag` → `2979:4096`) and the LEGACY
# `ratio:W:H`, which an earlier generation wrote into `tag_category_members` as
# `meta` (9 rows survive; zero rows of `files.tags` carry the prefix any more).
# Both are META — neither is a content tag — so ONE predicate owns the question
# and every consumer asks it instead of re-deriving the shape. Measured
# 2026-11-10: 128 distinct aspect tags across 168 rows of `files.tags`, of which
# only 5 ever got a category row (and one of those is `general`, i.e. wrong).
ASPECT_RATIO_TAG_RE = re.compile(r'^(?:ratio:)?\d+:\d+$')


def is_meta_tag(tag: str) -> bool:
    """True when the token says something ABOUT the file, not about its content.

    `photo`/`video`/`sound`/`animated`/`gif` are the named ones; the aspect-ratio
    token is derived per row from `width`/`height` and is the same class of fact.
    A UI that renders `files.tags` as chips must drop these, or ~96% of the live
    corpus shows a pointless `photo` pill (root KB, "DATA FACTS").
    """
    token = (tag or '').strip().lower()
    return token in META_TAGS or bool(ASPECT_RATIO_TAG_RE.match(token))


API_DELAY = 1.0


def _read_app_version() -> str:
    """Repo version for the outbound bot UA. Single source: pyproject [project] version."""
    try:
        import tomllib

        with open(os.path.join(_basedir, 'pyproject.toml'), 'rb') as f:
            v = tomllib.load(f).get('project', {}).get('version', '')
        return str(v) if v else 'dev'
    except Exception:
        return 'dev'


APP_VERSION = _read_app_version()
# Danbooru help:api: bot UA with app name, never impersonate another client.
UA = f'MediaVault/{APP_VERSION}'

# ── HTTP timeouts (seconds) ──
HTTP_TIMEOUT_SHORT = 10
HTTP_TIMEOUT_MEDIUM = 30
HTTP_TIMEOUT_LONG = 120
BACKEND_REQUEST_TIMEOUT = 15

# ── Outbound HTTP proxy (single global, transport-only) ──
# Booru traffic can go through the user's local proxy (e.g. Throne TUN mode
# SOCKS at 127.0.0.1:2080; Danbooru is IP-blocked without it). Resolution:
# settings `proxy_url` → env ALL_PROXY → HTTPS_PROXY → HTTP_PROXY (any case).
# Empty = direct. Localhost is always bypassed (see _ensure_no_proxy_default).
PROXY_NO_PROXY_DEFAULT = 'localhost,127.0.0.1'
_PROXY_ENV_KEYS = ('ALL_PROXY', 'HTTPS_PROXY', 'HTTP_PROXY')


def _get_env_proxy() -> str:
    """First set value of ALL_PROXY → HTTPS_PROXY → HTTP_PROXY (any case)."""
    env_lower = {k.lower(): v for k, v in os.environ.items()}
    for key in _PROXY_ENV_KEYS:
        val = (env_lower.get(key.lower()) or '').strip()
        if val:
            return val
    return ''


def _ensure_no_proxy_default() -> None:
    """Ensure loopback bypass while a proxy is active (called only then).

    httpx honors NO_PROXY/no_proxy from the environment (trust_env). Without
    an entry, localhost traffic would be pushed into the proxy and fail.
    An explicit user value in either case is respected; values never logged.
    """
    if os.environ.get('NO_PROXY') is None and os.environ.get('no_proxy') is None:
        os.environ['NO_PROXY'] = PROXY_NO_PROXY_DEFAULT
        os.environ['no_proxy'] = PROXY_NO_PROXY_DEFAULT


def resolve_proxy_url(settings: dict | None = None) -> str:
    """Resolve the outbound proxy URL: settings `proxy_url` → env → '' (direct).

    settings=None falls back to load_settings() so backend call sites without
    a settings dict stay transport-only one-liners. The URL value is never
    logged (may embed credentials) — presence-logging only at call sites.
    """
    s = settings if isinstance(settings, dict) else load_settings()
    url = str(s.get('proxy_url') or '').strip()
    if not url:
        url = _get_env_proxy()
    if url:
        _ensure_no_proxy_default()
    return url


def proxy_client_kwargs(settings: dict | None = None) -> dict:
    """httpx client kwargs carrying the resolved proxy explicitly.

    Always passes `proxy=` (+ trust_env default) so behavior never depends on
    ambient env alone. Empty config → {'proxy': None, 'trust_env': True},
    byte-identical to a bare httpx.AsyncClient().
    """
    url = resolve_proxy_url(settings)
    return {'proxy': url or None, 'trust_env': True}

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

# Плитка галереи — это CSS-бокс `colWidth × colWidth · (h/w)`. `colWidth`
# держится на лестнице плотности S/M/L = 160/220/300, а `h/w` ограничен тем же
# 21/9, что и кроп (и тем же, что пол гетThumbRatio). Значит худшая плитка по
# длинной стороне = 300 · 21/9 = 700px, и превью обязано её перекрывать по обеим
# сторонам, иначе браузер апскейлит картинку.
#
# Превью вписывается в бокс `_THUMB_LARGE × _THUMB_LONG`. Для ландшафта этот бокс
# даёт ровно прежний результат (длинная сторона 360 — бокс совпадает с аспектом
# источника), а для портрета длинная сторона растёт до 360·(h/w) и доходит до
# `_THUMB_LONG` = 840, перекрывая требуемые 700 с запасом 1.2×.
_THUMB_RATIO_LIMIT = 21 / 9             # за этой границей (по любой оси) источник кропается по центру
_THUMB_LARGE = 360                     # КОРОТКАЯ сторона; для ландшафта — длинная (как было)
_THUMB_LONG = round(_THUMB_LARGE * _THUMB_RATIO_LIMIT)   # 840 — ёмкость длинной стороны
_THUMB_Q_NORMAL = 85                   # AVIF quality, кроп не сработал
_THUMB_Q_CROPPED = 95                  # AVIF quality, сработал кроп 21/9

# ── ПРЕДВАРИТЕЛЬНО РАЗМЫТЫЙ ВАРИАНТ ПРЕВЬЮ (`/api/thumbnail?blur=`) ──
#
# Зачем сервер вообще это умеет. `filter: blur()` на медиа-боксе — это слой
# фильтра внутри анимируемого бокса, а Firefox перерастеризует такой слой КАЖДЫЙ
# кадр: тридцать плиток стоили полёту 2-4x его бюджета (замер в
# `grid-transition-config.ts` / `ui/GalleryGrid.vue`). Готовая размытая картинка —
# это обычный `<img>`: композитор двигает только `opacity`, и декодированный
# битмап бесплатен (замер: «плоская пластина с тем же рампингом» = контроль).
#
# НАБОР ЗАКРЫТ. Три радиуса в пикселях ОТДАВАЕМОГО файла; всё остальное —
# 400 `invalid_blur` в роуте. Открытый диапазон означал бы произвольное число
# строк в кэше на каждый `blur=17` и никакой защиты от перебора.
_THUMB_BLUR_RADII = (8, 16, 24)
#
# Длинная сторона блюр-файла: размытие уничтожает детали, поэтому файл сначала
# уменьшается, потом размывается, и только потом отдаётся — браузер растянет его
# на размер плитки. 320px длинной стороны в AVIF q40 — единицы килобайт, то есть
# дешевле любого несжатого рампа, который эта галерея уже пробовала.
_THUMB_BLUR_LONG = 320
_THUMB_BLUR_Q = 40

# ── Лимиты загрузки комиксов (task 21) ──

_COMICS_UPLOAD_MAX_BYTES = 20 * 1024 * 1024   # cap одного изображения (upload-file)
# Лимиты CBZ-импорта удалены 2026-11-25 вместе с мастером комиксов: endpoint
# /api/comics/import-cbz был его единственным потребителем.


# ── Настройки (load/save) ──

# W5-7 presets live here (not with the role presets below): _DEFAULT_SETTINGS copies them at import.
DEFAULT_DEVICE_DOWNLOAD_PRESET: dict[str, bool] = {
    'user': True, 'moderator': True, 'admin': True, 'god': True,
}

DEFAULT_SERVER_DOWNLOAD_ROLES: list[str] = ['moderator', 'admin', 'god']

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
    'proxy_url': '',
    # `session_https_only` здесь НЕТ намеренно: это производное от `deployment`
    # (публичная установка = Secure cookie), и дефолт выводит `load_settings`.
    # Жёсткий False в этом словаре снова сделал бы вывод неотличимым от явной
    # настройки — именно так F-9 и не срабатывал.
    # Режим развёртывания (выбирается на /setup): 'personal' | 'public' (binding run.py не меняет)
    'deployment': 'personal',
    'download_device_preset': dict(DEFAULT_DEVICE_DOWNLOAD_PRESET),
    'download_server_roles': list(DEFAULT_SERVER_DOWNLOAD_ROLES),
    # Карточка галереи по умолча БЕЗ тегов: чипы и имя видны только по наведению
    # (пользовательское решение). Ключ выбирается в тулбаре галереи, а не в
    # настройках; True = «на плитке» (видны всегда).
    'show_gallery_tags': False,
    # Стартовый пайплайн библиотеки (владелец, 2026-11-14): первый запуск
    # сканирует папку и восстанавливает комиксы из `metadata.json`; поздний
    # до-запускает незаконченную классификацию. False = только кнопками.
    # Читается ТОЛЬКО стартовым хуком (tasks/pipeline.startup) и панелью статуса.
    'pipeline_auto': True,
    # Авто-прогон SFW/NSFW классификации на старте сервера (один раз за запуск,
    # после того как сервер начал отвечать). False = только кнопкой из админки.
    # Читается ТОЛЬКО стартовым хуком (tasks/sfw_classify.maybe_autostart).
    'sfw_auto_classify': True,
    # То же для art/real-классификации (фотография vs рисунок). Отдельный ключ,
    # а не общий с SFW: это две разные модели и две разные колонки, и владелец
    # может хотеть одну без другой. Читается только
    # `tasks/content_kind_job.maybe_autostart`.
    'content_kind_auto': True,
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
    s.setdefault('proxy_url', '')
    s.setdefault('deployment', 'personal')
    # `session_https_only` — ПРОИЗВОДНОЕ от `deployment`, а не независимый ключ:
    # `setdefault(..., False)` здесь делал ветку «deployment == 'public'» в
    # `create_app` мёртвой (ключ всегда был в словаре), поэтому публичная
    # установка ехала БЕЗ `Secure`. Явно заданное значение (ручная правка
    # settings.json) перекрывает вывод.
    if 'session_https_only' not in s:
        s['session_https_only'] = s.get('deployment', 'personal') == 'public'
    s.setdefault('download_device_preset', dict(DEFAULT_DEVICE_DOWNLOAD_PRESET))
    s.setdefault('download_server_roles', list(DEFAULT_SERVER_DOWNLOAD_ROLES))
    s.setdefault('show_gallery_tags', False)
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


# ── Ключ подписи сессии ──
#
# Отдельный файл, а НЕ settings.json: настройки уезжают на страницу /settings и
# в бэкап конфига вместе с booru-ключами, а утечка подписанта сессии — это не
# «показали значение конфига», а выдали право выпустить cookie
# {"authenticated": true, "role": "god"}.


def session_secret_path() -> str:
    """Путь к файлу ключа подписи сессии (рядом с settings.json)."""
    return os.path.join(SETTINGS_DIR, 'session.key')


def load_session_secret() -> str | None:
    """Читает ключ подписи сессии из файла; None, если файла нет или он пуст."""
    try:
        with open(session_secret_path()) as f:
            value = f.read().strip()
    except OSError:
        return None
    return value or None


def ensure_session_secret() -> str:
    """Возвращает ключ подписи сессии, создавая файл при первом запуске.

    Миграция старых установок: ключ жил в settings.json (`secret_key`), откуда
    уходил в бэкап конфига и на страницу настроек. Если файла ещё нет, но ключ
    есть в настройках — переносим ЕГО (а не генерируем новый, иначе все живые
    сессии станут невалидными) и стираем из settings.json. Читает
    `settings['secret_key']` только эта функция.
    """
    secret = load_session_secret()
    if secret:
        return secret

    settings = load_settings()
    exists = bool(settings.get('secret_key'))
    secret = settings['secret_key'] if exists else secrets.token_hex(32)

    os.makedirs(SETTINGS_DIR, exist_ok=True)
    with open(session_secret_path(), 'w') as f:
        f.write(secret)
    # 0600 — best effort, ровно как у settings.json (:272-273): ФС без
    # POSIX-режимов не должна ронять старт приложения.
    with contextlib.suppress(OSError):
        os.chmod(session_secret_path(), 0o600)

    if exists:
        settings.pop('secret_key', None)
        save_settings(settings)
    return secret


# ── Утилиты путей ──

def _norm_path(path: str) -> str:
    return os.path.abspath(os.path.realpath(path))


_RESTRICTED_FOLDERS = ['nhentai', 'comics']


def is_restricted_path(path: str) -> bool:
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

    if result and not allow_restricted and is_restricted_path(result):
        return None
    return result


# ── Утилиты URL ──

_ALLOWED_URL_SCHEMES = ('http', 'https')


def safe_http_url(url: str) -> str:
    """Проверяет схему URL перед сетевым запросом и возвращает его же.

    Потребители — загрузчики моделей (`sfw_classify`, `rating_model`,
    `content_kind`): адрес собирается из констант модуля, но уходит в
    `urllib.request.urlopen`, а тот исполняет ЛЮБУЮ схему — `file:///etc/passwd`
    вернул бы содержимое локального файла в модель, `ftp://` ушёл бы по чужому
    протоколу. Поэтому до открытия соединения разрешены ровно `http`/`https`, а
    всё остальное (включая URL без схемы) — `ValueError`.

    Это НЕ SSRF-гард: приватные адреса не запрещены (зеркало модели в LAN —
    нормальный кейс), проверяется только схема.
    """
    scheme = urllib.parse.urlsplit(url).scheme.lower()
    if scheme not in _ALLOWED_URL_SCHEMES:
        raise ValueError(f'unsupported url scheme: {scheme or "(none)"}')
    return url


# ── Исходящие соединения: ОДИН резолв на соединение (SSRF / DNS rebinding) ──
#
# The boolean gate (`services.download_original._validate_download_url`) answers
# "is this URL public?" by resolving the host. The connection that follows used
# to resolve the SAME host a second time, inside httpx — so an attacker-controlled
# answer could be public on the gate's lookup and `127.0.0.1` on the socket's.
# The two lookups are now one: `PinnedAsyncTransport` resolves, validates every
# answer, and puts the validated address into the request URL itself, so httpx
# connects to a literal IP and cannot re-resolve anything. Host: and TLS SNI are
# preserved (header untouched, `sni_hostname` extension), so one name still
# answers for one origin.
#
# Why not "connect then check the peer"? httpcore only attaches
# `extensions['network_stream']` to HTTP/1.1 UPGRADE responses (websockets), so a
# general post-connect peer check is not available through httpx's public
# surface. Pinning the address is strictly stronger: the wrong host is never
# dialled at all.


class SSRFBlocked(httpx.ConnectError):
    """A URL that cannot be pinned to public addresses; raised before connecting.

    Subclasses `httpx.ConnectError` on purpose: a caller that already handles
    transport failures keeps working, and `except httpx.HTTPError` still catches
    it, while call sites that care can name the refusal precisely.
    """


def blocked_address(ip: str) -> bool:
    """True unless *ip* is a globally routable unicast address; ValueError → True.

    Решается через `is_global`, а не через перечень «плохих» флагов: перечень
    пропускал shared address space `100.64.0.0/10` (CGNAT: `is_private` = False,
    `is_global` = False), то есть `http://100.64.0.1/...` проходил гейт.
    Multicast исключён отдельно: `224.0.0.1` в Python отдаёт `is_global` = True.
    """
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return True
    return addr.is_multicast or not addr.is_global


def resolve_public_addresses(host: str, port: int | None = None) -> tuple[str, ...]:
    """Resolve *host* ONCE and return its addresses, or raise `SSRFBlocked`.

    One non-public answer marks the whole name hostile — the caller is about to
    dial one of these addresses, and which one must not be the remote answer's
    choice. `socket.getaddrinfo` is the only resolver used anywhere in this
    path, so tests that stub it (they patch the shared `socket` module) cover
    both the gate and the transport.
    """
    try:
        infos = socket.getaddrinfo(host, port or 0, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as exc:  # gaierror is an OSError
        raise SSRFBlocked(f'cannot resolve {host!r}') from exc
    addresses: list[str] = []
    for info in infos:
        address = str(info[4][0])
        if address not in addresses:
            addresses.append(address)
    if not addresses:
        raise SSRFBlocked(f'no address for {host!r}')
    for address in addresses:
        if blocked_address(address):
            raise SSRFBlocked(f'blocked address {address} for {host!r}')
    return tuple(addresses)


class PinnedAsyncTransport(httpx.AsyncHTTPTransport):
    """httpx transport that dials the address it validated, not a fresh lookup.

    Applies to every request that goes through it: the host is resolved once,
    every answer must be globally routable, and the first validated address is
    substituted into the URL. Validated addresses are tried in order (a host
    with a stale AAAA record still downloads over IPv4), and the caller-visible
    URL is restored afterwards so `response.url` and every log line keep the
    name the user asked for.

    An http(s) CONNECT proxy is the one case where the address is NOT pinned:
    httpcore builds the tunnel's TLS server name from the proxied origin
    (`_async/http_proxy.py`), so dialling an IP there breaks certificate
    verification. Such a request is still resolved and validated here, and the
    proxy then resolves the name itself — the residual race belongs to the
    proxy, and it is documented rather than hidden. SOCKS proxies DO honour
    `sni_hostname`, so they are pinned like a direct connection.
    """

    def __init__(self, *, proxy: str | None = None, **kwargs) -> None:
        super().__init__(proxy=proxy, **kwargs)
        scheme = urllib.parse.urlsplit(str(proxy or '')).scheme.lower()
        self._pin_address = scheme not in ('http', 'https')

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        port = request.url.port
        addresses = await asyncio.to_thread(resolve_public_addresses, host, port)
        if not self._pin_address:
            return await super().handle_async_request(request)

        original_url = request.url
        # A body-bearing request cannot be replayed: httpx's stream is consumed
        # by the first attempt, so only a GET/HEAD may fall through to the next
        # validated address.
        candidates = addresses if request.method in ('GET', 'HEAD') else addresses[:1]
        last_error: httpx.ConnectError | None = None
        try:
            for address in candidates:
                request.url = original_url.copy_with(host=address)
                if request.url.scheme == 'https':
                    # TLS verifies the NAME, the socket dials the ADDRESS.
                    request.extensions['sni_hostname'] = host
                try:
                    return await super().handle_async_request(request)
                except httpx.ConnectError as exc:
                    last_error = exc
        finally:
            request.url = original_url
        raise last_error or SSRFBlocked(f'no reachable address for {host!r}')


def pinned_transport(settings: dict | None = None) -> PinnedAsyncTransport:
    """`PinnedAsyncTransport` built with the project's one proxy resolution.

    Replaces `**proxy_client_kwargs(...)` at call sites that fetch a URL built
    from remote data: an explicit `transport=` wins over `proxy=`, so the proxy
    has to be handed to the transport itself for the setting to keep working.
    """
    return PinnedAsyncTransport(proxy=resolve_proxy_url(settings) or None, trust_env=True)
