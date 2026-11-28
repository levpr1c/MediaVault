"""The admin source-test SSE may not start network work from a bare GET.

`GET /api/admin-vue/source-test` probes remote sites (ping / search / preview /
details). A GET rides the session cookie on a cross-site top-level navigation,
and the global CSRF gate deliberately ignores safe methods, so the run moved
behind ``POST /api/admin-vue/source-test/start`` — which is under ``/api/`` and
therefore covered by the signed double-submit check — and that POST mints a
one-time, user-bound token the stream must present.

Every test here is hermetic: the SSE generator is replaced with a stub, so no
outbound request is possible. The stub is also the probe-detector: if the token
gate regressed, the generator would be constructed and the call list would fill.
"""

from fastapi.testclient import TestClient

from app.routes import admin_vue


def _stub_stream_factory(calls: list[tuple]):
    async def _stub(request, source_ids, test_names, tag_param):  # noqa: ANN001
        calls.append((list(source_ids), list(test_names), tag_param))
        yield 'data: {"status": "complete"}\n\n'

    return _stub


def _no_network_guard(monkeypatch, calls: list[tuple]) -> None:
    """Any construction of the real stream would be recorded here."""
    monkeypatch.setattr(admin_vue, 'source_test_stream', _stub_stream_factory(calls))


def _start(auth_client, sources=None, tests=None, tag='cat'):
    return auth_client.post(
        '/api/admin-vue/source-test/start',
        json={
            'sources': ['rule34'] if sources is None else sources,
            'tests': ['ping'] if tests is None else tests,
            'tag': tag,
        },
    )


# ── 1. The GET is inert without a token ──────────────────────────────────


def test_get_without_token_is_403_and_starts_no_probe(auth_client, monkeypatch):
    calls: list[tuple] = []
    _no_network_guard(monkeypatch, calls)

    # The OLD shape: a bare cross-site-style GET with the params in the query.
    resp = auth_client.get(
        '/api/admin-vue/source-test?sources=rule34&tests=ping&tag=cat',
        headers={'Sec-Fetch-Site': 'cross-site'},
    )

    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'invalid_token'}
    assert calls == [], 'a tokenless GET must not construct the network stream'


def test_get_with_bogus_token_is_403_and_starts_no_probe(auth_client, monkeypatch):
    calls: list[tuple] = []
    _no_network_guard(monkeypatch, calls)

    resp = auth_client.get('/api/admin-vue/source-test?token=bogus')

    assert resp.status_code == 403
    assert calls == []


# ── 2. POST is the only way in, and it is CSRF-covered ───────────────────


def test_start_mints_a_token(auth_client):
    resp = _start(auth_client)

    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload['ok'] is True
    assert payload['token']
    assert payload['expires_in'] == admin_vue.SOURCE_TEST_TOKEN_TTL


def test_start_rejects_an_empty_selection(auth_client):
    resp = _start(auth_client, sources=[], tests=[])

    assert resp.status_code == 400
    assert resp.json()['error'] == 'no_valid_selection'


def test_start_requires_a_csrf_token(app):
    """A cookie-bearing POST with NO `X-CSRF-Token` is a cross-site form.

    This is the mutation gate for the CSRF half of the fix: move the endpoint
    out from under `/api/` (or add it to `EXEMPT_PATHS`) and this turns 200.
    """
    with TestClient(app) as c:
        assert c.post('/api/login', json={'username': 'admin', 'password': 'admin123'}).status_code == 200
        assert c.cookies.get('csrf'), 'the login response must install the csrf cookie'

        resp = c.post(
            '/api/admin-vue/source-test/start',
            json={'sources': ['rule34'], 'tests': ['ping'], 'tag': 'cat'},
        )

    assert resp.status_code == 403, resp.text
    assert resp.json() == {'error': 'csrf_failed'}


# ── 3. POST + token pair streams the bound selection ─────────────────────


def test_start_then_stream(auth_client, monkeypatch):
    calls: list[tuple] = []
    _no_network_guard(monkeypatch, calls)

    started = _start(auth_client, sources=['rule34', 'danbooru'], tests=['ping', 'search'], tag='kitten')
    assert started.status_code == 200, started.text
    token = started.json()['token']

    resp = auth_client.get(f'/api/admin-vue/source-test?token={token}')

    assert resp.status_code == 200, resp.text
    assert 'text/event-stream' in resp.headers['content-type']
    assert '"status": "complete"' in resp.text
    # The run comes from the POST, not from the GET query string.
    assert calls == [(['rule34', 'danbooru'], ['ping', 'search'], 'kitten')]


def test_token_is_single_use(auth_client, monkeypatch):
    calls: list[tuple] = []
    _no_network_guard(monkeypatch, calls)

    token = _start(auth_client).json()['token']
    first = auth_client.get(f'/api/admin-vue/source-test?token={token}')
    replay = auth_client.get(f'/api/admin-vue/source-test?token={token}')

    assert first.status_code == 200
    assert replay.status_code == 403
    assert replay.json() == {'error': 'invalid_token'}
    assert len(calls) == 1


# ── 4. The token is bound to the user that minted it ─────────────────────


def test_token_is_bound_to_its_user():
    token = admin_vue._mint_source_test_token(7, ['rule34'], ['ping'], 'cat')
    assert token

    # A different owner cannot consume it...
    assert admin_vue._consume_source_test_token(token, 8) is None
    # ...and the failed attempt does not burn it.
    assert admin_vue._consume_source_test_token(token, 7) == (['rule34'], ['ping'], 'cat')
    # Single use, regardless of who asks next.
    assert admin_vue._consume_source_test_token(token, 7) is None


def test_expired_token_is_refused(monkeypatch):
    token = admin_vue._mint_source_test_token(7, ['rule34'], ['ping'], 'cat')
    monkeypatch.setattr(admin_vue.time, 'time', lambda: 10**12)

    assert admin_vue._consume_source_test_token(token, 7) is None
