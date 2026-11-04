"""add_search_watermarks — per-tag/per-source "since" cursor for search v2

Revision ID: e3a7c9d12f80
Revises: c4a8e1f7d2b6
Create Date: 2026-11-04

Зачем отдельная таблица. Новая страница «новое по тегу» умеет показывать
только посты новее прошлого визита. Курсор — это id поста ВНУТРИ источника,
а не время: booru-created_at бывает пустым/локальным, а id монотонен и уже
приходит в каждом ответе. У одной пары (tag, source) ровно один курсор,
поэтому PRIMARY KEY (tag, source).

Колонки:
  tag        тег в том виде, в каком его ввёл пользователь (после strip);
  source     канонический id источника из src/sources/registry.py;
  last_id    последний увиденный id поста; поиск возвращает только id > last_id;
  last_seen  ISO-8601 UTC последней проверки. Пишется даже когда id не вырос,
             чтобы строка помнила, что тег проверяли.

Индексов сверх PK нет: единственный запрос — `WHERE tag = ?` по префиксу
составного PK. downgrade() удаляет только эту таблицу.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'e3a7c9d12f80'
down_revision: str | Sequence[str] | None = 'c4a8e1f7d2b6'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """CREATE TABLE IF NOT EXISTS search_watermarks (
            tag TEXT NOT NULL,
            source TEXT NOT NULL,
            last_id INTEGER NOT NULL,
            last_seen TEXT NOT NULL,
            PRIMARY KEY (tag, source)
        )"""
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS search_watermarks')
