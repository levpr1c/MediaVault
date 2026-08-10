"""add_user_roles_permissions — роли/права пользователей (D7)

Revision ID: 8ab4e405b4a9
Revises: 9129b98e22d4
Create Date: 2026-08-10 05:38:36.856808

Добавляет колонку users.permissions (Text, JSON-строка прав для D4) и
мигрирует данные: самый старый (первый по id) аккаунт получает роль 'god'
(владелец, роль нельзя снять/удалить юзера-владельца — валидация в API).
Существующие роли 'admin'/'user' не трогаются; остальные данные (имена,
пароли, created_at) не изменяются. DROP TABLE не используется.

downgrade откатывает колонку и возвращает 'god' → 'admin' для первого
аккаунта: на ревизии 9129b98e22d4 require_admin принимает только 'admin',
иначе владелец потерял бы доступ к админке.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '8ab4e405b4a9'
down_revision: str | Sequence[str] | None = '9129b98e22d4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # permissions — JSON-строка прав (Text; пресеты прав наполняет D4)
    with op.batch_alter_table('users') as batch_op:
        batch_op.add_column(sa.Column('permissions', sa.Text(), nullable=True))

    # Самый старый (первый) аккаунт → god. Остальные роли сохраняются как есть.
    op.execute(
        """UPDATE users SET role = 'god'
           WHERE id = (SELECT id FROM users ORDER BY id ASC LIMIT 1)"""
    )


def downgrade() -> None:
    with op.batch_alter_table('users') as batch_op:
        batch_op.drop_column('permissions')

    # Обратимость: god снова admin (владелец не теряет доступ на старом head)
    op.execute(
        """UPDATE users SET role = 'admin'
           WHERE id = (SELECT id FROM users WHERE role = 'god' ORDER BY id ASC LIMIT 1)"""
    )
