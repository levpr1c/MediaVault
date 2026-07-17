"""SQLAlchemy models — заготовки для будущей миграции.

Минимальные классы с table_name, column names, relationship hints.
Пока не используются — только как reference schema.

Экспорт: Base, File, FileTag, TagCategory, TagCategoryMember, Comic, ComicPage
"""

from typing import Optional


# ── Базовый класс (заготовка) ──

class Base:
    """SQLAlchemy declarative base — заготовка для будущей миграции."""
    pass


# ── Модели ──

class File:
    """files — основная таблица медиафайлов.

    table_name = 'files'
    columns: path (PK), name, type, size, mtime, tags, width, height,
             created_at, folder_type, phash
    """
    __tablename__ = 'files'

    def __init__(self, path: str, name: str = '', type: str = 'other',
                 size: int = 0, mtime: int = 0, tags: str = '',
                 width: int = 0, height: int = 0, created_at: int = 0,
                 folder_type: str = 'gallery', phash: str = ''):
        self.path = path
        self.name = name
        self.type = type
        self.size = size
        self.mtime = mtime
        self.tags = tags
        self.width = width
        self.height = height
        self.created_at = created_at
        self.folder_type = folder_type
        self.phash = phash


class FileTag:
    """file_tags — нормализованное хранилище тегов (для nhentai manga downloads).

    table_name = 'file_tags'
    columns: path (composite PK), tag (composite PK), source
    """
    __tablename__ = 'file_tags'

    def __init__(self, path: str, tag: str, source: str = 'nhentai'):
        self.path = path
        self.tag = tag
        self.source = source


class TagCategory:
    """tag_categories — категории тегов (artist, general, meta, ...).

    table_name = 'tag_categories'
    columns: name (PK), color
    """
    __tablename__ = 'tag_categories'

    def __init__(self, name: str, color: str = '#cccccc'):
        self.name = name
        self.color = color


class TagCategoryMember:
    """tag_category_members — принадлежность тега к категории.

    table_name = 'tag_category_members'
    columns: tag_name (PK), category, source, site_id, last_updated, data
    relationships: category -> TagCategory.name
    """
    __tablename__ = 'tag_category_members'

    def __init__(self, tag_name: str, category: str, source: str = 'auto',
                 site_id: str = '', last_updated: int = 0, data: str = '{}'):
        self.tag_name = tag_name
        self.category = category
        self.source = source
        self.site_id = site_id
        self.last_updated = last_updated
        self.data = data


class Comic:
    """comics — коллекции комиксов.

    table_name = 'comics'
    columns: id (PK auto), title, cover_path, created_at, source, source_id, tags
    relationships: pages -> [ComicPage]
    """
    __tablename__ = 'comics'

    def __init__(self, title: str, cover_path: Optional[str] = None,
                 source: str = '', source_id: str = '', tags: str = ''):
        self.id = None
        self.title = title
        self.cover_path = cover_path
        self.source = source
        self.source_id = source_id
        self.tags = tags


class ComicPage:
    """comic_pages — страницы комиксов.

    table_name = 'comic_pages'
    columns: id (PK auto), comic_id (FK -> comics.id), page_number, file_path
    """
    __tablename__ = 'comic_pages'

    def __init__(self, comic_id: int, page_number: int, file_path: str):
        self.id = None
        self.comic_id = comic_id
        self.page_number = page_number
        self.file_path = file_path
