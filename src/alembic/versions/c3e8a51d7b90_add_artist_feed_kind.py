"""add_artist_feed_kind — artist_feeds.kind (artist | copyright | character)

Revision ID: c3e8a51d7b90
Revises: a83f5d1c9e70
Create Date: 2026-11-14

Зачем колонка. «Что нового» перестало быть списком лент «по одному артисту»:
страница стала ОДНОЙ стеной смешанных тегов, и читатель выбирает теги трёх
категорий — артиста, копирайта и персонажа (решение владельца: «artist,
copyright, character are all selectable… они смешиваются»). Ручная строка
`artist_feeds` всё ещё хранит «что я добавил в избранное», и теперь она должна
помнить, ЧЕМ был этот тег, иначе сохранённая закладка не может попасть в
правильную группу пикера. Категория тега (`tag_category_members.category`)
отвечает на тот же вопрос, но она меняется вместе с tagfetch, а сохранённая
строка — это решение владельца и не должна молча переехать в другую категорию.

Значения: `artist` / `copyright` / `character` — ровно те три категории,
которые страница даёт выбирать. `DEFAULT 'artist'` не украшение: он и есть
миграция данных. До этой ревизии каждая строка была артистом по определению
(таблица так и называлась), поэтому существующие строки получают `artist`, и
ни одна закладка не «теряет» владельца.

`NOT NULL DEFAULT 'artist'` держится и в SQLite: у `ADD COLUMN NOT NULL`
обязан быть непустой default, иначе ALTER падает на непустой таблице.

downgrade удаляет только колонку; сами закладки остаются.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'c3e8a51d7b90'
down_revision: str | Sequence[str] | None = 'a83f5d1c9e70'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # Guarded, как в `9f2c4a1b7e3d`/`a83f5d1c9e70`: живая БД могла получить
    # колонку раньше (руками) — повторный ALTER упал бы и уронил старт.
    if not _has_column(insp, 'artist_feeds', 'kind'):
        with op.batch_alter_table('artist_feeds') as batch_op:
            batch_op.add_column(
                sa.Column('kind', sa.Text(), nullable=False, server_default='artist')
            )


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if _has_column(insp, 'artist_feeds', 'kind'):
        with op.batch_alter_table('artist_feeds') as batch_op:
            batch_op.drop_column('kind')
