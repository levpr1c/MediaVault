"""add_artist_feeds — ленты «Что нового», по одной на артиста

Revision ID: f1a7c3d90e42
Revises: d4f1a8c93b57
Create Date: 2026-11-10

Зачем отдельная таблица. «Что нового» уже умеет отвечать про ОДИН тег
(`/api/new/posts`), но страница владельца — это ЛЕНТЫ, по одной на артиста, и
список этих лент надо где-то держать. «Артист» при этом НЕ новая сущность и не
новая колонка: это тег, у которого `tag_category_members.category = 'artist'`
(решение владельца: «артист это категория тегов артиста»). Поэтому в таблице
лежит только то, чего нельзя вывести: строки, добавленные РУКАМИ (владелец:
«5 самых частых + добавленные вручную»).

Пять самых частых здесь НЕ хранятся. Они считаются на каждом запросе из
`files.tags` ∩ категории `artist` (см. `services/artist_feeds.py`), поэтому
новая скачанная работа сама поднимает артиста в списке: строки не устаревают,
бэкфилл не нужен и «первый запуск» не пишет в БД ни одной строки.

Колонки:
  tag        нормализованный (lower/trim) тег. UNIQUE — поэтому повторный
             `add` идемпотентен, а ручная строка для вычисляемого артиста не
             даёт дубля (дедуп делает чтение, `assemble_feeds`);
  position   порядок ТОЛЬКО среди ручных строк; вычисляемый блок сортируется по
             количеству файлов и `position` не читает;
  enabled    зарезервировано под будущий тумблер. Сегодня пишется только 1, и
             чтение по нему НЕ фильтрует: выключенная строка обязана продолжать
             подавлять вычисляемый дубль, иначе «выключено» воскресило бы ленту;
  created_at unix-секунды, момент ручного добавления.

downgrade удаляет только то, что создал upgrade(): `files` не трогает. Ручные
строки владельца пропадают вместе с фичей, ни один медиафайл от этого не страдает.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f1a7c3d90e42'
down_revision: str | Sequence[str] | None = 'd4f1a8c93b57'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """CREATE TABLE IF NOT EXISTS artist_feeds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tag TEXT NOT NULL UNIQUE,
            position INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
        )"""
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS artist_feeds')
