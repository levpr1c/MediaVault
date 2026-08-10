"""Tests for the metrics module (src/app/services/metrics.py).

Covers T2: metric registration on the default REGISTRY, and helpers
classify_user_agent / record_source_status / collect_snapshot / render_prometheus.
"""

from prometheus_client import REGISTRY

from app.services import metrics

# Names every metric from the T2 spec must be registered under
# on the default REGISTRY.
ALL_METRIC_NAMES = [
    # Infrastructure
    'process_uptime_seconds',
    'process_memory_bytes',
    'process_cpu_seconds',
    # HTTP
    'http_requests_total',
    'http_request_duration_seconds',
    'http_errors_total',
    # Database
    'db_size_bytes',
    'files_total',
    'comics_total',
    'users_total',
    'tags_total',
    'untagged_files_total',
    # Sources
    'source_status',
    'source_latency_ms',
    # Caches
    'api_cache_size',
    'md5_cache_size',
    # Scan
    'scan_progress',
    'scan_is_running',
    'last_scan_duration_seconds',
    # Thumbnails
    'thumb_regen_progress',
    # Analytics
    'logins_total',
    'searches_total',
    'downloads_total',
    'scans_total',
    'thumb_regens_total',
]


def _registered_names() -> set[str]:
    # Имя → коллектор на дефолтном REGISTRY. Содержит имена в том виде,
    # в каком их объявляет модуль (http_requests_total, а не http_requests).
    return set(REGISTRY._names_to_collectors)


def test_registry_contains_all_named_metrics():
    """(a) All spec-named metrics are registered on the default REGISTRY."""
    registered = _registered_names()
    for name in ALL_METRIC_NAMES:
        assert name in registered, f'metric {name!r} missing from REGISTRY'


def test_classify_user_agent():
    """(b) User-Agent classification: mobile / tablet / desktop."""
    iphone_ua = (
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) '
        'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    )
    ipad_ua = (
        'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) '
        'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    )
    assert metrics.classify_user_agent(iphone_ua) == 'mobile'
    assert metrics.classify_user_agent(ipad_ua) == 'tablet'
    assert metrics.classify_user_agent('curl/7.0') == 'desktop'


def test_http_requests_total_reflected_in_snapshot():
    """(c) An http_requests_total increment shows up in collect_snapshot()."""
    # Labeled counter может ещё не иметь сэмплов — трактуем как 0.
    before = metrics.collect_snapshot().get('http_requests_total', 0.0)
    metrics.http_requests_total.labels(method='get', status='200', path='/x').inc()
    after = metrics.collect_snapshot()['http_requests_total']
    assert after == before + 1


def test_render_prometheus_contains_key_metrics():
    """(d) render_prometheus() emits text exposition with key metrics."""
    out = metrics.render_prometheus()
    assert isinstance(out, str)
    assert 'http_requests_total' in out
    assert 'python_info' in out
    assert 'process_uptime_seconds' in out


def test_record_source_status_sets_gauges():
    """(e) record_source_status sets both source gauges without crashing."""
    metrics.record_source_status('rule34', True, 120)
    assert REGISTRY.get_sample_value('source_status', {'site': 'rule34'}) == 1.0
    assert REGISTRY.get_sample_value('source_latency_ms', {'site': 'rule34'}) == 120.0
    # Другие тесты (auth_client → lifespan → metrics_snapshot_loop warmup) могут
    # заранее записать source_status по остальным сайтам — проверяем по ключу.
    assert metrics.collect_snapshot()['source_status'].get('rule34') == 1.0
