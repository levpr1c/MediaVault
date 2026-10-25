"""create_app() applies settings log_level to the mediavault logger.

Root cause: Granian workers import `app:create_app` and never execute
run.py `__main__` (the only `_set_log_level()` caller), so the
`mediavault` logger stayed at NOTSET → effective WARNING in workers and
every `log_info`/`log_debug` line was silently dropped.

No network. Save/restore `state.settings` + logger level: creating the
app here MUST NOT leak log-level or settings into other tests (shared
temp-DB conftest).
"""

import logging

import pytest

from app import create_app


@pytest.fixture(autouse=True)
def _restore_settings_and_log_level():
    """Snapshot shared state before the test, restore after."""
    from app import state as _app_state
    from app.helpers import LOG_LEVEL, _set_log_level

    orig_settings = _app_state.settings
    orig_level = LOG_LEVEL
    yield
    _app_state.settings = orig_settings
    _set_log_level(orig_level)


def _settings(**overrides):
    base = {'secret_key': 'test-log-level-secret', 'media_dir': ''}
    base.update(overrides)
    return base


@pytest.mark.parametrize(
    ('level', 'expected'),
    [('debug', logging.DEBUG), ('info', logging.INFO), ('warning', logging.WARNING)],
)
def test_create_app_applies_settings_log_level(level, expected):
    from app.helpers import LOG

    create_app(settings=_settings(log_level=level))
    assert LOG.getEffectiveLevel() == expected


def test_create_app_default_log_level_is_info():
    from app.helpers import LOG

    create_app(settings=_settings())
    assert LOG.getEffectiveLevel() == logging.INFO


def test_create_app_invalid_log_level_falls_back_to_info():
    from app.helpers import LOG

    create_app(settings=_settings(log_level='verbose'))
    assert LOG.getEffectiveLevel() == logging.INFO
