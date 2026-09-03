"""Tests for the /metrics endpoint + HTTP metrics middleware (T3).

Covers dual-auth (admin cookie OR Bearer metrics_token) and the
http_requests_total / http_errors_total / path-normalization behaviour
of register_metrics_middleware.
"""

from prometheus_client import REGISTRY

from app.config import load_settings, save_settings
from app.services import metrics


def _metric_samples(name: str) -> list:
    """Все сэмплы метрики name (без *_created) с дефолтного REGISTRY."""
    out = []
    for metric in REGISTRY.collect():
        for sample in metric.samples:
            if sample.name == name:
                out.append(sample)
    return out


def _set_metrics_token(token: str) -> None:
    """Записать metrics_token в настройки на диске (conftest патчит пути)."""
    s = load_settings()
    s['metrics_token'] = token
    save_settings(s)


def test_metrics_without_auth_forbidden(client):
    """(a) GET /metrics без auth → 403 (не редирект, не 200)."""
    resp = client.get('/metrics')
    assert resp.status_code == 403
    assert resp.json() == {'error': 'forbidden'}


def test_metrics_with_admin_cookie(auth_client):
    """(b) С admin-cookie (логин admin/admin123) → 200 + key metrics в body."""
    resp = auth_client.get('/metrics')
    assert resp.status_code == 200
    body = resp.text
    assert 'http_requests_total' in body
    assert 'python_info' in body


def test_metrics_with_bearer_token(client):
    """(c) Authorization: Bearer <metrics_token> из настроек → 200."""
    _set_metrics_token('tok')
    resp = client.get('/metrics', headers={'Authorization': 'Bearer tok'})
    assert resp.status_code == 200
    assert 'http_requests_total' in resp.text


def test_metrics_empty_token_without_cookie_forbidden(client):
    """(d) Пустой токен в настройках + нет cookie → 403."""
    _set_metrics_token('')
    resp = client.get('/metrics', headers={'Authorization': 'Bearer '})
    assert resp.status_code == 403
    assert resp.json() == {'error': 'forbidden'}


def test_metrics_wrong_bearer_token_forbidden(client):
    """(d') Неверный Bearer-токен → 403 даже при заданном metrics_token."""
    _set_metrics_token('tok')
    resp = client.get('/metrics', headers={'Authorization': 'Bearer wrong'})
    assert resp.status_code == 403


def test_404_increments_http_errors_and_requests(client):
    """(e) 404 на /api/nope инкрементит http_errors_total и http_requests_total."""
    before = metrics.collect_snapshot()
    before_req = before.get('http_requests_total', 0.0)
    before_err = before.get('http_errors_total', 0.0)

    resp = client.get('/api/nope')
    assert resp.status_code == 404

    after = metrics.collect_snapshot()
    assert after['http_requests_total'] == before_req + 1
    assert after['http_errors_total'] == before_err + 1


def test_path_normalization_for_digit_segments(client):
    """(f) /api/admin/access/5 и /api/admin/access/7 → один path-лейбл {id}.

    REGISTRY глобален на всю pytest-сессию, а _app общий для всех файлов,
    поэтому сэмплы /api/admin/access/* от других файлов (напр. POST
    /api/admin/access/{uid}/password из test_audit_remediation_f15_f33.py)
    тоже попадают в фильтр по префиксу. Сравниваем только ДЕЛЬТУ,
    добавленную двумя запросами ниже, — тест независим от порядка файлов.
    """
    def _access_counters():
        return {
            s.labels['path']: s.value
            for s in _metric_samples('http_requests_total')
            if s.labels.get('path', '').startswith('/api/admin/access/')
        }

    before = _access_counters()
    assert client.get('/api/admin/access/5').status_code == 405
    assert client.get('/api/admin/access/7').status_code == 405

    after = _access_counters()
    delta = {
        path: after[path] - before.get(path, 0.0)
        for path in after
        if after[path] - before.get(path, 0.0) > 0
    }
    assert delta, 'no new http_requests_total samples for /api/admin/access*'
    assert delta == {'/api/admin/access/{id}': 2.0}
