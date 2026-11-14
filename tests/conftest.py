"""pytest configuration for MediaVault FastAPI backend smoke tests.

Patches DB and settings paths before any app module imports,
creates a temp database with a test admin user, and provides
client/auth_client fixtures for smoke tests.
"""

import atexit
import contextlib
import importlib.util
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

from alembic.config import Config

from alembic import command

# ── Patch paths BEFORE any app package import ──────────────────────────
#
# This is CRITICAL: importing the `app` package triggers __init__.py,
# which imports `database.py` at module level (creating async_engine
# and binding _DB_PATH). We must patch _DB_PATH in the config module
# BEFORE that happens.
#
# We use importlib to load config.py directly (without triggering
# app.__init__.py → database.py import chain).

_test_db_fd, _test_db_path = tempfile.mkstemp(suffix='_mediavault_test.db')
os.close(_test_db_fd)

_test_settings_dir = tempfile.mkdtemp()

# Load config.py directly into sys.modules under both possible names
_config_spec = importlib.util.spec_from_file_location(
    'app.config',
    os.path.join(os.path.dirname(__file__), '..', 'src', 'app', 'config.py'),
)
_app_config = importlib.util.module_from_spec(_config_spec)
sys.modules['app.config'] = _app_config
sys.modules['src.app.config'] = _app_config
_config_spec.loader.exec_module(_app_config)

# Now patch BEFORE anything else can import database.py
_app_config._DB_PATH = _test_db_path
_app_config._DB_DIR = os.path.dirname(_test_db_path)
_app_config.SETTINGS_DIR = _test_settings_dir
_app_config.SETTINGS_FILE = os.path.join(_test_settings_dir, 'settings.json')

# ── Test media_dir (temp + thumbs subdir) ──────────────────────────────
#
# Metis M7: real temp media_dir unblocks thumbs tests (T3). Created AFTER
# the importlib path-patch block above (order is sacred) but BEFORE
# create_app() so _TEST_SETTINGS is fully populated when the app boots.

_test_media_dir = tempfile.mkdtemp(prefix='mv_media_')
os.makedirs(os.path.join(_test_media_dir, 'thumbs'))

# ── Now safe to import the rest of the app ─────────────────────────────

import pytest
from fastapi.testclient import TestClient
from werkzeug.security import generate_password_hash

from app import create_app
from app.auth import _invalidate_users_cache
from app.csrf import CSRF_COOKIE, CSRF_HEADER

_TEST_SETTINGS = {
    'media_dir': _test_media_dir,
    'theme': 'dark',
    'effects': False,
    'three_bg': False,
    'cache_buster': 0,
    'startup_scan_count': 0,
    'startup_scan_dir': '',
    'fetch_backend': {},
    'browser_cache': 'default',
    'log_level': 'info',
    'gallery_dir': 'Gallery',
    'comics_dir': 'Comics',
    'downloads_dir': 'Downloads',
    'secret_key': 'test-secret-key-mediavault-smoke',
    # Авто-прогон SFW/NSFW ВЫКЛЮЧЕН: `TestClient(app)` поднимает lifespan на КАЖДЫЙ
    # тест, а тестам нужен предсказуемый старт. С включённым ключом и
    # установленным extra (`uv sync --extra tagger`) каждый тест со строками
    # files.type='image' запускал бы настоящую классификацию на 0,9 с/файл —
    # против общей temp-БД, параллельно с проверками других тестов.
    # Сам хук при этом проверяется напрямую (tests/test_sfw_classify.py).
    'sfw_auto_classify': False,
    # То же для art/real: `TestClient(app)` поднимает lifespan на каждый тест, и
    # с включённым ключом любая image-строка общей temp-БД уехала бы в настоящий
    # инференс. Сам хук проверяется напрямую (tests/test_content_kind.py).
    'content_kind_auto': False,
    # И то же для пайплайна: на первом запуске (а общая temp-БД в начале сьюта
    # пуста) он запустил бы ПОЛНЫЙ СКАН temp-media_dir внутри чужого теста —
    # это меняло бы счётчики `files` под ногами у соседей. Матрица авто/ручная
    # проверяется напрямую (tests/test_pipeline.py).
    'pipeline_auto': False,
}

