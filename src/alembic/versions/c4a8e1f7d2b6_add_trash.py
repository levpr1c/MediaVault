"""add_trash — корзина для медиафайлов

Revision ID: c4a8e1f7d2b6
Revises: 7b3e5d2a91c4
Create Date: 2026-11-04

Зачем отдельная таблица. Медиатека живёт внутри FUSE-монтирования
Cryptomator, у которого НЕТ корзины: `os.unlink` не восстановим ничем —
проверено экспериментом (файл пропадает сразу, а не уезжает в `.Trash`).
`gio trash` кладёт файл в `.Trash-1000` ВНУТРИ vault'а, откуда он никогда
не удаляется и не виден приложению. Поэтому корзина — своя: файл
переезжает в `<media_dir>/.mv-trash/<дата>/<прежний относительный путь>`
(сканеры и так пропускают каталоги с точкой), а метаданные для показа и
восстановления лежат здесь.

Колонки:
  path           путь ОТНОСИТЕЛЬНО media_dir, т.е. `.mv-trash/2026-11-04/…`
                 (абсолютный путь ломается при смене media_dir, а `files`
                 исторически тоже хранит относительные);
  original_path  где файл лежал до переезда, тоже относительно media_dir;
  size, sha256   снимок содержимого на момент переезда: после восстановления
                 можно проверить, что вернулись те же байты;
  deleted_at     ISO-8601 UTC, момент переезда (по нему retention);
  restored_at    NULL, пока файл лежит в корзине; заполняется restore();
  reason         кто убрал файл: remove_duplicates / superseded_by_original /
                 overwrite_redownload / containment_failed.

Индекс ровно один: ix_trash_deleted_at — по нему идёт уборка истёкших
записей (purge_expired), других запросов к таблице нет.

downgrade() удаляет только то, что создал upgrade(): строки `files` он не
трогает, а файлы на диске остаются лежать в `.mv-trash/` — схема не владеет
содержимым.
"""
from collections.abc import Sequence

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'c4a8e1f7d2b6'
down_revision: str | Sequence[str] | None = '7b3e5d2a91c4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """CREATE TABLE IF NOT EXISTS trash (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL,
            original_path TEXT NOT NULL,
            size INTEGER,
            sha256 TEXT,
            deleted_at TEXT NOT NULL,
            restored_at TEXT,
            reason TEXT
        )"""
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_trash_deleted_at ON trash (deleted_at)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_trash_deleted_at')
    op.execute('DROP TABLE IF EXISTS trash')
