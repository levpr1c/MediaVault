#!/usr/bin/env python3
"""
tagfetch web — standalone Flask app for fetching tags from boorus.
Design matches MediaVault (index.html) dark/light theme.
"""

import hashlib, io, json, logging, logging.handlers, math, os, re, secrets, shutil, sqlite3, subprocess, sys, time, threading, urllib.parse
from functools import wraps
from types import SimpleNamespace

import requests
from flask import Flask, jsonify, render_template, request, send_file, abort, Response, stream_with_context, redirect, session
from PIL import Image
from werkzeug.security import generate_password_hash, check_password_hash
from werkzeug.exceptions import HTTPException

import credential_store
from backends import fetch_tags, get_backend

# ── Логирование ──
LOG = logging.getLogger('mediavault')
_LOG_FORMAT = logging.Formatter('%(asctime)s [MV] [%(levelname)s] %(message)s', datefmt='%H:%M:%S')
_LOG_SH = logging.StreamHandler(sys.stdout)
_LOG_SH.setFormatter(_LOG_FORMAT)
LOG.addHandler(_LOG_SH)

try:
    _LOG_FH = logging.handlers.RotatingFileHandler(
        os.path.join(os.path.expanduser('~/.local/share/MediaVault'), 'mediavault.log'),
        maxBytes=5*1024*1024, backupCount=3
    )
    _LOG_FH.setFormatter(_LOG_FORMAT)
    LOG.addHandler(_LOG_FH)
except Exception:
    pass  # file logging is optional

LOG_LEVEL = 'info'  # 'info' | 'warning' | 'debug'

_ANSI_RESET = '\033[0m'
_ANSI_GREEN = '\033[92m'
_ANSI_RED = '\033[91m'
_ANSI_YELLOW = '\033[93m'
_ANSI_CYAN = '\033[96m'

# Устанавливает уровень логирования
def _set_log_level(level):
    global LOG_LEVEL
    if level not in ('info', 'warning', 'debug'):
        level = 'info'
    LOG_LEVEL = level
    LOG.setLevel({
        'info': logging.INFO,
        'warning': logging.WARNING,
        'debug': logging.DEBUG
    }[level])

# Логирует отладочное сообщение (только в режиме debug)
def log_debug(msg, *args):
    if LOG_LEVEL == 'debug':
        LOG.debug(msg, *args)

def log_debug_green(msg, *args):
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_GREEN + msg + _ANSI_RESET, *args)

def log_debug_red(msg, *args):
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_RED + msg + _ANSI_RESET, *args)

# Логирует информационное сообщение
def log_info(msg, *args):
    LOG.info(msg, *args)

def log_info_green(msg, *args):
    LOG.info(_ANSI_GREEN + msg + _ANSI_RESET, *args)

def log_info_red(msg, *args):
    LOG.info(_ANSI_RED + msg + _ANSI_RESET, *args)

def log_info_cyan(msg, *args):
    LOG.info(_ANSI_CYAN + msg + _ANSI_RESET, *args)

def log_info_yellow(msg, *args):
    LOG.info(_ANSI_YELLOW + msg + _ANSI_RESET, *args)

# Логирует сообщение об ошибке
def log_error(msg, *args):
    LOG.error(msg, *args)

def log_warning(msg, *args):
    LOG.warning(msg, *args)

def log_request(method, path, query, status):
    full = path + ('?' + query if query else '')
    if status < 300:
        log_debug_green('%s %s → %d', method, full, status)
    elif status < 400:
        log_debug_cyan('%s %s → %d', method, full, status)
    elif status < 500:
        log_debug_yellow('%s %s → %d', method, full, status)
    else:
        log_debug_red('%s %s → %d', method, full, status)

def log_debug_cyan(msg, *args):
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_CYAN + msg + _ANSI_RESET, *args)

def log_debug_yellow(msg, *args):
    if LOG_LEVEL == 'debug':
        LOG.debug(_ANSI_YELLOW + msg + _ANSI_RESET, *args)

# Флаг сканирования + блокировка — предотвращает конкурентные сканы
_scan_lock = threading.Lock()
_scan_in_progress = False

# Прогресс сканирования папок (читается из /api/admin/scan-progress)
_scan_progress_lock = threading.Lock()
_scan_progress = {
    'status': 'idle',       # idle | scanning | done | error
    'current_folder': '',
    'type': '',
    'total_folders': 0,
    'folders_done': 0,
    'error': ''
}

# Прогресс поиска оригиналов (find-originals background task)
_find_originals_progress = {}
_find_originals_task_counter = 0
_find_originals_lock = threading.Lock()

# ── Путь к БД (всегда в скрытой папке) ──

_DB_DIR = os.path.expanduser('~/.local/share/MediaVault')
_DB_PATH = os.path.join(_DB_DIR, 'MediaVaultDataBase.db')

# Создаёт директорию для БД, если её нет
def _ensure_db_dir():
    os.makedirs(_DB_DIR, exist_ok=True)

# Meta tags that should not be counted as fetched tags
META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}
ASPECT_RATIO_RE = re.compile(r'^\d+:\d+$')

# Проверяет, есть ли в строке тегов хотя бы один не-мета-тег
# (не photo/video/animated/gif/sound и не соотношение сторон)
def _has_non_meta_tags(tag_str):
    """Return True if tag_str contains any tag not in META_TAGS and not an aspect-ratio auto-tag."""
    return any(
        t.strip() and t.strip() not in META_TAGS and not ASPECT_RATIO_RE.match(t.strip())
        for t in tag_str.split(',')
    )

API_DELAY = 1.0

def _check_internet():
    """Quick internet connectivity check — tries Rule34 and Danbooru APIs with short timeout."""
    for url in ('https://rule34.xxx/', 'https://danbooru.donmai.us/'):
        try:
            r = requests.get(url, timeout=3)
            if r.status_code < 500:
                return True
        except Exception:
            continue
    return False
UA = 'curl/8.20.0'

if getattr(sys, 'frozen', False):
    _basedir = sys._MEIPASS
else:
    _basedir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SETTINGS_DIR = os.path.expanduser('~/.config/MediaVault')
SETTINGS_FILE = os.path.join(SETTINGS_DIR, 'settings.json')

app = Flask(__name__,
    template_folder=os.path.join(_basedir, 'templates'),
    static_folder=os.path.join(_basedir, 'static'),
    static_url_path='/static')
app.secret_key = secrets.token_hex(32)  # overridden from settings on startup

logging.getLogger('werkzeug').setLevel(logging.WARNING)

_credential_store: credential_store.KeyringStore | None = None
_thumb_regen_progress = {'running': False, 'current': 0, 'total': 0, 'skipped': 0, 'mode': ''}
_thumb_regen_cancel = False

def init_credential_store():
    global _credential_store
    _credential_store = credential_store.init_credential_store()
app.permanent_session_lifetime = 86400  # 24h

_has_users_cached = None  # None=unchecked, True/False=has users

def _has_users():
    global _has_users_cached
    if _has_users_cached is None:
        try:
            db = _db_conn()
            row = db.execute('SELECT COUNT(*) FROM users').fetchone()
            _has_users_cached = bool(row and row[0] > 0)
            db.close()
        except Exception:
            return False
    return bool(_has_users_cached)

def _invalidate_users_cache():
    global _has_users_cached
    _has_users_cached = None

# ── Background download manager ──
_download_tasks = {}
_download_tasks_lock = threading.Lock()

def _start_background_task(task_type, fn, *args, **kwargs):
    task_id = secrets.token_hex(8)
    with _download_tasks_lock:
        _download_tasks[task_id] = {
            'type': task_type, 'status': 'running',
            'progress': 0, 'total': 0, 'errors': 0,
            'message': '', 'result_data': None
        }
    log_info('[BgTask] start task_id=%s type=%s fn=%s', task_id, task_type, fn.__name__)
    def _run():
        try:
            result = fn(*args, **kwargs)
            if isinstance(result, tuple):
                result = result[0]
            with _download_tasks_lock:
                t = _download_tasks[task_id]
                t['status'] = 'completed'
                t['result_data'] = result if isinstance(result, dict) else None
            log_info('[BgTask] completed task_id=%s type=%s', task_id, task_type)
        except Exception as e:
            with _download_tasks_lock:
                t = _download_tasks.get(task_id, {})
                t['status'] = 'failed'
                t['message'] = str(e)
            log_error('[BgTask] FAILED task_id=%s type=%s: %s', task_id, task_type, e)
    threading.Thread(target=_run, daemon=True).start()
    return task_id


# ── Plugin helpers (generic, no hardcoded plugin names) ──

def _get_plugin_for_site(site_name):
    loaded_plugins = app.extensions.get('plugins_loaded', {})
    pm = app.extensions.get('plugin_manager')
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


def _get_plugin_download_folder(site_name):
    """Get download subfolder name for a plugin site (e.g. 'HentaiChan')."""
    _, instance = _get_plugin_for_site(site_name)
    if instance:
        try:
            return instance.get_metadata().get('download_folder', '') or ''
        except Exception:
            pass
    return ''


def _get_plugin_site_folders():
    """Build dict {site_name: download_folder} from all loaded plugins with download_folder set."""
    result = {}
    loaded_plugins = app.extensions.get('plugins_loaded', {})
    for pname, instance in loaded_plugins.items():
        try:
            meta = instance.get_metadata()
            dl_folder = meta.get('download_folder', '')
            if dl_folder:
                for site in meta.get('search_sites', []):
                    result[site] = dl_folder
        except Exception:
            continue
    return result


# ── i18n ──
LOCALE = {
    'en': {
        'adminSettings': 'Administration & Settings',
        'adminDesc': 'Configure settings and manage access',
        'tfFilterAll': 'All',
        'tfFilterNoTags': 'Untagged',
        'tfFilterFound': 'Found',
        'tfFilterNotFound': 'Not found',
        'tfFilterInDb': 'In DB',
        'tfLocal': 'Local',
        'tfNotFetched': 'Not fetched',
        'tfNoFile': 'No file selected',
        'tfFetchTags': 'Fetch Tags',
        'tfFetchAll': 'Fetch All',
        'tfClearCache': 'Clear cache',
        'tfSaveAll': 'Save All',
        'tfStartAuto': '▶ Start Auto Scan',
        'tfReady': 'Ready',
        'tfSaveEarly': '💾 Save Early',
        'tfScrollOn': '⬇ Scroll: On',
        'tfScanning': 'Scanning cache…',
        'settings': 'Settings',
        'settingsAppearance': 'Appearance',
        'settingsApiCreds': '🔑 API Credentials',
        'settingsMediaPath': 'Media directory',
        'settingsScan': 'Scan Folder',
        'settingsSystemDialog': 'Browse…',
        'settingsDb': '🗄️ Database',
        'settingsSaveStart': '💾 Save & Start',
        'settingsSelectFolder': 'Select folder',
        'settingsCleared': '✅ Cleared',
        'settingsRunning': '⏳ Running…',
        'settingsSkipped': 'skipped',
        'settingsProcessed': 'processed',
        'settingsGenerated': 'generated',
        'settingsFailed': 'failed',
        'settingsCancelling': '⏳ Cancelling…',
        'settingsClearCache': '🗑️ Clear thumbnail cache',
        'settingsRegenThumbnails': '🔄 Regenerate all thumbnails',
        'settingsRegenMissing': '🔧 Generate missing thumbnails',
        'secConfirmClearThumb': '⚠️ Clear ALL cached thumbnails? They will be regenerated on demand.',
        'secConfirmRegenThumb': '⚠️ Regenerate ALL thumbnails now? This may take a while.',
        'secConfirmClearBrowser': '⚠️ Clear browser cache? All clients will reload thumbnails and media on next visit.',
        'secConfirmClearTag': '⚠️ Clear tag cache for all files? Tags will need to be re-fetched.',
        'secConfirmDedup': '⚠️ Deduplicate database? Duplicate file entries will be removed.',
        'findDuplicates': '🔍 Find Duplicates',
        'findDuplicatesDesc': 'Find duplicate files by visual hash, cross-folder, and name patterns.',
        'findDuplicatesRunning': 'Finding duplicates...',
        'noDuplicates': 'No duplicates found',
        'duplicatesFound': 'Duplicate groups found:',
        'duplicatesReview': 'Review Duplicates',
        'remDupSelected': 'Remove selected',
        'rehashBtn': '🧮 Compute hashes',
        'rehashDesc': 'Compute perceptual hashes for existing files (needed for duplicate detection).',
        'rehashRunning': 'Computing hashes...',
        'close': 'Close',
        'files': 'files',
        'secConfirmClearDb': '⚠️ Clear ALL files from database? This will remove all scanned files.',
        'settingsClearBrowserCache': '🧹 Clear browser cache',
        'settingsClearBrowserCacheDesc': 'Increment cache buster — forces browsers to refetch thumbnails and media.',
        'settingsError': '❌ Error',
        'settingsBrowserCache': 'Browser Cache',
        'settingsBrowserCacheDefault': 'Default (24h)',
        'settingsBrowserCacheReduced': 'Reduced (1h)',
        'settingsBrowserCacheNoCache': 'No cache',
        'secPassword': 'Password',
        'secUsername': 'Username',
        'secNewPassword': 'New Password',
        'secPwTooShort': 'Password too short (min 4)',
        'secPwSet': 'Password set',
        'secConfirmClearAll': '⚠️ Delete ALL data? Tags, categories, files, thumbs — everything except users and comics.',
        'secUserReq': 'Username required, password min 4 chars',
        'secRole': 'Role',
        'mvHeader': 'MEDIAVAULT',
        'mvSearchPlaceholder': 'Search...',
        'mvSearchByTag': 'Search by tag',
        'mvToggleSidebar': 'Sidebar',
        'mvPopularTags': 'Popular Tags',
        'mvManageTags': 'Manage',
        'mvCategorized': 'Categories',
        'mvGroupColors': '🎨 Group Colors',
        'mvPageSize': 'Pg:',
        'mvNoFiles': 'No files loaded',
        'mvNoFilesDesc': 'Import a database to get started, or use Tagfetch to fetch tags first',
        'mvBulkAdd': '+ Add',
        'mvCatModalTitle': '🎨 Tag Categories',
        'mvCatModalClose': '✕ Close',
        'mvCatModalNew': 'New category...',
        'mvCatModalAssign': 'Assign tag...',
        'mvCatModalNoTags': 'No tags',
        'mvCatModalNoCats': 'No categories yet',
        'mvCatModalFailed': 'Failed to load',
        'welcome': 'Welcome to MediaVault',
        'welcomeDesc': 'Import a database or use Tagfetch to get started',
        'noFiles': 'No media files found',
        'addTag': 'Add tag...',
        'logout': 'Logout',
        'bulkTag': '➕ Add to files',
        'bulkTagExit': '✕ Exit',
        'selected': '{n} selected',
        'svLoading': 'Loading...',
        'svTapForTags': 'Tap image to show tags',
        'svNoTags': 'No tags yet',
        'home': 'Home',
        'mvGallery': 'Gallery',
        'mvComics': 'Comics',
        'mvDesc': 'Browse and explore your media library',
        'homeSearchFiles': 'Search Files',
        'navMediaVault': 'MediaVault',
        'navSearch': 'Search',
        'navEditor': 'Editor',
        'navAdmin': 'Admin',
        'navGroups': 'Groups',
        'contentSearch': 'Content Search',
        'contentSearchPlaceholder': 'Search all sites by tag…',
        'contentSearchPageSize': 'Page:',
        'contentSearchBtn': 'Search',
        'contentSearchNoResults': 'No results found',
        'contentSearchError': 'Search failed',
        'contentSearchSource': 'Source',
        'contentSearchSelectSource': 'Select at least one source',
        'contentSearchAiFilter': 'Hide AI',
        'contentSearchStorageEmpty': 'Storage appears empty — your drive may not be mounted',
        'storageEmptyVaultLocked': 'Your Cryptomator vault is not decrypted — mount is empty',
        'contentSearchDownload': 'Download from {site}',
        'contentSearchViewComics': 'View Comics',
        'downloadStarted': 'Download started',
        'downloadRunning': 'Downloading… {p}/{t}',
        'downloadCompleted': 'Download complete ({count} files)',
        'downloadFailed': 'Download failed',
        'downloadExists': 'This manga was already downloaded.',
        'downloadOverwrite': 'Download again? Existing files will be replaced.',
        'downloadCancelled': 'Download cancelled',
        'contentSearchNhWarning': 'NHentai API key is not configured — search may fail.',
        'settingsDownloadsDir': 'Downloads folder',
        'settingsCreateFolders': 'Create folders',
        'settingsCreateFoldersDone': 'Folders created',
        'settingsFoldersExist': 'Already exist',
        'settingsFolder': 'Folder',
        'settingsMountOk': 'Storage is ready',
        'settingsMountFail': 'Storage is empty or not mounted',
        'settingsDefaultFolderFilter': 'Default folder filter',
        'settingsFolderFilterDesc': 'Choose which folders to show by default in the gallery. Uncheck all for All.',
        # ── Home page ──
        'cmHeader': 'CONTENT MANAGEMENT',
        'cmDesc': 'Manage tags, categories, and comics',
        'autoFetch': 'Auto',
        'autoFetchComics': 'Auto Comics Fetch',
        'enrichMetadata': 'Enrich Metadata',
        'manualFetch': 'Manual',
        'comicsEditor': 'Comics Editor',
        'comicsTags': 'Comics Tags',
        'cmSectionTagfetch': 'TAGFETCH',
        'cmSectionTags': 'TAGS',
        'cmSectionComics': 'COMICS',
        'cmSectionSearch': 'SEARCH',
        'navImages': 'Images',
        'tags': 'TAGS',

        'sortByName': 'By name',
        'sortByNewest': 'Newest',
        'sortByOldest': 'Oldest',
        'sortByNameTitle': 'Sort by name',
        'popularTags': 'Popular Tags',
        'preview': 'Preview',
        'previewComic': 'Preview',
        'createComic': 'Create comic',
        'showPreview': 'Show preview',
        'openInViewer': 'Open in viewer',
        'unsavedConfirm': 'You have unsaved changes. Continue?',
        'cancel': 'Cancel',
        'cancelled': 'Cancelled',
        'comicNamePlaceholder': 'Comic title',
        'searchFiles': 'Search files…',
        'searchComics': 'Search comics…',
        'comics': 'Comics',
        'exportMetadata': 'Export metadata',
        'importMetadata': 'Import metadata',
        'metadataExported': 'Metadata exported',
        'metadataImported': 'Metadata imported',
        'exportFailed': 'Export failed',
        'importFailed': 'Import failed',
        'manage': 'Manage',
        'groups': 'Groups',
        'comicsTags': 'Comics Tags',
        'singlePage': 'Single page',
        'spread': 'Spread',
        'scrollMode': 'Scroll',
        'prevPage': 'Previous',
        'nextPage': 'Next',
        'delete': 'Delete',
        'comicPagesLabel': 'Pages',
        'save': 'Save',
        'mediaDirEmpty': 'Media directory is empty',
        'secLoginTitle': '🔐 MediaVault',
        'secLoginDesc': 'Sign in to your account',
        'secSignIn': 'Sign In',
        # ── Account page ──
        'accountSettings': 'Account Settings',
        'accountChangeUsername': 'Change Username',
        'effectsTitle': 'Visual Effects',
        'effectsDescription': 'Blur, animations and transitions',
        'effectsOn': 'Effects ON',
        'effectsOff': 'Effects OFF',
        'accountCurrentPassword': 'Current Password',
        'accountConfirmPassword': 'Confirm Password',
        # ── Admin panel ──
        'adminPanel': 'Admin Panel',
        'navUsers': 'Users',
        'navDatabase': 'Database',
        'navApiKeys': 'API Keys',
        'navDashboard': 'Statistics',
        'dashboardFilesTotal': 'Files Total',
        'dashboardComicsTotal': 'Comics Total',
        'dashboardDbSize': 'DB Size',
        'dashboardTagged': 'Tagged',
        'dashboardAutoTagged': 'Auto-tagged',
        'dashboardUntagged': 'Untagged',
        'dashboardTaggedTitle': 'Tags',
        'dashboardByType': 'Files by Type',
        'dashboardSources': 'Sources',
        'navPlugins': 'Plugins',
        'pluginsEnabled': 'Enabled',
        'pluginsDisabled': 'Disabled',
        'pluginsNone': 'No plugins found',
        'pluginsRestartNote': 'Changes take effect after server restart.',
        'sourceRule34': 'Rule34',
        'sourceDanbooru': 'Danbooru',
        'sourceNHentai': 'NHentai',
        'sourceLocal': 'Local',
        'dashboardByDate': 'Files by Date',
        'dashboardRecent': 'Recent Activity',
        'dashboardFile': 'File',
        'dashboardDate': 'Date',
        'dashboardType': 'Type',
        'dashboardImage': 'Image',
        'dashboardVideo': 'Video',
        'dashboardAudio': 'Audio',
        'dashboardOther': 'Other',
        'dashboardFiles': 'Files Count',
        'noData': 'No data',
        'navTags': 'Tags',
        'navFiles': 'Files',
        'tagsManage': 'Tags Manage',
        'tagsGroup': 'Tags Groups',
        'userAddBtn': 'Add User',
        'userSetPasswordBtn': 'Set Password',
        'userRoleAdmin': 'Admin',
        'userRoleUser': 'User',
        'noUsers': 'No users yet',
        'you': 'you',
        'actions': 'Actions',
        'lastAdminWarning': 'Cannot delete the last admin',
        'sectionCredential': 'Credential Backend',
        'sectionDatabase': 'Database Tools',
        'credBackendDesc': 'Where API keys are stored',
        'credStatus': 'Active backend',
        'credKeyring': 'Keyring',
        'secKeyring': 'Stored in GNOME Keyring',
        'credPlainText': 'Plain Text',
        'secPlainText': 'Stored in settings file',
        'adminGalleryDir': 'Gallery folder',
        'adminComicsDir': 'Comics folder',
        'sectionFolders': 'Folder Settings',
        'backendApiRaw': 'API Raw',
        'backendGallerydl': 'Gallery-DL (universal)',
        'backendType': 'Backend',
        'siteRule34': 'Rule34',
        'siteDanbooru': 'Danbooru',
        'siteNhentai': 'NHentai',
        'siteEhentai': 'E-Hentai',
        'siteKemono': 'Kemono',
        'siteCoomer': 'Coomer',
        'categoryNewName': 'New category name',
        'tagBulkDeleteConfirm': 'Delete all categories and tags?',
        'toAllMedia': 'to all media',
        # ── Unique keys from removed duplicate block ──
        'loading': 'Loading…',
        'loadingError': 'Loading error',
        'tagSearchPlaceholder': 'Search tags…',
        'tagBulkDelete': 'Delete selected',
        'alreadyExists': 'Already exists',
        'addCategory': 'Add Category',
        'comicCreated': 'Comic created',
        'confirmDelete': 'Confirm delete?',
        'added': 'Added',
        'deleted': 'Deleted',
        'updated': 'Updated',
        'created': 'Created',
        'comicsEmpty': 'No comics yet',
        'comicsName': 'Name',
        'langToggle': 'Switch language',
        'themeToggle': 'Switch theme',
        'uncategorized': 'Uncategorized',
        # ── Settings page ──
        'exportDb': 'Export DB',
        'dbImport': 'Import DB',
        'cleanThumbCache': 'Clean Thumbnail Cache',
        'regenAllThumbs': 'Regenerate All Thumbnails',
        'genMissingThumbs': 'Generate Missing',
        'settingsCleanDuplicates': 'Clean Duplicates',
        'settingsCleanTagCache': 'Clean Tag Cache',
        'settingsCleanDb': 'Clean Database',
        'settingsCleanAll': 'Clean All',
        'similarTo': 'Similar to',
        'similarBtn': 'Similar',
        'allFiles': 'All files',
        'noResults': 'No results',
        'filesWithoutTags': 'Files Without Tags',
        'filesWithoutTagsTitle': 'Files Without Real Tags',
        'totalFilesWithoutTags': 'Total: {n} files',
        'allFilesHaveTags': 'All files have tags',
        'findOriginals': 'Sample → Original (r34)',
        'findOriginalsDesc': 'Replace sample files with originals and tags from booru APIs',
        'findOriginalsRunning': 'Searching for originals...',
        'findOriginalsFound': 'Found {n} original(s)',
        'downloadOriginal': 'Download \u0026 Tag',
        'downloadOriginalDone': 'Downloaded and tagged',
        'noOriginalsFound': 'No originals found',
        'replaceAll': 'Replace All',
        'replaceAllDone': 'All originals replaced',
        'autoScroll': 'Auto-scroll',
        'autoScrollOn': 'Auto-scroll enabled',
        'autoScrollOff': 'Auto-scroll disabled',
        'findOriginalsError': 'Failed to find originals',
        'fullRescan': 'Full Rescan',
        'fullRescanDesc': 'Rescan entire media directory preserving existing tags',
    },
    'ru': {
        'adminSettings': 'Администрирование и настройки',
        'adminDesc': 'Настройки и управление доступом',
        'tfFilterAll': 'Все',
        'tfFilterNoTags': 'Без тегов',
        'tfFilterFound': 'Найдено',
        'tfFilterNotFound': 'Не найдено',
        'tfFilterInDb': 'В БД',
        'tfLocal': 'Локальный',
        'tfNotFetched': 'Не получено',
        'tfNoFile': 'Файл не выбран',
        'tfFetchTags': 'Получить теги',
        'tfFetchAll': 'Получить всё',
        'tfClearCache': 'Очистить кэш',
        'tfSaveAll': 'Сохранить всё',
        'tfStartAuto': '▶ Начать автосканирование',
        'tfReady': 'Готов',
        'tfSaveEarly': '💾 Сохранить досрочно',
        'tfScrollOn': '⬇ Прокрутка: Вкл',
        'tfScanning': 'Сканирование кэша…',
        'settings': 'Настройки',
        'settingsAppearance': 'Внешний вид',
        'settingsApiCreds': '🔑 API доступа',
        'settingsMediaPath': '/путь/к/медиа',
        'settingsScan': 'Сканировать папку',
        'settingsSystemDialog': '🖥️ Системный диалог',
        'settingsDb': '🗄️ База данных',
        'settingsSaveStart': '💾 Сохранить',
        'settingsSelectFolder': 'Выбор папки',
        'settingsCleared': '✅ Очищено',
        'settingsRunning': '⏳ Выполняется…',
        'settingsSkipped': 'пропущено',
        'settingsProcessed': 'обработано',
        'settingsGenerated': 'сгенерировано',
        'settingsFailed': 'ошибок',
        'settingsCancelling': '⏳ Отмена…',
        'settingsClearCache': '🗑️ Очистить кэш превью',
        'settingsRegenThumbnails': '🔄 Перегенерировать все превью',
        'settingsRegenMissing': '🔧 Сгенерировать недостающие',
        'secConfirmClearThumb': '⚠️ Очистить ВСЕ кэшированные превью? Они будут перегенерированы при просмотре.',
        'secConfirmRegenThumb': '⚠️ Перегенерировать ВСЕ превью сейчас? Это может занять некоторое время.',
        'secConfirmClearBrowser': '⚠️ Сбросить кэш браузера? Все клиенты перезагрузят превью и медиа при следующем визите.',
        'secConfirmClearTag': '⚠️ Очистить кэш тегов для всех файлов? Теги нужно будет получить заново.',
        'secConfirmDedup': '⚠️ Дедуплицировать базу данных? Дублирующиеся записи будут удалены.',
        'findDuplicates': '🔍 Найти дубликаты',
        'findDuplicatesDesc': 'Поиск дублирующихся файлов по визуальному хэшу, разным папкам и именам.',
        'findDuplicatesRunning': 'Поиск дубликатов...',
        'noDuplicates': 'Дубликаты не найдены',
        'duplicatesFound': 'Найдено групп дубликатов:',
        'duplicatesReview': 'Просмотр дубликатов',
        'remDupSelected': 'Удалить выбранные',
        'rehashBtn': '🧮 Вычислить хэши',
        'rehashDesc': 'Вычислить перцептуальные хэши для существующих файлов (нужно для поиска дубликатов).',
        'rehashRunning': 'Вычисление хэшей...',
        'close': 'Закрыть',
        'files': 'файлов',
        'secConfirmClearDb': '⚠️ Удалить ВСЕ файлы из базы данных? Все отсканированные файлы будут удалены.',
        'settingsClearBrowserCache': '🧹 Сбросить кэш браузера',
        'settingsClearBrowserCacheDesc': 'Инкрементировать cache buster — браузеры перезапросят превью и медиафайлы.',
        'settingsError': '❌ Ошибка',
        'settingsBrowserCache': 'Кеш браузера',
        'settingsBrowserCacheDefault': 'По умолчанию (24ч)',
        'settingsBrowserCacheReduced': 'Уменьшенный (1ч)',
        'settingsBrowserCacheNoCache': 'Без кеша',
        'secNewPassword': 'Новый пароль',
        'secPwTooShort': 'Пароль слишком короткий (мин. 4)',
        'secPwSet': 'Пароль установлен',
        'secConfirmClearAll': '⚠️ Удалить ВСЁ? Теги, категории, файлы, превью — всё кроме пользователей и комиксов.',
        'secUserReq': 'Имя пользователя обязательно, пароль мин. 4 символа',
        'secRole': 'Роль',
        'mvHeader': 'MEDIAVAULT',
        'mvSearchPlaceholder': 'Поиск...',
        'mvSearchByTag': 'Поиск по тегу',
        'mvToggleSidebar': 'Сайдбар',
        'mvPopularTags': 'Популярные теги',
        'mvManageTags': 'Управление',
        'mvCategorized': 'Категории',
        'mvGroupColors': '🎨 Цвет групп',
        'mvPageSize': 'Стр:',
        'mvNoFiles': 'Файлы не загружены',
        'mvNoFilesDesc': 'Импортируйте БД или используйте Tagfetch для получения тегов',
        'mvBulkAdd': '+ Добавить',
        'mvCatModalTitle': '🎨 Категории тегов',
        'mvCatModalClose': '✕ Закрыть',
        'mvCatModalNew': 'Новая категория...',
        'mvCatModalAssign': 'Назначить тег...',
        'mvCatModalNoTags': 'Нет тегов',
        'mvCatModalNoCats': 'Пока нет категорий',
        'mvCatModalFailed': 'Ошибка загрузки категорий',
        'welcome': 'Добро пожаловать в MediaVault',
        'welcomeDesc': 'Импортируйте базу данных или используйте Tagfetch',
        'noFiles': 'Файлы не найдены',
        'addTag': 'Добавить тег...',
        'logout': 'Выйти',
        'bulkTag': '➕ Добавить к файлам',
        'bulkTagExit': '✕ Выйти',
        'selected': 'Выбрано: {n}',
        'cancel': 'Отмена',
        'cancelled': 'Отменено',
        'svLoading': 'Загрузка...',
        'svTapForTags': 'Нажми на фото чтобы показать теги',
        'svNoTags': 'Тегов пока нет',
        'home': 'Главная',
        'mvGallery': 'Галерея',
        'mvComics': 'Комиксы',
        'mvDesc': 'Просмотр и управление медиатекой',
        'homeSearchFiles': 'Поиск файлов',
        'navMediaVault': 'MediaVault',
        'navSearch': 'Поиск',
        'navEditor': 'Редактор',
        'navAdmin': 'Админ',
        'navGroups': 'Группы',
        'contentSearch': 'Поиск контента',
        'contentSearchPlaceholder': 'Поиск на всех сайтах по тегу…',
        'contentSearchPageSize': 'Страница:',
        'contentSearchBtn': 'Найти',
        'contentSearchNoResults': 'Ничего не найдено',
        'contentSearchError': 'Ошибка поиска',
        'contentSearchSource': 'Источник',
        'contentSearchSelectSource': 'Выберите хотя бы один источник',
        'contentSearchAiFilter': 'Без AI',
        'contentSearchStorageEmpty': 'Хранилище пустое — возможно, накопитель не подключён',
        'contentSearchDownload': 'Скачать с {site}',
        'contentSearchViewComics': 'Открыть комикс',
        'downloadStarted': 'Загрузка начата',
        'downloadRunning': 'Загрузка… {p}/{t}',
        'downloadCompleted': 'Загрузка завершена ({count} файлов)',
        'downloadFailed': 'Ошибка загрузки',
        'downloadExists': 'Эта манга уже была скачана.',
        'downloadOverwrite': 'Скачать заново? Существующие файлы будут заменены.',
        'downloadCancelled': 'Загрузка отменена',
        'contentSearchNhWarning': 'API-ключ NHentai не настроен — поиск может не работать.',
        'settingsDownloadsDir': 'Папка загрузок',
        'settingsCreateFolders': 'Создать папки',
        'settingsCreateFoldersDone': 'Папки созданы',
        'settingsFoldersExist': 'Уже существуют',
        'settingsFolder': 'Папка',
        'settingsMountOk': 'Накопитель в порядке',
        'settingsMountFail': 'Накопитель не подключён или пуст',
        'storageEmptyVaultLocked': 'Ваше Cryptomator-хранилище не расшифровано — монтирование пусто',
        'settingsDefaultFolderFilter': 'Фильтр папок по умолчанию',
        'settingsFolderFilterDesc': 'Выберите какие папки показывать в галерее по умолчанию. Снимите все для All.',
        # ── Home page ──
        'cmHeader': 'УПРАВЛЕНИЕ КОНТЕНТОМ',
        'cmDesc': 'Управление тегами, категориями и комиксами',
        'autoFetch': 'Авто',
        'autoFetchComics': 'Авто импорт комиксов',
        'enrichMetadata': 'Обновить метаданные',
        'manualFetch': 'Ручной',
        'comicsEditor': 'Редактор Комиксов',
        'comicsTags': 'Теги комиксов',
        'cmSectionTagfetch': 'ПОИСК ТЕГОВ',
        'cmSectionTags': 'ТЕГИ',
        'cmSectionComics': 'КОМИКСЫ',
        'cmSectionSearch': 'ПОИСК',
        'navImages': 'Изображения',
        'tags': 'ТЕГИ',
        'sortByName': 'По имени',
        'sortByNewest': 'Сначала новые',
        'sortByOldest': 'Сначала старые',
        'sortByNameTitle': 'Сортировать по имени',
        'popularTags': 'Популярные теги',
        'preview': 'Просмотр',
        'previewComic': 'Предпросмотр',
        'createComic': 'Создать комикс',
        'showPreview': 'Показать',
        'openInViewer': 'Открыть в просмотрщике',
        'unsavedConfirm': 'У вас есть несохранённые изменения. Продолжить?',
        'comicNamePlaceholder': 'Название комикса',
        'searchFiles': 'Поиск файлов…',
        'searchComics': 'Поиск комиксов…',
        'comics': 'Комиксы',
        'exportMetadata': 'Экспорт metadata',
        'importMetadata': 'Импорт metadata',
        'metadataExported': 'Metadata экспортирован',
        'metadataImported': 'Metadata импортирован',
        'exportFailed': 'Ошибка экспорта',
        'importFailed': 'Ошибка импорта',
        'manage': 'Управление',
        'groups': 'Группы',
        'comicsTags': 'Теги комиксов',
        'singlePage': 'Одна страница',
        'spread': 'Разворот',
        'scrollMode': 'Лента',
        'prevPage': 'Предыдущая',
        'nextPage': 'Следующая',
        'delete': 'Удалить',
        'comicPagesLabel': 'Страницы',
        'save': 'Сохранить',
        'mediaDirEmpty': 'Папка с медиа пуста: {path}. Возможно, хранилище недоступно.',
        'secLoginTitle': '🔐 MediaVault',
        'secLoginDesc': 'Войдите в аккаунт',
        'secSignIn': 'Войти',
        'secUsername': 'Имя пользователя',
        'secPassword': 'Пароль',
        # ── Account page ──
        'accountSettings': 'Настройки аккаунта',
        'accountChangeUsername': 'Сменить имя',
        'effectsTitle': 'Визуальные эффекты',
        'effectsDescription': 'Размытие, анимации и переходы',
        'effectsOn': 'Эффекты ВКЛ',
        'effectsOff': 'Эффекты ВЫКЛ',
        'accountCurrentPassword': 'Текущий пароль',
        'accountConfirmPassword': 'Подтвердите пароль',
        # ── Admin panel ──
        'adminPanel': 'Панель управления',
        'navUsers': 'Пользователи',
        'navDatabase': 'База данных',
        'navApiKeys': 'API ключи',
        'navDashboard': 'Статистика',
        'dashboardFilesTotal': 'Всего файлов',
        'dashboardComicsTotal': 'Всего комиксов',
        'dashboardDbSize': 'Размер БД',
        'dashboardTagged': 'С тегами',
        'dashboardAutoTagged': 'Авто-теги',
        'dashboardUntagged': 'Без тегов',
        'dashboardTaggedTitle': 'Теги',
        'dashboardByType': 'Файлы по типу',
        'dashboardSources': 'Источники',
        'navPlugins': 'Плагины',
        'pluginsEnabled': 'Вкл',
        'pluginsDisabled': 'Выкл',
        'pluginsNone': 'Плагины не найдены',
        'pluginsRestartNote': 'Изменения вступят в силу после перезапуска.',
        'sourceRule34': 'Rule34',
        'sourceDanbooru': 'Danbooru',
        'sourceNHentai': 'NHentai',
        'sourceLocal': 'Локальные',
        'dashboardByDate': 'Файлы по дате',
        'dashboardRecent': 'Недавние',
        'dashboardFile': 'Файл',
        'dashboardDate': 'Дата',
        'dashboardType': 'Тип',
        'dashboardImage': 'Изображение',
        'dashboardVideo': 'Видео',
        'dashboardAudio': 'Аудио',
        'dashboardOther': 'Другое',
        'dashboardFiles': 'Кол-во файлов',
        'noData': 'Нет данных',
        'navTags': 'Теги',
        'navFiles': 'Файлы',
        'tagsManage': 'Управление тегами',
        'tagsGroup': 'Группы тегов',
        'userAddBtn': 'Добавить',
        'userSetPasswordBtn': 'Сменить пароль',
        'userRoleAdmin': 'Админ',
        'userRoleUser': 'Пользователь',
        'noUsers': 'Нет пользователей',
        'you': 'вы',
        'actions': 'Действия',
        'lastAdminWarning': 'Нельзя удалить последнего админа',
        'sectionCredential': 'Хранилище ключей',
        'sectionDatabase': 'Инструменты БД',
        'credBackendDesc': 'Где хранятся API ключи',
        'credStatus': 'Активный бэкенд',
        'credKeyring': 'Связка ключей',
        'secKeyring': 'Хранится в GNOME Keyring',
        'credPlainText': 'Обычный текст',
        'secPlainText': 'Хранится в файле настроек',
        'adminGalleryDir': 'Папка галереи',
        'adminComicsDir': 'Папка комиксов',
        'sectionFolders': 'Настройки папок',
        'backendApiRaw': 'API Raw',
        'backendGallerydl': 'Gallery-DL (универсальный)',
        'backendType': 'Бэкенд',
        'siteRule34': 'Rule34',
        'siteDanbooru': 'Danbooru',
        'siteNhentai': 'NHentai',
        'siteEhentai': 'E-Hentai',
        'siteKemono': 'Kemono',
        'siteCoomer': 'Coomer',
        'toAllMedia': 'ко всем медиа',
        'dbImport': 'Импорт БД',
        'loading': 'Загрузка…',
        'loadingError': 'Ошибка загрузки',
        'alreadyExists': 'Уже существует',
        'addCategory': 'Добавить категорию',
        'tagSearchPlaceholder': 'Поиск тегов…',
        'categoryNewName': 'Новое имя категории',
        'tagBulkDelete': 'Удалить выбранные',
        'tagBulkDeleteConfirm': 'Удалить все категории и теги?',
        'confirmDelete': 'Подтвердить удаление?',
        'comicCreated': 'Комикс создан',
        'added': 'Добавлен',
        'deleted': 'Удалён',
        'updated': 'Обновлён',
        'created': 'Создан',
        'comicsEmpty': 'Комиксов пока нет',
        'comicsName': 'Название',
        'langToggle': 'Сменить язык',
        'themeToggle': 'Сменить тему',
        'uncategorized': 'Без категории',
        # ── Settings page ──
        'exportDb': 'Экспорт БД',
        'dbImport': 'Импорт БД',
        'cleanThumbCache': 'Очистить кэш превью',
        'regenAllThumbs': 'Перегенерировать все превью',
        'genMissingThumbs': 'Сгенерировать недостающие',
        'settingsCleanDuplicates': 'Очистить дубликаты',
        'settingsCleanTagCache': 'Очистить кэш тегов',
        'settingsCleanDb': 'Очистить БД',
        'settingsCleanAll': 'Очистить всё',
        'similarTo': 'Похоже на',
        'similarBtn': 'Похожие',
        'allFiles': 'Все файлы',
        'noResults': 'Нет результатов',
        'filesWithoutTags': 'Файлы без тегов',
        'filesWithoutTagsTitle': 'Файлы без реальных тегов',
        'totalFilesWithoutTags': 'Всего: {n} файлов',
        'allFilesHaveTags': 'У всех файлов есть теги',
        'findOriginals': 'Замена sample на оригинал (r34)',
        'findOriginalsDesc': 'Замена sample_XXX файлов на оригиналы и теги через booru API',
        'findOriginalsRunning': 'Поиск оригиналов...',
        'findOriginalsFound': 'Найдено {n} оригинал(ов)',
        'downloadOriginal': 'Скачать и тегировать',
        'downloadOriginalDone': 'Скачано и тегировано',
        'noOriginalsFound': 'Оригиналы не найдены',
        'replaceAll': 'Заменить все',
        'replaceAllDone': 'Все оригиналы заменены',
        'autoScroll': 'Автоскролл',
        'autoScrollOn': 'Автоскролл включён',
        'autoScrollOff': 'Автоскролл выключен',
        'findOriginalsError': 'Ошибка поиска оригиналов',
        'fullRescan': 'Полное сканирование',
        'fullRescanDesc': 'Пересканировать всю медиа-папку с сохранением существующих тегов',
    },
}