_app = create_app(settings=_TEST_SETTINGS)

# ── Bootstrap test database via Alembic ─────────────────────────────────

# Рецепт из lifespan create_app() (Todo 2). Порядок важен: script_location
# мемоизируется при первом чтении ini, поэтому читаем ДО обнуления
# config_file_name — иначе env.py вызвал бы fileConfig(disable_existing_loggers)
# и задизейблил все логгеры приложения (ломает caplog-тесты).
_ALEMBIC_CFG = Config(str(Path(__file__).parent.parent / 'src' / 'alembic.ini'))
_ALEMBIC_CFG.get_main_option('script_location')
_ALEMBIC_CFG.config_file_name = None
# env.py строит URL из app.config._DB_PATH на момент вызова — importlib-патч
# выше (:31-44) уже подменил его на temp-файл. Вне event loop asyncio.run()
# в env.py легален.
command.upgrade(_ALEMBIC_CFG, 'head')

# Admin-пользователь — raw sqlite3 (bootstrap не зависит от app.database).
_conn = sqlite3.connect(_test_db_path)
_conn.execute(
    'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
    ['admin', generate_password_hash('admin123'), 'admin'],
)
_conn.commit()
_conn.close()

# Reset auth cache so next _has_users() call picks up the test user
_invalidate_users_cache()

# ── Cleanup at exit ─────────────────────────────────────────────────────


def _cleanup() -> None:
    with contextlib.suppress(Exception):
        os.unlink(_test_db_path)
    with contextlib.suppress(Exception):
        import shutil

        shutil.rmtree(_test_settings_dir, ignore_errors=True)
    with contextlib.suppress(Exception):
        import shutil

        shutil.rmtree(_test_media_dir, ignore_errors=True)


atexit.register(_cleanup)


# ── Fixtures ────────────────────────────────────────────────────────────


@pytest.fixture
def app():
    """Return the MediaVault FastAPI application instance."""
    return _app


@pytest.fixture
def client(app):
    """Return a TestClient that behaves like a browser w.r.t. CSRF.

    The server issues the signed `csrf` cookie on any response that arrives
    without one, and `templates/shared/csrf.html` mirrors it into
    `X-CSRF-Token` in a real browser. Tests run no JS, so both steps are done
    here: a read-only GET collects the cookie, then it becomes a default
    header. Without this every mutating `/api/` request would be a 403
    `csrf_failed` — which is exactly what `tests/test_csrf.py` asserts with its
    own deliberately token-less client.
    """
    with TestClient(app) as c:
        c.get('/api/auth_status')
        token = c.cookies.get(CSRF_COOKIE)
        if token:
            c.headers[CSRF_HEADER] = token
        yield c


@pytest.fixture
def auth_client(client):
    """Return a TestClient authenticated as admin."""
    resp = client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert resp.status_code == 200, f'admin login failed: {resp.text}'
    data = resp.json()
    assert data.get('ok') is True, f'unexpected login response: {data}'
    return client


@pytest.fixture
def user_client(client):
    """Return a TestClient authenticated as a user-role account ('regular').

    По образцу admin (auth_client): INSERT OR IGNORE user-роли в общую БД +
    POST /api/login. Идемпотентен — тот же 'regular' уже вставляют
    test_settings_metrics/test_settings_user_access/test_account. Пароль
    'regular' не меняется ни одним тестом (mutation-тесты account используют
    выделенных пользователей), поэтому фикстура безопасна на протяжении suite.
    """
    conn = sqlite3.connect(_test_db_path)
    try:
        conn.execute(
            'INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            ['regular', generate_password_hash('pass123'), 'user'],
        )
        conn.commit()
    finally:
        conn.close()
    _invalidate_users_cache()
    resp = client.post('/api/login', json={'username': 'regular', 'password': 'pass123'})
    assert resp.status_code == 200, f'user login failed: {resp.text}'
    assert resp.json().get('ok') is True, f'unexpected login response: {resp.text}'
    return client
