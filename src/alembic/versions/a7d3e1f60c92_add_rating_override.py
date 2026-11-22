"""rating_override — решения владельца поверх правил

Владелец, 2026-11-22. Поводом стали четыре файла, на которых правило физически
не может дать тот ответ, который он хочет:

* `Rule34/8ca144b3…` — «соски видны сквозь одежду» → прятать;
* `Rule34/19d0ebbc…` — «явно порно, тут сиськи прям видно» → прятать;
* `Rule34/8c387672…` — «тут секс буквально» → прятать;
* `Rule34/eab3b926…` — «а это так и не показался» → показывать.

Первые три правило ОТКРЫВАЕТ (модель говорит r15, детектор молчит), а четвёртое
ЗАКРЫВАЕТ (детектор нашёл грудь 0.577). То есть один и тот же сигнал даёт
противоположные ответы — значит сигнала, который их различает, у нас нет ни в
тегах, ни в модели, ни в детекторе. Это проверено замерами, а не на глаз.

Что делает таблица: хранит вердикт владельца для конкретного ПУТИ и проверяется
ПЕРВОЙ — до реестра тегов, до модели, до детектора. Нужна именно таблица, а не
правка `files.content_rating`, потому что классификатор перезаписывает всю
колонку на каждом force-прогоне: ручная правка живёт до следующего прогона.

Граница: это НЕ второй классификатор и не список тегов (список тегов как правило
понижения дал 22% точности — см. `services/nsfw_tags`). Ожидаемый размер — единицы
строк; растёт только по решению владельца.

Revision ID: a7d3e1f60c92
Revises: e7c41b9d5a23
"""

from __future__ import annotations

import time

import sqlalchemy as sa

from alembic import op

revision = 'a7d3e1f60c92'
down_revision = 'e7c41b9d5a23'
branch_labels = None
depends_on = None

#: Четыре строки, с которых таблица началась — вердикты владельца 2026-11-22.
#: Пути относительны `media_dir`, как в `files.path`.
SEED: tuple[tuple[str, str, str], ...] = (
    ('Downloads/Rule34/19d0ebbcb4fcc301cd9a346a66653d88.jpeg', 'explicit',
     'порно, сиськи видны (решение владельца)'),
    ('Downloads/Rule34/8c387672b6d6b4811cabeea52e348d25.jpeg', 'explicit',
     'секс (решение владельца)'),
)

#: Снятые из таблицы в тот же день, потому что их теперь решают ПРАВИЛА:
#: `8ca144b3…` (прозрачный лифон) закрывается токеном `see-through_clothing`, а
#: `eab3b926…` (грудь в одежде) открывается подавлением детектора по тегу
#: «сквозь одежду». Обе строки оставлены здесь как запись, а `upgrade` их удаляет,
#: чтобы повторный прогон миграции на уже существующей базе не оставил мусор.
RETIRED: tuple[str, ...] = (
    'Downloads/Rule34/8ca144b35662135597428c56ea49ba75.jpeg',
    'Downloads/Rule34/eab3b926a4abc3f8ea7f8f48ce8991b3.png',
)


def upgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text(
        'CREATE TABLE IF NOT EXISTS rating_override ('
        ' path TEXT PRIMARY KEY,'
        ' rating TEXT NOT NULL,'
        " note TEXT NOT NULL DEFAULT '',"
        ' updated_at INTEGER NOT NULL DEFAULT 0)'
    ))
    for path, rating, note in SEED:
        conn.execute(
            sa.text(
                'INSERT OR REPLACE INTO rating_override (path, rating, note, updated_at) '
                'VALUES (:path, :rating, :note, :updated_at)'
            ),
            {'path': path, 'rating': rating, 'note': note, 'updated_at': int(time.time())},
        )
    for path in RETIRED:
        conn.execute(sa.text('DELETE FROM rating_override WHERE path = :path'), {'path': path})


def downgrade() -> None:
    op.get_bind().execute(sa.text('DROP TABLE IF EXISTS rating_override'))