# Глобальная _() для API роутов (вне контекста шаблонов)
def _(key):
    lang = 'en'
    try:
        from flask import request as _req
        if _req:
            lang = _req.cookies.get('mediavault_lang', 'en')
    except RuntimeError:
        pass
    return LOCALE.get(lang, {}).get(key, LOCALE['en'].get(key, key))

# Добавляет функцию _() в шаблоны для интернационализации
@app.context_processor
def inject_i18n():
    return dict(_=_)

@app.context_processor
def inject_media_vars():
    s = load_settings()
    md = s.get('media_dir', '')
    media_dir_exists = bool(md) and os.path.isdir(md)
    media_dir_empty = media_dir_exists and _is_dir_empty(md)
    lang = request.cookies.get('mediavault_lang', 'en')
    return dict(media_dir_exists=media_dir_exists, media_dir_empty=media_dir_empty, lang=lang)

# Возвращает язык из cookie запроса
def get_lang():
    return request.cookies.get('mediavault_lang', 'en')

# ── Вспомогательные функции ──

# Вычисляет MD5-хеш файла
def compute_md5(filepath):
    h = hashlib.md5()
    with open(filepath, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()

# Извлекает MD5 из имени файла (первые 32 шестнадцатеричных символа)
def _md5_from_filename(filename):
    """Extract MD5 hash from filename if it starts with a 32-char hex string."""
    m = re.match(r'^([0-9a-fA-F]{32})', filename)
    return m.group(1).lower() if m else None

def _compute_dhash(filepath):
    """Compute difference hash (dHash) for an image file. Returns 16-char hex string or empty string on failure."""
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None  # disable decompression bomb check
        with Image.open(filepath) as img:
            gray = img.convert('L')
            small = gray.resize((9, 8), Image.LANCZOS)
            bits = []
            for y in range(8):
                for x in range(8):
                    bits.append('1' if small.getpixel((x, y)) > small.getpixel((x + 1, y)) else '0')
            hex_str = hex(int(''.join(bits), 2))[2:]
            return hex_str.zfill(16)
    except Exception:
        return ''

# ── Работа с БД ──

# Открывает соединение с БД (создаёт папку при необходимости)
def _db_conn():
    """Open connection to the fixed DB, creating dir if needed."""
    _ensure_db_dir()
    conn = sqlite3.connect(_DB_PATH)
    conn.execute('PRAGMA journal_mode=WAL')
    conn.execute('PRAGMA busy_timeout=15000')
    return conn

# Объединяет существующие теги с новыми, удаляя дубликаты
def merge_tags(existing, new):
    parts = {t.strip() for t in existing.split(',') if t.strip()}
    for t in new:
        parts.add(t.strip())
    return ','.join(sorted(parts))

# Ищет файл в БД по относительному пути (несколько вариантов совпадения)
def find_file_in_db(file_rel_path):
    if not os.path.exists(_DB_PATH):
        return None
    try:
        db = _db_conn()
        attempts = [
            file_rel_path,
            '/' + file_rel_path,
            file_rel_path.lstrip('/'),
        ]
        if settings.get('media_dir'):
            md = settings['media_dir'].rstrip('/')
            child = os.path.basename(md)
            if child:
                attempts.append(child + '/' + file_rel_path.lstrip('/'))
        attempts.append(os.path.basename(file_rel_path))
        row = None
        for a in attempts:
            row = db.execute('SELECT path, name, tags, type FROM files WHERE path = ?', [a]).fetchone()
            if row:
                break
        db.close()
        if row:
            return {'path': row[0], 'name': row[1], 'tags': row[2] or '', 'type': row[3]}
    except Exception:
        pass
    return None

# ── Настройки ──

def load_settings():
    try:
        with open(SETTINGS_FILE) as f:
            s = json.load(f)
    except Exception:
        s = {'media_dir': '', 'theme': 'dark', 'effects': True, 'three_bg': True, 'cache_buster': 0, 'startup_scan_count': 0, 'startup_scan_dir': '', 'fetch_backend': {}, 'browser_cache': 'default', 'gallery_dir': 'Gallery', 'comics_dir': 'Comics', 'downloads_dir': 'Downloads', 'log_level': 'info'}
    # migrate old flat keys → per-site credentials + replenish from keyring
    s = credential_store.migrate_old_keys(_credential_store, s)
    s.setdefault('fetch_backend', {})
    s.setdefault('browser_cache', 'default')
    s.setdefault('three_bg', True)
    s.setdefault('gallery_dir', 'Gallery')
    s.setdefault('comics_dir', 'Comics')
    s.setdefault('downloads_dir', 'Downloads')
    s.setdefault('log_level', 'info')
    return s

def save_settings(s):
    global _has_users_cached
    _has_users_cached = None
    cred = s.get('credentials', {})
    if _credential_store:
        _credential_store.delete('api:r34_uid')
        _credential_store.delete('api:r34_key')
        _credential_store.delete('api:dan_login')
        _credential_store.delete('api:dan_key')
        _credential_store.delete('api:nh_key')
        _credential_store.delete('api:eh_key')
        for site, keys in [('rule34', ['uid', 'key']), ('danbooru', ['login', 'key']), ('nhentai', ['key']), ('ehentai', ['key'])]:
            site_cred = cred.get(site, {})
            for k in keys:
                val = site_cred.get(k, '')
                if val:
                    _credential_store.set(f'api:{site}:{k}', val)
                else:
                    _credential_store.delete(f'api:{site}:{k}')
        plugin_cred = s.get('plugin_credentials', {})
        for site, fields in plugin_cred.items():
            for field_key, field_val in fields.items():
                if field_val:
                    _credential_store.set(f'plugin:{site}:{field_key}', field_val)
                else:
                    _credential_store.delete(f'plugin:{site}:{field_key}')
    # remove any leftover flat keys
    for k in ('r34_uid', 'r34_key', 'dan_login', 'dan_key', 'nh_key', 'eh_key'):
        s.pop(k, None)
    os.makedirs(SETTINGS_DIR, exist_ok=True)
    with open(SETTINGS_FILE, 'w') as f:
        json.dump(s, f, indent=2)
    try:
        os.chmod(SETTINGS_FILE, 0o600)
    except OSError:
        pass

def _cache_control_header():
    mode = settings.get('browser_cache', 'default')
    if mode == 'nocache':
        return 'no-cache'
    if mode == 'reduced':
        return 'public, max-age=3600'
    return 'public, max-age=86400, immutable'

# ── Безопасность путей ──

# Нормализует путь: разрешает симлинки, приводит к абсолютному
def _norm_path(path):
    """Resolve symlinks and normalize path components."""
    return os.path.abspath(os.path.realpath(path))

_RESTRICTED_FOLDERS = ['nhentai', 'comics']

def _is_restricted_path(path):
    parts = path.replace('\\', '/').lower().split('/')
    for folder in _RESTRICTED_FOLDERS:
        if folder in parts:
            return True
    return False

# Безопасно резолвит путь к файлу: абсолютный напрямую, относительный через media_dir
def _safe_media_path(requested_path, allow_restricted=False):
    """Resolve a path (relative or absolute) to an existing file.
    When media_dir is set, resolve relative paths against it.
    Tries progressively shorter prefixes of requested_path (in case media_dir
    already overlaps with path components stored in the DB)."""
    result = None
    if os.path.isabs(requested_path):
        c = os.path.realpath(requested_path)
        if os.path.exists(c):
            result = c
    if not result:
        md = settings.get('media_dir', '')
        if md:
            md_real = _norm_path(md)
            parts = requested_path.replace('\\', '/').split('/')
            for i in range(len(parts) + 1):
                suffix = '/'.join(parts[i:])
                if not suffix:
                    continue
                candidate = _norm_path(os.path.join(md_real, suffix))
                if os.path.exists(candidate) and candidate.startswith(md_real.rstrip('/') + '/'):
                    result = candidate
                    break
        else:
            c = _norm_path(requested_path)
            if os.path.exists(c):
                result = c
    if result and not allow_restricted and _is_restricted_path(result):
        return None
    return result

# ── Кэш превью (BLOB в БД) ──

_THUMB_LARGE = 360            # normal aspect ratio thumbnails
_THUMB_XL = 600               # extra large for panoramic / very tall images
_THUMB_RATIO_LIMIT = 21 / 9   # images beyond this ratio get cropped to 21:9 and XL size

# Генерирует AVIF-превью: для изображений через Pillow, для видео через ffmpeg
def _make_thumbnail_bytes(filepath):
    """Generate thumbnail bytes. Returns AVIF bytes or None."""
    ext = os.path.splitext(filepath)[1].lower()
    if ext in _VIDEO_EXTS:
        try:
            import subprocess, tempfile
            t0 = time.time()
            fd, tmp = tempfile.mkstemp(suffix='.avif')
            os.close(fd)
            env = {**os.environ, 'FONTCONFIG_PATH': '/etc/fonts'}
            r = subprocess.run(
                ['ffmpeg', '-y', '-i', filepath, '-vframes', '1', '-vf',
                 'scale=%d:-1' % _THUMB_LARGE, '-c:v', 'libsvtav1',
                 '-preset', '10', '-crf', '30', tmp],
                capture_output=True, timeout=30, env=env)
            elapsed = time.time() - t0
            stderr = r.stderr.decode('utf-8', errors='replace') if r.stderr else ''
            # Extract resolution from ffmpeg output
            res_match = re.search(r'Stream.*Video.* (\d+)x(\d+)', stderr)
            vid_res = 'x'.join(res_match.groups()) if res_match else '?'
            with open(tmp, 'rb') as f:
                data = f.read()
            os.unlink(tmp)
            if data:
                log_debug('_make_thumbnail VIDEO  path=%s res=%s thumb=%d time=%.2fs', filepath, vid_res, len(data), elapsed)
                return data
            log_debug('_make_thumbnail VIDEO EMPTY  path=%s res=%s time=%.2fs', filepath, vid_res, elapsed)
        except subprocess.TimeoutExpired:
            log_debug('_make_thumbnail VIDEO TIMEOUT  path=%s', filepath)
        except Exception as e:
            log_debug('_make_thumbnail VIDEO ERROR  path=%s: %s', filepath, e)
        return None
    try:
        t0 = time.time()
        img = Image.open(filepath)
        w, h = img.size
        orig_res = '%dx%d' % (w, h)
        if w > 0 and h > 0:
            hw = h / w
            wh = w / h
            if hw > _THUMB_RATIO_LIMIT:
                new_h = int(w * _THUMB_RATIO_LIMIT)
                img = img.crop((0, (h - new_h) // 2, w, (h - new_h) // 2 + new_h))
                h = new_h
                max_size = _THUMB_XL
            elif wh > _THUMB_RATIO_LIMIT:
                new_w = int(h * _THUMB_RATIO_LIMIT)
                img = img.crop(((w - new_w) // 2, 0, (w - new_w) // 2 + new_w, h))
                w = new_w
                max_size = _THUMB_XL
            else:
                max_size = _THUMB_LARGE
        quality = 95 if max_size == _THUMB_XL else 85
        img.thumbnail((max_size, max_size), Image.LANCZOS)
        if img.mode in ('RGBA', 'P'):
            img = img.convert('RGB')
        buf = io.BytesIO()
        img.save(buf, 'AVIF', quality=quality)
        data = buf.getvalue()
        elapsed = time.time() - t0
        log_debug('_make_thumbnail IMAGE  path=%s orig=%s thumb=%d max=%d q=%d time=%.2fs', filepath, orig_res, len(data), max_size, quality, elapsed)
        return data
    except Exception as e:
        log_debug('_make_thumbnail IMAGE ERROR  path=%s: %s', filepath, e)
        return None

# Возвращает превью файла — из кэша БД или свежесгенерированное
def _get_thumbnail(filepath):
    """Get thumbnail bytes for a file — from DB cache or freshly generated."""
    if not filepath or not os.path.exists(filepath):
        log_debug('_get_thumbnail: path missing or not exists: %s', filepath)
        return None
    h = hashlib.md5(filepath.encode('utf-8')).hexdigest()
    file_mtime = int(os.path.getmtime(filepath))
    fsize = os.path.getsize(filepath)
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            row = db.execute(
                'SELECT data, mtime FROM thumbnail_cache WHERE path = ?',
                [h]
            ).fetchone()
            if row and row[1] == file_mtime:
                db.close()
                log_debug('_get_thumbnail CACHE HIT  path=%s size=%d thumb_bytes=%d', filepath, fsize, len(row[0]))
                return row[0]
            db.close()
            if row:
                log_debug('_get_thumbnail CACHE STALE path=%s (mtime changed: cached=%d current=%d)', filepath, row[1], file_mtime)
            else:
                log_debug('_get_thumbnail CACHE MISS  path=%s size=%d', filepath, fsize)
        except Exception as e:
            log_debug('_get_thumbnail cache read error path=%s: %s', filepath, e)
    t0 = time.time()
    data = _make_thumbnail_bytes(filepath)
    elapsed = time.time() - t0
    if data:
        log_debug('_get_thumbnail GENERATED  path=%s size=%d thumb_bytes=%d time=%.2fs', filepath, fsize, len(data), elapsed)
        try:
            db = _db_conn()
            _ensure_db_schema()
            db.execute(
                'INSERT OR REPLACE INTO thumbnail_cache (path, data, mtime) VALUES (?, ?, ?)',
                [h, sqlite3.Binary(data), file_mtime]
            )
            db.commit()
            db.close()
            log_debug('_get_thumbnail SAVED TO DB  path=%s thumb_bytes=%d', filepath, len(data))
        except Exception as e:
            log_debug('_get_thumbnail db write error path=%s: %s', filepath, e)
    else:
        log_debug('_get_thumbnail FAILED  path=%s size=%d', filepath, fsize)
    return data

def _regen_all_thumbnails():
    global _thumb_regen_progress, _thumb_regen_cancel
    try:
        s = load_settings()
        media_dir = s.get('media_dir', '')
        db = _db_conn()
        db.execute('DELETE FROM thumbnail_cache')
        db.commit()
        files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        db.close()
        total = len(files)
        generated = 0
        skipped = 0
        failed = 0
        _thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'}
        _thumb_regen_cancel = False
        log_debug('_regen_all_thumbnails: regenerating %d thumbnails', total)
        for i, row in enumerate(files):
            if _thumb_regen_cancel:
                log_debug('_regen_all_thumbnails: cancelled at %d/%d', i, total)
                break
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            t0 = time.time()
            if os.path.exists(full):
                try:
                    data = _get_thumbnail(full)
                    elapsed = time.time() - t0
                    if data:
                        generated += 1
                        log_debug_green('_regen_all_thumbnails [%d/%d] GENERATED (%.2fs) %s', i + 1, total, elapsed, row[0])
                    else:
                        failed += 1
                        log_debug_red('_regen_all_thumbnails [%d/%d] FAILED (%.2fs) %s', i + 1, total, elapsed, row[0])
                except Exception as e:
                    elapsed = time.time() - t0
                    failed += 1
                    log_debug_red('_regen_all_thumbnails [%d/%d] ERROR (%.2fs) %s: %s', i + 1, total, elapsed, row[0], e)
            else:
                elapsed = time.time() - t0
                skipped += 1
                log_debug('_regen_all_thumbnails [%d/%d] SKIP (not found) (%.2fs) %s', i + 1, total, elapsed, row[0])
            _thumb_regen_progress['current'] = i + 1
            _thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_all_thumbnails: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
    except Exception as e:
        log_error('_regen_all_thumbnails error: %s', e)
    finally:
        _thumb_regen_progress['running'] = False
        _thumb_regen_cancel = False

# ── Помощники категорий тегов ──

_COMMON_META_TAGS = [
    'photo', 'video', 'gif', 'animated', 'sound',
    'ratio:1:1', 'ratio:3:2', 'ratio:4:3', 'ratio:5:4', 'ratio:16:9',
    'ratio:16:10', 'ratio:21:9', 'ratio:32:9', 'ratio:9:16',
]

# Создаёт категории из Danbooru-ответа (artist, character, copyright, meta, general)
def _ensure_categories(dan_result):
    if not dan_result:
        return
    db = _db_conn()
    cats = {
        'tag_artist': 'artist',
        'tag_character': 'character',
        'tag_copyright': 'copyright',
        'tag_translator': 'translator',
        'tag_meta': 'meta',
        'tag_general': 'general',
    }
    cat_colors = {
        'artist': '#ff4444',
        'character': '#44cc44',
        'copyright': '#4488ff',
        'translator': '#ff8800',
        'meta': '#999999',
        'general': '#cccccc',
    }
    for field, cat_name in cats.items():
        tags = dan_result.get(field, [])
        if not tags:
            continue
        db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)", [cat_name, cat_colors[cat_name]])
        for tag in tags:
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, 'danbooru', ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = 'danbooru',
                    last_updated = excluded.last_updated
            """, [tag, cat_name, int(time.time())])
    _ensure_common_meta(db)
    db.commit()
    db.close()

# Добавляет категорию 'meta' и заполняет её типовыми мета-тегами
def _ensure_common_meta(db):
    db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES ('meta', '#999999')")
    meta_exists = db.execute("SELECT color FROM tag_categories WHERE name = 'meta'").fetchone()
    if not meta_exists:
        db.execute("INSERT INTO tag_categories (name, color) VALUES ('meta', '#999999')")
    for tag in _COMMON_META_TAGS:
        db.execute("INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated) VALUES (?, ?, 'auto', ?)", [tag, 'meta', int(time.time())])

# Эвристика категорий для тегов Rule34 — префиксы с двоеточием
_R34_CAT_PREFIXES = {
    'artist': 'artist',
    'character': 'character',
    'series': 'copyright',
    'copyright': 'copyright',
    'translator': 'translator',
    'meta': 'meta',
}

_NHENTAI_TYPE_MAP = {
    'tag': 'general',
    'artist': 'artist',
    'character': 'character',
    'parody': 'copyright',
    'group': 'general',
    'language': 'meta',
    'category': 'general',
    'other': 'general',
}

# Определяет категорию тега Rule34: сначала БД, затем эвристика по префиксу
def _categorize_r34_tag(tag):
    """Determine category for an R34 tag: check DB membership first, then heuristic prefix."""
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            row = db.execute(
                "SELECT category FROM tag_category_members WHERE tag_name = ?", [tag]
            ).fetchone()
            db.close()
            if row:
                return row[0]
        except Exception:
            pass
    if ':' in tag:
        prefix = tag.split(':', 1)[0].lower()
        if prefix in _R34_CAT_PREFIXES:
            return _R34_CAT_PREFIXES[prefix]
    return 'general'

# Создаёт категории для тегов Rule34 (перекрёстная ссылка на Danbooru или эвристика)
def _ensure_r34_categories(r34_tags):
    """Insert R34 tags into tag_category_members with cross-referenced or heuristic categories.
    All tags get categorized: known prefixes use their category, flat tags go to 'general'."""
    if not r34_tags:
        return
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        _ensure_common_meta(db)
        for tag in r34_tags:
            cat = _categorize_r34_tag(tag)
            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)", [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, 'rule34', ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = 'rule34',
                    last_updated = excluded.last_updated
            """, [tag, cat, int(time.time())])
        db.commit()
        db.close()
    except Exception:
        pass

# ── Автосканирование ──

# Создаёт таблицу auto_scan, если её нет
def _ensure_auto_scan_table():
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        db.execute('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)')
        db.commit()
        db.close()
    except Exception:
        pass

# Создаёт таблицу scan_results для хранения статуса поиска тегов
def _ensure_scan_results_table():
    """Create the scan_results table for persistent found status."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        db.execute('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)')
        db.commit()
        db.close()
    except Exception:
        pass

_IMAGE_EXTS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'}
_VIDEO_EXTS = {'.mp4', '.webm', '.mov', '.avi', '.mkv'}
_AUDIO_EXTS = {'.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac'}
_MEDIA_EXTS = _IMAGE_EXTS | _VIDEO_EXTS | _AUDIO_EXTS

_AUTO_TAG_MAP = {
    '.gif': 'gif,animated',
    '.mp4': 'video,animated', '.webm': 'video,animated', '.mov': 'video,animated', '.avi': 'video,animated', '.mkv': 'video,animated',
    '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.webp': 'photo', '.bmp': 'photo',
    '.mp3': 'sound', '.wav': 'sound', '.flac': 'sound', '.ogg': 'sound', '.m4a': 'sound', '.aac': 'sound',
}

# Возвращает авто-теги по расширению файла (photo/video/gif/sound/animated)
# Для видео дополнительно проверяет аудиодорожку через ffprobe
def _get_auto_tags(filepath):
    """Return auto-tags based on file extension + audio detection for video."""
    ext = os.path.splitext(filepath)[1].lower()
    tags = _AUTO_TAG_MAP.get(ext, '')
    if ext in _VIDEO_EXTS and tags:
        if _video_has_audio(filepath):
            tags += ',sound'
    return tags

# Проверяет наличие аудиодорожки в видеофайле через ffprobe (если доступен)
_FFPROBE_AVAILABLE = None
def _video_has_audio(filepath):
    global _FFPROBE_AVAILABLE
    if _FFPROBE_AVAILABLE is None:
        _FFPROBE_AVAILABLE = shutil.which('ffprobe') is not None
    if not _FFPROBE_AVAILABLE:
        return False
    try:
        result = subprocess.run(
            ['ffprobe', '-v', 'error', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
             filepath],
            capture_output=True, text=True, timeout=5
        )
        return result.returncode == 0 and result.stdout.strip() == 'audio'
    except (subprocess.TimeoutExpired, subprocess.SubprocessError, OSError):
        return False

# Возвращает тег соотношения сторон (напр. '16:9') или '' при ошибке
def _get_aspect_ratio_tag(width, height):
    """Return aspect ratio tag like '16:9', '4:3' from width/height. Returns '' if invalid."""
    if not width or not height:
        return ''
    try:
        g = math.gcd(width, height)
        return f'{width // g}:{height // g}'
    except Exception:
        return ''

# Быстро проверяет, есть ли в директории хоть какие-нибудь файлы (не только медиа).
# Для пустых/отвалившихся Cryptomator-монтирований — вернёт True (пусто).
# Использует os.scandir с кратким рекурсивным обходом (макс 2 уровня).
def _is_dir_empty(path):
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

# Быстрый подсчёт медиафайлов в директории (без Pillow и БД), пропуская скрытые
def _count_media_files(media_dir):
    """Fast walk counting media files (no Pillow, no DB). Skips hidden dirs/files."""
    count = 0
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'):
                continue
            if os.path.splitext(f)[1].lower() in _MEDIA_EXTS:
                count += 1
    return count

# Создаёт все необходимые таблицы БД, если их нет
def _ensure_db_schema():
    """Create all required tables if they don't exist."""
    _ensure_db_dir()
    try:
        db = _db_conn()
        db.execute('CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, name TEXT, type TEXT, size INTEGER, mtime INTEGER, tags TEXT, width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, created_at INTEGER, folder_type TEXT DEFAULT \'gallery\')')
        db.execute('CREATE TABLE IF NOT EXISTS tag_categories (name TEXT PRIMARY KEY, color TEXT NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS tag_category_members (tag_name TEXT PRIMARY KEY, category TEXT NOT NULL, source TEXT DEFAULT \'auto\')')
        db.execute('CREATE TABLE IF NOT EXISTS auto_scan (path TEXT PRIMARY KEY, scanned_at INTEGER NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS scan_results (path TEXT PRIMARY KEY, tags_found INTEGER DEFAULT 1, found_at INTEGER NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS thumbnail_cache (path TEXT PRIMARY KEY, data BLOB NOT NULL, mtime INTEGER NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS comics (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, cover_path TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)')
        db.execute('CREATE TABLE IF NOT EXISTS comic_pages (id INTEGER PRIMARY KEY AUTOINCREMENT, comic_id INTEGER NOT NULL, page_number INTEGER NOT NULL, file_path TEXT NOT NULL, FOREIGN KEY (comic_id) REFERENCES comics(id) ON DELETE CASCADE)')
        db.execute('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT DEFAULT \'user\', created_at INTEGER DEFAULT (strftime(\'%s\', \'now\')))')
        # Миграция: добавляем колонку source в tag_category_members, если её нет
        try:
            db.execute("ALTER TABLE tag_category_members ADD COLUMN source TEXT DEFAULT 'auto'")
        except Exception:
            pass  # колонка уже существует
        # Миграция: добавляем колонку folder_type в files, если её нет
        try:
            db.execute("ALTER TABLE files ADD COLUMN folder_type TEXT DEFAULT 'gallery'")
        except Exception:
            pass  # колонка уже существует
        # Миграция 3.4: site_id, last_updated, data в tag_category_members
        try:
            db.execute("ALTER TABLE tag_category_members ADD COLUMN site_id TEXT DEFAULT ''")
        except Exception:
            pass
        try:
            db.execute("ALTER TABLE tag_category_members ADD COLUMN last_updated INTEGER DEFAULT 0")
        except Exception:
            pass
        try:
            db.execute("ALTER TABLE tag_category_members ADD COLUMN data TEXT DEFAULT '{}'")
        except Exception:
            pass
        # Миграция: добавляем колонки source и source_id в comics
        try:
            db.execute("ALTER TABLE comics ADD COLUMN source TEXT DEFAULT ''")
        except Exception:
            pass
        try:
            db.execute("ALTER TABLE comics ADD COLUMN source_id TEXT DEFAULT ''")
        except Exception:
            pass
        # Миграция: phash для дедупликации
        try:
            db.execute("ALTER TABLE files ADD COLUMN phash TEXT DEFAULT ''")
        except Exception:
            pass
        # Индекс для phash
        try:
            db.execute('CREATE INDEX IF NOT EXISTS idx_files_phash ON files(phash)')
        except Exception:
            pass
        except Exception:
            pass
        # Миграция: tags column for comics
        try:
            db.execute("ALTER TABLE comics ADD COLUMN tags TEXT DEFAULT ''")
        except Exception:
            pass
        # Tables for normalized tag storage (used by nhentai manga downloads)
        db.execute('CREATE TABLE IF NOT EXISTS file_tags (path TEXT NOT NULL, tag TEXT NOT NULL, source TEXT DEFAULT \'nhentai\', PRIMARY KEY (path, tag))')
        db.commit()
        db.close()
    except Exception:
        pass

# Отмечает файл как «теги найдены» (постоянный статус)
def _mark_tags_found(rel_path):
    """Mark a file as having tags found (persistent 'found' status)."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        db.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 1, ?)', [rel_path, int(time.time())])
        db.commit()
        db.close()
        log_debug_green('tags_found marked for %s', rel_path)
    except Exception:
        pass

# Проверяет, отмечен ли файл как «теги найдены»
def _has_tags_found(rel_path):
    """Check if file has persistent 'found' status."""
    if not os.path.exists(_DB_PATH):
        return False
    try:
        db = _db_conn()
        row = db.execute('SELECT 1 FROM scan_results WHERE path = ? AND tags_found = 1', [rel_path]).fetchone()
        db.close()
        return row is not None
    except Exception:
        return False

# Отмечает файл как проверенный, но теги не найдены
def _mark_tags_not_found(rel_path):
    """Mark a file as checked but no API tags found (persistent 'not_found' status)."""
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        db.execute('INSERT OR REPLACE INTO scan_results (path, tags_found, found_at) VALUES (?, 0, ?)',
                   [rel_path, int(time.time())])
        db.commit()
        db.close()
        log_debug_red('tags_not_found marked for %s', rel_path)
    except Exception:
        pass

# Проверяет, отмечен ли файл как «теги не найдены»
def _was_tags_not_found(rel_path):
    """Check if file has persistent 'not_found' status (checked, no API tags)."""
    if not os.path.exists(_DB_PATH):
        return False
    try:
        db = _db_conn()
        row = db.execute('SELECT 1 FROM scan_results WHERE path = ? AND tags_found = 0', [rel_path]).fetchone()
        db.close()
        return row is not None
    except Exception:
        return False

# Проверяет, был ли файл уже просканирован автосканированием
def _is_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return False
    try:
        db = _db_conn()
        row = db.execute('SELECT 1 FROM auto_scan WHERE path = ?', [rel_path]).fetchone()
        db.close()
        return row is not None
    except Exception:
        return False

# Отмечает файл как просканированный автосканированием
def _mark_auto_scanned(rel_path):
    if not os.path.exists(_DB_PATH):
        return
    try:
        db = _db_conn()
        db.execute('INSERT OR IGNORE INTO auto_scan (path, scanned_at) VALUES (?, ?)', [rel_path, int(time.time())])
        db.commit()
        db.close()
    except Exception:
        pass

def _get_tag_categories():
    """Returns ({tag: color}, {tag: (category, color)}) dicts."""
    try:
        db = _db_conn()
        rows = db.execute(
            'SELECT m.tag_name, m.category, c.color FROM tag_category_members m JOIN tag_categories c ON m.category = c.name'
        ).fetchall()
        db.close()
        tag_colors = {}
        cat_map = {}
        for tag_name, cat_name, color in rows:
            tag_colors[tag_name] = color
            cat_map[tag_name] = (cat_name, color)
        return tag_colors, cat_map
    except Exception:
        return {}, {}

def _get_file_type(ext):
    """Returns 'image', 'video', 'audio', or 'other' based on file extension."""
    if ext in _IMAGE_EXTS:
        return 'image'
    if ext in _VIDEO_EXTS:
        return 'video'
    if ext in _AUDIO_EXTS:
        return 'audio'
    return 'other'

def _get_image_dimensions(filepath):
    """Returns (width, height) tuple or (0, 0) for non-image files."""
    try:
        with Image.open(filepath) as img:
            return img.width, img.height
    except Exception:
        return 0, 0

# ── Auth / permission decorators ─────────────

def _auth_required():
    """Check if user is authenticated. Returns error response or None."""
    if not _has_users():
        return None
    if not session.get('authenticated'):
        return jsonify({'error': 'auth_required'}), 401
    return None

def _admin_required():
    """Check if user is authenticated AND has admin role. Returns error response or None."""
    auth = _auth_required()
    if auth:
        return auth
    if session.get('role') != 'admin':
        return jsonify({'error': 'forbidden', 'message': 'Admin role required'}), 403
    return None

def auth_required(f):
    """Decorator: require authentication for a route."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        auth = _auth_required()
        if auth:
            return auth
        return f(*args, **kwargs)
    return wrapper

def admin_required(f):
    """Decorator: require admin role for a route."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        auth = _admin_required()
        if auth:
            return auth
        return f(*args, **kwargs)
    return wrapper

def api_error_handler(f):
    """Decorator: catch exceptions in API routes, return consistent JSON error."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        try:
            return f(*args, **kwargs)
        except HTTPException:
            raise  # let Flask handle real HTTP errors (404, 403, etc.)
        except Exception as e:
            path = request.path
            qs = request.query_string.decode()
            log_error('API error in %s: %s', f.__name__, e)
            log_error('  Request: %s %s?%s', request.method, path, qs)
            if LOG_LEVEL == 'debug':
                import traceback
                log_debug('  Traceback:\n%s', traceback.format_exc())
            return jsonify({'error': str(e)}), 500
    return wrapper

# ── Flask-приложение: роуты и API ──

settings = load_settings()

_api_cache = {}
_md5_cache = {}
_lock = threading.Lock()

# Запрос к Rule34 API по MD5 хешу файла. Возвращает словарь с тегами, file_url и preview_url.
def fetch_rule34(md5, uid='', key=''):
    url = 'https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&limit=1&tags=md5:' + md5
    if uid and key:
        url += '&user_id=' + requests.utils.quote(uid) + '&api_key=' + requests.utils.quote(key)
    for attempt in range(3):
        try:
            r = requests.get(url, headers={'User-Agent': UA}, timeout=15)
            if r.status_code == 200 and r.text.strip().startswith('['):
                posts = r.json()
                if posts:
                    p = posts[0]
                    tags = p.get('tags', '').strip().split() if p.get('tags') else []
                    log_debug_green('r34 FOUND for md5=%s (%d tags)', md5, len(tags))
                    return {'tags': tags, 'file_url': p.get('file_url', ''), 'preview_url': p.get('preview_url', '')}
            log_debug_red('r34 NOT FOUND for md5=%s', md5)
            return {'tags': [], 'file_url': '', 'preview_url': ''}
        except Exception as e:
            if attempt < 2:
                backoff = attempt + 1
                log_warning('fetch_rule34 error (attempt %d/3): %s — retrying in %ds', attempt + 1, e, backoff)
                time.sleep(backoff)
            else:
                log_error('fetch_rule34 error (final): %s', e)
    return {'tags': [], 'file_url': '', 'preview_url': ''}

# Запрос к Danbooru API по MD5 хешу файла. Возвращает словарь с тегами, разбитыми по категориям, и URL изображений.
def fetch_danbooru(md5, login='', api_key=''):
    url = 'https://danbooru.donmai.us/posts.json?limit=1&tags=md5:' + md5
    auth = {}
    if login and api_key:
        auth = {'auth': (login, api_key)}
    for attempt in range(3):
        try:
            r = requests.get(url, headers={'User-Agent': UA}, timeout=15, **auth)
            if r.status_code == 200 and isinstance(r.json(), list) and len(r.json()) > 0:
                p = r.json()[0]
                tags = p.get('tag_string', '').split()
                log_debug_green('dan FOUND for md5=%s (%d tags)', md5, len(tags))
                return {
                    'tags': tags,
                    'tag_general': p.get('tag_string_general', '').split(),
                    'tag_artist': p.get('tag_string_artist', '').split(),
                    'tag_character': p.get('tag_string_character', '').split(),
                    'tag_copyright': p.get('tag_string_copyright', '').split(),
                    'tag_meta': p.get('tag_string_meta', '').split(),
                    'file_url': p.get('file_url', ''),
                    'large_file_url': p.get('large_file_url', ''),
                    'preview_file_url': p.get('preview_file_url', ''),
                }
            log_debug_red('dan NOT FOUND for md5=%s', md5)
            return {'tags': [], 'tag_general': [], 'tag_artist': [], 'tag_character': [], 'tag_copyright': [], 'tag_meta': [], 'file_url': '', 'large_file_url': '', 'preview_url': ''}
        except Exception as e:
            if attempt < 2:
                backoff = attempt + 1
                log_warning('fetch_danbooru error (attempt %d/3): %s — retrying in %ds', attempt + 1, e, backoff)
                time.sleep(backoff)
            else:
                log_error('fetch_danbooru error (final): %s', e)
    return {'tags': [], 'tag_general': [], 'tag_artist': [], 'tag_character': [], 'tag_copyright': [], 'tag_meta': [], 'file_url': '', 'large_file_url': '', 'preview_url': ''}

# Вернуть состояние кэшей API и MD5.
def get_caches():
    global _api_cache, _md5_cache
    return _api_cache, _md5_cache

# Главная страница — рендерит index.html с page='home'.
@app.route('/favicon.ico')
def favicon():
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#6c5ce7"/><text x="16" y="22" text-anchor="middle" font-size="18" font-weight="bold" fill="white">M</text></svg>', 200, {'Content-Type': 'image/svg+xml'}

@app.route('/')
def index():
    s = load_settings()
    username = session.get('username') if session.get('authenticated') else None
    return render_template('home.html', page='home', s=s, username=username)

# ───────────────────────────────────────────────────────
# MediaVault — read-only просмотр
# ───────────────────────────────────────────────────────

@app.route('/mediavault/gallery')
def mediavault_gallery_route():
    s = load_settings()
    return render_template('shared/gallery.html', page='mediavault', subview='gallery', s=s)

@app.route('/mediavault/comics')
def mediavault_comics_route():
    s = load_settings()
    return render_template('shared/comics-list.html', page='mediavault', subview='comics', mode='view', s=s,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

@app.route('/mediavault/view')
def mediavault_view_route():
    raw_path = request.args.get('path', '')
    order_str = request.args.get('order', '')
    media_dir = settings.get('media_dir', '')
    if not raw_path or not media_dir:
        abort(404)
    safe_path = _safe_media_path(raw_path, allow_restricted=True)
    if not safe_path or not os.path.exists(safe_path):
        abort(404)
    filename = os.path.basename(safe_path)
    ext = os.path.splitext(filename)[1].lower()
    is_video = ext in _VIDEO_EXTS
    if order_str:
        nav_paths = order_str.split('|')
    else:
        nav_paths = [raw_path]
    from urllib.parse import quote
    nav_paths_q = [quote(p, safe='') for p in nav_paths]
    current_raw = raw_path
    current_idx = -1
    for i, p in enumerate(nav_paths):
        if p == current_raw:
            current_idx = i
            break
    has_prev = current_idx > 0
    has_next = current_idx >= 0 and current_idx < len(nav_paths) - 1
    prev_path_q = nav_paths_q[current_idx - 1] if has_prev else ''
    next_path_q = nav_paths_q[current_idx + 1] if has_next else ''
    order_qs = '&order=' + quote(order_str, safe='') if order_str else ''
    rel_for_db = raw_path
    if raw_path.startswith(media_dir):
        rel_for_db = os.path.relpath(raw_path, media_dir)
    row = find_file_in_db(rel_for_db)
    tags_html = ''
    if row and row['tags']:
        db_tags = [t.strip() for t in row['tags'].split(',') if t.strip()]
        if db_tags:
            try:
                _, cat_map = _get_tag_categories()
            except Exception:
                cat_map = {}
            groups = {}
            for tag in db_tags:
                if tag in cat_map:
                    cat_name, color = cat_map[tag]
                    groups.setdefault((cat_name, color), []).append(tag)
                else:
                    groups.setdefault(('General', '#888888'), []).append(tag)
            parts = []
            for (cat_name, color), tags in sorted(groups.items()):
                dot = f'<span class="cat-dot" style="background:{color}"></span>'
                header = f'<div class="cat-hdr">{dot}{cat_name}</div>'
                chips = ''.join(
                    f'<a class="tag" href="/mediavault?q=%23{tag}" target="_blank" style="background:{color}22;color:{color}">#{tag}</a>'
                    for tag in sorted(tags)
                )
                parts.append(f'<div class="cat-group">{header}<div class="tags-wrap">{chips}</div></div>')
            tags_html = ''.join(parts) if parts else '<div class="empty-tags">' + _('svNoTags') + '</div>'
        else:
            tags_html = '<div class="empty-tags">' + _('svNoTags') + '</div>'
    else:
        tags_html = '<div class="empty-tags">' + _('svNoTags') + '</div>'
    return render_template('shared/view.html', mode='standalone',
        theme=settings.get('theme', 'dark'),
        s=settings,
        page='mediavault',
        filename=filename,
        path_q=quote(raw_path, safe=''),
        is_video=is_video,
        has_prev=has_prev,
        has_next=has_next,
        prev_path_q=prev_path_q,
        next_path_q=next_path_q,
        order_qs=order_qs,
        tags_html=tags_html)

@app.route('/mediavault/comics/view')
def mediavault_comics_view_route():
    return redirect('/comics/view' + ('?' + request.query_string.decode() if request.query_string else ''))

@app.route('/popular-tags')
def popular_tags_route():
    s = load_settings()
    return render_template('shared/popular_tags.html', page='popular_tags', s=s)

# ───────────────────────────────────────────────────────
# Comics (legacy, read-only) + MV comics aliases
# ───────────────────────────────────────────────────────

@app.route('/comics')
def comics_route():
    return redirect('/mediavault/comics')

@app.route('/comics/view')
def comics_view_route():
    comic_id = request.args.get('id', type=int)
    preview = request.args.get('preview')
    s = load_settings()
    lang = get_lang()
    if comic_id:
        try:
            db = _db_conn()
            comic = db.execute('SELECT id, title, cover_path, created_at FROM comics WHERE id = ?', [comic_id]).fetchone()
            if not comic:
                db.close()
                return redirect('/comics')
            pages = db.execute('SELECT id, page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number', [comic_id]).fetchall()
            db.close()
        except Exception:
            return redirect('/comics')
        pages_data = [{'id': p[0], 'num': p[1], 'path': urllib.parse.quote(p[2])} for p in pages]
        comic_data = {'id': comic[0], 'title': comic[1], 'cover': comic[2]}
        return render_template('shared/view.html', mode='comics', comic=comic_data, pages=pages_data, theme=s.get('theme', 'dark'), s=s, page='mediavault', preview=False)
    elif preview:
        paths_raw = request.args.get('paths', '')
        if not paths_raw:
            return redirect('/comics')
        paths = [urllib.parse.unquote(p) for p in paths_raw.split('|') if p]
        pages_data = [{'id': 0, 'num': i + 1, 'path': urllib.parse.quote(paths[i])} for i in range(len(paths))]
        comic_data = {'title': LOCALE.get(lang, {}).get('quickPreview', 'Quick Preview'), 'cover': paths[0] if paths else ''}
        return render_template('shared/view.html', mode='comics', comic=comic_data, pages=pages_data, theme=s.get('theme', 'dark'), s=s, page='mediavault', preview=True)
    return redirect('/comics')

# ───────────────────────────────────────────────────────
# Content Management — admin-only
# ───────────────────────────────────────────────────────

@app.route('/content-mgmt/tags-auto')
def content_mgmt_tags_auto():
    """TagFetch Auto: SSE-поток поиска тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = load_settings()
    return render_template('tagfetch/auto.html', page='tagfetch', subview='auto', s=s, cm_tab='auto')

@app.route('/content-mgmt/tags-manual')
def content_mgmt_tags_manual():
    """TagFetch Manual: браузер файлов + ручной fetch тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = load_settings()
    return render_template('tagfetch/manual.html', page='tagfetch', subview='manual', s=s, cm_tab='manual')

@app.route('/content-mgmt/tags-manage')
def content_mgmt_tags_manage():
    """Управление тегами: вкладки Files (галерея) и Groups (категории)."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = load_settings()
    tab = request.args.get('tab', 'gallery')
    theme = s.get('theme', 'dark')
    return render_template('content-mgmt/tags.html', page='content-mgmt', theme=theme, s=s, tab=tab, cm_tab=tab,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

@app.route('/content-mgmt/tags-group')
def content_mgmt_tags_group():
    """Управление группами/категориями тегов."""
    if session.get('role') != 'admin':
        return redirect('/')
    s = load_settings()
    theme = s.get('theme', 'dark')
    return render_template('content-mgmt/tags.html', page='content-mgmt', theme=theme, s=s, tab='groups', cm_tab='groups',
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

@app.route('/content-mgmt/comics-edit')
@admin_required
def content_mgmt_comics_edit():
    """Редактор комиксов: создание/удаление/сортировка страниц."""
    s = load_settings()
    return render_template('shared/comics-list.html', page='content-mgmt', mode='edit', s=s,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

@app.route('/nhentai-search')
@admin_required
def nhentai_search_page():
    """Redirect to new content search with NHentai tab."""
    return redirect('/content-mgmt/search?site=nhentai')

@app.route('/content-mgmt/comics-tags')
@admin_required
def comics_tags_page():
    """Comics grid + tag panel drag-to-tag."""
    s = load_settings()
    return render_template('content-mgmt/tags.html', page='content-mgmt/comics-tags', s=s)

@app.route('/content-mgmt/search')
@admin_required
def content_search_page():
    """New unified search page (R34, Danbooru, NHentai)."""
    s = load_settings()
    return render_template('content-search.html', page='content-search', s=s)

@app.route('/api/content-mgmt/search')
@admin_required
@api_error_handler
def api_content_search():
    """API: parallel search across selected sites."""
    q = request.args.get('q', '').strip()
    page = request.args.get('page', 1, type=int)
    sites_param = request.args.get('sites', 'r34,dan,nhentai,eh')
    filter_ai = request.args.get('filter_ai', '0') == '1'
    if not q:
        return jsonify({'error': 'no query'}), 400
    from backends import search_tags
    import concurrent.futures
    site_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'eh': 'ehentai'}

    # Discover plugin search sources dynamically
    plugin_site_map = {}  # short_id -> (instance)
    pm = app.extensions.get('plugin_manager')
    loaded_plugins = app.extensions.get('plugins_loaded', {})
    if pm:
        _loaded = pm.list_loaded()
        for info in _loaded:
            if 'search' not in info.get('methods', []):
                continue
            # Merge runtime metadata from instance.get_metadata() over plugin.json
            instance = loaded_plugins.get(info['name'])
            instance_meta = {}
            if instance and hasattr(instance, 'get_metadata'):
                try:
                    instance_meta = instance.get_metadata()
                except Exception:
                    pass
            meta = {**info['metadata'], **instance_meta}
            search_sites = meta.get('search_sites', []) or [info['name']]
            if instance and hasattr(instance, 'search'):
                for sid in search_sites:
                    plugin_site_map[sid] = instance

    all_site_keys = set(site_map.keys()) | set(plugin_site_map.keys())
    requested_sites = sites_param.split(',') if sites_param else []
    standard_sites = [site_map[s] for s in requested_sites if s in site_map]
    plugin_sites = [s for s in requested_sites if s in plugin_site_map]

    results = {}
    total = 0
    log_debug('[ContentSearch API] query="%s" standard=%s plugins=%s page=%d filter_ai=%d', q, standard_sites, plugin_sites, page, filter_ai)
    settings = load_settings()
    # NHentai API v2 is public — no key needed
    nh_has_key = bool(settings.get('credentials', {}).get('nhentai', {}).get('key', ''))
    nh_key_warning = False
    if 'nhentai' in standard_sites:
        fb = settings.get('fetch_backend', {})
        nh_backend = fb.get('nhentai') or 'gallerydl'
        if nh_backend == 'api_raw':
            log_debug('[NHentai] using api_raw backend (public API v2)')
        log_debug('[NHentai] key_exists=%s backend=%s', nh_has_key, nh_backend)

    # Standard backend search (parallel)
    if standard_sites:
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(standard_sites)) as exc:
            fut = {}
            for s in standard_sites:
                site_q = q
                if filter_ai and s == 'rule34':
                    site_q = q + ' -ai_generated -ai -ai_assisted'
                if s == 'nhentai':
                    log_debug('[NHentai] searching: query="%s" page=%d key_exists=%s', site_q, page, nh_has_key)
                fut[s] = exc.submit(search_tags, s, site_q, page, settings)
            for s in standard_sites:
                try:
                    results[s] = fut[s].result(timeout=30)
                    n = len(results[s].get('results', []))
                    total += results[s].get('total', n)
                    if s == 'nhentai':
                        log_debug('[NHentai] response: %d results total=%d', n, results[s].get('total', n))
                    log_debug('[ContentSearch API] %s: %d results', s, n)
                except Exception as e:
                    results[s] = {'results': [], 'total': 0}
                    if s == 'nhentai':
                        log_debug_red('[NHentai] search ERROR: %s', e)
                    log_debug_red('[ContentSearch API] %s ERROR: %s', s, e)

    # Plugin search sources (sequential — plugins may not be thread-safe)
    for s in plugin_sites:
        instance = plugin_site_map[s]
        try:
            plugin_results = instance.search(q, page=page)
            raw = plugin_results.get('results', [])
            results[s] = {
                'results': [
                    {
                        **r,
                        '_source': s,
                        '_sourceUrl': r.get('url', ''),
                        'file_url': r.get('file_url', r.get('url', '')),
                        'preview_url': r.get('preview_url', r.get('thumbnail', '')),
                    }
                    for r in raw
                ],
                'total': plugin_results.get('total', 0),
            }
            total += results[s]['total']
            log_debug('[ContentSearch API] plugin %s: %d results', s, results[s]['total'])
        except Exception as e:
            results[s] = {'results': [], 'total': 0}
            log_debug_red('[ContentSearch API] plugin %s ERROR: %s', s, e)
    # Compute tags_by_category for each result
    cat_fields = {
        'tag_artist': 'artist',
        'tag_character': 'character',
        'tag_copyright': 'copyright',
        'tag_translator': 'translator',
        'tag_general': 'general',
        'tag_meta': 'meta',
        'tag_language': 'language',
        'tag_category': 'category',
    }
    cat_colors = {
        'artist': '#ff4444',
        'character': '#44cc44',
        'copyright': '#4488ff',
        'translator': '#ff8800',
        'general': '#cccccc',
        'meta': '#999999',
        'language': '#ffaa00',
        'category': '#aa66ff',
        'uncategorized': '#666666',
    }
    # Load DB categories for merging
    db_cat_map = {}
    try:
        _ensure_db_schema()
        db = _db_conn()
        db_rows = db.execute('SELECT tag_name, category FROM tag_category_members').fetchall()
        color_rows = db.execute('SELECT name, color FROM tag_categories').fetchall()
        db.close()
        for tag_name, cat_name in db_rows:
            db_cat_map[tag_name] = cat_name
        for cat_name, color in color_rows:
            cat_colors[cat_name] = color
    except Exception:
        pass
    for site_key, site_data in results.items():
        items = site_data.get('results', [])
        for r in items:
            all_categorized = set()
            tags_by_cat = {}
            for field, cat_name in cat_fields.items():
                tags = r.get(field, [])
                if tags:
                    tags_by_cat[cat_name] = tags
                    for t in tags:
                        all_categorized.add(t)
            remaining = [t for t in r.get('tags', []) if t not in all_categorized]
            uncategorized = []
            for t in remaining:
                db_cat = db_cat_map.get(t)
                if db_cat:
                    tags_by_cat.setdefault(db_cat, []).append(t)
                else:
                    uncategorized.append(t)
            if uncategorized:
                tags_by_cat['uncategorized'] = uncategorized
            r['tags_by_category'] = tags_by_cat
            # Extract author + ensure created_at for lightbox metadata
            if site_key == 'danbooru':
                artists = r.get('tag_artist') or []
                r['author'] = artists[0] if artists else ''
                r.setdefault('created_at', '')
            elif site_key == 'rule34':
                tags = r.get('tags', [])
                author = ''
                for tag in tags:
                    if isinstance(tag, str) and tag.startswith('author:'):
                        author = tag[len('author:'):].strip()
                        break
                r['author'] = author
                r.setdefault('created_at', '')
            elif site_key == 'nhentai':
                artist_tags = r.get('tag_artist') or []
                if artist_tags:
                    r['author'] = artist_tags[0] if isinstance(artist_tags, list) else str(artist_tags)
                else:
                    tags = r.get('tags', [])
                    author = ''
                    for tag in tags:
                        if isinstance(tag, str) and tag.startswith('artist:'):
                            author = tag.split(':', 1)[1].strip()
                            break
                    r['author'] = author
                r.setdefault('created_at', '')
            else:
                r.setdefault('author', '')
                r.setdefault('created_at', '')
    log_debug('[ContentSearch API] done: query="%s" total=%d', q, total)
    resp = {'results': results, 'total': total, 'cat_colors': cat_colors}
    if nh_key_warning:
        resp['nhentai_warning'] = True
    return jsonify(resp)

@app.route('/api/content-mgmt/plugin-sources')
@admin_required
@api_error_handler
def api_content_mgmt_plugin_sources():
    """Return search sources from loaded plugins that have search() capability."""
    sources = []
    pm = app.extensions.get('plugin_manager')
    loaded_plugins = app.extensions.get('plugins_loaded', {})
    if pm:
        for info in pm.list_loaded():
            if 'search' not in info.get('methods', []):
                continue
            name = info['name']
            # Try instance get_metadata() first (richer), fall back to plugin.json
            instance = loaded_plugins.get(name)
            instance_meta = {}
            if instance:
                try:
                    instance_meta = instance.get_metadata()
                except Exception:
                    pass
            meta = {**info['metadata'], **instance_meta}
            search_sites = meta.get('search_sites', []) or [name]
            for site_id in search_sites:
                # Detect gallery-type plugins (scraper.get_pages or direct get_pages)
                is_gallery = False
                if instance:
                    try:
                        is_gallery = (hasattr(instance, 'scraper') and hasattr(instance.scraper, 'get_pages')) or hasattr(instance, 'get_pages')
                    except Exception:
                        pass
                sources.append({
                    'id': site_id,
                    'label': meta.get('description', site_id),
                    'type': 'gallery' if is_gallery else 'single',
                    'gallery_type': meta.get('gallery_type', 'manga') if is_gallery else None,
                })
    return jsonify({'sources': sources})

@app.route('/api/content-mgmt/search/nhentai-gallery')
@admin_required
@api_error_handler
def api_content_search_nhentai_gallery():
    """Fetch full NHentai gallery metadata (tags by category + page URLs)."""
    gid = request.args.get('gid', '').strip()
    if not gid or not gid.isdigit():
        return jsonify({'error': 'invalid gid'}), 400
    settings = load_settings()
    backend_name = (settings.get('fetch_backend', {}) or {}).get('nhentai', 'api_raw')
    if backend_name == 'gallerydl':
        from backends.gallerydl import GalleryDlBackend
        backend = GalleryDlBackend()
        meta = backend.fetch_gallery(gid, settings)
    else:
        from backends.api_raw import ApiRawBackend
        backend = ApiRawBackend()
        meta = backend._fetch_nhentai(gid, settings)
    if not meta or not meta.get('media_id'):
        return jsonify({'error': 'gallery not found'}), 404
    return jsonify(meta)


@app.route('/api/content-mgmt/search/plugin-gallery')
@admin_required
@api_error_handler
def api_content_search_plugin_gallery():
    """Fetch manga gallery pages via plugin scraper. Returns page URLs + metadata.
    Query params: site (plugin search_site name, e.g. hentailive), url (manga URL).
    """
    site = request.args.get('site', '') or request.args.get('source', '')
    manga_url = request.args.get('url', '')
    if not site or not manga_url:
        return jsonify({'error': 'site and url required'}), 400

    _, instance = _get_plugin_for_site(site)
    if not instance:
        return jsonify({'error': f'plugin for site "{site}" not available'}), 503

    # Support both scraper.get_pages() and direct get_pages()
    get_pages_fn = None
    get_details_fn = None
    if hasattr(instance, 'scraper') and instance.scraper and hasattr(instance.scraper, 'get_pages'):
        get_pages_fn = instance.scraper.get_pages
        if hasattr(instance.scraper, 'get_details'):
            get_details_fn = instance.scraper.get_details
    elif hasattr(instance, 'get_pages'):
        get_pages_fn = instance.get_pages
        if hasattr(instance, 'get_details'):
            get_details_fn = instance.get_details

    if not get_pages_fn:
        return jsonify({'error': f'plugin for site "{site}" does not support gallery'}), 503

    try:
        pages = get_pages_fn(manga_url)
        if not pages:
            return jsonify({'error': 'no pages found for this manga'}), 404

        page_urls = [p.get('image_url', '') for p in pages]
        page_types = [p.get('type', 'image') for p in pages]
        page_posters = [p.get('preview_url', '') for p in pages]

        details_obj = None
        if get_details_fn:
            try:
                details = get_details_fn(manga_url)
                if isinstance(details, dict):
                    inner = details.get('details') or details
                    details_obj = SimpleNamespace(
                        title=inner.get('title', ''),
                        tags=inner.get('tags', []),
                        description=inner.get('description', ''),
                        author=inner.get('author', ''),
                        cover_url=inner.get('cover_url', ''),
                    )
                elif details:
                    details_obj = details
            except Exception:
                pass

        meta = instance.get_metadata()
        gallery_type = meta.get('gallery_type', 'manga')

        return jsonify({
            'success': True,
            'page_urls': page_urls,
            'page_types': page_types,
            'page_posters': page_posters,
            'num_pages': len(pages),
            'title': details_obj.title if details_obj else '',
            'tags': details_obj.tags if details_obj else [],
            'description': details_obj.description if details_obj else '',
            'author': details_obj.author if details_obj else '',
            'cover_url': details_obj.cover_url if details_obj else '',
            'gallery_type': gallery_type,
        })
    except Exception as e:
        log_error('[plugin-gallery] error site=%s: %s', site, e)
        return jsonify({'error': str(e)}), 500


@app.route('/api/content-mgmt/search/download', methods=['GET', 'POST'])
@auth_required
@api_error_handler
def api_content_search_download():
    """Download a remote file to the gallery directory and save tags to DB."""
    if request.method == 'POST':
        data = request.get_json()
        if data is None:
            return jsonify({'error': 'no data'}), 400
        url = (data.get('url') or '').strip()
        source = (data.get('source') or '').strip()
        tags_str = (data.get('tags') or '').strip()
        tags_by_category = data.get('tags_by_category') or {}
    else:
        url = request.args.get('url', '').strip()
        source = request.args.get('source', '').strip()
        tags_str = request.args.get('tags', '').strip()
        tags_by_category = {}

    if not url or not source:
        return jsonify({'error': 'Missing url or source'}), 400

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'Media directory not configured'}), 400

    # Check storage is mounted (not empty)
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return jsonify({'error': 'storage_empty', 'message': _('contentSearchStorageEmpty')}), 400

    if not re.match(r'^[a-zA-Z0-9]+$', source):
        return jsonify({'error': 'Invalid source name'}), 400

    _SOURCE_FOLDER = {
        'r34': 'Rule34', 'dan': 'Danbooru',
        'nhentai': 'nHentai', 'eh': 'E-Hentai',
    }
    plugin_folder = _get_plugin_download_folder(source)
    source = plugin_folder or _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = settings.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        return jsonify({'error': 'Cannot create directory: ' + str(e)}), 500

    from urllib.parse import urlparse
    parsed = urlparse(url)
    filename = os.path.basename(parsed.path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        try:
            r = requests.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=60, stream=True)
            r.raise_for_status()
            with open(target_path, 'wb') as f:
                for chunk in r.iter_content(chunk_size=8192):
                    f.write(chunk)
            log_info('[ContentSearch] Downloaded: %s -> %s', url, target_path)
            was_downloaded = True
        except Exception as e:
            return jsonify({'error': 'Download failed: ' + str(e)}), 500

    # ── Save file + tags to DB ──
    rel_path = os.path.relpath(target_path, media_dir)
    _ensure_db_schema()

    if tags_str:
        existing = find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        name = os.path.basename(rel_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        gd = settings.get('gallery_dir', 'Gallery')
        cd = settings.get('comics_dir', 'Comics')
        dd = settings.get('downloads_dir', 'Downloads')
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        db = _db_conn()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=?, mtime=? WHERE path=?',
                       [merged, width or existing.get('width', 0), height or existing.get('height', 0),
                        int(os.path.getmtime(target_path)), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, name, ftype, stat.st_size, int(stat.st_mtime), merged, width, height,
                 int(time.time()), folder_type]
            )
        db.commit()
        db.close()
        log_info('[ContentSearch] Saved tags for %s: %d tags', rel_path, len(auto_set))

    # ── Save tag categories (Danbooru only) ──
    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dan_result = {}
        for short_cat, tag_list in tags_by_category.items():
            if isinstance(tag_list, list):
                dan_result['tag_' + short_cat] = tag_list
        _ensure_categories(dan_result)

    return jsonify({'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)})

@app.route('/api/content-mgmt/search/check-manga-dir')
@auth_required
@api_error_handler
def api_content_search_check_manga_dir():
    """Check if a manga folder already exists for this gid."""
    gid = request.args.get('gid', '').strip()
    media_id = request.args.get('media_id', '').strip()
    title = request.args.get('title', '').strip()
    if not gid:
        return jsonify({'error': 'Missing gid'}), 400

    s = load_settings()
    media_dir = s.get('media_dir', '')
    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name) if media_dir else ''
    dir_exists = bool(target_dir and os.path.isdir(target_dir) and os.listdir(target_dir))

    existing_comics = None
    try:
        db = _db_conn()
        row = db.execute('SELECT id, title FROM comics WHERE source=? AND source_id=?',
                         ['nhentai', str(gid)]).fetchone()
        if row:
            existing_comics = {'id': row[0], 'title': row[1]}
        db.close()
    except Exception:
        pass

    return jsonify({
        'exists': dir_exists,
        'dir': target_dir if media_dir else '',
        'comics': existing_comics
    })

@app.route('/api/content-mgmt/search/download-manga', methods=['POST'])
@auth_required
@api_error_handler
def api_content_search_download_manga():
    """Download all pages of an NHentai gallery into a subfolder."""
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400

    source = (data.get('source') or '').strip()
    gid = data.get('gid')
    media_id = data.get('media_id')
    num_pages = int(data.get('num_pages') or 1)
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()

    if not gid or not media_id:
        return jsonify({'error': 'Missing gid or media_id'}), 400

    settings = load_settings()
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'Media directory not configured'}), 400

    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        return jsonify({'error': 'storage_empty', 'message': _('contentSearchStorageEmpty')}), 400

    # Folder: <media_dir>/<downloads_dir>/nhentai/<title_slug>_<gid>/
    dl_dir = settings.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)
    try:
        os.makedirs(target_dir, exist_ok=True)
    except Exception as e:
        return jsonify({'error': 'Cannot create directory: ' + str(e)}), 500

    _ensure_db_schema()
    gd = settings.get('gallery_dir', 'Gallery')
    cd = settings.get('comics_dir', 'Comics')
    dd = settings.get('downloads_dir', 'Downloads')

    from concurrent.futures import ThreadPoolExecutor, as_completed

    # ── Fetch gallery info for correct page extensions ──
    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        r = requests.get(f'https://nhentai.net/api/v2/galleries/{gid}',
                        headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'}, timeout=15)
        if r.status_code == 200:
            d = r.json()
            for t in d.get('tags', []):
                name = t.get('name', '')
                ttype = t.get('type', 'tag')
                if name:
                    api_tags.append(name)
                    api_tag_types[name] = ttype
            pages = d.get('pages', [])
            for i, pg in enumerate(pages, 1):
                path = pg.get('path', '')
                if path:
                    page_urls.append(f"https://i.nhentai.net/{path}")
    except Exception:
        pass

    # Merge frontend tags with API tags
    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))

    if not page_urls:
        # Fallback: .jpg only (most common)
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    log_info('[ContentSearch] Manga start: gid=%s title="%s" pages=%d dir=%s',
             gid, title or '(no title)', len(page_urls), target_dir)

    # ── Download pages concurrently ──
    def _dl_page(url, path):
        r = requests.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=30)
        r.raise_for_status()
        with open(path, 'wb') as f:
            f.write(r.content)

    downloaded = {}
    errors = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {}
        for n, url in enumerate(page_urls, 1):
            ext = url.rsplit('.', 1)[-1]
            filename = str(n) + '.' + ext
            target_path = os.path.join(target_dir, filename)
            if os.path.exists(target_path):
                downloaded[n] = (target_path, filename, ext)
                continue
            futs[pool.submit(_dl_page, url, target_path)] = (n, filename, ext)

        for f in as_completed(futs):
            n, filename, ext = futs[f]
            try:
                f.result()
                downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
            except Exception as e:
                log_error('[ContentSearch] manga page %d FAILED: %s', n, e)
                errors += 1

    # ── Index in DB ──
    count = 0
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path)

        ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')

        log_debug('[ContentSearch] manga page %d/%d: OK %dx%d %.1fKB tags=%d',
                 n, len(page_urls), w, h, stat.st_size / 1024, len(auto_set))

        existing = find_file_in_db(rel_path)
        db = _db_conn()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=? WHERE path=?',
                       [merged, w or existing.get('width', 0), h or existing.get('height', 0), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, filename, ftype, stat.st_size, int(stat.st_mtime), merged, w, h,
                 int(time.time()), folder_type]
            )
        # Save individual tags to file_tags table
        if api_tags:
            for tag in api_tags:
                db.execute('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
                           [rel_path, tag, 'nhentai'])
        db.commit()
        db.close()
        count += 1

    log_info('[ContentSearch] Manga downloaded: gid=%s, %d pages, %d errors', gid, count, errors)

    # Auto-add comics entry
    comics_id = None
    if count > 0:
        try:
            db = _db_conn()
            existing = db.execute('SELECT id FROM comics WHERE source=? AND source_id=?',
                                  ['nhentai', str(gid)]).fetchone()
            if existing:
                comics_id = existing[0]
                log_info('[ContentSearch] manga gid=%s: comics already exists id=%d, skipping', gid, comics_id)
                db.close()
            else:
                pages_rel = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f))
                )
                pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                comics_title = title or 'NHentai #' + str(gid)
                cover = pages_rel[0] if pages_rel else None
                c = db.execute('INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                               [comics_title, cover, 'nhentai', str(gid), tags_str or None])
                comics_id = c.lastrowid
                for i, p in enumerate(pages_rel):
                    db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                               [comics_id, i + 1, p])
                db.commit()
                # Insert NHentai tags into tag_category_members for left panel
                if api_tags and api_tag_types:
                    try:
                        for ntype, cat in _NHENTAI_TYPE_MAP.items():
                            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                       [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
                        for tag_name in api_tags:
                            ntype = api_tag_types.get(tag_name, 'tag')
                            cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                            db.execute("""
                                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                                VALUES (?, ?, 'nhentai', ?)
                                ON CONFLICT(tag_name) DO UPDATE SET
                                    category = excluded.category,
                                    source = 'nhentai',
                                    last_updated = excluded.last_updated
                            """, [tag_name, cat, int(time.time())])
                        db.commit()
                        log_info('[ContentSearch] manga gid=%s: inserted %d tags into tag_category_members',
                                 gid, len(api_tags))
                    except Exception as e:
                        log_error('[ContentSearch] Failed to insert NHentai categories for gid=%s: %s', gid, e)
                db.close()
                log_info('[ContentSearch] Comics auto-created: id=%d title="%s" pages=%d', comics_id, comics_title, len(pages_rel))
        except Exception as e:
            log_error('[ContentSearch] Comics auto-create failed: %s', e)

    return jsonify({'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id})

# ── Background download wrappers ──

def _bg_download_file(url, source, tags_str, tags_by_category):
    """Download helper that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')
    if not re.match(r'^[a-zA-Z0-9]+$', source):
        raise ValueError('Invalid source name')

    _SOURCE_FOLDER = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
    source = _SOURCE_FOLDER.get(source, source.lower())
    dl_dir = s.get('downloads_dir', 'Downloads')
    target_dir = os.path.join(media_dir, dl_dir, source)
    os.makedirs(target_dir, exist_ok=True)

    from urllib.parse import urlparse
    filename = os.path.basename(urlparse(url).path) or 'download'
    filename = os.path.basename(filename)
    target_path = os.path.join(target_dir, filename)

    was_downloaded = False
    if not os.path.exists(target_path):
        r = requests.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=60, stream=True)
        r.raise_for_status()
        with open(target_path, 'wb') as f:
            for chunk in r.iter_content(chunk_size=8192):
                f.write(chunk)
        was_downloaded = True

    _ensure_db_schema()
    if tags_str:
        rel_path = os.path.relpath(target_path, media_dir)
        existing = find_file_in_db(rel_path)
        ext = os.path.splitext(target_path)[1].lower()
        ftype = _get_file_type(ext)
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        width = height = 0
        if ftype == 'image':
            width, height = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        gd = s.get('gallery_dir', 'Gallery')
        cd = s.get('comics_dir', 'Comics')
        dd = s.get('downloads_dir', 'Downloads')
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        db = _db_conn()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=?, mtime=? WHERE path=?',
                       [merged, width or existing.get('width', 0), height or existing.get('height', 0),
                        int(os.path.getmtime(target_path)), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, os.path.basename(rel_path), ftype, stat.st_size, int(stat.st_mtime), merged, width, height,
                 int(time.time()), folder_type])
        db.commit()
        db.close()

    if tags_by_category and source.lower() in ('danbooru', 'dan'):
        dr = {}
        for sc, tl in tags_by_category.items():
            if isinstance(tl, list):
                dr['tag_' + sc] = tl
        _ensure_categories(dr)

    return {'path': target_path, 'exists': not was_downloaded, 'tags_saved': bool(tags_str)}

def _bg_download_manga(gid, media_id, num_pages, title, tags_str, overwrite=False):
    """Download helper for manga that returns dict or raises on error."""
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    dl_dir = s.get('downloads_dir', 'Downloads')
    folder_name = str(gid)
    if title:
        safe_title = re.sub(r'[^\w\s-]', '', title).strip().replace(' ', '_')[:80]
        if safe_title:
            folder_name = safe_title + '_' + str(gid)
    target_dir = os.path.join(media_dir, dl_dir, 'nHentai', folder_name)

    # If overwrite requested, delete existing files
    if overwrite and os.path.isdir(target_dir):
        for f in os.listdir(target_dir):
            fp = os.path.join(target_dir, f)
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except Exception:
                pass
        log_info('[BgTask] manga gid=%s: cleared existing files for re-download', gid)

    os.makedirs(target_dir, exist_ok=True)

    _ensure_db_schema()
    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    from concurrent.futures import ThreadPoolExecutor, as_completed
    page_urls = []
    api_tags = []
    api_tag_types = {}
    try:
        r = requests.get(f'https://nhentai.net/api/v2/galleries/{gid}',
                        headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'}, timeout=15)
        if r.status_code == 200:
            d = r.json()
            # Extract tags from NHentai API v2 response with their types
            for t in d.get('tags', []):
                name = t.get('name', '')
                ttype = t.get('type', 'tag')
                if name:
                    api_tags.append(name)
                    api_tag_types[name] = ttype
            pages = d.get('pages', [])
            for i, pg in enumerate(pages, 1):
                path = pg.get('path', '')
                if path:
                    page_urls.append(f"https://i.nhentai.net/{path}")
    except Exception:
        pass
    # Merge frontend tags with API tags
    if api_tags:
        all_tags = set()
        if tags_str:
            all_tags.update(t.strip() for t in tags_str.split(',') if t.strip())
        all_tags.update(api_tags)
        tags_str = ','.join(sorted(all_tags))
        log_debug('[BgTask] manga gid=%s: merged %d API tags with frontend tags -> %d total', gid, len(api_tags), len(all_tags))
    if not page_urls:
        for i in range(1, num_pages + 1):
            page_urls.append(f"https://i.nhentai.net/galleries/{media_id}/{i}.jpg")

    def _dl(url, path):
        r = requests.get(url, headers={'User-Agent': 'MediaVault/1.0'}, timeout=30)
        r.raise_for_status()
        with open(path, 'wb') as f:
            f.write(r.content)

    downloaded = {}
    errors = 0
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {}
        for n, url in enumerate(page_urls, 1):
            ext = url.rsplit('.', 1)[-1]
            filename = str(n) + '.' + ext
            target_path = os.path.join(target_dir, filename)
            if os.path.exists(target_path):
                downloaded[n] = (target_path, filename, ext)
                continue
            futs[pool.submit(_dl, url, target_path)] = (n, filename, ext)
        total_pages = len(page_urls)
        for f in as_completed(futs):
            n, filename, ext = futs[f]
            try:
                f.result()
                downloaded[n] = (os.path.join(target_dir, filename), filename, ext)
                done = len(downloaded)
                log_debug('[BgTask] manga gid=%s: page %d/%d downloaded (%d/%d)',
                         gid, n, total_pages, done, total_pages)
            except Exception as e:
                log_error('[BgTask] manga gid=%s: page %d FAILED: %s', gid, n, e)
                errors += 1

    count = 0
    log_debug('[BgTask] manga gid=%s: saving %d pages to DB...', gid, len(downloaded))
    for n in sorted(downloaded):
        target_path, filename, ext = downloaded[n]
        rel_path = os.path.relpath(target_path, media_dir)
        ftype = 'image'
        auto_tags = _get_auto_tags(target_path)
        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                auto_set.add(t)
        stat = os.stat(target_path)
        w, h = _get_image_dimensions(target_path)
        ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
        if ar_tag:
            auto_set.add(ar_tag)
        merged = ','.join(sorted(auto_set))
        first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
        folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')
        existing = find_file_in_db(rel_path)
        db = _db_conn()
        if existing:
            existing_tags = existing['tags'] or ''
            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            existing_set.update(auto_set)
            merged = ','.join(sorted(existing_set))
            db.execute('UPDATE files SET tags=?, width=?, height=? WHERE path=?',
                       [merged, w or existing.get('width', 0), h or existing.get('height', 0), rel_path])
        else:
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type) VALUES (?,?,?,?,?,?,?,?,?,?)',
                [rel_path, filename, ftype, stat.st_size, int(stat.st_mtime), merged, w, h,
                 int(time.time()), folder_type])
        # Save individual tags to file_tags table
        if api_tags:
            for tag in api_tags:
                db.execute('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
                           [rel_path, tag, 'nhentai'])
        db.commit()
        db.close()
        count += 1

    comics_id = None
    if count > 0:
        try:
            db = _db_conn()
            # Check if comics already exists for this source_id
            existing = db.execute('SELECT id FROM comics WHERE source=? AND source_id=?',
                                  ['nhentai', str(gid)]).fetchone()
            if existing:
                comics_id = existing[0]
                # Обновляем tags в comics.tags — это CSV-строка, основное хранилище тегов комикса
                if tags_str:
                    db.execute('UPDATE comics SET tags=? WHERE id=?', [tags_str, comics_id])
                    # comic_tags НЕ нужна: теги уже есть в comics.tags, а tag_category_members
                    # (глобальный реестр для левой панели) заполняется ниже отдельно
                db.commit()
                log_info('[BgTask] manga gid=%s: comics already exists id=%d, updated tags', gid, comics_id)
                db.close()
            else:
                comics_title = title or 'NHentai #' + str(gid)
                pages_rel = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f))
                )
                pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                cover = pages_rel[0] if pages_rel else None
                c = db.execute('INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                               [comics_title, cover, 'nhentai', str(gid), tags_str or None])
                comics_id = c.lastrowid
                for i, p in enumerate(pages_rel):
                    db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                               [comics_id, i + 1, p])
                # comic_tags не нужна: теги комикса хранятся в comics.tags (CSV-строка),
                # а tag_category_members для левой панели заполняется ниже
                db.commit()
                log_info('[BgTask] manga gid=%s: comics created id=%d title="%s" pages=%d tags=%d',
                         gid, comics_id, comics_title, len(pages_rel), len(api_tags))
        except Exception as e:
            log_error('[BgTask] Comics auto-create failed for gid=%s: %s', gid, e)

    # Insert NHentai tags into tag_category_members for left panel
    if api_tags and api_tag_types:
        try:
            db = _db_conn()
            for ntype, cat in _NHENTAI_TYPE_MAP.items():
                db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                           [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
            for tag_name in api_tags:
                ntype = api_tag_types.get(tag_name, 'tag')
                cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                db.execute("""
                    INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                    VALUES (?, ?, 'nhentai', ?)
                    ON CONFLICT(tag_name) DO UPDATE SET
                        category = excluded.category,
                        source = 'nhentai',
                        last_updated = excluded.last_updated
                """, [tag_name, cat, int(time.time())])
            db.commit()
            db.close()
            log_info('[BgTask] manga gid=%s: inserted %d tags into tag_category_members',
                     gid, len(api_tags))
        except Exception as e:
            log_error('[BgTask] Failed to insert NHentai categories for gid=%s: %s', gid, e)

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}

