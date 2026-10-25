"""``request_id`` и ровно одна строка ``http.request`` на запрос.

Проверяется настоящий ASGI-middleware на настоящем FastAPI-приложении через
`TestClient`: заголовок ответа, доверие к клиентскому `X-Request-ID`, уровень
строки по статусу, шум статики и то, что вложенная запись несёт тот же id.

Уровень логирования в тестах не переконфигурируется (`MEDIAVAULT_LOGGING=off`
в conftest), поэтому записи ловит `caplog` через обычное распространение.
"""

import logging
import re

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.logging_setup import get_logger
from app.middleware_request import RequestContextMiddleware

GENERATED_ID = re.compile(r'^[0-9a-f]{16}$')


def _build_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(RequestContextMiddleware)

    @app.get('/inner')
    def inner():
        get_logger('app.routes.inner').warning('inner.event', marker='x')
        return {'ok': True}

    @app.get('/boom')
    def boom():
        raise RuntimeError('boom')

    return app


@pytest.fixture
def client():
    return TestClient(_build_app(), raise_server_exceptions=False)


def _events(caplog) -> list[dict]:
    return [record.msg for record in caplog.records if isinstance(record.msg, dict)]


def _request_lines(caplog) -> list[dict]:
    return [event for event in _events(caplog) if event.get('event') == 'http.request']


def test_response_carries_generated_request_id(client):
    response = client.get('/inner')

    assert GENERATED_ID.match(response.headers['x-request-id'])


def test_incoming_request_id_is_kept(client):
    response = client.get('/inner', headers={'X-Request-ID': 'abc-123_def'})

    assert response.headers['x-request-id'] == 'abc-123_def'


def test_unsafe_request_id_is_replaced(client):
    """Перевод строки в заголовке подделал бы чужую запись лога."""
    response = client.get('/inner', headers={'X-Request-ID': 'bad value\ninjected'})

    assert GENERATED_ID.match(response.headers['x-request-id'])


def test_one_line_per_request_and_same_id_inside(client, caplog):
    caplog.set_level(logging.DEBUG)

    response = client.get('/inner')
    lines = _request_lines(caplog)

    assert len(lines) == 1
    line = lines[0]
    assert line['method'] == 'GET'
    assert line['path'] == '/inner'
    assert line['status'] == 200
    assert line['duration_ms'] >= 0
    assert response.headers['x-request-id'] == line['request_id']

    inner = [event for event in _events(caplog) if event.get('event') == 'inner.event']
    assert len(inner) == 1
    assert inner[0]['request_id'] == line['request_id']


def test_status_chooses_level(client, caplog):
    caplog.set_level(logging.DEBUG)

    client.get('/no-such-route')

    line = _request_lines(caplog)[0]
    assert line['status'] == 404
    assert line['level'] == 'warning'


def test_unhandled_error_logs_once_at_error(client, caplog):
    caplog.set_level(logging.DEBUG)

    response = client.get('/boom')

    assert response.status_code == 500
    lines = _request_lines(caplog)
    assert len(lines) == 1
    assert lines[0]['status'] == 500
    assert lines[0]['level'] == 'error'
    assert lines[0]['exc_info'] is True


def test_static_assets_stay_silent_at_info(client, caplog):
    caplog.set_level(logging.INFO)

    client.get('/static/css/base.css')

    assert _request_lines(caplog) == []
