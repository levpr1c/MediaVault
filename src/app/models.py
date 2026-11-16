"""SQLAlchemy 2.x ORM модели для MediaVault.

Синхронизированы с текущей raw-SQL схемой в database.py.
Новые колонки: content_rating, content_class, source_site,
content_rating3/content_rating_score/content_rating_gap на таблице files.

Экспорт: Base, File, FileTag, TagCategory, TagCategoryMember,
         AutoScan, ScanResult, ThumbnailCache, Comic, ComicPage, User
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    REAL,
    TIMESTAMP,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    func,
)
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    mapped_column,
    relationship,
)


class Base(DeclarativeBase):
    """SQLAlchemy declarative base — база для всех ORM моделей."""
    pass


# ── Files ──

class File(Base):
    """files — основная таблица медиафайлов.

    PK: path (TEXT, используется как первичный ключ, не autoincrement).
    """
    __tablename__ = 'files'

    path: Mapped[str] = mapped_column(Text, primary_key=True)
    name: Mapped[str] = mapped_column(Text, default='')
    type: Mapped[str] = mapped_column(Text, default='other')
    size: Mapped[int] = mapped_column(Integer, default=0)
    mtime: Mapped[int] = mapped_column(Integer, default=0)
    tags: Mapped[str] = mapped_column(Text, default='')
    width: Mapped[int] = mapped_column(Integer, default=0)
    height: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[int | None] = mapped_column(Integer, nullable=True)
    folder_type: Mapped[str] = mapped_column(Text, default='gallery')
    phash: Mapped[str] = mapped_column(Text, default='')
    content_rating: Mapped[str | None] = mapped_column(Text, nullable=True, default=None)
    # Рейтинг сменил модель (миграция e7c41b9d5a23): сырой 3-классовый ответ
    # (safe|r15|r18) и уверенность живут ОТДЕЛЬНО от выведенного 4-классового
    # `content_rating`, иначе два словаря смешались бы в одной колонке.
    content_rating3: Mapped[str | None] = mapped_column(Text, nullable=True, default=None)
    content_rating_score: Mapped[float | None] = mapped_column(REAL, nullable=True, default=None)
    content_rating_gap: Mapped[float | None] = mapped_column(REAL, nullable=True, default=None)
    content_class: Mapped[str | None] = mapped_column(Text, nullable=True, default=None)
    source_site: Mapped[str | None] = mapped_column(Text, nullable=True, default=None)

    # Связи
    file_tags: Mapped[list[FileTag]] = relationship(
        'FileTag', back_populates='file', cascade='all, delete-orphan'
    )

    __table_args__ = (
        Index('idx_files_phash', 'phash'),
        Index('ix_files_path', 'path'),
        Index('ix_files_name', 'name'),
        Index('ix_files_folder_type_mtime', 'folder_type', 'mtime'),
    )

    def __repr__(self) -> str:
        return f'<File path={self.path!r}>'


# ── FileTags (many-to-many через отдельную таблицу) ──

class FileTag(Base):
    """file_tags — нормализованное хранилище тегов (для nhentai manga downloads).

    Composite PK: (path, tag).
    """
    __tablename__ = 'file_tags'

    path: Mapped[str] = mapped_column(
        Text, ForeignKey('files.path', ondelete='CASCADE'), primary_key=True
    )
    tag: Mapped[str] = mapped_column(Text, primary_key=True)
    source: Mapped[str] = mapped_column(Text, default='nhentai')

    # Связи
    file: Mapped[File] = relationship('File', back_populates='file_tags')

    __table_args__ = (
        Index('ix_file_tags_path', 'path'),
    )

    def __repr__(self) -> str:
        return f'<FileTag path={self.path!r} tag={self.tag!r}>'


# ── Tag Categories ──

class TagCategory(Base):
    """tag_categories — категории тегов (artist, general, meta, ...).

    PK: name (TEXT).
    """
    __tablename__ = 'tag_categories'

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    color: Mapped[str] = mapped_column(Text, nullable=False, default='#cccccc')

    # Связи
    members: Mapped[list[TagCategoryMember]] = relationship(
        'TagCategoryMember', back_populates='category_rel'
    )

    def __repr__(self) -> str:
        return f'<TagCategory name={self.name!r}>'


# ── Tag Category Members ──

class TagCategoryMember(Base):
    """tag_category_members — принадлежность тега к категории.

    PK: tag_name (TEXT).  Физически уникальный тег → одна категория.
    """
    __tablename__ = 'tag_category_members'

    tag_name: Mapped[str] = mapped_column(Text, primary_key=True)
    category: Mapped[str] = mapped_column(Text, nullable=False, default='general')
    source: Mapped[str] = mapped_column(Text, default='auto')
    site_id: Mapped[str] = mapped_column(Text, default='')
    last_updated: Mapped[int] = mapped_column(Integer, default=0)
    data: Mapped[str] = mapped_column(Text, default='{}')

    # Связи
    category_rel: Mapped[TagCategory | None] = relationship(
        'TagCategory', back_populates='members',
        primaryjoin='TagCategoryMember.category == TagCategory.name',
        foreign_keys='TagCategoryMember.category',
    )

    __table_args__ = (
        Index('ix_tag_category_members_tag_name', 'tag_name'),
    )

    def __repr__(self) -> str:
        return f'<TagCategoryMember tag={self.tag_name!r} cat={self.category!r}>'


# ── Auto Scan ──

class AutoScan(Base):
    """auto_scan — отслеживание автосканирования папок.

    PK: path (TEXT).
    """
    __tablename__ = 'auto_scan'

    path: Mapped[str] = mapped_column(Text, primary_key=True)
    scanned_at: Mapped[int] = mapped_column(Integer, nullable=False)

    def __repr__(self) -> str:
        return f'<AutoScan path={self.path!r}>'


# ── Scan Results ──

class ScanResult(Base):
    """scan_results — результаты сканирования на дубликаты/теги.

    PK: path (TEXT).
    """
    __tablename__ = 'scan_results'

    path: Mapped[str] = mapped_column(Text, primary_key=True)
    tags_found: Mapped[int] = mapped_column(Integer, default=1)
    found_at: Mapped[int] = mapped_column(Integer, nullable=False)

    def __repr__(self) -> str:
        return f'<ScanResult path={self.path!r}>'


# ── Thumbnail Cache ──

class ThumbnailCache(Base):
    """thumbnail_cache — кэш миниатюр.

    PK: path (TEXT).
    """
    __tablename__ = 'thumbnail_cache'

    path: Mapped[str] = mapped_column(Text, primary_key=True)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    mtime: Mapped[int] = mapped_column(Integer, nullable=False)

    def __repr__(self) -> str:
        return f'<ThumbnailCache path={self.path!r}>'


# ── Comics ──

class Comic(Base):
    """comics — коллекции комиксов.

    PK: id (INTEGER, autoincrement).
    """
    __tablename__ = 'comics'

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    cover_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP, server_default=func.current_timestamp()
    )
    source: Mapped[str] = mapped_column(Text, default='')
    source_id: Mapped[str] = mapped_column(Text, default='')
    tags: Mapped[str] = mapped_column(Text, default='')

    # Связи
    pages: Mapped[list[ComicPage]] = relationship(
        'ComicPage', back_populates='comic', cascade='all, delete-orphan',
        order_by='ComicPage.page_number',
    )

    def __repr__(self) -> str:
        return f'<Comic id={self.id} title={self.title!r}>'


# ── Comic Pages ──

class ComicPage(Base):
    """comic_pages — страницы комиксов.

    PK: id (INTEGER, autoincrement).
    FK: comic_id → comics.id (CASCADE DELETE).
    """
    __tablename__ = 'comic_pages'

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    comic_id: Mapped[int] = mapped_column(
        Integer, ForeignKey('comics.id', ondelete='CASCADE'), nullable=False
    )
    page_number: Mapped[int] = mapped_column(Integer, nullable=False)
    file_path: Mapped[str] = mapped_column(Text, nullable=False)

    # Связи
    comic: Mapped[Comic] = relationship('Comic', back_populates='pages')

    __table_args__ = (
        Index('ix_comic_pages_comic_id', 'comic_id'),
    )

    def __repr__(self) -> str:
        return f'<ComicPage id={self.id} comic={self.comic_id} page={self.page_number}>'


# ── Users ──

class User(Base):
    """users — пользователи.

    PK: id (INTEGER, autoincrement).
    """
    __tablename__ = 'users'

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(Text, default='user')
    # JSON-строка прав (наполняется с D4-пресетов); 'god' — владелец, роль не снимается
    permissions: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[int | None] = mapped_column(
        Integer, server_default='(strftime(\'%s\', \'now\'))'
    )
    # ── TOTP 2FA (Phase D) ──
    totp_secret: Mapped[str | None] = mapped_column(Text, nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default='0')
    # JSON-список хэшей recovery-кодов (generate_password_hash)
    recovery_codes: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Наибольший принятый шаг RFC 6238 (int(unix_time // 30)); NULL — код ещё не
    # принимался. Схема — миграция a4d8f1c67b02, логика — services/totp_replay.py.
    # Орм здесь никем не запрашивается (проект ходит сырым text()), но колонка
    # обязана быть в модели, иначе она тихо разойдётся с живой схемой.
    totp_last_step: Mapped[int | None] = mapped_column(Integer, nullable=True)

    def __repr__(self) -> str:
        return f'<User id={self.id} username={self.username!r} role={self.role!r}>'


# ── Tag Aliases ──

class TagAlias(Base):
    """tag_aliases — алиасы тегов (source → target).

    PK: id (INTEGER, autoincrement).
    """
    __tablename__ = 'tag_aliases'

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_tag: Mapped[str] = mapped_column(String(255), nullable=False)
    target_tag: Mapped[str] = mapped_column(String(255), nullable=False)
    source: Mapped[str] = mapped_column(String(50), nullable=False)  # e.g., 'e621', 'danbooru', 'local'
    created_at: Mapped[datetime] = mapped_column(DateTime, default=func.now())

    def __repr__(self) -> str:
        return f'<TagAlias id={self.id} {self.source_tag!r} -> {self.target_tag!r}>'
