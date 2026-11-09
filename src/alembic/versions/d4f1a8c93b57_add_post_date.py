"""add_post_date — files.post_date / files.post_id (search v2 library watermark)

Revision ID: d4f1a8c93b57
Revises: b3f7d9c21e45
Create Date: 2026-11-09

Зачем. «Что нового» больше не просит нажать «отметить как просмотренное»: точка
отсчёта выводится из самой библиотеки — из самого свежего ПОСТА, который у
владельца уже лежит на диске. Для этого нужно знать дату публикации, а не дату
файла: `mtime` — это время скачивания, и она ВСЕГДА позже поста (файл качают
после публикации). Подставить mtime вместо даты поста значило бы молча
пропустить всё, что вышло между постом и его скачиванием, поэтому колонка
остаётся NULL, пока источник сам не назвал дату.

Обе колонки nullable и НЕ бэкфиллятся: у существующих 2832 строк источник
неизвестен, а вывести его из mtime — ровно та подмена, которой эта ревизия
существует, чтобы избежать. Заполнение начинается с первой же загрузки после
неё (services/db_index.index_downloaded_file, services/download_original.py,
tasks/content_search_dl_{file,manga,joyreactor}.py).

  - post_date  INTEGER  — unix-секунды, время ПУБЛИКАЦИИ на источнике;
  - post_id    TEXT     — id поста там же (строкой: у r34 это число, у
    joyreactor — числовой slug, у остальных — свои формы).

Индекса нет намеренно: watermark-запрос идёт `ORDER BY mtime DESC LIMIT 10`
(плюс совпадение по тегу), а `post_date` читается только из этих десяти строк.

downgrade снимает обе колонки; данные файлов не трогает.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'd4f1a8c93b57'
down_revision: str | Sequence[str] | None = 'b3f7d9c21e45'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if not _has_column(insp, 'files', 'post_date'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.add_column(sa.Column('post_date', sa.Integer(), nullable=True))

    if not _has_column(insp, 'files', 'post_id'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.add_column(sa.Column('post_id', sa.Text(), nullable=True))


def downgrade() -> None:
    insp = inspect(op.get_bind())

    if _has_column(insp, 'files', 'post_id'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.drop_column('post_id')
    if _has_column(insp, 'files', 'post_date'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.drop_column('post_date')