@app.route('/api/content-mgmt/search/download-async', methods=['POST'])
@auth_required
@api_error_handler
def api_content_search_download_async():
    """Start a single-file download in background. Returns task_id immediately."""
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    url = (data.get('url') or '').strip()
    source = (data.get('source') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}
    if not url or not source:
        return jsonify({'error': 'Missing url or source'}), 400

    task_id = _start_background_task('single', _bg_download_file, url, source, tags_str, tags_by_category)
    return jsonify({'task_id': task_id})

@app.route('/api/content-mgmt/search/download-manga-async', methods=['POST'])
@auth_required
@api_error_handler
def api_content_search_download_manga_async():
    """Start a manga download in background. Returns task_id immediately."""
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    gid = data.get('gid')
    media_id = data.get('media_id')
    num_pages = int(data.get('num_pages') or 1)
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    overwrite = data.get('overwrite') is True
    if not gid or not media_id:
        return jsonify({'error': 'Missing gid or media_id'}), 400

    task_id = _start_background_task('manga', _bg_download_manga, gid, media_id, num_pages, title, tags_str, overwrite)
    return jsonify({'task_id': task_id})


@app.route('/api/content-mgmt/search/download-plugin-async', methods=['POST'])
@admin_required
@api_error_handler
def api_content_search_download_plugin_async():
    """Start async download of plugin manga pages. Returns task_id.
    JSON body: site (search_site name), url, title (optional), tags (optional).
    """
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    site = (data.get('site') or data.get('source') or '').strip()
    manga_url = (data.get('url') or '').strip()
    title = (data.get('title') or '').strip()
    tags_str = (data.get('tags') or '').strip()
    request_comic = data.get('request_comic', True)
    comic_title = (data.get('comic_title') or '').strip()
    if not site or not manga_url:
        return jsonify({'error': 'site and url required'}), 400

    _, instance = _get_plugin_for_site(site)
    if not instance or not hasattr(instance, 'scraper') or not instance.scraper:
        return jsonify({'error': f'plugin for site "{site}" not available'}), 503

    task_id = _start_background_task(site, _bg_download_plugin, site, manga_url, title, tags_str, instance.scraper, request_comic, comic_title)
    return jsonify({'task_id': task_id})


