"""add_sessions — серверные сессии (непрозрачный токен в cookie)

Revision ID: 7b3e5d2a91c4
Revises: 9f2c4a1b7e3d
Create Date: 2026-11-04

Зачем отдельная таблица, а не прежняя подписанная cookie: состояние сессии жило
на клиенте (`{"authenticated": true, "role": "admin"}` + HMAC), поэтому его можно
было прочитать, а отозвать — только сменой ключа подписи, то есть всем сразу.
Теперь клиент носит только случайный токен, а словарь, который читают роуты,
лежит здесь, в `data` (JSON).

Колонки:
  id         SHA-256 (hex) ОТ токена — сам токен в БД не хранится, поэтому дамп
             базы не даёт готовых куки;
  user_id    денормализованный `data['user_id']` (индекс/отзыв по пользователю);
             НЕТ FK на users — строка обязана пережить удаление пользователя
             и истечь сама;
  data       JSON-словарь роутов (authenticated/user_id/username/role/
             pending_2fa_user_id/pending_2fa_attempts);
  created_at/last_seen/expires_at — ISO-8601 UTC строки;
  ip_hash/ua_hash — HMAC-SHA256 от IP и User-Agent с ключом из session.key
             (чистый SHA-256 от IPv4 перебирается за секунды).

Индексов ровно один: ix_sessions_expires_at — по нему идут уборка протухших
строк при выпуске новой сессии и проверка срока жизни.

downgrade() удаляет только то, что создал upgrade(); строки `files`/`users` не
трогает (после отката живые пользователи просто перелогинятся).
"""
from collections.abc import Sequence

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '7b3e5d2a91c4'
down_revision: str | Sequence[str] | None = '9f2c4a1b7e3d'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            user_id INTEGER,
            data TEXT NOT NULL,
            created_at TEXT NOT NULL,
            last_seen TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            ip_hash TEXT,
            ua_hash TEXT
        )"""
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_sessions_expires_at ON sessions (expires_at)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_sessions_expires_at')
    op.execute('DROP TABLE IF EXISTS sessions')
