"""create_app() передаёт уровень логирования в единый слой логирования.

Granian workers import `app:create_app` and never execute run.py `__main__`,
so the level from settings must be applied inside create_app. Уровень живёт на
хендлерах (см. `app/logging_setup.py`), поэтому здесь проверяется проводка
«settings → setup_logging», а поведение самого setup_logging — в
`tests/test_logging_setup.py`.

No network. Save/restore `state.settings`: creating the app here MUST NOT leak
settings into other tests (shared temp-DB conftest).
"""

import pytest

from app import create_app


@pytest.fixture
def recorded_levels(monkeypatch):
    """Перехватить вызов setup_logging и сохранить переданный уровень."""
    import app.logging_setup as logging_setup

    calls: list[str | None] = []
    monkeypatch.setattr(
        logging_setup,
        'setup_logging',
        lambda level=None, **_kwargs: calls.append(level),
    )
    monkeypatch.delenv('MEDIAVAULT_LOG_LEVEL', raising=False)
    return calls


@pytest.fixture(autouse=True)
def _restore_settings():
    from app import state as _app_state

    orig_settings = _app_state.settings
    yield
    _app_state.settings = orig_settings


def _settings(**overrides):
    base = {'secret_key': 'test-log-level-secret', 'media_dir': ''}
    base.update(overrides)
    return base


@pytest.mark.parametrize('level', ['debug', 'info', 'warning'])
def test_create_app_applies_settings_log_level(recorded_levels, level):
    create_app(settings=_settings(log_level=level))

    assert recorded_levels == [level]


def test_create_app_default_log_level_is_info(recorded_levels):
    create_app(settings=_settings())

    assert recorded_levels == ['info']


def test_cli_debug_wins_over_settings(recorded_levels, monkeypatch):
    """--debug ставит MEDIAVAULT_LOG_LEVEL, который читает create_app в воркере."""
    monkeypatch.setenv('MEDIAVAULT_LOG_LEVEL', 'debug')

    create_app(settings=_settings(log_level='warning'))

    assert recorded_levels == ['debug']
