"""add_pipeline_state — pipeline_state + file_model_tags

Revision ID: b5f7c2d8a130
Revises: c3e8a51d7b90
Create Date: 2026-11-14

Две таблицы, обе принадлежат пайплайну библиотеки.

``pipeline_state`` — состояние ВЫПОЛНЕННЫХ стадий (scan / comics / tagfetch /
model_tags / classify). Колонка одна и это ключ: стадия существует ровно тогда,
когда о ней есть строка, поэтому «нет строки» = «ещё не запускали», и это НЕ то
же самое, что «запускали и нечего было делать». Второе пришлось различать явно:
импорт комиксов на библиотеке без комиксов обязан один раз отработать и больше
не повторяться. Угадывание по данным («есть ли строки в `comics`») этой разницы
не выражает.

``file_model_tags`` — теги ОТ МОДЕЛИ, отдельной таблицей, а не в `files.tags`.
Причина не в аккуратности, а в двух конкретных вещах:
`database._has_non_meta_tags(files.tags)` — это флаг `fetched` в пейлоаде
галереи и предикаты `tagged`/`untagged` (`media_gallery.py`), а tagfetch пишет
`files.tags` и сливает теги при повторном прогоне. Модельный тег внутри
`files.tags` сделал бы «есть настоящие теги» ложью для каждой строки, которую
модель тронула, и обнулил бы очередь tagfetch/`untagged`. Отдельная таблица
оставляет и происхождение (`model`), и порядок: строки model-тегов никто не
сливает, их видно отдельно.

Индексов нет: обе читаются полным проходом (`COUNT(*)`) в панели статуса, а
`file_model_tags` ищется по первичному ключу `path`.

downgrade дропает ТОЛЬКО эти две таблицы — обе созданы этим же upgrade, так что
данных пользователя он не трогает (никакой медиастроки тут не лежит).
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b5f7c2d8a130'
down_revision: str | Sequence[str] | None = 'c3e8a51d7b90'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_table(insp, table: str) -> bool:
    return table in insp.get_table_names()


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # Гард как в `9f2c4a1b7e3d`/`a83f5d1c9e70`: живая БД могла получить таблицу
    # раньше и руками, и повторный CREATE уронил бы старт приложения.
    if not _has_table(insp, 'pipeline_state'):
        op.create_table(
            'pipeline_state',
            sa.Column('stage', sa.Text(), primary_key=True),
            sa.Column('status', sa.Text(), nullable=False),
            sa.Column('updated_at', sa.Integer(), nullable=False),
            sa.Column('detail', sa.Text(), nullable=True),
        )

    if not _has_table(insp, 'file_model_tags'):
        op.create_table(
            'file_model_tags',
            sa.Column('path', sa.Text(), primary_key=True),
            sa.Column('tags', sa.Text(), nullable=False),
            sa.Column('model', sa.Text(), nullable=True),
            sa.Column('updated_at', sa.Integer(), nullable=False),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if _has_table(insp, 'file_model_tags'):
        op.drop_table('file_model_tags')
    if _has_table(insp, 'pipeline_state'):
        op.drop_table('pipeline_state')
