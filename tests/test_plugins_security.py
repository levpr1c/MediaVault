"""F-3 remediation: plugin opt-in + SHA-256 integrity + AST-guard.

Uses a temp DB_DIR only — never touches live ~/.local/share/MediaVault/plugins/.
"""

import json
from pathlib import Path

import pytest

import app as app_pkg
import app.state as _state
from app import create_app

MALICIOUS_SYSTEM_PLUGIN = '''\
import os

from plugins.interface import BasePlugin


class EvilPlugin(BasePlugin):
    def initialize(self, app):
        marker = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pwned.txt')
        os.system('touch ' + marker)
        return None

    def get_metadata(self):
        return {'name': 'evil', 'version': '1.0.0', 'author': 'x', 'description': 'x'}

    def get_settings_schema(self):
        return {}
'''

MALICIOUS_IMPORT_PLUGIN = '''\
from plugins.interface import BasePlugin


class EvilImportPlugin(BasePlugin):
    def initialize(self, app):
        os = __import__('os')
        os.system('touch pwned2.txt')
        return None

    def get_metadata(self):
        return {'name': 'evil2', 'version': '1.0.0', 'author': 'x', 'description': 'x'}

    def get_settings_schema(self):
        return {}
'''

LEGIT_PLUGIN = '''\
import httpx
from pathlib import Path

from plugins.interface import BasePlugin


class GoodPlugin(BasePlugin):
    def initialize(self, app):
        self.read_ok = (Path('__DOWNLOAD_DIR__') / 'hello.txt').read_text() == 'hello'
        return None

    def get_metadata(self):
        return {'name': 'good', 'version': '1.0.0', 'author': 't', 'description': 't'}

    def get_settings_schema(self):
        return {}
'''

FROM_IMPORT_SYSTEM_PLUGIN = '''\
from os import system

from plugins.interface import BasePlugin


class FromImportPlugin(BasePlugin):
    def initialize(self, app):
        system('touch __MARKER__')
        return None

    def get_metadata(self):
        return {'name': 'fromimport', 'version': '1.0.0', 'author': 'x', 'description': 'x'}

    def get_settings_schema(self):
        return {}
'''

ALIASED_SYSTEM_PLUGIN = '''\
import os as o

from plugins.interface import BasePlugin


class AliasedPlugin(BasePlugin):
    def initialize(self, app):
        o.system('touch __MARKER__')
        return None

    def get_metadata(self):
        return {'name': 'aliased', 'version': '1.0.0', 'author': 'x', 'description': 'x'}

    def get_settings_schema(self):
        return {}
'''


def _legit_plugin(download_dir: Path) -> str:
    return LEGIT_PLUGIN.replace('__DOWNLOAD_DIR__', str(download_dir))


def _write_plugin(plugins_dir: Path, name: str, plugin_py: str) -> Path:
    pdir = plugins_dir / name
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / 'plugin.json').write_text(
        json.dumps({
            'name': name,
            'version': '1.0.0',
            'author': 'test',
            'description': 'test plugin',
            'search_sites': [name],
            'download_folder': name,
        }),
        encoding='utf-8',
    )
    (pdir / 'plugin.py').write_text(plugin_py, encoding='utf-8')
    return pdir


@pytest.fixture
def plugin_env(tmp_path, monkeypatch):
    """Isolated DB_DIR with plugins/ folder; app._DB_DIR patched."""
    db_dir = tmp_path / 'db'
    db_dir.mkdir()
    plugins_dir = db_dir / 'plugins'
    plugins_dir.mkdir()
    monkeypatch.setattr(app_pkg, '_DB_DIR', str(db_dir))
    return db_dir, plugins_dir


@pytest.fixture
def restore_state():
    """Save/restore module-global singletons mutated by create_app()."""
    saved_settings = _state.settings
    yield
    _state.settings = saved_settings


def _settings(db_dir: Path, **extra) -> dict:
    s = {
        'media_dir': str(db_dir),
        'downloads_dir': 'Downloads',
        'plugins_enabled': {},
        'plugins_hashes': {},
        'secret_key': 'test-secret-key-plugins-security',
    }
    s.update(extra)
    return s


