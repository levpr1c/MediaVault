"""add_source_site — files.source_site + индекс + backfill (gallery-vue W0)

Revision ID: 9f2c4a1b7e3d
Revises: 2b9efd46e0e3
Create Date: 2026-09-16

Живые БД, застампованные на head до этой ревизии, не имеют колонки
files.source_site: baseline (61d7cb7f61ee) добавляет её только guarded ALTER
при своём прогоне и не переигрывается. ORM (models.py:61) и сканы
(scan_quick.py/scan_full.py) колонку уже используют.

Эта ревизия (идемпотентно):
  - ADD COLUMN files.source_site (Text, nullable) — только если её нет;
  - CREATE INDEX ix_files_source_site — только если его нет;
  - backfill: source_site из конвенции Downloads/<Site>/% через
    app.services.content_classifier.infer_site_from_path; пути вне
    конвенции остаются NULL (считаются и печатаются в лог).

downgrade снимает индекс и колонку, остальные данные не трогает.
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy import inspect

from alembic import op

try:
    from app.services.content_classifier import infer_site_from_path
except ImportError:  # offline-рендер / standalone-прогон без src в sys.path
    _FALLBACK_MAP = {
        'rule34': 'rule34',
        'danbooru': 'danbooru',
        'nhentai': 'nhentai',
        'e-hentai': 'ehentai',
        'ehentai': 'ehentai',
        'realbooru': 'realbooru',
        'gelbooru': 'gelbooru',
        'e621': 'e621',
        'joyreactor': 'joyreactor',
    }

    def infer_site_from_path(path):  # type: ignore[no-redef]
        if not path or not isinstance(path, str):
            return None
        segments = path.replace('\\', '/').split('/')
        for i, seg in enumerate(segments):
            if seg.lower() == 'downloads' and i + 1 < len(segments):
                return _FALLBACK_MAP.get(segments[i + 1].lower())
        return None


# revision identifiers, used by Alembic.
revision: str = '9f2c4a1b7e3d'
down_revision: str | Sequence[str] | None = '2b9efd46e0e3'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _has_column(insp, table: str, column: str) -> bool:
    """SQLAlchemy 2.0: Inspector.has_column удалён — проверка через get_columns."""
    return any(c['name'] == column for c in insp.get_columns(table))


def _has_index(insp, table: str, index: str) -> bool:
    return any(ix['name'] == index for ix in insp.get_indexes(table))


def upgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if not _has_column(insp, 'files', 'source_site'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.add_column(sa.Column('source_site', sa.Text(), nullable=True))
        insp = inspect(bind)

    if not _has_index(insp, 'files', 'ix_files_source_site'):
        op.create_index('ix_files_source_site', 'files', ['source_site'])

    # ── Backfill только для строк, где site ещё не выставлен (повтор — no-op) ──
    rows = bind.exec_driver_sql(
        'SELECT path FROM files WHERE source_site IS NULL'
    ).fetchall()
    backfilled = 0
    for (path,) in rows:
        site = infer_site_from_path(path)
        if site is None:
            continue
        bind.exec_driver_sql(
            'UPDATE files SET source_site = ? WHERE path = ?', (site, path)
        )
        backfilled += 1
    print(
        f'add_source_site backfill: {backfilled} updated, '
        f'{len(rows) - backfilled} left NULL (outside Downloads/<Site>/% convention)'
    )


def downgrade() -> None:
    bind = op.get_bind()
    insp = inspect(bind)

    if _has_index(insp, 'files', 'ix_files_source_site'):
        op.drop_index('ix_files_source_site', table_name='files')
    if _has_column(insp, 'files', 'source_site'):
        with op.batch_alter_table('files') as batch_op:
            batch_op.drop_column('source_site')
