"""CSRF (signed double-submit) — see `src/app/csrf.py` for the design note.

The `client` fixture in conftest mirrors the `csrf` cookie into `X-CSRF-Token`
(that is what `templates/shared/csrf.html` does in a browser). These tests use
their own deliberately token-less `TestClient` for the rejection cases, because
that is what a cross-origin page can produce: a request with no custom header.
"""

import pytest
from fastapi.testclient import TestClient

from app.config import ensure_session_secret
from app.csrf import (
    CSRF_COOKIE,
    CSRF_HEADER,
    EXEMPT_PATHS,
    issue_token,
    token_is_valid,
)

_SECRET = 'test-secret-key-mediavault-smoke'
_MUTATIONS = [('post', '/api/logout'), ('put', '/api/logout'), ('patch', '/api/logout'), ('delete', '/api/logout')]


def _cookie_value(set_cookie: str) -> str:
    """Extract the `csrf` value from a raw Set-Cookie header."""
    for part in set_cookie.split(','):
        for chunk in part.split(';'):
            chunk = chunk.strip()
            if chunk.startswith(f'{CSRF_COOKIE}='):
                return chunk.split('=', 1)[1]
    return ''


@pytest.fixture
def raw_client(app):
    """A TestClient that behaves like a browser with NO JavaScript.

    It therefore sends no `X-CSRF-Token`: every mutating `/api/` request from
    here is exactly what a cross-origin form submission looks like.
    """
    with TestClient(app) as c:
        yield c


# ── 1. The gate itself ──────────────────────────────────────


@pytest.mark.parametrize(('method', 'path'), _MUTATIONS)
def test_mutating_request_without_token_is_403(raw_client, method, path):
    """Every mutating method is gated, even for a path that does not exist."""
    resp = getattr(raw_client, method)(path)
    assert resp.status_code == 403, f'{method.upper()} {path} must not reach the route'
    assert resp.json() == {'error': 'csrf_failed'}


def test_mutating_request_with_matching_token_passes(client):
    """`client` carries the cookie→header mirror that the browser bootstrap does."""
    resp = client.post('/api/logout')
    assert resp.status_code == 200
    assert resp.json() == {'ok': True}


def test_get_and_head_are_untouched(raw_client):
    """GET/HEAD never need a token: /api/media, /api/cdn and SSE live there."""
    assert raw_client.get('/api/auth_status').status_code == 200
    assert raw_client.head('/api/auth_status').status_code in (200, 405)
    assert CSRF_HEADER not in raw_client.headers


def test_cross_origin_form_post_is_403(raw_client):
    """A cross-site form can set a cookie but never a custom header."""
    resp = raw_client.post(
        '/api/logout',
        content=b'theme=dark',
        headers={'Origin': 'http://evil.example', 'Content-Type': 'application/x-www-form-urlencoded'},
    )
    assert resp.status_code == 403
    assert resp.json() == {'error': 'csrf_failed'}


def test_mismatched_header_is_403(raw_client):
    raw_client.get('/api/auth_status')  # installs the cookie
    forged = issue_token('some-other-secret')  # well-formed, wrong signature
    resp = raw_client.post('/api/logout', headers={CSRF_HEADER: forged})
    assert resp.status_code == 403


def test_forged_cookie_and_header_pair_is_403(raw_client):
    """Both halves equal but not signed by this server: plain double-submit would pass."""
    pair = 'deadbeef' * 6 + '.deadbeef' * 6
    raw_client.cookies.set(CSRF_COOKIE, pair)
    resp = raw_client.post('/api/logout', headers={CSRF_HEADER: pair})
    assert resp.status_code == 403
    assert resp.json() == {'error': 'csrf_failed'}


def test_non_ascii_token_is_403_not_500(raw_client):
    """`hmac.compare_digest` on str raises on non-ASCII — that must not become a 500."""
    raw_client.get('/api/auth_status')
    resp = raw_client.post('/api/logout', headers={CSRF_HEADER: b'\xc3\xa9\xc3\xa9'})
    assert resp.status_code == 403
    assert resp.json() == {'error': 'csrf_failed'}


# ── 2. Exemptions ───────────────────────────────────────────


def test_login_is_exempt(raw_client):
    """No session exists yet, so nothing could have delivered a token."""
    resp = raw_client.post('/api/login', json={'username': 'admin', 'password': 'admin123'})
    assert resp.status_code == 200
    assert resp.json().get('ok') is True


def test_second_factor_step_is_exempt(raw_client):
    """`pending_2fa` state: still the login flow, so 401 — never 403 from CSRF."""
    resp = raw_client.post('/api/auth/2fa/verify', json={'code': '123456'})
    assert resp.status_code == 401
    assert resp.json() == {'error': 'no_pending_login'}