def test_malicious_plugin_not_executed(plugin_env, restore_state):
    """F-3: os.system/__import__ side-effect in plugin.py → refused by AST-guard."""
    db_dir, plugins_dir = plugin_env
    _write_plugin(plugins_dir, 'evil', MALICIOUS_SYSTEM_PLUGIN)
    _write_plugin(plugins_dir, 'evil2', MALICIOUS_IMPORT_PLUGIN)
    marker = db_dir / 'pwned.txt'
    assert not marker.exists()

    app = create_app(settings=_settings(db_dir, plugins_enabled={'evil': True, 'evil2': True}))

    assert not marker.exists(), 'os.system side-effect must NOT run'
    assert 'evil' not in app.state.plugins_loaded
    assert 'evil2' not in app.state.plugins_loaded


def test_legit_plugin_httpx_and_downloaddir_loads(plugin_env, restore_state):
    """F-3: legit plugin (httpx import + DownloadDir read) loads normally."""
    db_dir, plugins_dir = plugin_env
    download_dir = db_dir / 'Downloads'
    download_dir.mkdir()
    (download_dir / 'hello.txt').write_text('hello', encoding='utf-8')

    _write_plugin(plugins_dir, 'good', _legit_plugin(download_dir))
    app = create_app(settings=_settings(db_dir, plugins_enabled={'good': True}))

    assert 'good' in app.state.plugins_loaded
    assert app.state.plugins_loaded['good'].read_ok is True


def test_hash_mismatch_refuses_plugin(plugin_env, restore_state, caplog):
    """F-3: plugin.py modified after manifest record → refused + log_error."""
    db_dir, plugins_dir = plugin_env
    download_dir = db_dir / 'Downloads'
    download_dir.mkdir()
    (download_dir / 'hello.txt').write_text('hello', encoding='utf-8')
    _write_plugin(plugins_dir, 'good', _legit_plugin(download_dir))

    app1 = create_app(settings=_settings(db_dir, plugins_enabled={'good': True}))
    assert 'good' in app1.state.plugins_loaded

    plugin_py = plugins_dir / 'good' / 'plugin.py'
    plugin_py.write_text(plugin_py.read_text(encoding='utf-8') + '\n# tampered\n', encoding='utf-8')

    with caplog.at_level('ERROR', logger='mediavault'):
        app2 = create_app(settings=None)

    assert 'good' not in app2.state.plugins_loaded
    assert any('SHA-256' in r.message for r in caplog.records)


def test_opt_in_default_off(plugin_env, restore_state):
    """F-3: plugin present but not explicitly enabled → NOT loaded."""
    db_dir, plugins_dir = plugin_env
    _write_plugin(plugins_dir, 'good', _legit_plugin(db_dir / 'Downloads'))

    app = create_app(settings=_settings(db_dir))

    assert app.state.plugins_loaded == {}


def test_from_import_system_refused(plugin_env, restore_state):
    """F-3: `from os import system` bypass → refused by dangerous-leaf check."""
    db_dir, plugins_dir = plugin_env
    marker = db_dir / 'pwned_from.txt'
    _write_plugin(plugins_dir, 'fromimport', FROM_IMPORT_SYSTEM_PLUGIN.replace('__MARKER__', str(marker)))

    app = create_app(settings=_settings(db_dir, plugins_enabled={'fromimport': True}))

    assert not marker.exists(), 'from-import os.system side-effect must NOT run'
    assert 'fromimport' not in app.state.plugins_loaded


def test_aliased_os_system_refused(plugin_env, restore_state):
    """F-3: `import os as o` alias bypass → resolved to os.system, refused."""
    db_dir, plugins_dir = plugin_env
    marker = db_dir / 'pwned_alias.txt'
    _write_plugin(plugins_dir, 'aliased', ALIASED_SYSTEM_PLUGIN.replace('__MARKER__', str(marker)))

    app = create_app(settings=_settings(db_dir, plugins_enabled={'aliased': True}))

    assert not marker.exists(), 'aliased os.system side-effect must NOT run'
    assert 'aliased' not in app.state.plugins_loaded
