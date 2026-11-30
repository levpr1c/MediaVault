"""Секрет, попавший в лог, обязан выйти как ``***`` — через новый стек.

Проверка идёт на двух уровнях:

* **запись** — ``redact_secrets`` стоит в цепочке процессоров ДО
  ``wrap_for_formatter``, поэтому ``record.msg`` (словарь события) уже
  отредактирован. Это важно: если structlog не сконфигурирован, ``get_logger``
  отдаёт принтер в stdout, который писал бы сырое значение мимо всех приёмников;
* **строка** — то, что реально уходит в файл, проверяется настоящим
  ``ProcessorFormatter`` из ``logging_setup`` (``caplog`` этого не показывает:
  он видит запись до рендера).

Ключи из списка и ``api_key=…`` внутри URL/строки (Rule34 и Danbooru кладут
ключи прямо в query) покрыты оба.
"""

import io
import logging

import pytest

from app import logging_setup

SECRET = 'SUPERSECRETVALUE'

_LEVELS = ('debug', 'info', 'warning', 'error')

#: Всё, что ``redact_secrets`` обязан вырезать по имени ключа.
_SECRET_KEY_NAMES = (
    'api_key',
    'apikey',
    'key',
    'token',
    'access_token',
    'refresh_token',
    'password',
    'passwd',
    'secret',
    'user_id',
    'authorization',
    'cookie',
    'gid_token',
)


@pytest.fixture
def captured():
    """Records + rendered lines through the production formatter."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging_setup._make_file_formatter())
    handler.setLevel(logging.DEBUG)
    records: list[logging.LogRecord] = []

    class _Collect(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            records.append(record)

    collector = _Collect()
    collector.setLevel(logging.DEBUG)

    root = logging.getLogger()
    app_logger = logging.getLogger('mediavault')
    previous_root, previous_app = root.level, app_logger.level
    root.addHandler(handler)
    root.addHandler(collector)
    root.setLevel(logging.DEBUG)
    # create_app() pins `mediavault` to the settings level (INFO in tests).
    app_logger.setLevel(logging.DEBUG)
    logging_setup.configure_structlog()
    try:
        yield stream, records
    finally:
        root.removeHandler(handler)
        root.removeHandler(collector)
        root.setLevel(previous_root)
        app_logger.setLevel(previous_app)
        handler.close()
        collector.close()


@pytest.mark.parametrize('level', _LEVELS)
def test_secret_kwarg_is_masked_in_the_rendered_line(captured, level):
    stream, _ = captured
    log = logging_setup.get_logger('app.test.redaction')
    getattr(log, level)('fetch.post', api_key=SECRET, post_id=7)

    line = stream.getvalue()
    assert SECRET not in line, line
    assert 'api_key=***' in line, line
    assert 'post_id=7' in line, line  # the rest of the event survives


@pytest.mark.parametrize('name', _SECRET_KEY_NAMES)
def test_every_documented_secret_key_is_masked(captured, name):
    stream, _ = captured
    log = logging_setup.get_logger('app.test.redaction')
    log.info('fetch.post', **{name: SECRET})

    line = stream.getvalue()
    assert SECRET not in line, line
    assert '***' in line, line


def test_secret_inside_a_url_is_masked(captured):
    """Rule34/Danbooru put the key in the query string, not in a kwarg."""
    stream, _ = captured
    log = logging_setup.get_logger('app.test.redaction')
    log.warning(
        'GET %s',
        f'https://rule34.xxx/index.php?page=dapi&api_key={SECRET}&q=index',
    )

    line = stream.getvalue()
    assert SECRET not in line, line
    assert 'api_key=***' in line, line
    assert 'q=index' in line, line


def test_redaction_happens_at_record_creation_not_only_in_the_formatter(captured):
    """The bypass guard: an unconfigured handler must not see the raw value.

    ``record.msg`` is the event dict, and ``redact_secrets`` already ran on it.
    Without this, any sink that formats ``%(message)s`` itself (``logging``'s
    ``lastResort``) would print the secret verbatim.
    """
    _, records = captured
    log = logging_setup.get_logger('app.test.redaction')
    log.error('download.failed', url=f'https://x/y?token={SECRET}', password=SECRET)

    event = next(r.msg for r in records if isinstance(r.msg, dict) and 'download' in str(r.msg))
    assert event['password'] == '***'
    assert SECRET not in event['url']
    assert 'token=***' in event['url']


def test_secret_is_masked_when_passed_as_a_positional_arg(captured):
    """printf-style arguments are formatted before redaction runs, so they too."""
    stream, _ = captured
    log = logging_setup.get_logger('app.test.redaction')
    log.info('auth with %s', f'api_key={SECRET}')

    line = stream.getvalue()
    assert SECRET not in line, line
    assert 'api_key=***' in line, line


# ── E-Hentai: `gid:token` — это креда, а не пара «ключ=значение» ─────────────
#
# Находка (coverage sweep, 2026-11-30): «The E-Hentai debug log passes a compound
# identifier containing an access token, and the redaction policy recognises
# neither the `gid_token` key nor colon-separated token values.» Ключ добавлен в
# `_SECRET_KEYS` (см. выше), а сам call site логирует только числовой gid —
# поэтому утечка невозможна ни по имени ключа, ни по значению.


def test_colon_separated_token_inside_a_string_is_not_recognised_as_a_pair(captured):
    """Почему одного regex мало: `gid:token` не содержит `key=value` вовсе."""
    stream, _ = captured
    log = logging_setup.get_logger('app.test.redaction')
    log.info('[EHentai] fetch', gid_token=f'12345:{SECRET}')

    line = stream.getvalue()
    assert SECRET not in line, line
    assert '***' in line, line


def test_ehentai_gallery_log_carries_the_numeric_gid_and_no_token(captured, monkeypatch):
    """Строка лога production-call-site: `gid=12345`, токена в ней нет."""
    import asyncio

    import httpx

    from backends import api_raw

    gid, token = '12345', 'deadbeefcafe1234'

    def _answer(request):
        return httpx.Response(200, json={'gmetadata': [{'gid': int(gid), 'tags': ['language:russian']}]})

    real_client = httpx.AsyncClient

    def _factory(*args, **kwargs):  # proxy kwargs are still spread by production code
        return real_client(transport=httpx.MockTransport(_answer), **kwargs)

    monkeypatch.setattr(api_raw, 'log', logging_setup.get_logger('test.ehentai.call_site'))
    monkeypatch.setattr(httpx, 'AsyncClient', _factory)

    result = asyncio.run(api_raw.ApiRawBackend()._fetch_ehentai(f'{gid}:{token}', {}))

    assert 'russian' in result['tags'], result
    line = captured[0].getvalue()
    assert f'gid={gid}' in line, line
    assert token not in line, line
    assert f'{gid}:{token}' not in line, line
