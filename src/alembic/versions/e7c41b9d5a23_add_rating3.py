"""add_rating3 — content_rating3 / content_rating_score / content_rating_gap

Revision ID: e7c41b9d5a23
Revises: b5f7c2d8a130
Create Date: 2026-11-16

Рейтинг сменил модель (владелец, 2026-11-16: «окей делай»), и это НЕ смена
внутренностей: `deepghs/anime_rating` отвечает ТРЕМЯ классами (`safe|r15|r18`),
а `files.content_rating` — четырёхклассовый словарь источников
(`general|sensitive|questionable|explicit`). Смешать их в одной колонке значит
молча испортить оба признака: фильтр, читающий `content_rating`, начал бы
сравнивать `r15` с `sensitive`, и ни один из вариантов не был бы верным.

Поэтому три колонки, и у каждой ровно одна роль:

``content_rating3``
    СЫРОЙ ответ модели: ``safe`` / ``r15`` / ``r18``, NULL когда строку не
    классифицировали ИЛИ классификатор не решил (`top1 − top2 < 0.15`). NULL
    здесь — честное «сырого ответа нет», а не «safe».

``content_rating_score``
    Уверенность в ИТОГОВОМ решении. При принуждении детектором (NudeNet ≥ 0.20)
    это его score, иначе top-1 классификатора — то есть число всегда описывает
    того, кто решение принял.

``content_rating_gap``
    Зазор top-1/top-2 КЛАССИФИКАТОРА. Он остаётся зазором классификатора даже у
    принуждённой строки: именно его сравнивают с порогом 0.15, поэтому у
    принуждённой строки `score` и `gap` описывают разные вещи — и это записано
    здесь, а не выводится читателем из значений.

`content_rating` ОСТАЁТСЯ выведенным 4-классовым значением: 3-классовый словарь
в него не попадает никогда. Отображение живёт в ОДНОЙ константе
(`services/rating_model.R15_AS`), поэтому смена решения — это правка константы,
а не миграция.

Типы: `REAL`, а не `TEXT` — это вероятности, и сравнение «score > 0.9» не должно
зависеть от того, как SQLite привёл строку. Индексов нет: ни одна колонка не
фильтруется в запросах, а `content_rating` уже покрыт существующими индексами по
`folder_type/mtime`.

downgrade снимает ТОЛЬКО эти три колонки — они созданы этим же upgrade, значит
данных пользователя он не трогает (`content_rating` остаётся целым).
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'e7c41b9d5a23'
down_revision: str | Sequence[str] | None = 'b5f7c2d8a130'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_COLUMNS: tuple[tuple[str, sa.types.TypeEngine], ...] = (
    ('content_rating3', sa.Text()),
    ('content_rating_score', sa.REAL()),
    ('content_rating_gap', sa.REAL()),
)


def _has_column(insp, table: str, column: str) -> bool:
    # SQLAlchemy 2.0 удалил `Inspector.has_column` — читаем `get_columns`.
    return any(col['name'] == column for col in insp.get_columns(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)
    # Гард обязателен: живая БД могла получить колонки раньше и руками, а
    # повторный `ADD COLUMN` бросает `duplicate column name` (проверено на этом
    # Alembic, а не выведено), и старт приложения после этого падает.
    for name, type_ in _COLUMNS:
        if not _has_column(insp, 'files', name):
            op.add_column('files', sa.Column(name, type_, nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)
    for name, _type in reversed(_COLUMNS):
        if _has_column(insp, 'files', name):
            op.drop_column('files', name)
