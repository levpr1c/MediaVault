"""add performance indexes — ускорение частых запросов

Revision ID: c7e3a9f1b2d4
Revises: 8ab4e405b4a9
Create Date: 2026-08-25 12:00:00.000000

Добавляет 6 индексов для типичных запросов:
  - ix_files_path: lookup файлов по path (PK — но явный индекс для FK-ссылок)
  - ix_files_name: LIKE prefix поиски по имени
  - ix_files_folder_type_mtime: listing папок, ORDER BY mtime
  - ix_tag_category_members_tag_name: lookup тегов по tag_name
  - ix_comic_pages_comic_id: FK → comics.id для чтения страниц
  - ix_file_tags_path: FK → files.path для nhentai-тегов

downgrade удаляет ровно то, что upgrade создал.
"""
from collections.abc import Sequence

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c7e3a9f1b2d4'
down_revision: str | Sequence[str] | None = '8ab4e405b4a9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index('ix_files_path', 'files', ['path'])
    op.create_index('ix_files_name', 'files', ['name'])
    op.create_index('ix_files_folder_type_mtime', 'files', ['folder_type', 'mtime'])
    op.create_index('ix_tag_category_members_tag_name', 'tag_category_members', ['tag_name'])
    op.create_index('ix_comic_pages_comic_id', 'comic_pages', ['comic_id'])
    op.create_index('ix_file_tags_path', 'file_tags', ['path'])


def downgrade() -> None:
    op.drop_index('ix_files_path', table_name='files')
    op.drop_index('ix_files_name', table_name='files')
    op.drop_index('ix_files_folder_type_mtime', table_name='files')
    op.drop_index('ix_tag_category_members_tag_name', table_name='tag_category_members')
    op.drop_index('ix_comic_pages_comic_id', table_name='comic_pages')
    op.drop_index('ix_file_tags_path', table_name='file_tags')
