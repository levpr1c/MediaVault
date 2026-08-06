"""add metrics_history — таблица снапшотов метрик для дашборда

Revision ID: 9129b98e22d4
Revises: 61d7cb7f61ee
Create Date: 2026-08-06 12:22:06.562616

Добавляет таблицу metrics_history: одна строка на именованное значение
снапшота (ts, name, value, labels). Наполняет её фоновый таск
tasks/metrics_snapshot.py (интервал + retention из настроек).
"""
from collections.abc import Sequence

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '9129b98e22d4'
down_revision: str | Sequence[str] | None = '61d7cb7f61ee'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """CREATE TABLE IF NOT EXISTS metrics_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts INTEGER NOT NULL,
            name TEXT NOT NULL,
            value REAL NOT NULL,
            labels TEXT DEFAULT ''
        )"""
    )
    op.execute('CREATE INDEX IF NOT EXISTS idx_metrics_history_ts ON metrics_history (ts)')


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS metrics_history')
