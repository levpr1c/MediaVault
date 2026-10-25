"""Единый формат логирования: файл, уровень, редакция секретов.

Сюита намеренно НЕ пользуется общим `_app` и не полагается на conftest-флаг
`MEDIAVAULT_LOGGING=off`: она снимает флаг, применяет настоящий `dictConfig`
во временный файл и в конце убирает свои хендлеры, чтобы не влиять на
остальные тесты.
"""

import logging
import re

import pytest

from app.logging_setup import (
    get_logger,
    granian_dictconfig,
    redact_secrets,
    set_level,
    setup_logging,
)

LINE_RE = re.compile(
    r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}  '
    r'(DEBUG|INFO|WARNING|ERROR|CRITICAL)\s+'
    r'\S+  \S+'
)

OWN_LOGGERS = ('mediavault', '_granian', 'granian.access', 'granian.error')


def _drop_own_handlers() -> None:
    for name in OWN_LOGGERS:
        logger = logging.getLogger(name)
        for handler in list(logger.handlers):
            if getattr(handler, 'name', '') in ('console', 'file'):
                logger.removeHandler(handler)
                handler.close()
        logger.setLevel(logging.NOTSET)
        logger.propagate = True


@pytest.fixture
def log_file(monkeypatch, tmp_path):
    monkeypatch.delenv('MEDIAVAULT_LOGGING', raising=False)
    path = tmp_path / 'mediavault.log'
    monkeypatch.setenv('MEDIAVAULT_LOG_FILE', str(path))
    yield path
    _drop_own_handlers()


def test_file_and_console_share_one_format(log_file):
    setup_logging('debug')

    log = get_logger('app.routes.media')
    log.info('http.request', method='GET', path='/api/gallery', status=200, duration_ms=41, request_id='9f2c4a1b')
    logging.getLogger('_granian').info('Listening at: http://127.0.0.1:5050')

    text = log_file.read_text(encoding='utf-8')
    lines = text.splitlines()

    assert len(lines) == 2, text
    for line in lines:
        assert LINE_RE.match(line), line
        assert '\x1b' not in line

    assert 'mediavault.routes.media' in lines[0]
    assert '_granian' in lines[1]
    assert 'http.request' in lines[0]
    assert 'method=GET' in lines[0]
    assert 'request_id=9f2c4a1b' in lines[0]


def test_level_is_handler_scoped_and_switches_at_runtime(log_file):
    setup_logging('info')

    log = get_logger('app.routes.media')
    log.debug('debug.hidden')
    log.info('info.visible')
    assert 'debug.hidden' not in log_file.read_text(encoding='utf-8')
    assert 'info.visible' in log_file.read_text(encoding='utf-8')

    assert set_level('error') == 'error'
    log.info('info.after_error')
    log.error('error.visible')
    text = log_file.read_text(encoding='utf-8')
    assert 'info.after_error' not in text
    assert 'error.visible' in text

    assert set_level('debug') == 'debug'
    log.debug('debug.after_debug')
    assert 'debug.after_debug' in log_file.read_text(encoding='utf-8')


def test_redaction_covers_keys_and_query_strings():
    event = redact_secrets(
        None,
        'info',
        {
            'api_key': 'SECRET',
            'url': 'https://api.rule34.xxx/index.php?page=dapi&user_id=42&api_key=SECRET&tags=md5:abc',
            'path': '/api/gallery',
        },
    )

    assert event['api_key'] == '***'
    assert 'SECRET' not in event['url']
    assert 'user_id=***' in event['url']
    assert 'api_key=***' in event['url']
    assert 'md5:abc' in event['url']
    assert event['path'] == '/api/gallery'


def test_logging_off_adds_no_handlers(monkeypatch):
    monkeypatch.setenv('MEDIAVAULT_LOGGING', 'off')
    setup_logging('debug')

    ours = [
        handler
        for name in OWN_LOGGERS
        for handler in logging.getLogger(name).handlers
        if getattr(handler, 'name', '') in ('console', 'file')
    ]
    assert ours == []


def test_unknown_level_falls_back_to_info(log_file):
    assert setup_logging('verbose') == 'info'
    log = get_logger('app.routes.media')
    log.debug('debug.hidden')
    log.info('info.visible')

    text = log_file.read_text(encoding='utf-8')
    assert 'debug.hidden' not in text
    assert 'info.visible' in text


def test_granian_dictconfig_keeps_server_loggers(monkeypatch, tmp_path):
    monkeypatch.setenv('MEDIAVAULT_LOG_FILE', str(tmp_path / 'mv.log'))
    config = granian_dictconfig('info')

    assert config['disable_existing_loggers'] is False
    assert '_granian' in config['loggers']
    assert 'granian.access' in config['loggers']
    assert config['loggers']['_granian']['handlers'] == ['console', 'file']
    # шумные библиотеки не должны получать DEBUG
    assert config['loggers']['httpx']['level'] == logging.WARNING
