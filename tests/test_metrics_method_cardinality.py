"""Method-лейбл метрик не должен расти от того, что клиент прислал в запросе.

HTTP-метод — такой же свободный текст клиента, как `?sites=` или путь: любой
незнакомый токен (`FOO /`) доходит до middleware, а `prometheus_client` не
забывает ни одного ребёнка. Воркер один, авторизация для этого не нужна, так что
незакрытый method-лейбл — это утечка памяти до перезапуска. Здесь закреплено,
что метод приводится к ЗАКРЫТОМУ словарю (`METHOD_TOKENS` + `other`) до того,
как попасть в лейбл.
"""

from prometheus_client import REGISTRY

from app.routes.metrics import METHOD_TOKENS, _normalize_method


def _method_labels(name: str) -> set[str]:
    """Значения лейбла `method` у метрики name — именно РЕБЯТА реестра."""
    values: set[str] = set()
    for metric in REGISTRY.collect():
        for sample in metric.samples:
            if sample.name == name:
                values.add(sample.labels.get('method', ''))
    return values


def _junk_method(i: int) -> str:
    """Метод, которого нет в закрытом словаре (и нет в HTTP-спеке)."""
    return f'JUNK{i:02d}'


def test_normalizer_keeps_known_methods_and_folds_the_rest():
    """GET/POST остаются собой, всё остальное — один `other`."""
    assert _normalize_method('GET') == 'get'
    assert _normalize_method('post') == 'post'
    assert _normalize_method('Delete') == 'delete'
    for token in METHOD_TOKENS:
        assert _normalize_method(token.upper()) == token
    for junk in ('FOO', 'PROPFIND', 'JUNK00', '', 'get extra'):
        assert _normalize_method(junk) == 'other'


def test_fifty_junk_methods_mint_one_other_child(client):
    """50 разных методов → ОДИН дополнительный ребёнок, а не 50."""
    before = _method_labels('http_requests_total')
    for i in range(50):
        resp = client.request(_junk_method(i), '/api/gallery')
        assert resp.status_code < 500

    after = _method_labels('http_requests_total')
    assert after - before == {'other'}
    assert not any(label.startswith('junk') for label in after)
    # Ровно один ребёнок на method="other" (лейбл один на все junk-методы).
    other_children = [
        sample
        for metric in REGISTRY.collect()
        for sample in metric.samples
        if sample.name == 'http_requests_total'
        and sample.labels.get('method') == 'other'
    ]
    assert len(other_children) == 1


def test_real_methods_label_themselves(client):
    """Обычные методы не схлопываются в `other`."""
    client.get('/metrics')
    client.post('/api/login', json={'username': 'x', 'password': 'y'})
    labels = _method_labels('http_requests_total')
    assert 'get' in labels
    assert 'post' in labels


def test_junk_method_does_not_break_the_request(client):
    """Middleware не ломает запрос: ответ приходит, метод не важен."""
    resp = client.request('FROBNICATE', '/definitely-not-a-route')
    assert isinstance(resp.status_code, int)
    assert resp.status_code < 500