def _bg_download_plugin(site, manga_url, title, tags_str, scraper, request_comic=False, comic_title=''):
    """Background task: download all pages of a plugin manga (e.g. hentailive).

    Follows the same pattern as _bg_download_manga().
    site — plugin search_site name (e.g. 'hentailive'), used for folder/source resolution.
    request_comic — if True and all downloaded files are images, create a comics entry.
    comic_title — optional custom title for the comics entry.
    """
    s = load_settings()
    media_dir = s.get('media_dir', '')
    if not media_dir:
        raise ValueError('Media directory not configured')
    if not os.path.isdir(media_dir) or not os.listdir(media_dir):
        raise ValueError('storage_empty')

    if not scraper:
        raise ValueError(f'scraper for site "{site}" not available')

    dl_dir = s.get('downloads_dir', 'Downloads')
    gd = s.get('gallery_dir', 'Gallery')
    cd = s.get('comics_dir', 'Comics')
    dd = s.get('downloads_dir', 'Downloads')

    # Resolve download folder from plugin metadata (e.g. 'HentaiChan')
    download_folder = _get_plugin_download_folder(site) or site.capitalize()

    # Get pages via scraper
    pages = scraper.get_pages(manga_url)
    if not pages:
        raise ValueError('no pages returned from scraper')

    # Extract manga ID from URL
    manga_id = scraper._extract_manga_id(manga_url) or manga_url.rstrip('/').rsplit('/', 1)[-1]
    if manga_id and manga_id.endswith('.html'):
        manga_id = manga_id.rsplit('.', 1)[0]
    manga_id_str = str(manga_id)

    # Get tags for indexing (need early for folder naming)
    all_tags = set()
    if tags_str:
        for t in tags_str.split(','):
            t = t.strip()
            if t:
                all_tags.add(t)

    # Try to get details for richer tags
    api_tags = []
    details = None
    details = scraper.get_details(manga_url)
    if details:
        inner = details.get('details') if isinstance(details, dict) else details
        if inner and inner.get('tags'):
            api_tags = []
            for t in (inner.get('tags', []) or []):
                tag_name = t.get('name', '') if isinstance(t, dict) else t
                if tag_name:
                    all_tags.add(tag_name)
                    api_tags.append(tag_name)
        if inner and inner.get('author'):
            author_val = inner['author']
            if isinstance(author_val, dict):
                author_name = author_val.get('username', '') or author_val.get('name', '')
            else:
                author_name = author_val
            if author_name:
                author_tag = 'author:' + author_name.replace(' ', '_')
                all_tags.add(author_tag)
                api_tags.append(author_tag)
        if inner and inner.get('series'):
            series_val = inner['series']
            if isinstance(series_val, dict):
                series_name = series_val.get('name', '') or series_val.get('title', '')
            else:
                series_name = series_val
            if series_name:
                series_tag = 'series:' + series_name.replace(' ', '_')
                all_tags.add(series_tag)
                api_tags.append(series_tag)
        if inner and inner.get('translator'):
            translator_val = inner['translator']
            if isinstance(translator_val, dict):
                translator_name = translator_val.get('name', '') or translator_val.get('username', '')
            else:
                translator_name = translator_val
            if translator_name:
                translator_tag = 'translator:' + translator_name.replace(' ', '_')
                all_tags.add(translator_tag)
                api_tags.append(translator_tag)

    def _slugify_tag(tag):
        return re.sub(r'[^\w\s-]', '', tag).strip().replace(' ', '-')[:50]

    sorted_tags = sorted(all_tags)
    tag_slugs = [_slugify_tag(t) for t in sorted_tags[:3] if _slugify_tag(t)]
    if tag_slugs:
        folder_name = '-'.join(tag_slugs) + '-' + manga_id_str
    else:
        folder_name = manga_id_str
    target_dir = os.path.join(media_dir, dl_dir, download_folder, folder_name)
    os.makedirs(target_dir, exist_ok=True)

    log_info('[BgTask] plugin site=%s manga=%s: target dir=%s, pages=%d', site, manga_id_str, target_dir, len(pages))

    _ensure_db_schema()

    merged_tags_str = ','.join(sorted(all_tags))

    # Download pages concurrently
    from concurrent.futures import ThreadPoolExecutor, as_completed

    downloaded = {}
    errors = 0
    page_types = {}

    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = {}
        for p in pages:
            n = p['page_number'] if isinstance(p, dict) else p.page_number
            page_content_type = ''
            if isinstance(p, dict):
                page_content_type = (p.get('type') or p.get('content_type') or '').lower()
            img_url = p.get('cdn_url') if isinstance(p, dict) else getattr(p, 'cdn_url', None) or ''
            if not img_url:
                img_url = p['image_url'] if isinstance(p, dict) else p.image_url
            if site == 'joyreactor' and '/manganew_thumbs/' in img_url:
                img_url = re.sub(r'img(\d)\.imgschan\.xyz/manganew_thumbs/', r'mimg\1.imgschan.xyz/manganew/', img_url)
            ext = img_url.rsplit('.', 1)[-1].split('?')[0] if '.' in img_url else 'jpg'
            filename = f"{n}.{ext}"
            target_path = os.path.join(target_dir, filename)
            page_types[n] = page_content_type
            if os.path.exists(target_path):
                downloaded[n] = (target_path, filename, ext)
                continue
            futs[pool.submit(_dl_plugin_page, scraper, img_url, site)] = (n, filename, ext, target_path)

        for f in as_completed(futs):
            n, filename, ext, target_path = futs[f]
            try:
                img_data = f.result()
                if img_data:
                    with open(target_path, 'wb') as fout:
                        fout.write(img_data)
                    downloaded[n] = (target_path, filename, ext)
                    log_debug('[BgTask] plugin site=%s manga=%s: page %d OK', site, manga_id_str, n)
                else:
                    log_error('[BgTask] plugin site=%s manga=%s: page %d EMPTY', site, manga_id_str, n)
                    errors += 1
            except Exception as e:
                log_error('[BgTask] plugin site=%s manga=%s: page %d FAILED: %s', site, manga_id_str, n, e)
                errors += 1

    count = 0
    log_debug('[BgTask] plugin site=%s manga=%s: saving %d pages to DB...', site, manga_id_str, len(downloaded))

    has_video = any(t in ('video',) for t in page_types.values())
    all_images = all(t in ('image', 'gif', '') for t in page_types.values())
    should_create_comic = request_comic and len(downloaded) > 1 and all_images

    # Single connection for all DB ops to avoid "database is locked" from thread contention
    db = _db_conn()
    try:
        for n in sorted(downloaded):
            target_path, filename, ext = downloaded[n]
            rel_path = os.path.relpath(target_path, media_dir)
            ftype = 'image'
            auto_tags = _get_auto_tags(target_path)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in merged_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(target_path)
            w, h = _get_image_dimensions(target_path)
            ar_tag = _get_aspect_ratio_tag(w, h) if w and h else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            first_dir = rel_path.split('/')[0] if '/' in rel_path else ''
            folder_type = {gd: 'gallery', cd: 'comics', dd: 'downloads'}.get(first_dir, 'gallery')

            existing_row = db.execute('SELECT tags FROM files WHERE path=?', [rel_path]).fetchone()
            if existing_row:
                existing_tags = existing_row[0] or ''
                existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                existing_set.update(auto_set)
                merged = ','.join(sorted(existing_set))
                db.execute('UPDATE files SET tags=?, width=?, height=? WHERE path=?',
                           [merged, w or 0, h or 0, rel_path])
            else:
                phash = _compute_dhash(target_path) if ftype == 'image' else ''
                db.execute(
                    'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                    [rel_path, filename, ftype, stat.st_size, int(stat.st_mtime), merged, w, h,
                     int(time.time()), folder_type, phash])
            if api_tags:
                for tag in api_tags:
                    db.execute('INSERT OR REPLACE INTO file_tags (path, tag, source) VALUES (?, ?, ?)',
                               [rel_path, tag, site])
            count += 1

            # Commit every 10 pages to keep WAL manageable
            if count % 10 == 0:
                db.commit()

        db.commit()

        # Insert tags into tag_category_members for category-aware display in lightbox
        if api_tags:
            try:
                for ttag in api_tags:
                    cat_name = 'general'
                    if ttag.startswith('author:'):
                        cat_name = 'artist'
                    elif ttag.startswith('series:'):
                        cat_name = 'copyright'
                    elif ttag.startswith('translator:'):
                        cat_name = 'translator'
                    db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                               [cat_name, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    db.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(tag_name) DO UPDATE SET
                            category = excluded.category, last_updated = excluded.last_updated""",
                               [ttag, cat_name, site, int(time.time())])
            except Exception:
                pass

        if request_comic:
            try:
                sorted_pages = sorted(
                    os.path.relpath(os.path.join(target_dir, f), media_dir)
                    for f in os.listdir(target_dir)
                    if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'))
                )
                sorted_pages.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                meta_author = ''
                meta_series = ''
                meta_translator = ''
                if inner:
                    author_val = inner.get('author', '')
                    if isinstance(author_val, dict):
                        meta_author = author_val.get('username', '') or author_val.get('name', '')
                    else:
                        meta_author = author_val or ''
                    series_val = inner.get('series', '')
                    if isinstance(series_val, dict):
                        meta_series = series_val.get('name', '') or series_val.get('title', '')
                    else:
                        meta_series = series_val or ''
                    translator_val = inner.get('translator', '')
                    if isinstance(translator_val, dict):
                        meta_translator = translator_val.get('name', '') or translator_val.get('username', '')
                    else:
                        meta_translator = translator_val or ''
                metadata = {
                    'version': 1,
                    'title': title or f'{download_folder} #{manga_id_str}',
                    'source': site,
                    'source_id': manga_id_str,
                    'source_url': manga_url,
                    'author': meta_author,
                    'series': meta_series,
                    'translator': meta_translator,
                    'tags': sorted(all_tags),
                    'cover': sorted_pages[0] if sorted_pages else None,
                    'pages': sorted_pages,
                    'download_date': int(time.time()),
                }
                with open(os.path.join(target_dir, 'metadata.json'), 'w', encoding='utf-8') as mf:
                    json.dump(metadata, mf, ensure_ascii=False, indent=2)
                log_info('[BgTask] plugin site=%s manga=%s: metadata.json created', site, manga_id_str)
            except Exception as e:
                log_error('[BgTask] metadata.json creation failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)

        comics_id = None
        if should_create_comic and count > 0:
            try:
                existing = db.execute('SELECT id FROM comics WHERE source=? AND source_id=?',
                                      [site, manga_id_str]).fetchone()
                if existing:
                    comics_id = existing[0]
                    if merged_tags_str:
                        db.execute('UPDATE comics SET tags=? WHERE id=?', [merged_tags_str, comics_id])
                    db.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics already exists id=%d, updated tags', site, manga_id_str, comics_id)
                else:
                    resolved_comic_title = comic_title or title or f'{download_folder} #{manga_id_str}'
                    _img_exts = ('.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif')
                    pages_rel = sorted(
                        os.path.relpath(os.path.join(target_dir, f), media_dir)
                        for f in os.listdir(target_dir)
                        if os.path.isfile(os.path.join(target_dir, f)) and f.lower().endswith(_img_exts)
                    )
                    pages_rel.sort(key=lambda x: int(os.path.splitext(os.path.basename(x))[0]))
                    cover = pages_rel[0] if pages_rel else None
                    c = db.execute(
                        'INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                        [resolved_comic_title, cover, site, manga_id_str, merged_tags_str or None])
                    comics_id = c.lastrowid
                    for i, p in enumerate(pages_rel):
                        db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                                   [comics_id, i + 1, p])
                    db.commit()
                    log_info('[BgTask] plugin site=%s manga=%s: comics created id=%d title="%s" pages=%d tags=%d',
                             site, manga_id_str, comics_id, resolved_comic_title, len(pages_rel), len(all_tags))
            except Exception as e:
                log_error('[BgTask] Comics auto-create failed for plugin site=%s manga=%s: %s', site, manga_id_str, e)
    finally:
        db.close()

    return {'ok': True, 'count': count, 'errors': errors, 'dir': target_dir, 'comics_id': comics_id}


def _dl_plugin_page(scraper, img_url, site='plugin'):
    """Download one page image via plugin scraper. Returns bytes or None."""
    try:
        return scraper.download_image(img_url)
    except Exception as e:
        log_error('[plugin] site=%s download failed: %s: %s', site, img_url, e)
        return None


@app.route('/api/content-mgmt/search/task/<task_id>')
@auth_required
@api_error_handler
def api_content_search_task_status(task_id):
    """Return status of a background download task."""
    with _download_tasks_lock:
        t = _download_tasks.get(task_id)
        if not t:
            return jsonify({'error': 'task not found'}), 404
        return jsonify({
            'type': t['type'], 'status': t['status'],
            'progress': t['progress'], 'total': t['total'], 'errors': t['errors'],
            'message': t.get('message', ''),
            'result': t.get('result_data')
        })

@app.route('/api/mount-check')
@auth_required
@api_error_handler
def api_mount_check():
    """Check if media_dir is mounted (has files)."""
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'mounted': False, 'empty': True, 'message': _('contentSearchStorageEmpty')})
    if not os.path.isdir(media_dir):
        return jsonify({'mounted': False, 'empty': True, 'message': _('contentSearchStorageEmpty')})
    try:
        entries = os.listdir(media_dir)
        has_content = any(not e.startswith('.') for e in entries)
        if not has_content:
            if 'Cryptomator' in media_dir:
                msg = _('storageEmptyVaultLocked')
            else:
                msg = _('contentSearchStorageEmpty')
            return jsonify({'mounted': True, 'empty': True, 'message': msg})
        return jsonify({'mounted': True, 'empty': False})
    except Exception as e:
        return jsonify({'mounted': False, 'empty': True, 'message': str(e)})

@app.route('/api/content-mgmt/search/create-folders', methods=['POST'])
@admin_required
@api_error_handler
def api_content_search_create_folders():
    """Create Gallery/, Comics/, Downloads/ subdirs in media_dir."""
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'media_dir not configured'}), 400
    if not os.path.isdir(media_dir):
        return jsonify({'error': 'media_dir does not exist'}), 400
    created = []
    existing = []
    for sub in [settings.get('gallery_dir', 'Gallery'), settings.get('comics_dir', 'Comics'), settings.get('downloads_dir', 'Downloads')]:
        path = os.path.join(media_dir, sub)
        try:
            if os.path.isdir(path):
                existing.append(sub)
            else:
                os.makedirs(path, exist_ok=True)
                created.append(sub)
        except Exception as e:
            return jsonify({'error': 'Cannot create ' + sub + ': ' + str(e)}), 500
    log_info('[ContentSearch] Folders: created=%s existing=%s', ', '.join(created) or '-', ', '.join(existing) or '-')
    return jsonify({'ok': True, 'created': created, 'existing': existing})

@app.route('/api/tags/autocomplete')
@admin_required
@api_error_handler
def api_tags_autocomplete():
    """Autocomplete: search tags in local DB."""
    q = request.args.get('q', '').strip()
    if not q or len(q) < 2:
        return jsonify([])
    db = _db_conn()
    try:
        rows = db.execute(
            'SELECT DISTINCT tags FROM files WHERE tags IS NOT NULL AND tags != ""'
        ).fetchall()
        all_tags = set()
        for (tags_str,) in rows:
            for t in tags_str.split(','):
                t = t.strip()
                if t and q.lower() in t.lower():
                    all_tags.add(t)
        sorted_tags = sorted(all_tags)[:20]
        return jsonify(sorted_tags)
    finally:
        db.close()

@app.route('/similar')
@api_error_handler
def similar_page():
    """Похожие изображения по пересечению тегов."""
    s = load_settings()
    return render_template('similar.html', page='similar', s=s)

# ─── Settings ────────────────────────────────

@app.route('/settings')
def settings_page():
    """Настройки приложения: вкладки Appearance / API Keys / Database / Account.
    """
    s = load_settings()
    theme = s.get('theme', 'dark')
    username = session.get('username', '')
    return render_template('settings.html', page='settings', theme=theme, s=s,
                           username=username,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

# ─── API: Settings ───────────────────────────

@app.route('/api/settings', methods=['GET', 'POST'])
@api_error_handler
def api_settings():
    """GET — вернуть все настройки. POST — обновить указанные поля.
    Поля: media_dir, theme, three_bg, fetch_backend, browser_cache,
    gallery_dir, comics_dir, credentials (per-site).
    При смене media_dir сбрасывает startup_scan_count для пересканирования.
    """
    auth = _admin_required()
    if auth:
        return auth
    if request.method == 'GET':
        return jsonify(load_settings())
    global settings, _api_cache, _md5_cache
    data = request.get_json(silent=True)
    if data is None:
        return jsonify({'error': 'no data'}), 400
    s = load_settings()
    old_media_dir = s.get('media_dir', '')
    if 'credentials' in data:
        s['credentials'] = data['credentials']
    if 'plugin_credentials' in data:
        s['plugin_credentials'] = data['plugin_credentials']
    # backward compat: accept old flat keys, convert to per-site
    for old_k, site, cred_k in [('r34_uid', 'rule34', 'uid'), ('r34_key', 'rule34', 'key'),
                                 ('dan_login', 'danbooru', 'login'), ('dan_key', 'danbooru', 'key'),
                                 ('nh_key', 'nhentai', 'key'), ('eh_key', 'ehentai', 'key')]:
        if old_k in data:
            s.setdefault('credentials', {}).setdefault(site, {})[cred_k] = data[old_k]
    for k in ('media_dir', 'theme', 'three_bg', 'fetch_backend', 'browser_cache', 'gallery_dir', 'comics_dir', 'downloads_dir'):
        if k in data:
            s[k] = os.path.expanduser(data[k]) if k == 'media_dir' else data[k]
    if 'log_level' in data:
        s['log_level'] = data['log_level']
        _set_log_level(data['log_level'])
    save_settings(s)
    settings = load_settings()
    _api_cache = {}
    _md5_cache = {}
    scan_needed = bool(s.get('media_dir')) and s['media_dir'] != old_media_dir
    if scan_needed:
        s['startup_scan_count'] = 0
        save_settings(s)
    return jsonify({'ok': True, 'scan_needed': scan_needed})

@app.route('/api/nhentai/search')
@api_error_handler
def api_nhentai_search():
    query = request.args.get('q', '').strip()
    page = request.args.get('page', 1, type=int)
    if not query:
        return jsonify({'error': 'no query'}), 400
    from backends import search_tags
    log_debug('[NHentai API] search: query="%s" page=%d', query, page)
    result = search_tags('nhentai', query, page, load_settings())
    n = len(result.get('results', []))
    total = result.get('total', 0)
    log_debug('[NHentai API] search: %d results, %d total for query="%s"', n, total, query)
    if result.get('error'):
        log_debug_red('[NHentai API] search ERROR: %s', result['error'])
    return jsonify(result)

@app.route('/api/ehentai/gallery')
@api_error_handler
def api_ehentai_gallery():
    """Get E-Hentai gallery metadata via official API (gdata method).
    Params: gid (required), token (required)
    """
    gid = request.args.get('gid', '').strip()
    token = request.args.get('token', '').strip()
    if not gid or not token:
        return jsonify({'error': 'Missing gid or token'}), 400
    from backends.api_raw import ApiRawBackend
    backend = ApiRawBackend()
    result = backend._fetch_ehentai(f'{gid}:{token}', load_settings())
    return jsonify(result)

@app.route('/api/kemono/mirrors')
@admin_required
@api_error_handler
def api_kemono_mirrors():
    from backends.gallerydl import GalleryDlBackend
    return jsonify({'mirrors': GalleryDlBackend.get_mirrors()})

# ── Kemono/Coomer Import ─────────────────────

@app.route('/kemono-import')
@admin_required
@api_error_handler
def kemono_import_page():
    s = load_settings()
    return render_template('kemono_import.html', page='kemono-import', s=s)

@app.route('/api/kemono/info')
@admin_required
@api_error_handler
def api_kemono_info():
    url = request.args.get('url', '').strip()
    if not url:
        return jsonify({'error': 'no URL'}), 400
    from backends.gallerydl import GalleryDlBackend
    backend = GalleryDlBackend()
    result = backend.get_info(url)
    return jsonify(result)

@app.route('/api/kemono/download', methods=['POST'])
@admin_required
@api_error_handler
def api_kemono_download():
    data = request.get_json(silent=True)
    if data is None:
        return jsonify({'error': 'no data'}), 400
    url = data.get('url', '').strip()
    if not url:
        return jsonify({'error': 'no URL'}), 400
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'media_dir not set'}), 400
    dest = os.path.join(media_dir, 'Downloads', 'kemono')
    from backends.gallerydl import GalleryDlBackend
    backend = GalleryDlBackend()
    info = backend.get_info(url)
    artist = info.get('artist', 'unknown') if info.get('ok') else 'unknown'
    dest_sub = os.path.join(dest, artist)
    os.makedirs(dest_sub, exist_ok=True)
    result = backend.download(url, dest_sub)
    if result.get('ok'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    return jsonify(result)

# ── API: Credentials ─────────────────────────

@app.route('/api/credential_status', methods=['GET'])
@api_error_handler
def api_credential_status():
    """Вернуть текущий бэкенд хранения API-ключей (KeyringStore | plain)."""
    active = _credential_store.name() if _credential_store else 'plain'
    available = ['KeyringStore', 'plain']
    return jsonify({'active': active, 'available': available})

@app.route('/api/set_credential_backend', methods=['POST'])
@admin_required
@api_error_handler
def api_set_credential_backend():
    """Сменить бэкенд хранения ключей. POST: {'backend': 'KeyringStore'|'plain'}
    KeyringStore → ключи в GNOME Keyring, plain → в settings.json.
    При смене мигрирует все ключи между хранилищами.
    """
    global _credential_store
    data = request.get_json(silent=True)
    if data is None:
        return jsonify({'error': 'no data'}), 400
    name = data.get('backend', '')
    _PER_SITE = [('rule34', ['uid', 'key']), ('danbooru', ['login', 'key']), ('nhentai', ['key']), ('ehentai', ['key'])]
    if name == 'KeyringStore':
        ks = credential_store.KeyringStore()
        if not ks.is_available():
            return jsonify({'error': 'KeyringStore not available', 'current': _credential_store.name() if _credential_store else 'plain'}), 400
        s = load_settings()
        for site, keys in _PER_SITE:
            site_cred = s.get('credentials', {}).get(site, {})
            for k in keys:
                v = site_cred.get(k, '')
                if v:
                    ks.set(f'api:{site}:{k}', v)
        _credential_store = ks
        s['credential_backend'] = 'KeyringStore'
        save_settings(s)
        return jsonify({'ok': True, 'current': 'KeyringStore'})
    elif name == 'plain':
        s = load_settings()
        if _credential_store:
            cred = s.setdefault('credentials', {})
            for site, keys in _PER_SITE:
                for k in keys:
                    v = _credential_store.get(f'api:{site}:{k}')
                    if v:
                        cred.setdefault(site, {})[k] = v
        _credential_store = None
        s['credential_backend'] = 'plain'
        save_settings(s)
        return jsonify({'ok': True, 'current': 'plain'})
    return jsonify({'error': 'unknown backend'}), 400

# ── API: Theme / Effects ─────────────────────

@app.route('/api/theme', methods=['POST'])
@api_error_handler
def api_theme():
    """Переключение темы. POST: {'theme': 'light'|'dark'}"""
    global settings
    data = request.get_json()
    if data and 'theme' in data:
        s = load_settings()
        s['theme'] = data['theme']
        save_settings(s)
        settings = s
    return jsonify({'ok': True})

@app.route('/api/effects', methods=['POST'])
@api_error_handler
def api_effects():
    """Вкл/выкл визуальных эффектов. POST: {'effects': true|false}"""
    global settings
    data = request.get_json()
    if data and 'effects' in data:
        s = load_settings()
        s['effects'] = bool(data['effects'])
        save_settings(s)
        settings = s
    return jsonify({'ok': True})

def _relocate_or_clean(old_rel_path):
    """Search for a file by basename in media_dir. If found, update DB path.
    If not found, delete the stale DB record. Returns new safe path or None."""
    md = settings.get('media_dir', '')
    if not md or not os.path.isdir(md):
        return None
    basename = os.path.basename(old_rel_path)
    found = None
    for root, _, files in os.walk(md):
        for f in files:
            if f == basename:
                found = os.path.join(root, f)
                break
        if found:
            break
    if found:
        new_rel = os.path.relpath(found, md)
        if os.path.exists(_DB_PATH):
            try:
                db = _db_conn()
                db.execute('UPDATE files SET path = ? WHERE path = ?', [new_rel, old_rel_path])
                db.commit()
                db.close()
                log_info('[Relocate] %s → %s', old_rel_path, new_rel)
            except Exception as e:
                log_error('[Relocate] DB update failed: %s', e)
        return found
    # Guard: if media_dir appears unmounted (empty), do NOT delete records
    try:
        entries = [e for e in os.listdir(md) if not e.startswith('.')]
        if not entries:
            log_info_yellow('[Relocate] media_dir empty/unmounted, skip delete for %s', old_rel_path)
            return None
    except Exception:
        return None
    # Not found → delete stale record
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM file_tags WHERE path = ?', [old_rel_path])
            db.execute('DELETE FROM files WHERE path = ?', [old_rel_path])
            db.commit()
            db.close()
            log_info('[Relocate] Deleted stale DB record: %s', old_rel_path)
        except Exception as e:
            log_error('[Relocate] DB delete failed: %s', e)
    return None

def _ensure_admin_user():
    """Create default admin if no users exist."""
    try:
        db = _db_conn()
        row = db.execute('SELECT COUNT(*) FROM users').fetchone()
        if row and row[0] == 0:
            pw = generate_password_hash('admin')
            db.execute('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
                       ['admin', pw, 'admin'])
            db.commit()
            _invalidate_users_cache()
        db.close()
    except Exception:
        pass

# ── Auth endpoints ───────────────────────────

@app.route('/api/auth_status', methods=['GET'])
@api_error_handler
def api_auth_status():
    """Проверка статуса авторизации.
    Если нет пользователей — возвращает authenticated=True (режим первого запуска).
    """
    if not _has_users():
        return jsonify({'authenticated': True, 'password_set': False})
    return jsonify({'authenticated': bool(session.get('authenticated')), 'password_set': True,
                    'username': session.get('username') if session.get('authenticated') else None})

@app.route('/api/login', methods=['POST'])
@api_error_handler
def api_login():
    """Вход по username/password. Устанавливает сессию.
    POST: {'username': '...', 'password': '...'}
    """
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    if not _has_users():
        return jsonify({'error': 'no_users'}), 400
    username = data.get('username', '').strip().lower()
    password = data.get('password', '')
    try:
        db = _db_conn()
        row = db.execute('SELECT id, username, password_hash, role FROM users WHERE username = ?', [username]).fetchone()
        db.close()
        if row and check_password_hash(row[2], password):
            session['authenticated'] = True
            session.permanent = True
            session['user_id'] = row[0]
            session['username'] = row[1]
            session['role'] = row[3]
            return jsonify({'ok': True})
    except Exception:
        pass
    return jsonify({'error': 'wrong_credentials'}), 401

@app.route('/api/logout', methods=['POST'])
@api_error_handler
def api_logout():
    """Выход — очистка сессии."""
    session.clear()
    return jsonify({'ok': True})

@app.route('/api/set_password', methods=['POST'])
@auth_required
@api_error_handler
def api_set_password():
    """Смена пароля текущего пользователя.
    POST: {'password': '...'} — минимум 4 символа.
    """
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    password = data.get('password', '')
    if len(password) < 4:
        return jsonify({'error': 'password_too_short'}), 400
    try:
        db = _db_conn()
        db.execute('UPDATE users SET password_hash = ? WHERE id = ?',
                   [generate_password_hash(password), session['user_id']])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/account/change_username', methods=['POST'])
@auth_required
@api_error_handler
def api_account_change_username():
    """Смена username текущего пользователя.
    POST: {'username': '...', 'password': '...'} — требует подтверждения паролем.
    """
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    username = data.get('username', '').strip()
    password = data.get('password', '')
    if not username:
        return jsonify({'error': 'invalid_input'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT password_hash FROM users WHERE id = ?', [session['user_id']]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'user_not_found'}), 404
        if not check_password_hash(row[0], password):
            db.close()
            return jsonify({'error': 'wrong_password'}), 403
        db.execute('UPDATE users SET username = ? WHERE id = ?', [username, session['user_id']])
        db.commit()
        db.close()
        session['username'] = username
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# ── Admin panel ──────────────────────────────

@app.route('/admin')
def admin_panel():
    """Admin Panel: управление пользователями, БД, API-ключами.
    Только admin. Если нет пользователей — доступ без авторизации.
    """
    if _has_users():
        if not session.get('authenticated'):
            return redirect('/login')
        if session.get('role') != 'admin':
            return redirect('/')
    s = load_settings()
    theme = s.get('theme', 'dark')
    db = _db_conn()
    row = db.execute('SELECT id FROM users WHERE id = ?', [session.get('user_id', 0)]).fetchone()
    db.close()
    return render_template('admin/admin.html', page='admin', theme=theme, s=s,
                           self_id=row[0] if row else 0,
                            LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

# Legacy redirect: старый /content-mgmnt → /content-mgmt/tags-manage
@app.route('/content-mgmnt')
def content_page_legacy():
    if session.get('role') != 'admin':
        return redirect('/')
    return redirect('/content-mgmt/tags-manage')

@app.route('/api/admin/users', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_users():
    try:
        db = _db_conn()
        rows = db.execute('SELECT id, username, role, created_at FROM users ORDER BY id').fetchall()
        db.close()
        users = [{'id': r[0], 'username': r[1], 'role': r[2], 'created_at': r[3]} for r in rows]
        return jsonify({'users': users})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/admin/users', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_add_user():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    username = data.get('username', '').strip()
    password = data.get('password', '')
    role = data.get('role', 'user')
    if not username or len(password) < 4:
        return jsonify({'error': 'invalid_input'}), 400
    try:
        db = _db_conn()
        db.execute('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
                   [username, generate_password_hash(password), role])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 400

@app.route('/api/admin/users/<int:user_id>', methods=['DELETE'])
@admin_required
@api_error_handler
def api_admin_delete_user(user_id):
    try:
        db = _db_conn()
        db.execute('DELETE FROM users WHERE id = ? AND role != \'admin\'', [user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 400

@app.route('/api/admin/users/<int:user_id>/role', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_set_role(user_id):
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    role = data.get('role', 'user')
    if role not in ('admin', 'user'):
        return jsonify({'error': 'invalid_role'}), 400
    try:
        db = _db_conn()
        db.execute('UPDATE users SET role = ? WHERE id = ?', [role, user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/admin/users/<int:user_id>/password', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_set_password(user_id):
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    password = data.get('password', '')
    if len(password) < 4:
        return jsonify({'error': 'password_too_short'}), 400
    try:
        db = _db_conn()
        db.execute('UPDATE users SET password_hash = ? WHERE id = ?',
                   [generate_password_hash(password), user_id])
        db.commit()
        db.close()
        _invalidate_users_cache()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.before_request
def check_auth():
    if request.method == 'OPTIONS':
        return None
    public_paths = ('/api/login', '/api/logout', '/api/auth_status', '/api/set_password',
                    '/api/credential_status', '/static/', '/api/theme')
    if any(request.path.startswith(p) for p in public_paths):
        return None
    if not _has_users():
        return None  # no users = open access
    if request.path == '/login':
        return None
    if not session.get('authenticated'):
        if request.path.startswith('/api/'):
            return jsonify({'error': 'auth_required'}), 401
        return redirect('/login')

@app.after_request
def log_access(response):
    log_request(request.method, request.path, request.query_string.decode() if request.query_string else '', response.status_code)
    return response

@app.route('/login')
def login_page():
    if _has_users() and session.get('authenticated'):
        return redirect('/')
    s = load_settings()
    lang = request.cookies.get('mediavault_lang', 'en')
    theme = s.get('theme', 'dark')
    return render_template('login.html', lang=lang, theme=theme, s=s,
                           LOCALE_JSON=json.dumps(LOCALE, ensure_ascii=False))

# Удаление устаревшей записи из БД (файл не найден на диске).
def _remove_stale_record(db, rel_path, reason=''):
    log_warning('stale record: path=%s reason=%s — removing from DB', rel_path, reason)
    try:
        db.execute('DELETE FROM file_tags WHERE path = ?', [rel_path])
        db.execute('DELETE FROM files WHERE path = ?', [rel_path])
        return True
    except Exception as e:
        log_error('stale record: failed to remove path=%s: %s', rel_path, e)
        return False

# Фоновое сканирование media_dir при старте. Добавляет новые файлы в БД с авто-тегами.
def _quick_scan(force=False):
    """Walk media_dir, auto-tag NEW files only (skip already-scanned). Returns (count, errors).

    If `force` is True, ignores file-count cache and walks everything.
    Skips hidden directories (starting with '.') and hidden files.
    Uses a single transaction — no per-file commits.
    Computes width/height for image files during scan (Pillow).
    """
    global _scan_in_progress, _scan_lock
    if not _scan_lock.acquire(blocking=False):
        log_debug('quick_scan: scan already in progress, skipping')
        return (0, 0)
    _scan_in_progress = True

    with _scan_progress_lock:
        _scan_progress['status'] = 'scanning'
        _scan_progress['type'] = 'quick'
        _scan_progress['current_folder'] = ''
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''

    count = 0
    errors = 0
    try:
        media_dir = settings.get('media_dir', '')
        if not media_dir:
            log_debug('quick_scan: no media_dir set')
            with _scan_progress_lock:
                _scan_progress['status'] = 'idle'
            return (0, 0)

        # ── Fast check: compare file count ──
        s = load_settings()
        current_count = _count_media_files(media_dir)
        prev_count = s.get('startup_scan_count', 0)
        prev_dir = s.get('startup_scan_dir', '')

        if not force and prev_dir == media_dir and current_count == prev_count:
            log_debug('quick_scan: file count unchanged (%d), skipping', current_count)
            with _scan_progress_lock:
                _scan_progress['status'] = 'idle'
            return (0, 0)

        log_info('quick_scan: scanning %s (force=%s, count=%d)', media_dir, force, current_count)

        # ── Count first-level folders for progress ──
        try:
            first_level = [d for d in os.listdir(media_dir) if os.path.isdir(os.path.join(media_dir, d)) and not d.startswith('.')]
            with _scan_progress_lock:
                _scan_progress['total_folders'] = len(first_level)
        except:
            pass

        _ensure_db_schema()
        count = 0
        errors = 0
        stale_count = 0
        db = _db_conn()

        try:
            # Collect all DB paths to detect stale records
            all_db_paths = set(row[0] for row in db.execute('SELECT path FROM files').fetchall())
            seen_paths = set()
            name_to_rel = {}  # basename → rel_path for relocation

            _last_top = None
            for root, dirs, files in os.walk(media_dir):
                dirs[:] = [d for d in dirs if not d.startswith('.')]

                # ── Update current folder progress ──
                rel_path = os.path.relpath(root, media_dir)
                top_dir = rel_path.split('/')[0] if '/' in rel_path else '.'
                if top_dir != _last_top:
                    _last_top = top_dir
                    with _scan_progress_lock:
                        _scan_progress['folders_done'] = min(_scan_progress['folders_done'] + 1, _scan_progress['total_folders'] or 1)
                        _scan_progress['current_folder'] = top_dir

                for f in files:
                    if f.startswith('.'):
                        continue
                    ext = os.path.splitext(f)[1].lower()
                    if ext not in _MEDIA_EXTS:
                        continue
                    full = os.path.join(root, f)
                    rel = os.path.relpath(full, media_dir)
                    seen_paths.add(rel)
                    name_to_rel[f] = rel
                    if rel in all_db_paths:
                        continue
                    try:
                        auto_tags = _get_auto_tags(full)
                        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                        merged = ','.join(sorted(auto_set)) if auto_set else ''
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(full)
                        mtime = int(os.path.getmtime(full))
                        w, h = _get_image_dimensions(full) if ftype == 'image' else (0, 0)
                        first_dir = rel.split('/')[0] if '/' in rel else ''
                        gallery_dir = settings.get('gallery_dir', 'Gallery')
                        comics_dir = settings.get('comics_dir', 'Comics')
                        dl_dir = settings.get('downloads_dir', 'Downloads')
                        folder_type = {gallery_dir: 'gallery', comics_dir: 'comics', dl_dir: 'downloads'}.get(first_dir, 'gallery')
                        phash = _compute_dhash(full) if ftype == 'image' else ''
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                            [rel, f, ftype, size, mtime, merged, w, h, int(time.time()), folder_type, phash]
                        )
                        count += 1
                    except Exception as e:
                        log_error('_quick_scan error path=%s: %s', rel, e)
                        errors += 1

            # Stale records: DB entries whose files no longer exist on disk
            stale = all_db_paths - seen_paths
            # Guard: if media_dir appears empty (vault locked / drive unmounted), skip stale deletion
            if stale and _is_dir_empty(media_dir):
                log_warning('quick_scan: media_dir "%s" appears empty/unmounted — skip stale record deletion (preserving %d DB records)', media_dir, len(stale))
                stale = set()
            if stale:
                log_debug_yellow('quick_scan: %d stale DB records (files not on disk); trying relocate first', len(stale))
                for path in stale:
                    basename = os.path.basename(path)
                    new_rel = name_to_rel.get(basename)
                    if new_rel:
                        try:
                            db.execute('UPDATE files SET path = ? WHERE path = ?', [new_rel, path])
                            log_debug('[Relocate quick_scan] %s → %s', path, new_rel)
                        except Exception:
                            _remove_stale_record(db, path, 'quick_scan: relocation target already in DB')
                    else:
                        _remove_stale_record(db, path, 'quick_scan: file not found on disk')
                    stale_count += 1
        finally:
            db.commit()
            db.close()

        s = load_settings()
        s['startup_scan_count'] = current_count
        s['startup_scan_dir'] = media_dir
        save_settings(s)

        log_info('quick_scan done: %d new, %d errors (total %d files in dir)', count, errors, current_count)
        with _scan_progress_lock:
            _scan_progress['status'] = 'done'
    except Exception as e:
        log_error('quick_scan error: %s', e)
        with _scan_progress_lock:
            _scan_progress['status'] = 'error'
            _scan_progress['error'] = str(e)
    finally:
        _scan_in_progress = False
        _scan_lock.release()
    return (count, errors)

def _full_scan():
    """Полное сканирование: обходит весь media_dir, синхронизирует БД с диском.

    Выполняет DELETE (файлы в БД, но не на диске),
    UPDATE (файлы на диске и в БД — обновляет метаданные),
    INSERT (новые файлы).

    Возвращает (added, updated, deleted, errors).
    """
    global _scan_in_progress, _scan_lock
    if not _scan_lock.acquire(blocking=False):
        log_debug('full_scan: scan already in progress, skipping')
        return (0, 0, 0, 0)
    _scan_in_progress = True
    with _scan_progress_lock:
        _scan_progress['status'] = 'full_scan'
        _scan_progress['type'] = 'full'
        _scan_progress['current_folder'] = ''
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''

    added = 0
    updated = 0
    moved = 0
    deleted = 0
    errors = 0
    try:
        media_dir = settings.get('media_dir', '')
        if not media_dir:
            log_debug('full_scan: no media_dir set')
            with _scan_progress_lock:
                _scan_progress['status'] = 'idle'
            return (0, 0, 0, 0)

        log_info_green('full_scan: starting full rescan of %s', media_dir)

        with _scan_progress_lock:
            _scan_progress['current_folder'] = 'Collecting files from disk...'

        disk_paths = set()
        for root, dirs, files in os.walk(media_dir):
            dirs[:] = [d for d in dirs if not d.startswith('.')]
            for f in files:
                if f.startswith('.'):
                    continue
                ext = os.path.splitext(f)[1].lower()
                if ext not in _MEDIA_EXTS:
                    continue
                full = os.path.join(root, f)
                rel = os.path.relpath(full, media_dir)
                disk_paths.add(rel)

        total_files = len(disk_paths)
        with _scan_progress_lock:
            _scan_progress['folders_done'] = 0
            _scan_progress['current_folder'] = 'Comparing with database...'

        log_debug('full_scan: found %d files on disk', total_files)

        _ensure_db_schema()
        db = _db_conn()
        try:
            db_paths = set(row[0] for row in db.execute('SELECT path FROM files').fetchall())
            paths_to_delete = db_paths - disk_paths
            paths_to_update = disk_paths & db_paths
            paths_to_insert = disk_paths - db_paths

            total_ops = len(paths_to_delete) + len(paths_to_update) + len(paths_to_insert)
            with _scan_progress_lock:
                _scan_progress['total_folders'] = total_ops

            # Guard: if media_dir appears empty (vault locked), skip stale deletion
            if paths_to_delete and _is_dir_empty(media_dir):
                log_warning('full_scan: media_dir "%s" appears empty/unmounted — skip deletion of %d stale records', media_dir, len(paths_to_delete))
                paths_to_delete = set()
            if paths_to_delete:
                log_debug_yellow('full_scan: %d stale DB records (files not found on disk)',
                                 len(paths_to_delete))
            log_debug('full_scan: %d to delete (stale), %d to update, %d to insert (total ops: %d)',
                     len(paths_to_delete), len(paths_to_update), len(paths_to_insert), total_ops)

            # Move detection: match deleted files to inserted files by phash
            if paths_to_delete and paths_to_insert:
                phash_to_old = {}
                for row in db.execute(
                    'SELECT path, phash FROM files WHERE path IN ({})'.format(
                        ','.join('?' * len(paths_to_delete))),
                    list(paths_to_delete)):
                    if row[1]:
                        phash_to_old[row[1]] = row[0]

                for rel in list(paths_to_insert):
                    full = os.path.join(media_dir, rel)
                    ext = os.path.splitext(rel)[1].lower()
                    ftype = _get_file_type(ext)
                    if ftype != 'image':
                        continue
                    phash = _compute_dhash(full)
                    if phash and phash in phash_to_old:
                        old_path = phash_to_old[phash]
                        try:
                            db.execute('UPDATE files SET path=? WHERE path=?', [rel, old_path])
                            db.execute('UPDATE file_tags SET path=? WHERE path=?', [rel, old_path])
                            paths_to_delete.discard(old_path)
                            paths_to_insert.discard(rel)
                            moved += 1
                        except Exception as e:
                            log_error('full_scan move error %s -> %s: %s', old_path, rel, e)
                            errors += 1

            if paths_to_delete:
                with _scan_progress_lock:
                    _scan_progress['current_folder'] = 'Removing deleted files...'
                for path in paths_to_delete:
                    if _remove_stale_record(db, path, 'full_scan: file not on disk'):
                        deleted += 1
                    else:
                        errors += 1
                    with _scan_progress_lock:
                        _scan_progress['folders_done'] += 1

            if paths_to_update:
                with _scan_progress_lock:
                    _scan_progress['current_folder'] = 'Updating existing files...'
                for rel in paths_to_update:
                    try:
                        full = os.path.join(media_dir, rel)
                        ext = os.path.splitext(rel)[1].lower()
                        auto_tags = _get_auto_tags(full)
                        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                        existing_row = db.execute('SELECT tags FROM files WHERE path = ?', [rel]).fetchone()
                        if existing_row and existing_row[0]:
                            existing_tags = existing_row[0]
                            existing_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
                            existing_set.update(auto_set)
                            merged = ','.join(sorted(existing_set)) if existing_set else ''
                        else:
                            merged = ','.join(sorted(auto_set)) if auto_set else ''
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(full)
                        mtime = int(os.path.getmtime(full))
                        w, h = _get_image_dimensions(full) if ftype == 'image' else (0, 0)
                        phash = _compute_dhash(full) if ftype == 'image' else ''
                        db.execute(
                            'UPDATE files SET size=?, mtime=?, width=?, height=?, tags=?, phash=? WHERE path=?',
                            [size, mtime, w, h, merged, phash, rel]
                        )
                        updated += 1
                    except Exception as e:
                        log_error('full_scan update error path=%s: %s', rel, e)
                        errors += 1
                    with _scan_progress_lock:
                        _scan_progress['folders_done'] += 1

            if paths_to_insert:
                with _scan_progress_lock:
                    _scan_progress['current_folder'] = 'Adding new files...'
                for rel in paths_to_insert:
                    try:
                        full = os.path.join(media_dir, rel)
                        fname = os.path.basename(full)
                        ext = os.path.splitext(fname)[1].lower()
                        auto_tags = _get_auto_tags(full)
                        auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
                        merged = ','.join(sorted(auto_set)) if auto_set else ''
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(full)
                        mtime = int(os.path.getmtime(full))
                        w, h = _get_image_dimensions(full) if ftype == 'image' else (0, 0)
                        first_dir = rel.split('/')[0] if '/' in rel else ''
                        gallery_dir = settings.get('gallery_dir', 'Gallery')
                        comics_dir = settings.get('comics_dir', 'Comics')
                        dl_dir = settings.get('downloads_dir', 'Downloads')
                        folder_type = {gallery_dir: 'gallery', comics_dir: 'comics', dl_dir: 'downloads'}.get(first_dir, 'gallery')
                        phash = _compute_dhash(full) if ftype == 'image' else ''
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at, folder_type, phash) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                            [rel, fname, ftype, size, mtime, merged, w, h, int(time.time()), folder_type, phash]
                        )
                        added += 1
                    except Exception as e:
                        log_error('full_scan insert error path=%s: %s', rel, e)
                        errors += 1
                    with _scan_progress_lock:
                        _scan_progress['folders_done'] += 1
        finally:
            db.commit()
            db.close()

        log_info_green('full_scan done: +%d added, %d updated, %d moved, %d deleted, %d errors (total %d on disk)',
                       added, updated, moved, deleted, errors, total_files)
        with _scan_progress_lock:
            _scan_progress['status'] = 'done'
    except Exception as e:
        log_error('full_scan error: %s', e)
        with _scan_progress_lock:
            _scan_progress['status'] = 'error'
            _scan_progress['error'] = str(e)
    finally:
        _scan_in_progress = False
        _scan_lock.release()
    return (added, updated, deleted, errors)

# Полное сканирование (кнопка Full Rescan). Запускает _full_scan() в фоне.
@app.route('/api/rescan/full', methods=['POST'])
@admin_required
@api_error_handler
def api_rescan_full():
    log_debug('rescan_full: full rescan requested')
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        log_debug('rescan_full: no media_dir set')
        return jsonify({'ok': False, 'error': 'no media_dir'}), 400
    if _scan_in_progress:
        log_debug('rescan_full: scan already in progress')
        return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
    threading.Thread(target=_full_scan, daemon=True).start()
    return jsonify({'ok': True, 'async': True})

# Ручное сканирование папки (кнопка Scan/Rescan). Запускает _quick_scan(force=True) в фоне.
@app.route('/api/scan_folder', methods=['POST'])
@admin_required
@api_error_handler
def api_scan_folder():
    log_debug('scan_folder: manual scan requested')
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        log_debug('scan_folder: no media_dir set')
        return jsonify({'ok': False, 'error': 'no media_dir'}), 400
    log_debug('scan_folder: media_dir=%s', media_dir)
    if _scan_in_progress:
        log_debug('scan_folder: scan already in progress')
        return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
    threading.Thread(target=_quick_scan, args=(True,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})

# Статус сканирования.
@app.route('/api/scan_status', methods=['GET'])
@admin_required
@api_error_handler
def api_scan_status():
    return jsonify({'scan_in_progress': _scan_in_progress})

# Прогресс сканирования папок (с деталями по папкам).
@app.route('/api/admin/scan-progress', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_scan_progress():
    with _scan_progress_lock:
        return jsonify({k: _scan_progress[k] for k in _scan_progress})

@app.route('/api/admin/dashboard', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_dashboard():
    """Статистика для дашборда: файлы, теги, источники, по дням."""
    db = _db_conn()
    try:
        total = db.execute('SELECT COUNT(*) FROM files').fetchone()[0]

        comics_total = db.execute(
            'SELECT COUNT(*) FROM comics'
        ).fetchone()[0]

        db_size = os.path.getsize(_DB_PATH) if os.path.exists(_DB_PATH) else 0
        db_size_str = f'{db_size / 1024 / 1024:.1f} MB' if db_size > 0 else '0 MB'

        _AUTO_TAGS = {'photo', 'video', 'gif', 'animated', 'sound'}
        all_tags_rows = db.execute(
            "SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ''"
        ).fetchall()
        tagged = 0
        auto_tagged = 0
        for row in all_tags_rows:
            file_tags = set(t.strip().lower() for t in row[0].split(',') if t.strip())
            if file_tags - _AUTO_TAGS:
                tagged += 1
            else:
                auto_tagged += 1
        untagged = total - len(all_tags_rows)

        rows = db.execute("SELECT type, COUNT(*) as cnt FROM files GROUP BY type").fetchall()
        img_cnt = video_cnt = other_cnt = 0
        for t, cnt in rows:
            t_lower = t.lower() if t else ''
            if t_lower == 'image':
                img_cnt += cnt
            elif t_lower == 'video':
                video_cnt += cnt
            else:
                other_cnt += cnt

        nhentai_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%nHentai%'").fetchone()[0]
        danbooru_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%Danbooru%'").fetchone()[0]
        rule34_cnt = db.execute("SELECT COUNT(*) FROM files WHERE path LIKE '%Rule34%'").fetchone()[0]
        known = nhentai_cnt + danbooru_cnt + rule34_cnt
        local_cnt = total - known

        by_date = db.execute(
            'SELECT DATE(created_at, \'unixepoch\') as day, COUNT(*) as cnt FROM files WHERE created_at > 0 GROUP BY day ORDER BY day'
        ).fetchall()
        by_date_list = [{'date': r[0], 'count': r[1]} for r in by_date]

        # Recent activity
        recent = db.execute(
            'SELECT path, name, type, created_at FROM files WHERE name IS NOT NULL ORDER BY created_at DESC LIMIT 10'
        ).fetchall()
        import datetime as _dt
        recent_list = [{
            'id': i + 1,
            'filename': r[1] or '',
            'path': r[0] or '',
            'filetype': (r[2] or '').lstrip('.'),
            'created_at': _dt.datetime.fromtimestamp(r[3]).strftime('%Y-%m-%d %H:%M') if r[3] and r[3] > 0 else '',
        } for i, r in enumerate(recent)]

        return jsonify({
            'files_total': total,
            'comics_total': comics_total,
            'db_size': db_size_str,
            'tagged': tagged,
            'auto_tagged': auto_tagged,
            'untagged': untagged,
            'files_by_type': {
                'image': img_cnt,
                'video': video_cnt,
                'other': other_cnt,
            },
            'sources': {
                'rule34': rule34_cnt,
                'danbooru': danbooru_cnt,
                'nhentai': nhentai_cnt,
                'local': local_cnt,
            },
            'by_date': by_date_list,
            'recent_activity': recent_list,
        })
    finally:
        db.close()


# ─── Плагины: список + переключение ───
@app.route('/api/admin/plugins')
@admin_required
@api_error_handler
def api_admin_plugins():
    """List discovered plugins with enabled/disabled status."""
    plugins_dir = os.path.join(_DB_DIR, 'plugins')
    if not os.path.isdir(plugins_dir):
        return jsonify({'plugins': []})
    from plugins import PluginManager
    pm = PluginManager(plugins_dir)
    discovered = pm.discover()
    settings = load_settings()
    enabled_map = settings.get('plugins_enabled', {})
    result = []
    for meta in discovered:
        name = meta.get('name') or os.path.basename(meta['_path'])
        is_enabled = enabled_map.get(name, True)
        result.append({
            'name': name,
            'version': meta.get('version', ''),
            'author': meta.get('author', ''),
            'description': meta.get('description', ''),
            'plugin_type': meta.get('plugin_type', 'both'),
            'status': 'loaded' if is_enabled else 'disabled',
            'enabled': is_enabled,
        })
    return jsonify({'plugins': result})


@app.route('/api/admin/plugin-credentials')
@admin_required
@api_error_handler
def api_admin_plugin_credentials():
    """List plugin credential fields with site-prefixed names."""
    plugins_dir = os.path.join(_DB_DIR, 'plugins')
    if not os.path.isdir(plugins_dir):
        return jsonify({'credentials': []})
    credentials = []
    for entry in os.scandir(plugins_dir):
        if not entry.is_dir():
            continue
        plugin_json_path = os.path.join(entry.path, 'plugin.json')
        if not os.path.isfile(plugin_json_path):
            continue
        try:
            with open(plugin_json_path, 'r', encoding='utf-8') as f:
                meta = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue
        raw_fields = meta.get('credential_fields', {}) or {}
        if not raw_fields:
            raw_fields = meta.get('settings', {}) or {}
        if not raw_fields:
            continue
        name = meta.get('name') or entry.name
        fields = {}
        for key, field_def in raw_fields.items():
            prefixed_key = f'{name}_{key}'
            fields[prefixed_key] = field_def
        credentials.append({
            'site': name,
            'fields': fields,
        })
    return jsonify({'credentials': credentials})


@app.route('/api/admin/plugins/<name>/toggle', methods=['POST'])
@admin_required
@api_error_handler
def api_admin_plugins_toggle(name):
    """Toggle plugin enabled/disabled state."""
    import re
    if not re.match(r'^[a-zA-Z0-9_-]+$', name):
        return jsonify({'error': 'invalid plugin name'}), 400
    settings = load_settings()
    enabled_map = settings.get('plugins_enabled', {})
    current = enabled_map.get(name, True)
    enabled_map[name] = not current
    settings['plugins_enabled'] = enabled_map
    save_settings(settings)
    log_info("Plugin '%s' %s", name, 'enabled' if not current else 'disabled')
    return jsonify({
        'name': name,
        'enabled': not current,
        'note': 'Restart required to apply changes'
    })


# Статус бэкендов (gallery-dl, api_raw).
@app.route('/api/admin/backends/status', methods=['GET'])
@admin_required
@api_error_handler
def api_admin_backends_status():
    from backends import BACKENDS
    result = {}
    for name, backend in BACKENDS.items():
        if hasattr(backend, 'is_available'):
            try:
                result[name] = backend.is_available()
            except:
                result[name] = False
        else:
            result[name] = True
    return jsonify(result)

def _folder_sql_clause(ft, settings):
    """Return (sql_fragment, params) for a folder type filter in api_gallery."""
    if ft == 'gallery':
        return ("folder_type = 'gallery'", [])
    if ft == 'comics':
        fdir = settings.get('comics_dir', 'Comics')
        dl_dir = settings.get('downloads_dir', 'Downloads')
        return ('(path LIKE ? OR path LIKE ?)', [fdir + '/%', dl_dir + '/nhentai/%'])
    if ft == 'downloads':
        dl_dir = settings.get('downloads_dir', 'Downloads')
        seen_folders = set()
        like_patterns = []
        for builtin in ('Rule34', 'Danbooru'):
            like_patterns.append(f'{dl_dir}/{builtin}/%')
            seen_folders.add(builtin)
        plugin_site_folders = _get_plugin_site_folders()
        for site_name, dl_folder in plugin_site_folders.items():
            if dl_folder and dl_folder not in seen_folders:
                like_patterns.append(f'{dl_dir}/{dl_folder}/%')
                seen_folders.add(dl_folder)
        placeholders = ' OR '.join(['path LIKE ?'] * len(like_patterns))
        return (f"(folder_type = 'downloads' AND ({placeholders}))", like_patterns)
    return ('1=0', [])

# Загрузка галереи с пагинацией. Параметры: page, per_page. Возвращает список файлов с тегами.
@app.route('/api/gallery')
@api_error_handler
def api_gallery():
    """Return files from DB with pagination for MediaVault gallery.
    Supports ?folders=gallery,comics,nhentai (comma-separated) or ?folder=gallery|comics|downloads|nhentai to filter by folder_type."""
    if not os.path.exists(_DB_PATH):
        return jsonify({'files': [], 'categories': {}, 'total': 0, 'media_dir_set': False, 'folder_counts': {}})
    try:
        _ensure_db_schema()
        page = request.args.get('page', 1, type=int)
        per_page = request.args.get('per_page', 0, type=int)
        from_date = request.args.get('from_date', None, type=int)
        to_date = request.args.get('to_date', None, type=int)
        folder = request.args.get('folder', None, type=str)
        folders_str = request.args.get('folders', None, type=str)
        db = _db_conn()
        where_clauses = []
        params = []
        if from_date is not None:
            where_clauses.append('mtime >= ?')
            params.append(from_date)
        if to_date is not None:
            where_clauses.append('mtime <= ?')
            params.append(to_date)
        _VALID_FOLDERS = ('gallery', 'comics', 'downloads')
        if folders_str:
            ftypes = [f.strip() for f in folders_str.split(',') if f.strip() in _VALID_FOLDERS]
            if ftypes:
                or_parts = []
                for ft in ftypes:
                    cl, p = _folder_sql_clause(ft, settings)
                    or_parts.append(cl)
                    params.extend(p)
                where_clauses.append('(' + ' OR '.join(or_parts) + ')')
            folder = ','.join(ftypes)
        elif folder and folder in _VALID_FOLDERS:
            cl, p = _folder_sql_clause(folder, settings)
            where_clauses.append(cl)
            params.extend(p)
        where_sql = ' WHERE ' + ' AND '.join(where_clauses) if where_clauses else ''
        if per_page > 0:
            offset = (page - 1) * per_page
            rows = db.execute(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY name ASC LIMIT ? OFFSET ?', params + [per_page, offset]).fetchall()
        else:
            rows = db.execute(f'SELECT path, name, tags, type, width, height, mtime FROM files{where_sql} ORDER BY name ASC', params).fetchall()
        tag_colors, _ = _get_tag_categories()
        categories = tag_colors
        seen = set()
        files = []
        for r in rows:
            if r[0] in seen:
                continue
            seen.add(r[0])
            files.append({'path': r[0], 'name': r[1], 'tags': r[2] or '', 'type': r[3], 'width': r[4], 'height': r[5], 'mtime': r[6], 'fetched': _has_non_meta_tags(r[2] or '')})
        total = len(files) if per_page <= 0 else db.execute('SELECT COUNT(DISTINCT path) FROM files' + where_sql, params).fetchone()[0]
        folder_counts = {}
        comics_dir = settings.get('comics_dir', 'Comics')
        downloads_dir = settings.get('downloads_dir', 'Downloads')
        for ft in ('gallery', 'comics', 'downloads'):
            if ft == 'gallery':
                c = db.execute("SELECT COUNT(*) FROM files WHERE folder_type = 'gallery'").fetchone()[0]
            elif ft == 'comics':
                c = db.execute('SELECT COUNT(*) FROM files WHERE path LIKE ? OR path LIKE ?', [comics_dir + '/%', downloads_dir + '/nhentai/%']).fetchone()[0]
            else:
                c = db.execute("SELECT COUNT(*) FROM files WHERE folder_type = 'downloads' AND (path LIKE ? OR path LIKE ?)", [f'{downloads_dir}/Rule34/%', f'{downloads_dir}/Danbooru/%']).fetchone()[0]
            if c > 0:
                folder_counts[ft] = c
        log_debug('api_gallery: folder=%s page=%d per_page=%d → %d files, %d total',
                  folder or 'all', page, per_page, len(files), total)
        return jsonify({
            'files': files,
            'categories': categories,
            'total': total,
            'page': page,
            'per_page': per_page,
            'media_dir_set': bool(settings.get('media_dir', '')),
            'folder_counts': folder_counts,
            'current_folder': folder or 'all'
        })
    except Exception as e:
        log_error('api_gallery: %s', e)
        return jsonify({'error': str(e)}), 500

# Автоопределение media_dir по путям из БД. Перебирает стандартные директории.
# Открытие системного диалога выбора папки (через zenity/kdialog).
@app.route('/api/pick_folder', methods=['POST'])
@admin_required
@api_error_handler
def api_pick_folder():
    import subprocess
    data = request.get_json(silent=True) or {}
    pick_type = data.get('type', 'folder')
    if pick_type == 'folder':
        zenity_cmd = ['zenity', '--file-selection', '--directory', '--title=Select folder']
        kdialog_cmd = ['kdialog', '--getexistingdirectory', '--title=Select folder']
        for cmd in [zenity_cmd, kdialog_cmd]:
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
                if r.returncode == 0 and r.stdout.strip():
                    return jsonify({'path': r.stdout.strip()})
            except FileNotFoundError:
                continue
            except subprocess.TimeoutExpired:
                continue
    return jsonify({'error': 'no file picker available (install zenity or kdialog)'}), 400

# Просмотр файловой системы. Параметр: path — путь к директории.
@app.route('/api/browse')
@admin_required
@api_error_handler
def api_browse():
    path = request.args.get('path', '/')
    safe_path = _norm_path(path)
    if not os.path.exists(safe_path):
        safe_path = '/'
    media_dir = settings.get('media_dir', '')
    try:
        entries = []
        for name in sorted(os.listdir(safe_path), key=lambda n: (not os.path.isdir(os.path.join(safe_path, n)), n.lower())):
            full = os.path.join(safe_path, name)
            if name.lower() in _RESTRICTED_FOLDERS:
                continue
            try:
                rel_path = ''
                if media_dir:
                    rp = os.path.relpath(full, media_dir)
                    if not rp.startswith('..'):
                        rel_path = rp
                entries.append({'name': name, 'path': full, 'rel_path': rel_path, 'is_dir': os.path.isdir(full), 'mtime': int(os.path.getmtime(full)) if not os.path.isdir(full) else 0})
            except OSError:
                pass
        parent = os.path.dirname(safe_path) if safe_path != '/' else None
        return jsonify({'path': safe_path, 'parent': parent, 'entries': entries})
    except OSError as e:
        return jsonify({'error': str(e)}), 400

# Отдача медиафайла с поддержкой Range-запросов для видео. Параметр: path.
@app.route('/api/media')
@auth_required
@api_error_handler
def api_media():
    filepath = request.args.get('path', '')
    if not filepath:
        log_debug_yellow('api_media: missing path')
        abort(404)
    safe = _safe_media_path(filepath, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        safe = _relocate_or_clean(filepath)
        if not safe:
            log_debug_yellow('api_media: not found path=%s', filepath)
            abort(404)
        log_debug_green('api_media: relocated path=%s → %s', filepath, safe)
    ext = os.path.splitext(safe)[1].lower()
    resp = send_file(safe, conditional=True)
    resp.headers['Cache-Control'] = _cache_control_header()
    mtime = os.path.getmtime(safe)
    fsize = os.path.getsize(safe)
    resp.headers['ETag'] = f'"{int(mtime)}-{fsize}"'
    if ext in _VIDEO_EXTS:
        resp.mimetype = 'video/' + ext[1:]
    log_debug('api_media: path=%s → %s (%d bytes)', filepath, safe, fsize)
    return resp

# Отдача превью изображения/видео. Если нет превью — отдаёт оригинал. Параметр: path.
@app.route('/api/thumbnail')
@auth_required
@api_error_handler
def api_thumbnail():
    filepath = request.args.get('path', '')
    if not filepath:
        log_debug_yellow('api_thumbnail: missing path')
        abort(404)
    safe = _safe_media_path(filepath, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        safe = _relocate_or_clean(filepath)
        if not safe:
            log_debug_yellow('api_thumbnail: not found path=%s', filepath)
            abort(404)
    data = _get_thumbnail(safe)
    if data:
        resp = send_file(io.BytesIO(data), mimetype='image/avif')
        resp.headers['Cache-Control'] = _cache_control_header()
        resp.headers['ETag'] = f'"{int(os.path.getmtime(safe))}-{len(data)}"'
        return resp
    ext = os.path.splitext(safe)[1].lower()
    if ext in _VIDEO_EXTS:
        abort(404)
    resp = send_file(safe, conditional=True)
    resp.headers['Cache-Control'] = _cache_control_header()
    mtime = os.path.getmtime(safe)
    fsize = os.path.getsize(safe)
    resp.headers['ETag'] = f'"{int(mtime)}-{fsize}"'
    return resp

# Информация о файле: размер, размеры изображения, теги из БД. Параметр: path.
@app.route('/api/fileinfo')
@auth_required
@api_error_handler
def api_fileinfo():
    raw_path = request.args.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not media_dir or not raw_path:
        return jsonify({'error': 'bad params'}), 400

    safe = _safe_media_path(raw_path, allow_restricted=True)
    if not safe or not os.path.exists(safe):
        return jsonify({'error': 'file not found'}), 404

    info = {}
    stat = os.stat(safe)
    size = stat.st_size
    if size < 1024:
        info['size'] = f'{size} B'
    elif size < 1024 * 1024:
        info['size'] = f'{size / 1024:.1f} KB'
    else:
        info['size'] = f'{size / 1024 / 1024:.1f} MB'

    ext = os.path.splitext(raw_path)[1].lower()
    if ext in _IMAGE_EXTS:
        try:
            with Image.open(safe) as img:
                info['dimensions'] = f'{img.width}×{img.height}'
        except Exception:
            pass

    if os.path.exists(_DB_PATH):
        rel_for_db = raw_path
        if media_dir and raw_path.startswith(media_dir):
            rel_for_db = os.path.relpath(raw_path, media_dir)
        row = find_file_in_db(rel_for_db)
        if row:
            info['db_tags'] = row['tags']
            try:
                tag_colors, _ = _get_tag_categories()
                info['tag_categories'] = tag_colors
            except Exception:
                info['tag_categories'] = {}
        else:
            info['db_tags'] = ''
            info['tag_categories'] = {}

    return jsonify(info)

# Похожие изображения по пересечению тегов. Параметр: path.
@app.route('/api/similar')
@api_error_handler
def api_similar():
    path = request.args.get('path', '')
    if not path:
        return jsonify({'error': 'no path'}), 400
    if not os.path.exists(_DB_PATH):
        return jsonify({'results': []})
    db = _db_conn()
    row = db.execute("SELECT tags FROM files WHERE path = ?", [path]).fetchone()
    if not row or not row[0]:
        db.close()
        return jsonify({'results': []})
    tags = [t.strip() for t in row[0].split(',') if t.strip()]
    if not tags:
        db.close()
        return jsonify({'results': []})
    similar = {}
    for tag in tags:
        rows = db.execute("""
            SELECT path, tags FROM files
            WHERE (',' || tags || ',') LIKE ('%,' || ? || ',%')
            AND path != ?
        """, [tag, path]).fetchall()
        for fpath, ftags in rows:
            if fpath not in similar:
                similar[fpath] = {'path': fpath, 'overlap': 0, 'total_tags': len(ftags.split(',')) if ftags else 0}
            similar[fpath]['overlap'] += 1
    db.close()
    results = sorted(similar.values(), key=lambda x: x['overlap'], reverse=True)[:50]
    return jsonify({'results': results})

# Получение тегов по MD5 с Rule34 и Danbooru. Параметр: path (относительный путь).
@app.route('/api/fetch_file')
@admin_required
@api_error_handler
def api_fetch_file():
    rel_path = request.args.get('path', '')
    media_dir = settings.get('media_dir', '')
    if not rel_path or not media_dir:
        return jsonify({'error': 'bad params'}), 400

    filepath = _safe_media_path(rel_path, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return jsonify({'error': 'file not found'}), 404

    api_cache, md5_cache = get_caches()
    with _lock:
        fname_md5 = _md5_from_filename(os.path.basename(rel_path))
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = fname_md5 or compute_md5(filepath)
            md5_cache[rel_path] = md5

        creds = settings.get('credentials', {})
        log_debug('api_fetch_file API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
                  'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
                  'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
                  'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

        r34_result = api_cache.get(f'{md5}_r34')
        if r34_result is None:
            r34_result = fetch_tags('rule34', md5, settings)
            api_cache[f'{md5}_r34'] = r34_result
            time.sleep(API_DELAY)

        dan_result = api_cache.get(f'{md5}_dan')
        if dan_result is None:
            dan_result = fetch_tags('danbooru', md5, settings)
            api_cache[f'{md5}_dan'] = dan_result
            time.sleep(API_DELAY)

        # If MD5 came from filename and only one site found tags → try content MD5 for the other
        r34_tags0 = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags0 = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        if fname_md5 and md5 == fname_md5 and (bool(r34_tags0) != bool(dan_tags0)):
            content_md5 = compute_md5(filepath)
            if content_md5 != fname_md5:
                missing_r34 = not r34_tags0
                log_debug('api_fetch_file filename MD5 only found %s, trying content MD5 %s for %s',
                          'dan' if dan_tags0 else 'r34', content_md5, rel_path)
                if missing_r34:
                    r34_result = api_cache.get(f'{content_md5}_r34')
                    if r34_result is None:
                        r34_result = fetch_tags('rule34', content_md5, settings)
                        api_cache[f'{content_md5}_r34'] = r34_result
                        time.sleep(API_DELAY)
                else:
                    dan_result = api_cache.get(f'{content_md5}_dan')
                    if dan_result is None:
                        dan_result = fetch_tags('danbooru', content_md5, settings)
                        api_cache[f'{content_md5}_dan'] = dan_result
                        time.sleep(API_DELAY)

    # Save Danbooru categories to DB on fetch (for color-coded display)
    if isinstance(dan_result, dict) and dan_result.get('tags'):
        try:
            _ensure_categories(dan_result)
        except Exception:
            pass
    tag_categories = {}
    db_tags = ''
    if os.path.exists(_DB_PATH):
        row = find_file_in_db(rel_path)
        if row:
            db_tags = row['tags']
        try:
            tag_colors, _ = _get_tag_categories()
            tag_categories = tag_colors
        except Exception:
            pass

    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
    if r34_tags or dan_tags:
        _ensure_scan_results_table()
        _mark_tags_found(rel_path)
    else:
        _ensure_scan_results_table()
        _mark_tags_not_found(rel_path)

    if r34_tags or dan_tags:
        log_info_green('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    else:
        log_info_red('fetch path=%s md5=%s r34=%d dan=%d', rel_path, md5, len(r34_tags), len(dan_tags))
    return jsonify({
        'r34': r34_result.get('tags', []),
        'r34_image': r34_result.get('file_url', ''),
        'r34_preview': r34_result.get('preview_url', ''),
        'dan': dan_result.get('tags', []),
        'dan_general': dan_result.get('tag_general', []),
        'dan_artist': dan_result.get('tag_artist', []),
        'dan_character': dan_result.get('tag_character', []),
        'dan_copyright': dan_result.get('tag_copyright', []),
        'dan_meta': dan_result.get('tag_meta', []),
        'dan_image': dan_result.get('large_file_url', '') or dan_result.get('file_url', ''),
        'dan_preview': dan_result.get('large_file_url', '') or dan_result.get('preview_url', ''),
        'db_tags': db_tags,
        'tag_categories': tag_categories,
        'md5': md5
    })

# Статус автосканирования для списка файлов. POST с {'paths': [...]}. Приоритет: db > found > not_found > no_tags.
@app.route('/api/auto_status', methods=['POST'])
@api_error_handler
def api_auto_status():
    data = request.get_json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return jsonify({}), 200
    log_debug('auto_status checking %d paths', len(paths))
    _ensure_scan_results_table()
    api_cache, md5_cache = get_caches()
    result = {}
    for p in paths:
        md5 = md5_cache.get(p, '')
        status = 'no_tags'
        found_src = []
        has_db_tags = False
        if os.path.exists(_DB_PATH):
            row = find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif _has_tags_found(p):
            status = 'found'
        elif _was_tags_not_found(p):
            status = 'not_found'
        elif md5:
            r34 = api_cache.get(f'{md5}_r34', {})
            dan = api_cache.get(f'{md5}_dan', {})
            if isinstance(r34, dict) and r34.get('tags'):
                found_src.append('r34')
            if isinstance(dan, dict) and dan.get('tags'):
                found_src.append('dan')
            if found_src:
                status = 'found'
        # File in DB with auto-tags only (or no MD5 yet) → needs checking
        elif row:
            status = 'no_tags'
        result[p] = {'status': status}
    return jsonify(result)

# Статус проверки для списка файлов (ручной режим Tagfetch).
# POST с {'paths': [...]}. Приоритет статусов: db > found > not_found > no_tags.
# Используется в manual.js для расстановки data-status на элементах списка,
# чтобы работали кнопки фильтра (All / In DB / Found / Not Found).
@app.route('/api/check_status', methods=['POST'])
@api_error_handler
def api_check_status():
    """Return per-file status (db/found/not_found/no_tags) for a list of file paths."""
    data = request.get_json()
    paths = data.get('paths', []) if data else []
    if not paths:
        return jsonify({}), 200
    _ensure_db_schema()
    _ensure_scan_results_table()
    api_cache, md5_cache = get_caches()
    result = {}
    for p in paths:
        status = 'no_tags'
        has_db_tags = False
        if os.path.exists(_DB_PATH):
            row = find_file_in_db(p)
            if row and _has_non_meta_tags(row['tags']):
                has_db_tags = True
        if has_db_tags:
            status = 'db'
        elif _has_tags_found(p):
            status = 'found'
        elif _was_tags_not_found(p):
            status = 'not_found'
        else:
            md5 = md5_cache.get(p, '')
            if md5:
                r34 = api_cache.get(f'{md5}_r34', {})
                dan = api_cache.get(f'{md5}_dan', {})
                if (isinstance(r34, dict) and r34.get('tags')) or (isinstance(dan, dict) and dan.get('tags')):
                    status = 'found'
        result[p] = {'status': status}
    return jsonify(result)

# Очистка кэша API/MD5 для одного файла. POST с {'path': '...'}.
@app.route('/api/clear_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_cache():
    """Clear API/MD5 cache for a single file (Tagfetch manual view)."""
    data = request.get_json()
    rel_path = data.get('path', '') if data else ''
    if not rel_path:
        return jsonify({'error': 'bad params'}), 400
    log_debug('clear_cache path=%s', rel_path)
    api_cache, md5_cache = get_caches()
    md5 = md5_cache.get(rel_path, '')
    if md5:
        api_cache.pop(f'{md5}_r34', None)
        api_cache.pop(f'{md5}_dan', None)
        log_debug('clear_cache removed cache for md5=%s', md5)
    return jsonify({'ok': True})

# Популярные теги: GET — глобальная статистика, POST — по конкретным путям.
@app.route('/api/popular_tags', methods=['GET', 'POST'])
@api_error_handler
def api_popular_tags():
    """Return aggregated list of popular tags.
    GET = global counts from all files.
    POST = contextual counts for given paths.
    """
    if not os.path.exists(_DB_PATH):
        return jsonify({'tags': []})
    try:
        db = _db_conn()
        if request.method == 'POST':
            data = request.get_json()
            paths = data.get('paths', []) if data else []
            if paths:
                placeholders = ','.join(['?'] * len(paths))
                rows = db.execute(
                    f'SELECT tags FROM files WHERE path IN ({placeholders}) AND tags IS NOT NULL AND tags != ""',
                    paths
                ).fetchall()
            else:
                rows = []
        else:
            rows = db.execute('SELECT tags FROM files WHERE tags IS NOT NULL AND tags != ""').fetchall()
        db.close()
        counter = {}
        for r in rows:
            tag_str = r[0]
            for t in tag_str.split(','):
                t = t.strip()
                if t:
                    counter[t] = counter.get(t, 0) + 1
        sorted_tags = sorted(counter.items(), key=lambda x: -x[1])
        return jsonify({'tags': [{'name': t, 'count': c} for t, c in sorted_tags]})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# ── Единый эндпоинт категорий (GET — чтение, POST — мутации с @admin_required) ──
@app.route('/api/categories', methods=['GET', 'POST'])
@api_error_handler
def api_categories():
    """GET: return categories with tags/colors. POST: mutate (admin only)."""
    if not os.path.exists(_DB_PATH):
        return jsonify({'categories': [], 'members': {}, 'cat_colors': {}, 'cat_map': {}})
    try:
        _ensure_db_schema()
        db = _db_conn()
        if request.method == 'GET':
            sources_param = request.args.get('sources', '')
            if sources_param:
                sources_list = [s.strip().lower() for s in sources_param.split(',') if s.strip()]
                placeholders = ','.join('?' * len(sources_list))
                rows = db.execute(f'''
                    SELECT c.name, c.color, m.tag_name
                    FROM tag_categories c
                    LEFT JOIN tag_category_members m ON c.name = m.category AND LOWER(m.source) IN ({placeholders})
                    ORDER BY c.name, m.tag_name
                ''', sources_list).fetchall()
            else:
                rows = db.execute('''
                    SELECT c.name, c.color, m.tag_name
                    FROM tag_categories c
                    LEFT JOIN tag_category_members m ON c.name = m.category
                    ORDER BY c.name, m.tag_name
                ''').fetchall()
            db.close()
            cat_names = []
            cat_colors = {}
            members_full = {}
            cat_map = {}
            for cat_name, color, tag_name in rows:
                if cat_name not in cat_colors:
                    cat_names.append(cat_name)
                    cat_colors[cat_name] = color
                    members_full[cat_name] = []
                if tag_name:
                    members_full[cat_name].append(tag_name)
                    cat_map[tag_name] = cat_name
            categories = [{'name': n, 'color': cat_colors[n]} for n in cat_names]
            return jsonify({
                'categories': categories,
                'members': members_full,
                'cat_colors': cat_colors,
                'cat_map': cat_map,
            })
        else:
            data = request.get_json()
            if data is None:
                return jsonify({'error': 'no data'}), 400
            auth = _admin_required()
            if auth:
                return auth
            action = data.get('action', '')
            if action == 'add_category':
                db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)", [data['name'], data.get('color', '#888888')])
            elif action == 'assign_tag':
                existing = db.execute("SELECT source FROM tag_category_members WHERE tag_name = ?", [data['tag']]).fetchone()
                source = existing[0] if existing else data.get('source', 'manual')
                db.execute("INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated) VALUES (?, ?, ?, ?)", [data['tag'], data['category'], source, int(time.time())])
            elif action == 'add_tag':
                tag_name = data.get('tag_name') or data.get('tag')
                cat_name = data.get('cat_name') or data.get('category')
                existing = db.execute("SELECT source FROM tag_category_members WHERE tag_name = ?", [tag_name]).fetchone()
                source = existing[0] if existing else data.get('source', 'manual')
                db.execute("INSERT OR IGNORE INTO tag_category_members (tag_name, category, source, last_updated) VALUES (?, ?, ?, ?)", [tag_name, cat_name, source, int(time.time())])
            elif action == 'remove_tag':
                db.execute("DELETE FROM tag_category_members WHERE tag_name = ?", [data['tag']])
            elif action == 'rename':
                db.execute("UPDATE tag_categories SET name = ? WHERE name = ?", [data['new_name'], data['old_name']])
            elif action == 'rename_tag':
                old = data['old_tag']
                new = data['new_tag']
                db.execute("UPDATE tag_category_members SET tag_name = ? WHERE tag_name = ?", [new, old])
                db.execute("UPDATE files SET tags = REPLACE(tags, ?, ?) WHERE tags LIKE ?", [old, new, '%' + old + '%'])
            elif action == 'delete_category':
                name = data['name']
                db.execute("DELETE FROM tag_category_members WHERE category = ?", [name])
                db.execute("DELETE FROM tag_categories WHERE name = ?", [name])
            elif action == 'update_color':
                db.execute("UPDATE tag_categories SET color = ? WHERE name = ?", [data['color'], data['name']])
            elif action == 'delete_all':
                db.execute("DELETE FROM tag_category_members")
                db.execute("DELETE FROM tag_categories")
            elif action == 'check_exists':
                exists = db.execute("SELECT 1 FROM tag_categories WHERE name = ?", [data['name']]).fetchone() is not None
                db.close()
                return jsonify({'exists': exists})
            db.commit()
            db.close()
            return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Сохранение тегов для одного файла (r34/dan/both/tag_editor).
@app.route('/api/save_file', methods=['POST'])
@admin_required
@api_error_handler
def api_save_file():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    rel_path = data.get('path', '')
    tags_str = data.get('tags', '')
    source = data.get('source', '')
    if not source and data.get('tags'):
        source = data['tags']
    media_dir = settings.get('media_dir', '')
    if not rel_path or not source or not media_dir:
        return jsonify({'error': 'bad params'}), 400

    filepath = _safe_media_path(rel_path, allow_restricted=True)
    if not filepath or not os.path.exists(filepath):
        return jsonify({'error': 'file not found'}), 404

    _ensure_db_schema()

    # ── Resolve tags to save ──
    api_cache, md5_cache = get_caches()
    api_tags = []

    if source in ('r34', 'dan', 'both'):
        # Tagfetch Manual: look up API cache for previously fetched tags
        md5 = md5_cache.get(rel_path)
        if not md5:
            md5 = compute_md5(filepath)
            md5_cache[rel_path] = md5
        if source in ('r34', 'both'):
            r34_res = api_cache.get(f'{md5}_r34', {})
            if isinstance(r34_res, dict):
                api_tags.extend(r34_res.get('tags', []))
        if source in ('dan', 'both'):
            dan_res = api_cache.get(f'{md5}_dan', {})
            if isinstance(dan_res, dict):
                api_tags.extend(dan_res.get('tags', []))
        save_tags_str = ','.join(api_tags)
    elif source == 'tag_editor':
        save_tags_str = tags_str
    else:
        # MediaVault lightbox/bulk: source IS the tag string
        save_tags_str = source

    try:
        existing = find_file_in_db(rel_path)
        if existing:
            existing_tags = existing['tags'] or ''
            merged_set = set(t.strip() for t in existing_tags.split(',') if t.strip())
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    merged_set.add(t)
            # Add aspect ratio if dimensions available (try to detect if DB has 0/None)
            w = existing.get('width') or 0
            h = existing.get('height') or 0
            if (not w or not h) and os.path.exists(filepath):
                w, h = _get_image_dimensions(filepath)
            if w and h:
                ar_tag = _get_aspect_ratio_tag(w, h)
                if ar_tag:
                    merged_set.add(ar_tag)
                if not existing.get('width') or not existing.get('height'):
                    db = _db_conn()
                    db.execute('UPDATE files SET width=?, height=? WHERE path=?', [w, h, rel_path])
                    db.commit()
                    db.close()
            new_tags = ','.join(sorted(merged_set))
            db = _db_conn()
            db.execute('UPDATE files SET tags=? WHERE path=?', [new_tags, rel_path])
            db.commit()
            db.close()
        else:
            ext = os.path.splitext(filepath)[1].lower()
            ftype = _get_file_type(ext)
            auto_tags = _get_auto_tags(filepath)
            auto_set = set(t.strip() for t in auto_tags.split(',') if t.strip()) if auto_tags else set()
            for t in save_tags_str.split(','):
                t = t.strip()
                if t:
                    auto_set.add(t)
            stat = os.stat(filepath)
            name = os.path.basename(rel_path)
            width = height = 0
            if ftype == 'image':
                width, height = _get_image_dimensions(filepath)
            ar_tag = _get_aspect_ratio_tag(width, height) if width and height else ''
            if ar_tag:
                auto_set.add(ar_tag)
            merged = ','.join(sorted(auto_set))
            db = _db_conn()
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                [rel_path, name, ftype, stat.st_size, int(stat.st_mtime), merged, width, height, int(time.time())]
            )
            db.commit()
            db.close()
            new_tags = merged

        # Mark persistent found status
        _ensure_scan_results_table()
        if api_tags:
            _mark_tags_found(rel_path)
        else:
            _mark_tags_not_found(rel_path)

        # Categorise tags from APIs if available
        if source in ('dan', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                dan_result = api_cache.get(f'{md5}_dan', {})
                if dan_result:
                    _ensure_categories(dan_result)
        if source in ('r34', 'both'):
            md5 = md5_cache.get(rel_path)
            if md5:
                r34_result = api_cache.get(f'{md5}_r34', {})
                if r34_result:
                    _ensure_r34_categories(r34_result.get('tags', []))

        return jsonify({'ok': True, 'tags': new_tags})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Массовое сохранение тегов для списка файлов (ручной режим Tagfetch).
# Сохранение полученных тегов из авто-сканирования. dry_run — проверка без записи.
@app.route('/api/save_all_fetched', methods=['POST'])
@admin_required
@api_error_handler
def api_save_all_fetched():
    """Save all fetched tags (Tagfetch auto view). Returns per-file results."""
    data = request.get_json()
    paths = data.get('paths', []) if data else []
    dry_run = data.get('dry_run', False)
    media_dir = settings.get('media_dir', '')
    if not paths or not media_dir:
        return jsonify({'error': 'bad params'}), 400

    log_info('save_all_fetched starting: %d paths, dry_run=%s', len(paths), dry_run)
    _ensure_db_schema()
    api_cache, md5_cache = get_caches()

    results = []
    saved_count = 0

    for rel_path in paths:
        result = {'path': rel_path, 'name': os.path.basename(rel_path), 'saved': False, 'tags_count': 0}
        filepath = _safe_media_path(rel_path, allow_restricted=True) or ''
        md5 = md5_cache.get(rel_path, '')
        if not md5 and filepath and os.path.exists(filepath):
            md5 = compute_md5(filepath)
            md5_cache[rel_path] = md5
        if not md5:
            results.append(result)
            continue

        r34_result = api_cache.get(f'{md5}_r34', {})
        dan_result = api_cache.get(f'{md5}_dan', {})
        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []
        chosen = list(set(r34_tags) | set(dan_tags))

        if not chosen:
            results.append(result)
            continue

        result['tags_count'] = len(chosen)

        if dry_run:
            row = find_file_in_db(rel_path)
            if row and _has_non_meta_tags(row['tags']):
                result['db_tags'] = row['tags']
            results.append(result)
            continue

        try:
            row = find_file_in_db(rel_path)
            existing = row['tags'] if row else ''
            auto_tags_str = _get_auto_tags(filepath)
            auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
            merged = merge_tags(existing, chosen + auto_tags_list)
            db = _db_conn()
            if row:
                db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, row['path']])
            else:
                fname = os.path.basename(rel_path)
                ext = os.path.splitext(fname)[1].lower()
                ftype = _get_file_type(ext)
                size = os.path.getsize(filepath) if filepath and os.path.exists(filepath) else 0
                mtime = int(os.path.getmtime(filepath)) if filepath and os.path.exists(filepath) else 0
                width = height = 0
                if ftype == 'image' and filepath and os.path.exists(filepath):
                    width, height = _get_image_dimensions(filepath)
                db.execute(
                    'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                    [rel_path, fname, ftype, size, mtime, merged, width, height, int(time.time())]
                )
            db.commit()
            if dan_tags:
                _ensure_categories(dan_result)
            if r34_tags:
                _ensure_r34_categories(r34_tags)
            db.close()
            result['saved'] = True
            saved_count += 1
        except Exception as e:
            log_error('save_all error path=%s: %s', rel_path, e)
        results.append(result)

    return jsonify({'results': results, 'saved': saved_count, 'total': len(paths)})

# SSE-поток: получает пути, ищет теги на Rule34+Danbooru, отдаёт прогресс (fetch-only, без сохранения в БД).
@app.route('/api/auto_scan', methods=['POST'])
@admin_required
@api_error_handler
def api_auto_scan():
    """Receive a list of paths, scan each — mark seen + save all results.

    JSON params:
      - paths: optional list of specific paths to scan
      - scan_type: 'gallery' (default, skips Comics/nHentai) or 'comics' (only Comics/nHentai)
    """
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400

    if not _check_internet():
        return jsonify({'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'}), 503

    scan_type = (data.get('scan_type') or 'gallery').strip()
    paths = data.get('paths', [])
    total_all = len(paths)
    if not paths:
        log_debug('auto_scan: no paths provided, walking media_dir')
        all_files = []
        for root, dirs, files in os.walk(media_dir):
            dirs[:] = [d for d in dirs if not d.startswith('.')]
            for f in files:
                if f.startswith('.'): continue
                rel = os.path.relpath(os.path.join(root, f), media_dir)
                all_files.append(rel)
        total_all = len(all_files)
        if scan_type == 'comics':
            paths = [p for p in all_files if p.startswith('Comics/') or p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[comics]: found %d files out of %d total', len(paths), total_all)
        else:
            paths = [p for p in all_files if not p.startswith('Comics/') and not p.startswith('Downloads/nHentai/')]
            log_debug('auto_scan[gallery]: found %d files (total %d with Comics/nHentai)', len(paths), total_all)
    _ensure_db_schema()
    _ensure_auto_scan_table()
    _ensure_scan_results_table()
    log_info('auto_scan starting with %d paths', len(paths))

    creds = settings.get('credentials', {})
    log_debug('auto_scan API keys: rule34:uid=%s rule34:key=%s danbooru:login=%s danbooru:key=%s',
              'SET' if creds.get('rule34', {}).get('uid') else 'MISSING',
              'SET' if creds.get('rule34', {}).get('key') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('login') else 'MISSING',
              'SET' if creds.get('danbooru', {}).get('key') else 'MISSING')

    def generate():
        try:
            filtered_out = total_all - len(paths)
            yield f'data: {json.dumps({"type": "info", "total_filtered": len(paths), "total_all": total_all, "filtered_out": filtered_out, "scan_type": scan_type})}\n\n'
            saved = 0
            errors = 0
            skipped = 0
            total = len(paths)
            for idx, rel_path in enumerate(paths, 1):
                try:
                    filepath = _safe_media_path(rel_path)
                    if not filepath or not os.path.exists(filepath):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "not_found"})}\n\n'
                        skipped += 1
                        continue

                    # Already in DB with non-meta tags? skip
                    existing = find_file_in_db(rel_path)
                    if existing and _has_non_meta_tags(existing['tags']):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "has_tags"})}\n\n'
                        skipped += 1
                        continue

                    # Already checked and no API tags found? skip
                    if _was_tags_not_found(rel_path):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "no_tags_found"})}\n\n'
                        skipped += 1
                        continue

                    # Already auto-scanned? skip
                    if _is_auto_scanned(rel_path):
                        yield f'data: {json.dumps({"type": "progress", "index": idx, "total": total, "status": "skip", "reason": "already_scanned"})}\n\n'
                        skipped += 1
                        continue

                    api_cache, md5_cache = get_caches()
                    fname_md5 = _md5_from_filename(os.path.basename(rel_path))
                    md5 = md5_cache.get(rel_path)
                    if not md5:
                        md5 = fname_md5 or compute_md5(filepath)
                        md5_cache[rel_path] = md5

                    r34_result = fetch_tags('rule34', md5, settings)
                    time.sleep(API_DELAY)
                    api_cache[f'{md5}_r34'] = r34_result
                    dan_result = fetch_tags('danbooru', md5, settings)
                    time.sleep(API_DELAY)
                    api_cache[f'{md5}_dan'] = dan_result

                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

                    # If MD5 from filename and only one site found tags → try content MD5 for the other
                    if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                        content_md5 = compute_md5(filepath)
                        if content_md5 != fname_md5:
                            log_debug('auto_scan[%d/%d] filename MD5 only found %s, trying content MD5 %s for %s',
                                      idx, total, 'dan' if dan_tags else 'r34', content_md5, rel_path)
                            if not r34_tags:
                                r34_result = fetch_tags('rule34', content_md5, settings)
                                time.sleep(API_DELAY)
                                api_cache[f'{content_md5}_r34'] = r34_result
                            if not dan_tags:
                                dan_result = fetch_tags('danbooru', content_md5, settings)
                                time.sleep(API_DELAY)
                                api_cache[f'{content_md5}_dan'] = dan_result
                            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

                    # If nothing found yet and MD5 wasn't from filename → try filename MD5
                    if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                        log_debug('auto_scan[%d/%d] trying filename MD5 %s for %s', idx, total, fname_md5, rel_path)
                        r34_result = fetch_tags('rule34', fname_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{fname_md5}_r34'] = r34_result
                        dan_result = fetch_tags('danbooru', fname_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{fname_md5}_dan'] = dan_result
                        r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                        dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

                    all_tags = list(set(r34_tags + dan_tags))
                    has_tags = bool(all_tags)

                    # Categorise tags (no files table save — save happens via Save All button)
                    if dan_result:
                        _ensure_categories(dan_result)
                    if r34_tags:
                        _ensure_r34_categories(r34_tags)

                    _mark_auto_scanned(rel_path)
                    if has_tags:
                        _mark_tags_found(rel_path)
                    else:
                        _mark_tags_not_found(rel_path)

                    found_count = len(all_tags)

                    w, h = _get_image_dimensions(filepath) if os.path.isfile(filepath) else (0, 0)

                    tag_colors = {}
                    try:
                        tag_colors, _ = _get_tag_categories()
                    except Exception:
                        pass

                    result_data = {
                        "type": "progress", "index": idx, "total": total,
                        "status": "ok" if has_tags else "no_tags",
                        "path": rel_path, "name": os.path.basename(rel_path),
                        "found": found_count,
                        "width": w, "height": h,
                        "tag_colors": tag_colors,
                        "dan_artist": dan_result.get('tag_artist', []) if isinstance(dan_result, dict) else [],
                        "dan_character": dan_result.get('tag_character', []) if isinstance(dan_result, dict) else [],
                        "dan_copyright": dan_result.get('tag_copyright', []) if isinstance(dan_result, dict) else [],
                        "dan_meta": dan_result.get('tag_meta', []) if isinstance(dan_result, dict) else [],
                        "dan_general": dan_result.get('tag_general', []) if isinstance(dan_result, dict) else [],
                        "r34_tags": r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    }
                    yield f'data: {json.dumps(result_data)}\n\n'
                    if found_count > 0:
                        log_debug_green('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                    else:
                        log_debug_red('auto_scan[%d/%d] RESULT found=%d tags: %s', idx, total, found_count, rel_path)
                    saved += 1

                except Exception as e:
                    log_error('auto_scan[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
                    errors += 1

            yield f'data: {json.dumps({"type": "done", "saved": saved, "errors": errors, "skipped": skipped, "total": total})}\n\n'
            log_info('auto_scan done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)
        except GeneratorExit:
            pass

    return Response(stream_with_context(generate()), mimetype='text/event-stream')

# Background: comics auto-tagfetch (комиксы + nHentai).
def _comics_auto_tagfetch_bg(media_dir):
    """Walk Comics/ and Downloads/nHentai/, fetch tags via R34+Dan, save to DB."""
    with _scan_progress_lock:
        _scan_progress['status'] = 'scanning'
        _scan_progress['type'] = 'comics_tagfetch'
        _scan_progress['current_folder'] = 'tagfetch'
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''
    log_info('comics_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'): continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                all_files.append(rel)

    total = len(all_files)
    log_info('comics_auto_tagfetch: found %d files', total)

    _ensure_db_schema()
    _ensure_auto_scan_table()
    _ensure_scan_results_table()

    api_cache, md5_cache = get_caches()

    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            filepath = _safe_media_path(rel_path)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            if _was_tags_not_found(rel_path):
                skipped += 1
                continue
            if _is_auto_scanned(rel_path):
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or compute_md5(filepath)
                md5_cache[rel_path] = md5

            r34_result = fetch_tags('rule34', md5, settings)
            time.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = fetch_tags('danbooru', md5, settings)
            time.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Content MD5 fallback if filename-MD5 only hit one site
            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = compute_md5(filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = fetch_tags('rule34', content_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = fetch_tags('danbooru', content_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            # Filename MD5 fallback if content MD5 found nothing
            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = fetch_tags('rule34', fname_md5, settings)
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = fetch_tags('danbooru', fname_md5, settings)
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            _mark_auto_scanned(rel_path)
            if has_tags:
                _mark_tags_found(rel_path)
            else:
                _mark_tags_not_found(rel_path)

            if has_tags:
                db = _db_conn()
                try:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = _get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, rel_path])
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = _get_image_dimensions(filepath) if ftype == 'image' else (0, 0)
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                            'VALUES (?,?,?,?,?,?,?,?,?)',
                            [rel_path, fname, ftype, size, mtime, merged, w, h, int(time.time())]
                        )
                    db.commit()
                finally:
                    db.close()

                if dan_tags:
                    _ensure_categories(dan_result)
                if r34_tags:
                    _ensure_r34_categories(r34_tags)

            if total > 0 and idx % 10 == 0:
                with _scan_progress_lock:
                    _scan_progress['folders_done'] = idx
                    _scan_progress['total_folders'] = total
                    _scan_progress['current_folder'] = rel_path

            saved += 1
            log_debug('comics_auto_tagfetch[%d/%d] %s tags=%d', idx, total, rel_path, len(all_tags))

        except Exception as e:
            log_error('comics_auto_tagfetch[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
            errors += 1

    with _scan_progress_lock:
        _scan_progress['status'] = 'done'
        _scan_progress['folders_done'] = total
        _scan_progress['total_folders'] = total
        _scan_progress['current_folder'] = ''
    log_info('comics_auto_tagfetch done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)

# Запуск comics auto-tagfetch (POST).
@app.route('/api/comics/auto-tagfetch', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_auto_tagfetch():
    if not _check_internet():
        return jsonify({'error': 'No internet connection. Auto-tagfetch requires access to Rule34 and Danbooru APIs.'}), 503

    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400

    with _scan_lock:
        if _scan_in_progress:
            return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
        threading.Thread(target=_comics_auto_tagfetch_bg, args=(media_dir,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})

# ── Comics auto-create from folders (Downloads/nHentai/*, Comics/*) ──
def _comics_auto_create_bg(media_dir):
    """Walk Comics/ and Downloads/nHentai/ subdirs, create comics from folders.
    For each subdirectory with images: if not already in DB as comic → create one.
    Uses folder name as title, inherits tags from individual file DB entries."""
    with _scan_progress_lock:
        _scan_progress['status'] = 'scanning'
        _scan_progress['type'] = 'comics_autocreate'
        _scan_progress['current_folder'] = ''
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''
    log_info('comics_auto_create: starting background task')

    created = skipped = errors = 0
    folders = []

    # Build plugin download path map dynamically: {'Downloads/HentaiChan/': 'hentailive', ...}
    plugin_path_map = {}
    for site, folder in _get_plugin_site_folders().items():
        if folder:
            plugin_path_map[f'Downloads/{folder}/'] = site
    plugin_root_dirs = set()
    for p in plugin_path_map:
        plugin_root_dirs.add(p.rstrip('/'))

    # Walk Comics/, Downloads/nHentai/, and plugin download folders
    known_prefixes = ['Comics/', 'Downloads/nHentai/'] + sorted(plugin_path_map.keys(), key=len, reverse=True)
    skip_root_dirs = {'Comics', 'Downloads', 'Downloads/nHentai'} | plugin_root_dirs
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        rel = os.path.relpath(root, media_dir)
        if not any(rel.startswith(p) for p in known_prefixes):
            continue
        if rel in skip_root_dirs:
            continue
        img_files = [f for f in files if not f.startswith('.') and os.path.splitext(f)[1].lower() in _MEDIA_EXTS]
        if img_files:
            folders.append((rel, sorted(img_files, key=str.lower)))

    with _scan_progress_lock:
        _scan_progress['total_folders'] = len(folders)
    log_info('comics_auto_create: found %d comic folders', len(folders))

    for idx, (folder_rel, img_files) in enumerate(folders, 1):
        with _scan_progress_lock:
            _scan_progress['folders_done'] = idx
            _scan_progress['current_folder'] = folder_rel
        folder_name = os.path.basename(folder_rel)
        try:
            # Check if any file from this folder is already in comic_pages
            db = _db_conn()
            try:
                existing = db.execute(
                    'SELECT 1 FROM comic_pages cp JOIN comics c ON cp.comic_id = c.id WHERE cp.file_path LIKE ? LIMIT 1',
                    [folder_rel + '/%']
                ).fetchone()
            finally:
                db.close()
            if existing:
                log_debug('comics_auto_create[%d/%d] SKIP %s — already in DB', idx, len(folders), folder_rel)
                skipped += 1
                continue

            rel_paths = [os.path.join(folder_rel, f) for f in img_files]
            cover = rel_paths[0]

            meta_path = os.path.join(media_dir, folder_rel, 'metadata.json')
            meta_title = folder_name
            # Detect source: built-in nhentai, plugin download folders, or comics
            if folder_rel.startswith('Downloads/nHentai/'):
                meta_source = 'nhentai'
            else:
                meta_source = 'comics'
                for p, s in plugin_path_map.items():
                    if folder_rel.startswith(p):
                        meta_source = s
                        break
            meta_source_id = ''
            meta_tags_list = []
            meta_tbc = {}
            if os.path.exists(meta_path):
                try:
                    with open(meta_path, 'r', encoding='utf-8') as mf:
                        meta = json.load(mf)
                    meta_title = (meta.get('title') or '').strip() or folder_name
                    meta_source = meta.get('source') or meta_source
                    meta_source_id = meta.get('source_id') or ''
                    meta_tags_list = meta.get('tags') or []
                    meta_tbc = meta.get('tags_by_category') or {}
                    log_debug('comics_auto_create[%d/%d] metadata.json found in %s: title=%s',
                             idx, len(folders), folder_rel, meta_title)
                except Exception as e:
                    log_error('comics_auto_create[%d/%d] metadata.json parse error %s: %s',
                              idx, len(folders), folder_rel, e)

            tags_set = set()
            db = _db_conn()
            try:
                for rp in rel_paths:
                    row = db.execute('SELECT tags FROM files WHERE path = ?', [rp]).fetchone()
                    if row and row[0]:
                        for t in row[0].split(','):
                            t = t.strip()
                            if t and not t.startswith('_'):
                                tags_set.add(t)
                for t in meta_tags_list:
                    t = t.strip()
                    if t:
                        tags_set.add(t)
            finally:
                db.close()

            tags_str = ','.join(sorted(tags_set)) if tags_set else ''

            db = _db_conn()
            try:
                c = db.execute(
                    'INSERT INTO comics (title, cover_path, source, source_id, tags) VALUES (?, ?, ?, ?, ?)',
                    [meta_title, cover, meta_source, meta_source_id, tags_str]
                )
                comic_id = c.lastrowid
                for i, rp in enumerate(rel_paths, 1):
                    db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)',
                               [comic_id, i, rp])
                for cat_name, tag_list in meta_tbc.items():
                    db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                               [cat_name, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag in tag_list:
                        db.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                            VALUES (?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category, last_updated = excluded.last_updated""",
                                   [tag, cat_name, 'auto', int(time.time())])
                db.commit()
                created += 1
                log_debug('comics_auto_create[%d/%d] CREATED comic=%d title=%s pages=%d tags=%d meta_json=%d',
                         idx, len(folders), comic_id, meta_title, len(rel_paths), len(tags_set), 1 if os.path.exists(meta_path) else 0)
            except Exception as e:
                log_error('comics_auto_create[%d/%d] DB ERROR %s: %s', idx, len(folders), folder_rel, e)
                errors += 1
            finally:
                db.close()
        except Exception as e:
            log_error('comics_auto_create[%d/%d] ERROR %s: %s', idx, len(folders), folder_rel, e)
            errors += 1

    with _scan_progress_lock:
        _scan_progress['status'] = 'done'
        _scan_progress['folders_done'] = len(folders)
        _scan_progress['total_folders'] = len(folders)
        _scan_progress['current_folder'] = ''
    log_info('comics_auto_create done: created=%d skipped=%d errors=%d total=%d',
             created, skipped, errors, len(folders))