def test_setup_flow_is_outside_the_check(raw_client):
    """`POST /setup` is not under /api/ — it must reach the route (303 → /login), not 403."""
    resp = raw_client.post('/setup', json={'username': 'god', 'password': '12345678'}, follow_redirects=False)
    assert resp.status_code == 303
    assert resp.headers['location'] == '/login'


def test_exemption_list_is_path_exact():
    """No prefix matching: `/api/auth/2fa/disable` must stay gated."""
    assert '/api/login' in EXEMPT_PATHS
    assert '/api/auth/2fa/disable' not in EXEMPT_PATHS
    for path in EXEMPT_PATHS:
        assert not path.endswith('/'), 'a trailing slash would silently become a prefix rule'


# The siblings of the two exempt second-factor steps. `verify` and `recovery` are
# exempt because the login flow is still `pending`; everything else under
# `/api/auth/2fa/` mutates a logged-in user's factor and must carry the header.
_2FA_MUTATIONS_STILL_GATED = [
    '/api/auth/2fa/setup',
    '/api/auth/2fa/enable',
    '/api/auth/2fa/disable',
]


@pytest.mark.parametrize('path', _2FA_MUTATIONS_STILL_GATED)
def test_second_factor_siblings_are_not_exempt_by_prefix(raw_client, path):
    """The exemption is EXACT, and this is the only test that proves it at runtime.

    `test_exemption_list_is_path_exact` above only inspects the dict. Rewriting
    the middleware's membership test as a prefix match
    (`path.startswith('/api/auth/2fa/')`) left the whole suite green — 78 passed —
    while exempting `POST /api/auth/2fa/setup` (which WRITES `users.totp_secret`)
    and `.../disable` from CSRF entirely. Measured in the security-gates pass.

    The cookie comes from the preceding GET; the header is deliberately absent,
    so this is a same-origin-cookie-only request — exactly what a cross-site
    form can produce. Rejection happens BEFORE auth, so a 401 here means the
    request got past CSRF.
    """
    raw_client.get('/api/auth_status')  # installs the signed `csrf` cookie
    resp = raw_client.post(path, json={})
    assert resp.status_code == 403, f'{path} reached auth, not CSRF: {resp.status_code} {resp.text}'
    assert resp.json() == {'error': 'csrf_failed'}


# ── 3. Token issuance / recovery for pre-existing sessions ──


def test_page_load_issues_a_valid_cookie(raw_client):
    raw_client.get('/')
    token = raw_client.cookies.get(CSRF_COOKIE)
    assert token, 'any GET must install the cookie'
    assert token_is_valid(ensure_session_secret(), token)


def test_missing_cookie_is_reissued_so_the_retry_succeeds(raw_client):
    """The documented recovery path: 403 + cookie + one retry == logged in before the deploy."""
    first = raw_client.post('/api/logout')
    assert first.status_code == 403
    issued = _cookie_value(first.headers.get('set-cookie', ''))
    assert issued, 'the 403 must itself install the cookie, or the retry can never work'
    retry = raw_client.post('/api/logout', headers={CSRF_HEADER: issued})
    assert retry.status_code == 200


def test_rejection_log_never_contains_the_token(raw_client, monkeypatch):
    import app.csrf as csrf_module

    seen = []

    class _Capture:
        def warning(self, event, **kwargs):
            seen.append((event, kwargs))

        def info(self, event, **kwargs):
            seen.append((event, kwargs))

    monkeypatch.setattr(csrf_module, 'log', _Capture())
    raw_client.get('/api/auth_status')
    cookie = raw_client.cookies.get(CSRF_COOKIE)
    assert cookie
    raw_client.post('/api/logout', headers={CSRF_HEADER: 'x' * 40})

    assert seen, 'a rejection must be logged'
    rendered = repr(seen)
    assert cookie not in rendered
    assert 'csrf_failed' in rendered or 'csrf rejected request' in rendered
    assert seen[0][1]['reason'] == 'mismatch'
    assert seen[0][1]['path'] == '/api/logout'


# ── 4. Token primitives ────────────────────────────────────


def test_token_roundtrip_and_tamper():
    token = issue_token(_SECRET)
    assert token_is_valid(_SECRET, token)
    nonce, _, signature = token.partition('.')
    assert not token_is_valid(_SECRET, f'{nonce}.{"0" * 64}')
    assert not token_is_valid(_SECRET, nonce)
    assert not token_is_valid(_SECRET, '')
    assert not token_is_valid(_SECRET, None)
    assert not token_is_valid(_SECRET, 'a' * 500)
    assert not token_is_valid('another-secret', token)


def test_two_issues_differ():
    """Nonces must not repeat — otherwise the cookie is a constant."""
    assert issue_token(_SECRET) != issue_token(_SECRET)
