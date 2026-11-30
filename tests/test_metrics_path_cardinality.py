"""Path-лейбл метрик не должен расти от того, что клиент прислал в URL.

`prometheus_client` не забывает ни одного ребёнка, а воркер один, поэтому
бесконечная кардинальность — это утечка памяти до перезапуска. Здесь
закреплены три источника, которые давали по новой серии на каждый уникальный
запрос: `/thumbs/<путь файла>`, hex-идентификаторы и незнакомые маршруты после
исчерпания потолка.
"""

from app.routes import metrics as metrics_route
from app.routes.metrics import MAX_PATH_CHILDREN, _normalize_path


def test_thumbs_prefix_collapses_to_one_label():
    """Каждый thumbnail-URL — свой путь файла, поэтому значение одно на всех."""
    first = _normalize_path('/thumbs/Downloads/HentaiChan/a/1.jpg')
    second = _normalize_path('/thumbs/Downloads/rule34/b/2.png')
    assert first == second == '/thumbs/{path}'


def test_hex_id_segments_collapse():
    """`/api/samples/<hex>/…` — id придумывает клиент, сегмент не числовой."""
    assert _normalize_path('/api/samples/507a10a07901bdfc') == '/api/samples/{id}'
    assert _normalize_path('/api/samples/' + 'a' * 40 + '/original') == '/api/samples/{id}/original'


def test_numeric_and_static_paths_unchanged():
    """Обычные маршруты остаются собой: нормализация — не «всё в {id}»."""
    assert _normalize_path('/api/admin/access/5') == '/api/admin/access/{id}'
    assert _normalize_path('/mediavault/gallery') == '/mediavault/gallery'
    assert _normalize_path('/api/gallery') == '/api/gallery'


def test_cardinality_cap_folds_the_rest():
    """Сверх потолка значения схлопываются, а не копятся без предела."""
    for i in range(MAX_PATH_CHILDREN + 40):
        _normalize_path(f'/totally-unknown/{i}x')
    assert len(metrics_route._path_children) <= MAX_PATH_CHILDREN
    assert _normalize_path('/totally-unknown/999999999x') == '{other}'
