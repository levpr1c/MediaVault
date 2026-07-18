"""initial schema

Revision ID: cfe59c303402
Revises: 
Create Date: 2026-07-18 04:47:24.701976

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'cfe59c303402'
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.add_column(sa.Column('content_rating', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('content_class', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('source_site', sa.Text(), nullable=True))

    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('users_username'))
        batch_op.create_unique_constraint('uq_users_username', ['username'])


def downgrade() -> None:
    with op.batch_alter_table('users', schema=None) as batch_op:
        batch_op.drop_constraint('uq_users_username', type_='unique')
        batch_op.create_index(batch_op.f('users_username'), ['username'], unique=1)

    with op.batch_alter_table('files', schema=None) as batch_op:
        batch_op.drop_column('source_site')
        batch_op.drop_column('content_class')
        batch_op.drop_column('content_rating')
