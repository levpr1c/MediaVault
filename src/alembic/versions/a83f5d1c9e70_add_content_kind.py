"""add_content_kind — files.content_kind (art | real | comic | unknown)

Revision ID: a83f5d1c9e70
Revises: f1a7c3d90e42
Create Date: 2026-11-10

Зачем ОТДЕЛЬНАЯ колонка, а не `content_class`. Третья модель владельца отвечает
на вопрос «фотография это или рисунок/арт», и её ответ ложится сюда. В
`content_class` уже живёт ДРУГОЙ словарь (`unknown`/`hentai`, считается
эвристиками сайта+рейтинга+тегов, `services/content_classifier.py`), и две
несовместимые таксономии в одной колонке — это тихая порча: строка с
`content_class='unknown'` и строка с `content_kind='unknown'` означали бы разное,
а любой `GROUP BY content_class` начал бы смешивать два признака.

Значения:
  art      модель `deepghs/anime_real_cls` сказала `anime` — рисунок/аниме-арт;
  real     та же модель сказала `real` — фотография;
  comic    зарезервировано под страницы комиксов (их у модели не спрашивают);
  unknown  модель смотрела и не смогла (битый файл, отказ PIL).

NULL — «не смотрели вовсе», и это НЕ то же самое, что `unknown`: прогон по
умолчанию берёт только `NULL`-строки, а `unknown` он не переспрашивает, пока его
не попросят `force`. Поэтому NULL остаётся NULL: пере-прогон может перезаписать
РЕЗУЛЬТАТ, но не имеет права писать сентинель вместо «не считали».

Индекса нет намеренно: колонка читается построчно в пейлоаде галереи (одна и та
же выборка, что и 9 остальных полей), фильтр по ней — клиентский, а прогон идёт
`WHERE content_kind IS NULL` по всей таблице, где индекс на колонку с 0%
селективностью только добавил бы работу записи на 2891 строку.

downgrade удаляет только колонку; ни одна медиастрока от этого не страдает.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'a83f5d1c9e70'
down_revision: str | Sequence[str] | None = 'f1a7c3d90e42'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # Guarded, как в `9f2c4a1b7e3d`: живая БД могла получить колонку раньше
    # (руками) — повторный ALTER упал бы и уронил старт приложения.
    if not _has_column(insp, 'files', 'content_kind'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.add_column(sa.Column('content_kind', sa.Text(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if _has_column(insp, 'files', 'content_kind'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.drop_column('content_kind')
