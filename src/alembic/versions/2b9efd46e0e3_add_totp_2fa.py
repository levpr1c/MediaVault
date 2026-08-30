"""add_totp_2fa — TOTP 2FA поля пользователей (Phase D)

Revision ID: 2b9efd46e0e3
Revises: c7e3a9f1b2d4
Create Date: 2026-08-30

Добавляет 3 колонки в users для TOTP 2FA:
  - totp_secret     (Text, nullable) — base32-секрет авторизатора
  - totp_enabled    (Boolean, default 0) — включён ли 2FA
  - recovery_codes  (Text, nullable) — JSON-список хэшей recovery-кодов

Написана ВРУЧНУЮ (не autogenerate): живая БД расходится с моделями
(files 11 колонок vs baseline, отсутствующие таблицы metrics_history/
comic_tags/migratehistory), поэтому autogenerate ловит лишний шум.
Здесь — только +3 колонки users, идемпотентно через batch_alter_table.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '2b9efd46e0e3'
down_revision: str | Sequence[str] | None = 'c7e3a9f1b2d4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table('users') as batch_op:
        batch_op.add_column(sa.Column('totp_secret', sa.Text(), nullable=True))
        batch_op.add_column(
            sa.Column('totp_enabled', sa.Boolean(), nullable=False, server_default='0')
        )
        batch_op.add_column(sa.Column('recovery_codes', sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('users') as batch_op:
        batch_op.drop_column('recovery_codes')
        batch_op.drop_column('totp_enabled')
        batch_op.drop_column('totp_secret')
