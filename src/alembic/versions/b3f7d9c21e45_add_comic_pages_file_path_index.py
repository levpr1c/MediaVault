"""add ix_comic_pages_file_path — membership lookups for the comics axis

Revision ID: b3f7d9c21e45
Revises: a4d8f1c67b02
Create Date: 2026-11-08 12:00:00.000000

Зачем: «строка — комикс» перестала быть только осью источника. Второй осью
стало членство в `comic_pages`, и `comic_pages.file_path` был единственной
колонкой, по которой бэкенд строит предикат БЕЗ индекса (на таблице был только
`ix_comic_pages_comic_id`).

Замер на живой БД (2952 строки `files`, 1739 `comic_pages`, warm cache):
  · `NOT (source_site IN (…) OR path IN (SELECT file_path …))` — 4.7 мс без
    индекса, 1.9 мс с ним; план без индекса `SCAN files` + `SCAN comic_pages`
    через bloom-фильтр, с индексом — `SCAN files` + `USING INDEX … FOR
    IN-OPERATOR`;
  · `SELECT file_path FROM comic_pages` (набор для Python-фильтра tagfetch) —
    full scan таблицы, с индексом становится covering-index scan.

Гард на месте: ревизия идемпотентна (проверка `get_indexes`), downgrade снимает
ровно то, что создала.
"""
from collections.abc import Sequence

from alembic import op
from sqlalchemy import inspect


# revision identifiers, used by Alembic.
revision: str = 'b3f7d9c21e45'
down_revision: str | Sequence[str] | None = 'a4d8f1c67b02'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = 'ix_comic_pages_file_path'


def _has_index(insp, table: str, index: str) -> bool:
    """True only when *table* exists AND carries *index*.

    `comic_pages` is created by the baseline, but a DB stamped past it without
    ever running the baseline's `CREATE TABLE IF NOT EXISTS` will not have the
    table — and `get_indexes()` raises `NoSuchTableError` rather than returning
    an empty list. Missing table = nothing to index = skip.
    """
    if not insp.has_table(table):
        return False
    return any(ix['name'] == index for ix in insp.get_indexes(table))


def upgrade() -> None:
    insp = inspect(op.get_bind())
    if _has_index(insp, 'comic_pages', _INDEX):
        return
    if not insp.has_table('comic_pages'):
        return
    op.create_index(_INDEX, 'comic_pages', ['file_path'])


def downgrade() -> None:
    insp = inspect(op.get_bind())
    if _has_index(insp, 'comic_pages', _INDEX):
        op.drop_index(_INDEX, table_name='comic_pages')
