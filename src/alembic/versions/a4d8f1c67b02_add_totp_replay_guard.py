"""add_totp_replay_guard — users.totp_last_step, «код одноразовый» (2FA replay)

Revision ID: a4d8f1c67b02
Revises: e3a7c9d12f80
Create Date: 2026-11-06

Зачем. `pyotp.TOTP.verify(code, valid_window=1)` принимает код текущего шага и
обоих соседних — около 90 секунд, в течение которых ОДИН и тот же код логинит
снова и снова, потому что в `users` нигде не было отметки «этот код уже
использован». То есть перехваченный/подсмотренный код был переигрываемым.

Колонка:
  totp_last_step INTEGER NULL — наибольший принятый шаг RFC 6238
  (`int(unix_time // 30)`). NULL = код ещё ни разу не принимался.

Почему шаг, а не сам код: шаг не несёт секрета, не зависит от часового пояса
(это абсолютный счётчик), и позволяет отличить «повтор» от «чужой код», не
храня ничего, из чего код можно восстановить. Логика и атомарный захват шага —
`src/app/services/totp_replay.py`; здесь только схема.

`totp_last_step` СБРАСЫВАЕТСЯ в NULL при отключении 2FA (`/api/auth/2fa/disable`)
и при включении (`/api/auth/2fa/enable`): повторная регистрация с тем же
секретом обязана принимать первый код, а не считать его повтором.

downgrade() удаляет только эту колонку; данные `users` не трогаются.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'a4d8f1c67b02'
down_revision: str | Sequence[str] | None = 'e3a7c9d12f80'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


def _has_users_table(insp) -> bool:
    """Есть ли таблица `users` вообще.

    Настоящая БД получает её в базовой ревизии, так что в проде гард всегда
    истинен. Но `tests/test_migration_source_site.py` гоняет upgrade с head на
    снимке живой БД, в котором есть ТОЛЬКО `files` (он проверяет source_site);
    без этой проверки batch_alter_table падает NoSuchTableError. Отсутствие
    таблицы — не повод валить миграцию, а повод нечего мигрировать.
    """
    return 'users' in set(insp.get_table_names())


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    # Гард обязателен: `add_column` на существующей колонке — не no-op,
    # а `OperationalError: duplicate column name`.
    if _has_users_table(insp) and not _has_column(insp, 'users', 'totp_last_step'):
        with op.batch_alter_table('users') as batch_op:
            batch_op.add_column(sa.Column('totp_last_step', sa.Integer(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if _has_users_table(insp) and _has_column(insp, 'users', 'totp_last_step'):
        with op.batch_alter_table('users') as batch_op:
            batch_op.drop_column('totp_last_step')