def _comics_enrich_metadata_bg(media_dir):
    """Enrich existing comics: create metadata.json if missing, fetch NHentai tags by gid."""
    with _scan_progress_lock:
        _scan_progress['status'] = 'scanning'
        _scan_progress['type'] = 'comics_enrich'
        _scan_progress['current_folder'] = ''
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''
    log_info('comics_enrich_metadata: starting background task')

    db = _db_conn()
    try:
        comics = db.execute('SELECT id, title, cover_path, source, source_id, tags FROM comics ORDER BY id').fetchall()
    finally:
        db.close()

    processed = errors = 0
    total = len(comics)
    with _scan_progress_lock:
        _scan_progress['total_folders'] = total
    log_info('comics_enrich_metadata: found %d comics to process', total)

    for idx, row in enumerate(comics, 1):
        comic_id, title, cover_path, source, source_id, tags_str = row
        with _scan_progress_lock:
            _scan_progress['folders_done'] = idx
            _scan_progress['current_folder'] = title or f'#{comic_id}'
        try:
            db2 = _db_conn()
            try:
                page = db2.execute(
                    'SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number LIMIT 1',
                    [comic_id]
                ).fetchone()
            finally:
                db2.close()
            if not page:
                log_debug('comics_enrich_metadata[%d/%d] SKIP id=%d — no pages', idx, total, comic_id)
                continue

            folder = os.path.dirname(os.path.join(media_dir, page[0]))
            meta_path = os.path.join(folder, 'metadata.json')

            tag_list = [t.strip() for t in (tags_str or '').split(',') if t.strip()] if tags_str else []

            # Try to extract gid from folder name if source_id is empty
            if not source_id:
                folder_basename = os.path.basename(folder)
                gid_candidate = None
                m = re.search(r'_(\d+)$', folder_basename)
                if m:
                    gid_candidate = m.group(1)
                elif folder_basename.isdigit():
                    gid_candidate = folder_basename
                if gid_candidate:
                    source_id = gid_candidate
                    source = 'nhentai'
                    log_debug('comics_enrich_metadata[%d/%d] extracted gid=%s from folder name %s',
                             idx, total, source_id, folder_basename)

            nhentai_tags = []
            nhentai_tag_types = {}
            plugin_extra_tags = {}  # prefixed tag -> category
            plugin_extra_fields = {}  # author/series/translator/source_url
            if source == 'nhentai' and source_id:
                try:
                    r = requests.get(
                        f'https://nhentai.net/api/v2/galleries/{source_id}',
                        headers={'User-Agent': 'MediaVault/1.0 (mediavault project)'},
                        timeout=15
                    )
                    if r.status_code == 200:
                        d = r.json()
                        for t in d.get('tags', []):
                            name = t.get('name', '')
                            ttype = t.get('type', 'tag')
                            if name:
                                nhentai_tags.append(name)
                                nhentai_tag_types[name] = ttype
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] NHentai API error for gid=%s: %s',
                              idx, total, source_id, e)

            if source_id:
                plugin_name, instance = _get_plugin_for_site(source)
                if instance and hasattr(instance, 'scraper') and instance.scraper:
                    try:
                        manga_url = None
                        if os.path.exists(meta_path):
                            try:
                                with open(meta_path, 'r', encoding='utf-8') as mf:
                                    old_meta = json.load(mf)
                                manga_url = old_meta.get('source_url', '')
                            except Exception:
                                pass
                        if not manga_url:
                            manga_url = source_id
                        details = instance.scraper.get_details(manga_url)
                        if details:
                            inner = details.get('details') if isinstance(details, dict) else details
                            if inner and inner.get('author'):
                                author_val = inner['author']
                                if isinstance(author_val, dict):
                                    author_name = author_val.get('username', '') or author_val.get('name', '')
                                else:
                                    author_name = author_val
                                if author_name:
                                    plugin_extra_fields['author'] = author_name
                                    t = 'author:' + author_name
                                    plugin_extra_tags[t] = 'artist'
                            if inner and inner.get('series'):
                                series_val = inner['series']
                                if isinstance(series_val, dict):
                                    series_name = series_val.get('name', '') or series_val.get('title', '')
                                else:
                                    series_name = series_val
                                if series_name:
                                    plugin_extra_fields['series'] = series_name
                                    t = 'series:' + series_name
                                    plugin_extra_tags[t] = 'copyright'
                            if inner and inner.get('translator'):
                                translator_val = inner['translator']
                                if isinstance(translator_val, dict):
                                    translator_name = translator_val.get('name', '') or translator_val.get('username', '')
                                else:
                                    translator_name = translator_val
                                if translator_name:
                                    plugin_extra_fields['translator'] = translator_name
                                    t = 'translator:' + translator_name
                                    plugin_extra_tags[t] = 'translator'
                            if inner and inner.get('url'):
                                plugin_extra_fields['source_url'] = inner['url']
                    except Exception as e:
                        log_error('comics_enrich_metadata[%d/%d] plugin fetch error for source=%s id=%s: %s',
                                  idx, total, source, source_id, e)

            all_tags_set = set(tag_list)
            if nhentai_tags:
                all_tags_set.update(nhentai_tags)
            if plugin_extra_tags:
                all_tags_set.update(plugin_extra_tags.keys())
            all_tags = sorted(all_tags_set)

            tbc = {}
            if nhentai_tags and nhentai_tag_types:
                for tag in sorted(set(nhentai_tags)):
                    ntype = nhentai_tag_types.get(tag, 'tag')
                    cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                    tbc.setdefault(cat, []).append(tag)

            db3 = _db_conn()
            try:
                pages = db3.execute(
                    'SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number',
                    [comic_id]
                ).fetchall()
            finally:
                db3.close()

            page_basenames = [os.path.basename(p[0]) for p in pages]
            cover_basename = os.path.basename(cover_path) if cover_path else ''

            metadata = {
                'version': 1,
                'title': title,
                'source': source or '',
                'source_id': source_id or '',
                'tags': all_tags,
                'cover': cover_basename,
                'pages': page_basenames
            }
            if source == 'nhentai' and source_id:
                metadata['source_url'] = f'https://nhentai.net/g/{source_id}/'
            if plugin_extra_fields:
                metadata.update(plugin_extra_fields)
            if tbc:
                metadata['tags_by_category'] = tbc

            # Preserve extra fields from existing metadata.json (author, series, translator, source_url, etc.)
            existing_meta = os.path.exists(meta_path)
            if existing_meta:
                try:
                    with open(meta_path, 'r', encoding='utf-8') as mf:
                        old_meta = json.load(mf)
                    for preserved_key in ('author', 'series', 'translator', 'source_url', 'download_date'):
                        if preserved_key in old_meta and preserved_key not in metadata:
                            metadata[preserved_key] = old_meta[preserved_key]
                except Exception:
                    pass

            try:
                with open(meta_path, 'w', encoding='utf-8') as f:
                    json.dump(metadata, f, ensure_ascii=False, indent=2)
            except Exception as e:
                log_error('comics_enrich_metadata[%d/%d] write error %s: %s', idx, total, meta_path, e)
                errors += 1
                continue

            new_tags_str = ','.join(all_tags) if all_tags else ''
            update_fields = []
            update_vals = []
            if new_tags_str != (tags_str or ''):
                update_fields.append('tags=?')
                update_vals.append(new_tags_str)
            # Save source/source_id if extracted from folder name
            orig_source, orig_source_id = row[3], row[4]
            if not orig_source_id and source_id:
                update_fields.append('source=?')
                update_vals.append(source)
                update_fields.append('source_id=?')
                update_vals.append(source_id)
            if update_fields:
                db4 = _db_conn()
                try:
                    db4.execute(f'UPDATE comics SET {",".join(update_fields)} WHERE id=?',
                               update_vals + [comic_id])
                    db4.commit()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] DB update error: %s', idx, total, e)
                finally:
                    db4.close()

            if nhentai_tags and nhentai_tag_types:
                try:
                    db5 = _db_conn()
                    for cat_name in set(_NHENTAI_TYPE_MAP.values()):
                        db5.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                    [cat_name, {'artist':'#ff4444','character':'#44cc44',
                                                'copyright':'#4488ff','translator':'#ff8800',
                                                'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag_name in nhentai_tags:
                        ntype = nhentai_tag_types.get(tag_name, 'tag')
                        cat = _NHENTAI_TYPE_MAP.get(ntype, 'general')
                        db5.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                            VALUES (?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = 'nhentai',
                                last_updated = excluded.last_updated""",
                                   [tag_name, cat, int(time.time())])
                    db5.commit()
                    db5.close()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] tag_category_members error: %s', idx, total, e)

            if plugin_extra_tags:
                try:
                    db6 = _db_conn()
                    for cat_name in ('artist', 'character', 'copyright', 'translator', 'general', 'meta'):
                        db6.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                                    [cat_name, {'artist':'#ff4444','character':'#44cc44',
                                                'copyright':'#4488ff','translator':'#ff8800',
                                                'general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                    for tag_name, cat in plugin_extra_tags.items():
                        db6.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                            VALUES (?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                                category = excluded.category,
                                source = excluded.source,
                                last_updated = excluded.last_updated""",
                                   [tag_name, cat, source, int(time.time())])
                    db6.commit()
                    db6.close()
                except Exception as e:
                    log_error('comics_enrich_metadata[%d/%d] plugin tag_category_members error for source=%s: %s', idx, total, source, e)

            log_debug('comics_enrich_metadata[%d/%d] OK id=%d title=%s tags=%d nhentai=%d meta=%s',
                     idx, total, comic_id, title, len(all_tags), len(nhentai_tags),
                     'updated' if existing_meta else 'created')
            processed += 1
        except Exception as e:
            log_error('comics_enrich_metadata[%d/%d] ERROR id=%d: %s', idx, total, comic_id, e)
            errors += 1

    with _scan_progress_lock:
        _scan_progress['status'] = 'done'
        _scan_progress['folders_done'] = total
        _scan_progress['total_folders'] = total
        _scan_progress['current_folder'] = ''
    log_info('comics_enrich_metadata done: processed=%d errors=%d total=%d', processed, errors, total)


@app.route('/api/comics/enrich-metadata', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_enrich_metadata():
    """Start background task to enrich existing comics: metadata.json + NHentai tag fetch."""
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400
    with _scan_lock:
        if _scan_in_progress:
            return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
        threading.Thread(target=_comics_enrich_metadata_bg, args=(media_dir,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})


@app.route('/api/comics/auto-fetch', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_auto_fetch():
    """Start background task to auto-create comics from folders in Comics/ and Downloads/nHentai/."""
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400
    with _scan_lock:
        if _scan_in_progress:
            return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
        threading.Thread(target=_comics_auto_create_bg, args=(media_dir,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})


def _gallery_auto_tagfetch_bg(media_dir):
    """Walk gallery files (non-Comics/nHentai), fetch tags via R34+Dan, save to DB."""
    with _scan_progress_lock:
        _scan_progress['status'] = 'scanning'
        _scan_progress['type'] = 'gallery_tagfetch'
        _scan_progress['current_folder'] = 'tagfetch'
        _scan_progress['total_folders'] = 0
        _scan_progress['folders_done'] = 0
        _scan_progress['error'] = ''
    log_info('gallery_auto_tagfetch: starting background task')

    all_files = []
    for root, dirs, files in os.walk(media_dir):
        dirs[:] = [d for d in dirs if not d.startswith('.')]
        for f in files:
            if f.startswith('.'): continue
            rel = os.path.relpath(os.path.join(root, f), media_dir)
            if rel.startswith('Comics/') or rel.startswith('Downloads/nHentai/'):
                continue
            all_files.append(rel)

    total = len(all_files)
    log_info('gallery_auto_tagfetch: found %d files', total)

    _ensure_db_schema()
    _ensure_auto_scan_table()
    _ensure_scan_results_table()

    api_cache, md5_cache = get_caches()
    saved = errors = skipped = 0
    for idx, rel_path in enumerate(all_files, 1):
        try:
            filepath = _safe_media_path(rel_path)
            if not filepath or not os.path.exists(filepath):
                skipped += 1
                continue

            existing = find_file_in_db(rel_path)
            if existing and _has_non_meta_tags(existing['tags']):
                skipped += 1
                continue
            if _was_tags_not_found(rel_path):
                skipped += 1
                continue
            if _is_auto_scanned(rel_path):
                skipped += 1
                continue

            fname_md5 = _md5_from_filename(os.path.basename(rel_path))
            md5 = md5_cache.get(rel_path)
            if not md5:
                md5 = fname_md5 or compute_md5(filepath)
                md5_cache[rel_path] = md5

            r34_result = fetch_tags('rule34', md5, settings)
            time.sleep(API_DELAY)
            api_cache[f'{md5}_r34'] = r34_result
            dan_result = fetch_tags('danbooru', md5, settings)
            time.sleep(API_DELAY)
            api_cache[f'{md5}_dan'] = dan_result

            r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
            dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if fname_md5 and md5 == fname_md5 and (bool(r34_tags) != bool(dan_tags)):
                content_md5 = compute_md5(filepath)
                if content_md5 != fname_md5:
                    if not r34_tags:
                        r34_result = fetch_tags('rule34', content_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_r34'] = r34_result
                    if not dan_tags:
                        dan_result = fetch_tags('danbooru', content_md5, settings)
                        time.sleep(API_DELAY)
                        api_cache[f'{content_md5}_dan'] = dan_result
                    r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                    dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            if not r34_tags and not dan_tags and fname_md5 and md5 != fname_md5:
                r34_result = fetch_tags('rule34', fname_md5, settings)
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_r34'] = r34_result
                dan_result = fetch_tags('danbooru', fname_md5, settings)
                time.sleep(API_DELAY)
                api_cache[f'{fname_md5}_dan'] = dan_result
                r34_tags = r34_result.get('tags', []) if isinstance(r34_result, dict) else []
                dan_tags = dan_result.get('tags', []) if isinstance(dan_result, dict) else []

            all_tags = list(set(r34_tags + dan_tags))
            has_tags = bool(all_tags)

            _mark_auto_scanned(rel_path)
            if has_tags:
                _mark_tags_found(rel_path)
            else:
                _mark_tags_not_found(rel_path)

            if has_tags:
                db = _db_conn()
                try:
                    existing_tags = existing['tags'] if existing else ''
                    auto_tags_str = _get_auto_tags(filepath)
                    auto_tags_list = [t for t in auto_tags_str.split(',') if t] if auto_tags_str else []
                    merged = merge_tags(existing_tags, all_tags + auto_tags_list)

                    if existing:
                        db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, rel_path])
                    else:
                        fname = os.path.basename(rel_path)
                        ext = os.path.splitext(fname)[1].lower()
                        ftype = _get_file_type(ext)
                        size = os.path.getsize(filepath)
                        mtime = int(os.path.getmtime(filepath))
                        w, h = _get_image_dimensions(filepath) if ftype == 'image' else (0, 0)
                        db.execute(
                            'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) '
                            'VALUES (?,?,?,?,?,?,?,?,?)',
                            [rel_path, fname, ftype, size, mtime, merged, w, h, int(time.time())]
                        )
                    db.commit()
                finally:
                    db.close()

                if dan_tags:
                    _ensure_categories(dan_result)
                if r34_tags:
                    _ensure_r34_categories(r34_tags)

            if total > 0 and idx % 10 == 0:
                with _scan_progress_lock:
                    _scan_progress['folders_done'] = idx
                    _scan_progress['total_folders'] = total
                    _scan_progress['current_folder'] = rel_path

            saved += 1
            log_debug('gallery_auto_tagfetch[%d/%d] %s tags=%d', idx, total, rel_path, len(all_tags))
        except Exception as e:
            log_error('gallery_auto_tagfetch[%d/%d] ERROR %s: %s', idx, total, rel_path, e)
            errors += 1

    with _scan_progress_lock:
        _scan_progress['status'] = 'done'
        _scan_progress['folders_done'] = total
        _scan_progress['total_folders'] = total
        _scan_progress['current_folder'] = ''
    log_info('gallery_auto_tagfetch done: saved=%d errors=%d skipped=%d total=%d', saved, errors, skipped, total)


@app.route('/api/auto-fetch-gallery', methods=['POST'])
@admin_required
@api_error_handler
def api_auto_fetch_gallery():
    """Start background task to auto-fetch tags for gallery files."""
    if not _check_internet():
        return jsonify({'error': 'No internet connection.'}), 503
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400
    with _scan_lock:
        if _scan_in_progress:
            return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})
        threading.Thread(target=_gallery_auto_tagfetch_bg, args=(media_dir,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})


@app.route('/api/auto-fetch-all', methods=['POST'])
@admin_required
@api_error_handler
def api_auto_fetch_all():
    """Start both gallery tag-fetch and comics auto-create in sequence."""
    if not _check_internet():
        return jsonify({'error': 'No internet connection.'}), 503
    media_dir = settings.get('media_dir', '')
    if not media_dir:
        return jsonify({'error': 'no media dir'}), 400
    with _scan_lock:
        if _scan_in_progress:
            return jsonify({'ok': True, 'async': True, 'skipped': 'scan_in_progress'})

        def _run_both(md):
            _gallery_auto_tagfetch_bg(md)
            _comics_auto_create_bg(md)

        threading.Thread(target=_run_both, args=(media_dir,), daemon=True).start()
    return jsonify({'ok': True, 'async': True})

# Скачивание файла БД (mediavault.db).
@app.route('/api/export_db', methods=['GET'])
@admin_required
@api_error_handler
def api_export_db():
    """Send the DB file as a download."""
    if not os.path.exists(_DB_PATH):
        return jsonify({'error': 'no database'}), 400
    return send_file(_DB_PATH, as_attachment=True, download_name='mediavault.db')

# Загрузка и замена БД из файла (с проверкой валидности SQLite).
@app.route('/api/import_db', methods=['POST'])
@admin_required
@api_error_handler
def api_import_db():
    """Replace the DB with an uploaded file."""
    if 'file' not in request.files:
        return jsonify({'error': 'no file'}), 400
    file = request.files['file']
    if not file.filename:
        return jsonify({'error': 'empty filename'}), 400
    try:
        _ensure_db_dir()
        tmp = _DB_PATH + '.import_tmp'
        file.save(tmp)
        conn = sqlite3.connect(tmp)
        conn.execute('SELECT COUNT(*) FROM files')
        conn.close()
        os.replace(tmp, _DB_PATH)
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Очистка кэша превью (таблица thumbnail_cache).
@app.route('/api/clear_thumb_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_thumb_cache():
    log_debug('clear_thumb_cache')
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            count = db.total_changes
            db.close()
            log_info('clear_thumb_cache removed %d entries + checkpoint', count)
        except Exception as e:
            log_error('clear_thumb_cache error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})

# Перегенерация всех миниатюр (фон, асинхронно).
@app.route('/api/regenerate_thumbnails', methods=['POST'])
@admin_required
@api_error_handler
def api_regenerate_thumbnails():
    """Regenerate all thumbnails in background thread."""
    log_info('regenerate_thumbnails')
    if _thumb_regen_progress['running']:
        return jsonify({'error': 'already running'}), 409
    threading.Thread(target=_regen_all_thumbnails, daemon=True).start()
    return jsonify({'ok': True})

# Статус перегенерации миниатюр.
@app.route('/api/regenerate_thumbnails_status', methods=['GET'])
@api_error_handler
def api_regenerate_thumbnails_status():
    return jsonify(_thumb_regen_progress)

def _regen_missing_thumbnails():
    global _thumb_regen_progress
    try:
        s = load_settings()
        media_dir = s.get('media_dir', '')
        db = _db_conn()
        files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
        db.close()
        total = len(files)
        generated = 0
        skipped = 0
        _thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'missing'}
        log_debug('_regen_missing_thumbnails: checking %d files', total)
        for i, row in enumerate(files):
            full = os.path.join(media_dir, row[0]) if media_dir else row[0]
            if os.path.exists(full):
                data = _get_thumbnail(full)
                if data:
                    generated += 1
                else:
                    skipped += 1
            else:
                skipped += 1
            _thumb_regen_progress['current'] = i + 1
            _thumb_regen_progress['skipped'] = skipped
        log_debug('_regen_missing_thumbnails: %d generated, %d skipped / %d total', generated, skipped, total)
    except Exception as e:
        log_error('_regen_missing_thumbnails error: %s', e)
    finally:
        _thumb_regen_progress['running'] = False

# Генерация недостающих миниатюр (асинхронно, с прогрессом).
@app.route('/api/generate_missing_thumbnails', methods=['POST'])
@admin_required
@api_error_handler
def api_generate_missing_thumbnails():
    """Generate thumbnails for files that don't have one yet (async)."""
    log_info('generate_missing_thumbnails')
    if _thumb_regen_progress['running']:
        return jsonify({'error': 'already running'}), 409
    threading.Thread(target=_regen_missing_thumbnails, daemon=True).start()
    return jsonify({'ok': True})

# SSE-поток: очистка + перегенерация всех миниатюр с живым прогрессом.
@app.route('/api/regenerate_thumbnails/stream', methods=['GET'])
@admin_required
@api_error_handler
def api_regen_thumbnails_stream():
    """SSE stream: clear cache + regenerate all thumbnails with live progress."""
    log_info('regenerate_thumbnails/stream')
    if _thumb_regen_progress['running']:
        return jsonify({'error': 'already running'}), 409

    def generate():
        global _thumb_regen_progress, _thumb_regen_cancel
        try:
            s = load_settings()
            media_dir = s.get('media_dir', '')
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.commit()
            files = db.execute('SELECT path FROM files WHERE type IN ("image", "video")').fetchall()
            db.close()
            total = len(files)
            generated = 0
            skipped = 0
            failed = 0
            _thumb_regen_progress = {'running': True, 'current': 0, 'total': total, 'skipped': 0, 'mode': 'all'}
            _thumb_regen_cancel = False

            log_debug('regen_thumbnails/stream: regenerating %d thumbnails', total)
            yield f'data: {json.dumps({"type": "start", "total": total})}\n\n'

            for i, row in enumerate(files):
                if _thumb_regen_cancel:
                    yield f'data: {json.dumps({"type": "cancelled", "current": i, "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
                    log_debug('regen_thumbnails/stream: cancelled at %d/%d', i, total)
                    return

                full = os.path.join(media_dir, row[0]) if media_dir else row[0]
                t0 = time.time()
                status = 'skipped'

                if os.path.exists(full):
                    try:
                        data = _get_thumbnail(full)
                        elapsed = time.time() - t0
                        if data:
                            status = 'generated'
                            generated += 1
                            log_debug_green('regen_thumbnails [%d/%d] GENERATED (%.2fs) %s', i + 1, total, elapsed, row[0])
                        else:
                            status = 'failed'
                            failed += 1
                            log_debug_red('regen_thumbnails [%d/%d] FAILED (%.2fs) %s', i + 1, total, elapsed, row[0])
                    except Exception as e:
                        elapsed = time.time() - t0
                        status = 'failed'
                        failed += 1
                        log_debug_red('regen_thumbnails [%d/%d] ERROR (%.2fs) %s: %s', i + 1, total, elapsed, row[0], e)
                else:
                    elapsed = time.time() - t0
                    skipped += 1
                    log_debug('regen_thumbnails [%d/%d] SKIP (not found) (%.2fs) %s', i + 1, total, elapsed, row[0])

                _thumb_regen_progress['current'] = i + 1
                _thumb_regen_progress['skipped'] = skipped

                yield f'data: {json.dumps({"type": "progress", "current": i + 1, "total": total, "status": status, "path": row[0], "generated": generated, "skipped": skipped, "failed": failed})}\n\n'

            yield f'data: {json.dumps({"type": "done", "total": total, "generated": generated, "skipped": skipped, "failed": failed})}\n\n'
            log_debug('regen_thumbnails/stream: %d generated, %d skipped, %d failed / %d total', generated, skipped, failed, total)
        except GeneratorExit:
            pass
        except Exception as e:
            log_error('regen_thumbnails/stream error: %s', e)
            yield f'data: {json.dumps({"type": "error", "message": str(e)})}\n\n'
        finally:
            _thumb_regen_progress['running'] = False
            _thumb_regen_cancel = False

    return Response(stream_with_context(generate()), mimetype='text/event-stream')

# Отмена перегенерации миниатюр.
@app.route('/api/cancel_regen', methods=['POST'])
@admin_required
@api_error_handler
def api_cancel_regen():
    """Cancel ongoing thumbnail regeneration."""
    global _thumb_regen_cancel
    if not _thumb_regen_progress['running']:
        return jsonify({'error': 'not running'}), 400
    _thumb_regen_cancel = True
    log_info('cancel_regen: cancellation requested')
    return jsonify({'ok': True})

# Добавление/удаление тегов у файла.
@app.route('/api/tags', methods=['POST'])
@admin_required
@api_error_handler
def api_tags():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    path = data.get('path', '')
    tags = data.get('tags', [])
    action = data.get('action', 'add')
    if not path or not tags:
        return jsonify({'error': 'invalid_input'}), 400
    rel = os.path.relpath(path, settings.get('media_dir', '/'))
    if rel.startswith('..'):
        return jsonify({'error': 'invalid_path'}), 400
    db = _db_conn()
    row = db.execute('SELECT id, tags FROM files WHERE path = ?', [rel]).fetchone()
    if not row:
        db.close()
        return jsonify({'error': 'file_not_found'}), 404
    fid, existing_tags = row
    tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
    if action == 'add':
        tag_set.update(tags)
    else:
        tag_set.difference_update(tags)
    db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
    db.commit()
    db.close()
    return jsonify({'ok': True, 'tags': ','.join(sorted(tag_set))})

# Массовое добавление/удаление тега для всех файлов.
@app.route('/api/tags/bulk', methods=['POST'])
@admin_required
@api_error_handler
def api_tags_bulk():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    tag = data.get('tag', '').strip()
    action = data.get('action', 'add')
    if not tag:
        return jsonify({'error': 'invalid_input'}), 400
    db = _db_conn()
    try:
        rows = db.execute('SELECT id, tags FROM files').fetchall()
        for fid, existing_tags in rows:
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            if action == 'add':
                tag_set.add(tag)
            else:
                tag_set.discard(tag)
            db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
        db.commit()
    finally:
        db.close()
    return jsonify({'ok': True})

# Инкрементирует cache_buster — браузер перезапросит thumbnail/media.
@app.route('/api/clear_browser_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_browser_cache():
    s = load_settings()
    s['cache_buster'] = s.get('cache_buster', 0) + 1
    save_settings(s)
    log_info('clear_browser_cache: busted to %d', s['cache_buster'])
    return jsonify({'ok': True, 'cache_buster': s['cache_buster']})

# Очистка in-memory кэша (API + MD5) и таблицы scan_results.
@app.route('/api/clear_tag_cache', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_tag_cache():
    """Clear API cache, MD5 cache, and scan_results table."""
    log_info('clear_tag_cache')
    global _api_cache, _md5_cache
    _api_cache = {}
    _md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM scan_results')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tag_cache: cleared scan_results + checkpoint')
        except Exception as e:
            log_error('clear_tag_cache error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})

# Очистка таблиц files, scan_results, auto_scan (категории сохраняются).
@app.route('/api/clear_database', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_database():
    """Clear files, thumb_cache, scan_results, auto_scan. Start fresh scan."""
    log_info('clear_database')
    global _api_cache, _md5_cache
    _api_cache = {}
    _md5_cache = {}
    if not os.path.exists(_DB_PATH):
        return jsonify({'ok': True})
    try:
        db = _db_conn()
        db.execute('DELETE FROM files')
        db.execute('DELETE FROM thumbnail_cache')
        db.execute('DELETE FROM scan_results')
        db.execute('DELETE FROM auto_scan')
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        db.commit()
        db.close()
        s = load_settings()
        s['startup_scan_count'] = 0
        save_settings(s)
        log_info('clear_database: cleared files, thumb_cache, scan_results, auto_scan + checkpoint')
        return jsonify({'ok': True})
    except Exception as e:
        log_error('clear_database error: %s', e)
        return jsonify({'error': str(e)}), 500

# Полная очистка: кэш тегов + превью + БД + фоновое пересканирование.
@app.route('/api/clear_all', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_all():
    """Clear everything: tag cache, thumb cache, database — then rescan in background."""
    log_info('clear_all: starting')
    global _api_cache, _md5_cache
    _api_cache = {}
    _md5_cache = {}
    api_clear_tag_cache()
    api_clear_thumb_cache()
    api_clear_database()
    if settings.get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('clear_all: done, background scan started')
    return jsonify({'ok': True})

# Очистка таблиц тегов (tags + tag_category_members), кэша и результатов сканирования.
@app.route('/api/clear_tags', methods=['POST'])
@admin_required
@api_error_handler
def api_clear_tags():
    """Clear tags tables, API cache, MD5 cache, scan_results, auto_scan. Keep categories."""
    log_info('clear_tags: starting')
    global _api_cache, _md5_cache
    _api_cache = {}
    _md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('clear_tags: cleared tag_category_members, scan_results, auto_scan + checkpoint')
        except Exception as e:
            log_error('clear_tags db error: %s', e)
            return jsonify({'error': str(e)}), 500
    return jsonify({'ok': True})

# Полная очистка БД: всё кроме users, comics, comic_pages.
@app.route('/api/delete_all', methods=['POST'])
@admin_required
@api_error_handler
def api_delete_all():
    """Delete everything except users, comics, comic_pages. Rescan in background."""
    log_info('delete_all: starting')
    global _api_cache, _md5_cache
    _api_cache = {}
    _md5_cache = {}
    if os.path.exists(_DB_PATH):
        try:
            db = _db_conn()
            db.execute('PRAGMA busy_timeout=15000')
            db.execute('DELETE FROM files')
            db.execute('DELETE FROM tag_categories')
            db.execute('DELETE FROM tag_category_members')
            db.execute('DELETE FROM scan_results')
            db.execute('DELETE FROM auto_scan')
            db.execute('DELETE FROM thumbnail_cache')
            db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
            db.commit()
            db.close()
            log_info('delete_all: cleared files, categories, scan data, thumbs + checkpoint')
        except Exception as e:
            log_error('delete_all db error: %s', e)
            return jsonify({'error': str(e)}), 500
    s = load_settings()
    s['startup_scan_count'] = 0
    save_settings(s)
    if settings.get('media_dir'):
        threading.Thread(target=_quick_scan, daemon=True).start()
    log_info('delete_all: done, background scan started')
    return jsonify({'ok': True})

# Удаление дубликатов по имени+размеру. Теги дубля объединяются с оригиналом.
@app.route('/api/deduplicate', methods=['POST'])
@admin_required
@api_error_handler
def api_deduplicate():
    if not os.path.exists(_DB_PATH):
        return jsonify({'error': 'db not found'}), 400
    try:
        db = _db_conn()
        rows = db.execute('SELECT path, name, COALESCE(tags,\'\') as tags, COALESCE(size,0) as sz FROM files ORDER BY name, sz').fetchall()
        seen = {}
        remove = []
        for path, name, tags, sz in rows:
            parent = os.path.dirname(path)
            key = (name, sz, parent)
            if key in seen:
                prev_path, prev_tags = seen[key]
                merged = prev_tags
                dup_tags = tags
                if dup_tags:
                    if merged:
                        merged = ','.join(sorted(set(merged.split(',') + dup_tags.split(','))))
                    else:
                        merged = dup_tags
                log_debug('dedup: merging %s -> %s', path, prev_path)
                db.execute('UPDATE files SET tags = ? WHERE path = ?', [merged, prev_path])
                remove.append(path)
            else:
                seen[key] = (path, tags)
        for p in remove:
            db.execute('DELETE FROM file_tags WHERE path = ?', [p])
            db.execute('DELETE FROM files WHERE path = ?', [p])
        db.commit()
        db.close()
        log_info('dedup: removed %d duplicates', len(remove))
        return jsonify({'ok': True, 'removed': len(remove)})
    except Exception as e:
        log_error('deduplicate error: %s', e)
        return jsonify({'error': str(e)}), 500

# ── Perceptual hash rehash (compute missing) ──
_rehash_progress = {'status': 'idle', 'done': 0, 'total': 0, 'error': ''}

@app.route('/api/rehash', methods=['POST'])
@admin_required
@api_error_handler
def api_rehash():
    global _rehash_progress
    if _rehash_progress['status'] == 'running':
        return jsonify({'error': 'rehash already running'}), 400
    try:
        db = _db_conn()
        rows = db.execute("SELECT path FROM files WHERE type='image' AND (phash IS NULL OR phash = '')").fetchall()
        db.close()
        if not rows:
            return jsonify({'ok': True, 'done': 0, 'total': 0})
        total = len(rows)
        _rehash_progress = {'status': 'running', 'done': 0, 'total': total, 'error': ''}
        media_dir = settings.get('media_dir', '')
        def _run():
            global _rehash_progress
            db2 = _db_conn()
            try:
                for i, (row,) in enumerate(rows):
                    if _rehash_progress['status'] != 'running':
                        break
                    full = os.path.join(media_dir, row) if media_dir else row
                    if os.path.exists(full):
                        ph = _compute_dhash(full)
                        if ph:
                            db2.execute('UPDATE files SET phash = ? WHERE path = ?', [ph, row])
                    if i % 50 == 0:
                        db2.commit()
                    _rehash_progress['done'] = i + 1
                db2.commit()
                _rehash_progress['status'] = 'done'
            except Exception as e:
                log_error('rehash error: %s', e)
                _rehash_progress['status'] = 'error'
                _rehash_progress['error'] = str(e)
            finally:
                db2.close()
        import threading
        threading.Thread(target=_run, daemon=True).start()
        return jsonify({'ok': True, 'total': total})
    except Exception as e:
        log_error('rehash error: %s', e)
        return jsonify({'error': str(e)}), 500

@app.route('/api/rehash-progress')
@admin_required
@api_error_handler
def api_rehash_progress():
    return jsonify(_rehash_progress)

# ── Smart duplicate detection (phash + cross-folder + sample_XXX) ──
def _has_sample_prefix(name):
    return name.lower().startswith('sample_')

def _has_real_tags(tags_str):
    if not tags_str:
        return False
    return any(t.strip() for t in tags_str.split(','))

@app.route('/api/find-duplicates', methods=['POST'])
@admin_required
@api_error_handler
def api_find_duplicates():
    try:
        db = _db_conn()
        media_dir = settings.get('media_dir', '')
        rows = db.execute("SELECT path, name, type, COALESCE(size,0) as sz, COALESCE(phash,'') as phash, COALESCE(folder_type,'') as folder_type, COALESCE(tags,'') as tags FROM files").fetchall()

        # Stale records: files in DB no longer on disk → try relocate, else delete
        valid_rows = []
        stale_found = 0
        relocated = 0
        for row in rows:
            path = row[0]
            full = os.path.join(media_dir, path) if media_dir else path
            if os.path.exists(full):
                valid_rows.append(row)
            else:
                # Try to find file by basename in media_dir first
                new_path = _relocate_or_clean(path)
                if new_path:
                    relocated += 1
                    # Re-create row with updated path for duplicate detection
                    new_row = list(row)
                    new_row[0] = os.path.relpath(new_path, media_dir) if media_dir else new_path
                    valid_rows.append(tuple(new_row))
                else:
                    stale_found += 1
        if relocated:
            log_debug_yellow('find-duplicates: relocated %d files by basename', relocated)
        if stale_found:
            log_debug_yellow('find-duplicates: removed %d stale DB records (not found anywhere)', stale_found)
        rows = valid_rows

        # Auto-compute phash for files missing it (images only)
        compute_count = 0
        for i, (path, name, ftype, sz, phash, folder_type, tags) in enumerate(rows):
            if not phash and ftype == 'image':
                full = os.path.join(media_dir, path) if media_dir else path
                if os.path.exists(full):
                    ph = _compute_dhash(full)
                    if ph:
                        db.execute('UPDATE files SET phash = ? WHERE path = ?', [ph, path])
                        rows[i] = (path, name, ftype, sz, ph, folder_type, tags)
                        compute_count += 1
                        if compute_count % 50 == 0:
                            db.commit()
        db.commit()
        db.close()
        # Group by phash only (cross-folder by design)
        phash_groups = {}
        for path, name, ftype, sz, phash, folder_type, tags in rows:
            if phash:
                phash_groups.setdefault(phash, []).append({'path': path, 'name': name, 'size': sz, 'type': ftype, 'folder_type': folder_type, 'tags': tags})
        groups = []
        for phash, flist in phash_groups.items():
            if len(flist) > 1:
                for f in flist:
                    f['is_sample'] = _has_sample_prefix(f['name'])
                # Sort: non-sample first, then files WITH tags first, then by size desc
                flist.sort(key=lambda x: (x['is_sample'], not _has_real_tags(x.get('tags', '')), -x['size']))
                # Mark keeper:
                # - If any file lacks real tags → files WITHOUT tags are suggested (checked), files WITH tags are keepers
                # - If ALL files have tags (or none do) → first is keeper, rest checked
                tag_mask = [_has_real_tags(f.get('tags', '')) for f in flist]
                any_without = any(not t for t in tag_mask)
                for i, f in enumerate(flist):
                    if any_without:
                        f['keeper'] = tag_mask[i]
                    else:
                        f['keeper'] = (i == 0)
                groups.append({'key': 'phash:' + phash[:8], 'files': flist, 'type': 'phash'})
        return jsonify({'ok': True, 'groups': groups, 'total': len(groups), 'computed': compute_count})
    except Exception as e:
        log_error('find-duplicates error: %s', e)
        return jsonify({'error': str(e)}), 500

@app.route('/api/remove-duplicates', methods=['POST'])
@admin_required
@api_error_handler
def api_remove_duplicates():
    data = request.get_json(force=True, silent=True)
    if data is None:
        return jsonify({'error': 'invalid json'}), 400
    paths = data.get('paths', [])
    if not paths:
        return jsonify({'error': 'no paths'}), 400
    try:
        db = _db_conn()
        media_dir = settings.get('media_dir', '')
        deleted = 0
        for p in paths:
            full = os.path.join(media_dir, p) if media_dir else p
            try:
                if os.path.exists(full):
                    os.remove(full)
            except OSError as e:
                log_warning('remove-duplicates: could not delete file %s: %s', p, e)
            db.execute('DELETE FROM file_tags WHERE path = ?', [p])
            db.execute('DELETE FROM files WHERE path = ?', [p])
            deleted += 1
        db.commit()
        db.close()
        log_info('remove-duplicates: removed %d files from DB + disk', deleted)
        return jsonify({'ok': True, 'removed': deleted})
    except Exception as e:
        log_error('remove-duplicates error: %s', e)
        return jsonify({'error': str(e)}), 500

# ── Files Without Real Tags ──

@app.route('/api/content-mgmt/files-without-tags')
@auth_required
@api_error_handler
def api_files_without_tags():
    try:
        db = _db_conn()
        rows = db.execute("SELECT path, name, type, COALESCE(tags,'') as tags, width, height, mtime FROM files ORDER BY name ASC").fetchall()
        result = []
        for path, name, ftype, tags, width, height, mtime in rows:
            if not _has_non_meta_tags(tags):
                result.append({'path': path, 'name': name, 'type': ftype, 'tags': tags, 'width': width, 'height': height, 'mtime': mtime})
        db.close()
        return jsonify({'ok': True, 'files': result})
    except Exception as e:
        log_error('files-without-tags error: %s', e)
        return jsonify({'error': str(e)}), 500

# ── Find Originals (sample_XXX → MD5 → booru API) ──

def _find_sample_originals_task(task_id):
    """Background task: query DB for sample_XXX files, look up on booru APIs, store progress."""
    try:
        with _find_originals_lock:
            _find_originals_progress[task_id] = {'status': 'running', 'total': 0, 'found': 0, 'errors': 0, 'done': 0, 'results': {}}
        db = _db_conn()
        media_dir = settings.get('media_dir', '')
        rows = db.execute("SELECT path, name, COALESCE(tags,'') as tags FROM files WHERE name LIKE 'sample_%'").fetchall()

        # Stale check: skip + remove sample records whose files no longer exist
        valid_rows = []
        stale_count = 0
        for path, name, tags in rows:
            full = os.path.join(media_dir, path) if media_dir else path
            if os.path.exists(full):
                valid_rows.append((path, name, tags))
            else:
                _remove_stale_record(db, path, 'find-originals: sample file not on disk')
                stale_count += 1
        if stale_count:
            log_debug_yellow('find-originals: removed %d stale sample_ records', stale_count)
            db.commit()
        rows = valid_rows

        db.close()
        md5_map = {}
        for path, name, tags in rows:
            basename = os.path.splitext(name)[0]
            if basename.startswith('sample_'):
                md5 = basename[7:]
                if md5 and len(md5) == 32 and all(c in '0123456789abcdef' for c in md5.lower()):
                    md5_map.setdefault(md5, []).append({'path': path, 'name': name, 'tags': tags})
        with _find_originals_lock:
            _find_originals_progress[task_id]['total'] = len(md5_map)
        creds = settings.get('credentials', {})
        r34_cred = creds.get('rule34', {})
        dan_cred = creds.get('danbooru', {})
        results = {}
        for i, md5 in enumerate(md5_map):
            if i > 0:
                time.sleep(1)
            with _find_originals_lock:
                if _find_originals_progress[task_id]['status'] == 'cancelled':
                    return
            sample_names = ', '.join(s['name'] for s in md5_map[md5])
            originals = []
            r34 = fetch_rule34(md5, uid=r34_cred.get('uid', ''), key=r34_cred.get('key', ''))
            if r34.get('tags'):
                log_debug('find-originals[%s] r34 FOUND for %s [md5=%s] (%d tags)', task_id, sample_names, md5, len(r34['tags']))
                originals.append({'source': 'rule34', 'file_url': r34.get('file_url', ''), 'tags': r34['tags']})
            else:
                log_debug('find-originals[%s] r34 NOT FOUND for %s [md5=%s]', task_id, sample_names, md5)
            dan = fetch_danbooru(md5, login=dan_cred.get('login', ''), api_key=dan_cred.get('key', ''))
            if dan.get('tags'):
                log_debug('find-originals[%s] dan FOUND for %s [md5=%s] (%d tags)', task_id, sample_names, md5, len(dan['tags']))
                flat_tags = dan['tags']
                if dan.get('tag_general'):
                    flat_tags.extend(dan['tag_general'])
                originals.append({'source': 'danbooru', 'file_url': dan.get('large_file_url', '') or dan.get('file_url', ''), 'tags': flat_tags})
            else:
                log_debug('find-originals[%s] dan NOT FOUND for %s [md5=%s]', task_id, sample_names, md5)
            if originals:
                results[md5] = {'sample_files': md5_map[md5], 'originals': originals}
            with _find_originals_lock:
                p = _find_originals_progress[task_id]
                p['done'] += 1
                if originals:
                    p['found'] += 1
                p['results'] = results
        with _find_originals_lock:
            _find_originals_progress[task_id]['status'] = 'done'
            _find_originals_progress[task_id]['results'] = results
    except Exception as e:
        log_error('find-originals task error: %s', e)
        with _find_originals_lock:
            _find_originals_progress[task_id]['status'] = 'error'
            _find_originals_progress[task_id]['error'] = str(e)

@app.route('/api/find-originals', methods=['POST'])
@admin_required
@api_error_handler
def api_find_originals():
    try:
        global _find_originals_task_counter
        with _find_originals_lock:
            _find_originals_task_counter += 1
            task_id = str(_find_originals_task_counter)
        log_info('find-originals: starting background task %s', task_id)
        t = threading.Thread(target=_find_sample_originals_task, args=(task_id,), daemon=True)
        t.start()
        return jsonify({'ok': True, 'task_id': task_id})
    except Exception as e:
        log_error('find-originals error: %s', e)
        return jsonify({'error': str(e)}), 500

@app.route('/api/find-originals-progress/<task_id>')
@admin_required
@api_error_handler
def api_find_originals_progress(task_id):
    with _find_originals_lock:
        p = _find_originals_progress.get(task_id)
        if p is None:
            return jsonify({'error': 'task not found'}), 404
        return jsonify({k: p[k] for k in p})

@app.route('/api/find-originals-cancel/<task_id>', methods=['POST'])
@admin_required
@api_error_handler
def api_find_originals_cancel(task_id):
    with _find_originals_lock:
        p = _find_originals_progress.get(task_id)
        if p is None:
            return jsonify({'error': 'task not found'}), 404
        p['status'] = 'cancelled'
    log_info('find-originals: cancelled task %s', task_id)
    return jsonify({'ok': True})

@app.route('/api/download-original', methods=['POST'])
@admin_required
@api_error_handler
def api_download_original():
    data = request.get_json(force=True, silent=True)
    if data is None:
        return jsonify({'error': 'invalid json'}), 400
    md5 = data.get('md5', '')
    file_url = data.get('file_url', '')
    source = data.get('source', '')
    tags = data.get('tags', [])
    if not md5 or not file_url:
        return jsonify({'error': 'md5 and file_url required'}), 400
    try:
        media_dir = settings.get('media_dir', '')
        if not media_dir:
            return jsonify({'error': 'media_dir not set'}), 400
        r = requests.get(file_url, headers={'User-Agent': UA}, timeout=60)
        if r.status_code != 200:
            return jsonify({'error': f'HTTP {r.status_code}'}), 400
        ext = os.path.splitext(file_url.split('?')[0])[1] or '.jpg'
        filename = f'{md5}{ext}'
        
        # Map source to download directory (same logic as content-search)
        source_map = {'r34': 'Rule34', 'dan': 'Danbooru', 'nhentai': 'nHentai', 'eh': 'E-Hentai'}
        source_dir = source_map.get(source.lower(), source.lower())
        if not source_dir or source_dir == 'unknown':
            source_dir = 'unknown'
        
        dl_dir = settings.get('downloads_dir', 'Downloads')
        rel_dir = os.path.join(dl_dir, source_dir)
        rel_path = os.path.join(rel_dir, filename)
        dest_dir = os.path.join(media_dir, rel_dir)
        os.makedirs(dest_dir, exist_ok=True)
        dest = os.path.join(dest_dir, filename)
        with open(dest, 'wb') as f:
            f.write(r.content)
        tags_str = ','.join(tags) if isinstance(tags, list) else tags
        ftype = 'image'
        mtime = int(time.time())
        db = _db_conn()
        # Remove sample files from disk first
        sample_rows = db.execute("SELECT path FROM files WHERE name LIKE ?", [f'sample_{md5}%']).fetchall()
        for (spath,) in sample_rows:
            sample_full = os.path.join(media_dir, spath) if media_dir else spath
            try:
                if os.path.exists(sample_full):
                    os.remove(sample_full)
            except OSError as e:
                log_warning('download-original: could not delete sample file %s: %s', spath, e)
        # Remove sample entries for this md5
        db.execute("DELETE FROM files WHERE name LIKE ?", [f'sample_{md5}%'])
        # Insert new file
        db.execute("INSERT OR REPLACE INTO files (path, name, type, size, mtime, tags) VALUES (?, ?, ?, ?, ?, ?)",
                   [rel_path, filename, ftype, len(r.content), mtime, tags_str])
        db.commit()
        db.close()
        log_info_green('download-original: saved %s with %d tags from %s', filename, len(tags) if isinstance(tags, list) else 1, source)
        return jsonify({'ok': True, 'path': rel_path, 'tags': tags_str})
    except Exception as e:
        log_error('download-original error: %s', e)
        return jsonify({'error': str(e)}), 500

# ── Comics/Manga API ──

# Поиск комиксов по названию.
@app.route('/api/comics/search')
@api_error_handler
def api_comics_search():
    q = request.args.get('q', '').strip().lower()
    if not q:
        return jsonify([])
    try:
        db = _db_conn()
        rows = db.execute('''
            SELECT c.id, c.title, c.cover_path, c.created_at,
              (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page
            FROM comics c
            WHERE LOWER(c.title) LIKE ?
            ORDER BY c.created_at DESC
        ''', ['%' + q + '%']).fetchall()
        db.close()
        return jsonify([{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[4],
            'created_at': r[3]
        } for r in rows])
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Список всех комиксов.
@app.route('/api/comics/list')
@api_error_handler
def api_comics_list():
    db = None
    try:
        db = _db_conn()
        rows = db.execute('''
            SELECT c.id, c.title, c.cover_path, c.created_at, c.source,
              (SELECT file_path FROM comic_pages WHERE comic_id = c.id ORDER BY page_number LIMIT 1) as first_page,
              (SELECT COUNT(*) FROM comic_pages WHERE comic_id = c.id) as page_count
            FROM comics c ORDER BY c.created_at DESC
        ''').fetchall()
        return jsonify([{
            'id': r[0], 'title': r[1],
            'cover': r[2] if r[2] else r[5],
            'created_at': r[3],
            'source': r[4] or '',
            'page_count': r[6]
        } for r in rows])
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        if db: db.close()

# Создание нового комикса из списка файлов.
@app.route('/api/comics/add', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_add():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    title = data.get('title', '').strip()
    paths = data.get('paths', [])
    if not title:
        return jsonify({'error': 'title required'}), 400
    if not paths:
        return jsonify({'error': 'at least one file required'}), 400
    try:
        db = _db_conn()
        media_dir = settings.get('media_dir', '')
        cover = data.get('cover_path') or (paths[0] if paths else None)
        source = data.get('source', '')
        source_id = data.get('source_id', '')
        c = db.execute('INSERT INTO comics (title, cover_path, source, source_id) VALUES (?, ?, ?, ?)',
                       [title, cover, source, source_id])
        comic_id = c.lastrowid
        for i, p in enumerate(paths):
            db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)', [comic_id, i+1, p])
        db.commit()
        db.close()
        return jsonify({'id': comic_id, 'title': title})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Удаление комикса и всех его страниц.
@app.route('/api/comics/delete', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_delete():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    if not comic_id:
        return jsonify({'error': 'id required'}), 400
    try:
        db = _db_conn()
        db.execute('DELETE FROM comic_pages WHERE comic_id = ?', [comic_id])
        db.execute('DELETE FROM comics WHERE id = ?', [comic_id])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Данные комикса со страницами.
@app.route('/api/comics/get', methods=['POST'])
@api_error_handler
def api_comics_get():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    if not comic_id:
        return jsonify({'error': 'id required'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id, title, cover_path FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        pages = db.execute('SELECT page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number', [comic_id]).fetchall()
        db.close()
        return jsonify({
            'id': row[0],
            'title': row[1],
            'cover': row[2],
            'pages': [{'page_number': p[0], 'path': p[1]} for p in pages]
        })
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Обновление комикса (название, страницы, обложка).
@app.route('/api/comics/update', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_update():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    comic_id = data.get('id')
    title = data.get('title', '').strip()
    if not comic_id or not title:
        return jsonify({'error': 'id and title required'}), 400
    paths = data.get('paths', [])
    if not paths:
        return jsonify({'error': 'at least one file required'}), 400
    try:
        db = _db_conn()
        cover = data.get('cover_path') or paths[0]
        db.execute('UPDATE comics SET title = ?, cover_path = ? WHERE id = ?', [title, cover, comic_id])
        db.execute('DELETE FROM comic_pages WHERE comic_id = ?', [comic_id])
        for i, p in enumerate(paths):
            db.execute('INSERT INTO comic_pages (comic_id, page_number, file_path) VALUES (?, ?, ?)', [comic_id, i+1, p])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# Добавление тега к странице комикса с указанием source (r34/dan/nhentai).
# Синтаксис: POST /api/comics/pages/tag  {"path": "...", "tag": "tag_name", "source": "r34|dan|nhentai"}
@app.route('/api/comics/pages/tag', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_pages_tag():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    path = data.get('path', '')
    tag = data.get('tag', '').strip()
    source = data.get('source', '') or ''
    if not path or not tag:
        return jsonify({'error': 'bad params'}), 400
    if source and source not in ('r34', 'dan', 'nhentai', 'manual'):
        return jsonify({'error': 'invalid source'}), 400

    source_map = {'r34': 'rule34', 'dan': 'danbooru', 'nhentai': 'nhentai', 'manual': 'manual'}
    cat_source = source_map.get(source, 'manual') if source else ''
    # Относительный или абсолютный путь → нормализуем до rel от media_dir
    media_dir = settings.get('media_dir', '/')
    if os.path.isabs(path):
        rel = os.path.relpath(path, media_dir)
    else:
        rel = path
    if rel.startswith('..'):
        return jsonify({'error': 'invalid_path'}), 400

    db = _db_conn()
    try:
        # 1. Add tag to file's tags
        row = db.execute('SELECT id, tags FROM files WHERE path = ?', [rel]).fetchone()
        if row:
            fid, existing_tags = row
            tag_set = set(t.strip() for t in (existing_tags or '').split(',') if t.strip())
            tag_set.add(tag)
            db.execute('UPDATE files SET tags = ? WHERE id = ?', [','.join(sorted(tag_set)), fid])
        else:
            filepath = _safe_media_path(rel, allow_restricted=True)
            if not filepath or not os.path.exists(filepath):
                return jsonify({'error': 'file not found'}), 404
            ext = os.path.splitext(filepath)[1].lower()
            ftype = _get_file_type(ext)
            stat = os.stat(filepath)
            width, height = 0, 0
            if ftype == 'image':
                width, height = _get_image_dimensions(filepath)
            db.execute(
                'INSERT INTO files (path, name, type, size, mtime, tags, width, height, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
                [rel, os.path.basename(rel), ftype, stat.st_size, int(stat.st_mtime), tag, width, height, int(time.time())]
            )

        # 2. Add tag to category system if source is known
        if source:
            cat = 'general'
            if source == 'r34':
                cat = _categorize_r34_tag(tag)
            db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                       [cat, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat, '#cccccc')])
            db.execute("""
                INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(tag_name) DO UPDATE SET
                    category = excluded.category,
                    source = excluded.source,
                    last_updated = excluded.last_updated
            """, [tag, cat, cat_source, int(time.time())])

        # 3. Mark found in scan_results
        _ensure_scan_results_table()
        _mark_tags_found(rel)

        db.commit()
        return jsonify({'ok': True, 'tag': tag})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        db.close()

@app.route('/api/comics/metadata-export')
@admin_required
@api_error_handler
def api_comics_metadata_export():
    comic_id = request.args.get('comic_id', type=int)
    if not comic_id:
        return jsonify({'error': 'Missing comic_id'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id, title, cover_path, created_at, source, source_id, tags FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        pages = db.execute('SELECT page_number, file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number', [comic_id]).fetchall()
        db.close()

        tags_list = [t.strip() for t in (row[6] or '').split(',') if t.strip()] if row[6] else []

        metadata = {
            'version': 1,
            'title': row[1],
            'source': row[4] or '',
            'source_id': row[5] or '',
            'tags': tags_list,
            'cover': os.path.basename(row[2]) if row[2] else '',
            'pages': [os.path.basename(p[1]) for p in pages]
        }

        if row[4] == 'nhentai' and row[5]:
            metadata['source_url'] = f'https://nhentai.net/g/{row[5]}/'

        if tags_list:
            db2 = _db_conn()
            placeholders = ','.join('?' * len(tags_list))
            cat_rows = db2.execute(f'SELECT tag_name, category FROM tag_category_members WHERE tag_name IN ({placeholders})', tags_list).fetchall()
            db2.close()
            tbc = {}
            for cr in cat_rows:
                tbc.setdefault(cr[1], []).append(cr[0])
            metadata['tags_by_category'] = tbc

        media_dir = settings.get('media_dir', '/')
        if pages:
            folder = os.path.dirname(os.path.join(media_dir, pages[0][1]))
            meta_path = os.path.join(folder, 'metadata.json')
            with open(meta_path, 'w', encoding='utf-8') as f:
                json.dump(metadata, f, ensure_ascii=False, indent=2)
            return jsonify({'ok': True, 'path': meta_path})
        return jsonify({'ok': True, 'metadata': metadata})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/comics/metadata-import', methods=['POST'])
@admin_required
@api_error_handler
def api_comics_metadata_import():
    comic_id = request.args.get('comic_id', type=int)
    if not comic_id:
        return jsonify({'error': 'Missing comic_id'}), 400
    try:
        db = _db_conn()
        row = db.execute('SELECT id FROM comics WHERE id = ?', [comic_id]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'not_found'}), 404
        page = db.execute('SELECT file_path FROM comic_pages WHERE comic_id = ? ORDER BY page_number LIMIT 1', [comic_id]).fetchone()
        if not page:
            db.close()
            return jsonify({'error': 'no_pages'}), 404

        media_dir = settings.get('media_dir', '/')
        folder = os.path.dirname(os.path.join(media_dir, page[0]))
        meta_path = os.path.join(folder, 'metadata.json')

        if not os.path.exists(meta_path):
            db.close()
            return jsonify({'error': 'metadata.json not found in ' + folder}), 404

        with open(meta_path, 'r', encoding='utf-8') as f:
            meta = json.load(f)

        title = meta.get('title', '').strip() or row[1]
        source = meta.get('source', '')
        source_id = meta.get('source_id', '')
        new_tags = ','.join(meta.get('tags', []))
        db.execute('UPDATE comics SET title=?, source=?, source_id=?, tags=? WHERE id=?',
                   [title, source, source_id, new_tags, comic_id])

        tbc = meta.get('tags_by_category', {}) or {}
        for cat_name, tag_list in tbc.items():
            for tag in tag_list:
                db.execute("INSERT OR IGNORE INTO tag_categories (name, color) VALUES (?, ?)",
                           [cat_name, {'artist':'#ff4444','character':'#44cc44','copyright':'#4488ff','translator':'#ff8800','general':'#cccccc','meta':'#999999'}.get(cat_name, '#cccccc')])
                db.execute("""INSERT INTO tag_category_members (tag_name, category, source, last_updated)
                    VALUES (?, ?, ?, ?) ON CONFLICT(tag_name) DO UPDATE SET
                        category = excluded.category, last_updated = excluded.last_updated""",
                           [tag, cat_name, 'auto', int(time.time())])

        db.commit()
        db.close()
        return jsonify({'ok': True, 'message': 'Metadata imported', 'title': title})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# ── Entry point ───────────────────────────────

def main():
    """Точка входа: парсит аргументы CLI, инициализирует хранилище ключей,
    запускает фоновое сканирование, открывает браузер, стартует Flask.

    --port  PORT      Порт (default: 5050)
    --debug           Режим отладки (авто-перезагрузка + debug.log)
    --bind  INTERFACE Интерфейс (default: 127.0.0.1)
    """
    global settings
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=5050)
    parser.add_argument('--debug', nargs='?', const='debug', default='info',
                        choices=['info', 'warning', 'debug'],
                        help='Log level: info|warning|debug (default: info, --debug without value = debug)')
    parser.add_argument('--bind', default='127.0.0.1', help='Interface to bind (default: 127.0.0.1)')
    args, _ = parser.parse_known_args()
    _set_log_level(args.debug)

    # Сохраняем secret_key между перезапусками
    global app
    s = load_settings()
    if not s.get('secret_key'):
        s['secret_key'] = secrets.token_hex(32)
        save_settings(s)
    else:
        app.secret_key = s['secret_key']

    _ensure_db_schema()
    _ensure_admin_user()

    if args.debug == 'debug':
        from werkzeug.debug import get_pin_and_cookie_name
        pin, _ = get_pin_and_cookie_name(app)
        if pin:
            LOG.info(' * Debugger PIN: %s', pin)
    saved_level = s.get('log_level', 'info')
    if args.debug == 'info' and saved_level != 'info':
        _set_log_level(saved_level)
    log_info('MediaVault starting on port %d (log_level=%s)', args.port, LOG_LEVEL)

    # Инициализация хранилища API-ключей (GNOME Keyring / VaultStore / plain)
    init_credential_store()
    if _credential_store and s.get('credential_backend') != 'plain':
        s = load_settings()
        cred = s.get('credentials', {})
        changed = False
        for site, keys in [('rule34', ['uid', 'key']), ('danbooru', ['login', 'key'])]:
            site_cred = cred.get(site, {})
            for k in keys:
                val = site_cred.get(k, '')
                if val and not _credential_store.get(f'api:{site}:{k}'):
                    _credential_store.set(f'api:{site}:{k}', val)
                    changed = True
        if changed:
            save_settings(s)
    settings = load_settings()

    # ── Загрузка внешних плагинов ──
    plugins_dir = os.path.join(_DB_DIR, 'plugins')
    loaded = {}
    pm = None
    if os.path.isdir(plugins_dir):
        try:
            from plugins import PluginManager
            pm = PluginManager(plugins_dir)
            settings = load_settings()
            app.settings = settings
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

    # Миграция старого JPEG-кэша превью в AVIF (однократно)
    if not settings.get('thumb_migrated'):
        _ensure_db_schema()
        try:
            db = _db_conn()
            db.execute('DELETE FROM thumbnail_cache')
            db.commit()
            db.close()
            settings['thumb_migrated'] = True
            save_settings(settings)
            log_info('thumbnail cache cleared (migrated to AVIF)')
        except Exception:
            pass

    # Фоновое сканирование + открытие браузера (пропускаем reloader parent)
    if args.debug != 'debug' or os.environ.get('WERKZEUG_RUN_MAIN'):
        threading.Thread(target=_quick_scan, daemon=True).start()
        # browser auto-open disabled

    use_reloader = args.debug == 'debug' and not getattr(sys, 'frozen', False)
    if getattr(sys, 'frozen', False) and args.debug == 'debug':
        app.run(host=args.bind, port=args.port, debug=True, use_reloader=False,
                use_debugger=False, use_evalex=False, threaded=True)
    else:
        app.run(host=args.bind, port=args.port, debug=(args.debug == 'debug'), use_reloader=use_reloader, threaded=True)

if __name__ == '__main__':
    from app import create_app
    application = create_app()
    application.run(host='0.0.0.0', port=5050, debug=True)
