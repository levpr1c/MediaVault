"""Regression: снапшот метрик отдаёт РЕАЛЬНЫЕ значения БД-счётчиков (T5 bugfix).

Баг (commit ea8d2fb): в _collect_db_counts() SQL шёл по несуществующей
колонке `name` (в tag_category_members колонка называется `tag_name`) и
обрывал ВСЕ DB-счётчики одним try/except; вдобавок dict счётчиков не
ставил гейджи metrics.* — collect_snapshot() и /api/admin/metrics
возвращали нули для files_total / users_total / db_size_bytes.

Здесь проверяются ЗНАЧЕНИЯ > 0 (не только наличие ключей): гейджи REGISTRY
и JSON-эндпоинт /api/admin/metrics.
"""

import sqlite3

from prometheus_client import REGISTRY

from app.config import _DB_PATH
from app.tasks import metrics_snapshot


def _insert_test_file() -> None:
    """Гарантировать ≥1 файл в тестовой БД (files_total > 0, идемпотентно)."""
    with sqlite3.connect(_DB_PATH) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO files (path, name, type, size, mtime) "
            "VALUES ('/tmp/mv_test_metrics.jpg', 'mv_test_metrics.jpg', 'image', 1024, 1234567890)",
        )


async def test_collect_db_counts_sets_gauges_to_real_values():
    """(a) _collect_db_counts(): значения > 0 И гейджи REGISTRY установлены."""
    _insert_test_file()

    counts = await metrics_snapshot._collect_db_counts()

    assert counts['files_total'] > 0
    assert counts['users_total'] > 0
    assert counts['db_size_bytes'] > 0
    # Гейджи (их читает collect_snapshot / endpoint) установлены из dict:
    assert REGISTRY.get_sample_value('files_total') == counts['files_total']
    assert REGISTRY.get_sample_value('users_total') == counts['users_total']
    assert REGISTRY.get_sample_value('db_size_bytes') == counts['db_size_bytes']


async def test_admin_metrics_endpoint_returns_real_db_values(auth_client):
    """(b) /api/admin/metrics после снапшота: files_total/users_total/db_size_bytes > 0."""
    _insert_test_file()
    await metrics_snapshot._write_snapshot()

    resp = auth_client.get('/api/admin/metrics')
    assert resp.status_code == 200
    data = resp.json()
    assert data['files_total'] > 0
    assert data['users_total'] > 0
    assert data['db_size_bytes'] > 0
