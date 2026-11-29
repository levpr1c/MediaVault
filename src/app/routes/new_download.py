"""``POST /api/new/download`` — кнопка скачивания на стене «Что нового».

Один эндпоинт. Он не качает и не пишет в БД сам: нормализует тело, проверяет
его и ставит фоновую задачу тем же менеджером, что и загрузки поиска.

* **Прогресс — существующий канал.** Ответ — ``{'task_id'}`` из
  ``tasks.content_search_manager.start_background_task``, и опрашивается он
  УЖЕ существующим ``GET /api/content-mgmt/search/task/{task_id}``
  (``routes/content_search.py``). Второго канала не заводится.
* **Гейт** — ``require_server_download()`` (W5-7), та же политика, что у восьми
  download-эндпоинтов ``routes/content_search.py``: роль в
  ``download_server_roles`` И право ``download``, ``god`` всегда. Права
  ``search`` для этого МАЛО: страница стены открывается ``search``, а
  серверная загрузка пишет байты на диск, поэтому она спрашивается отдельно.
  Зеркало на клиенте — ``canServerDownload`` (``utils/shellAuth.ts``), которое
  просто СКРЫВАЕТ кнопку; настоящий отказ — этот ``403``.
* **CSRF** — общий подписанный double-submit (``app/csrf.py``): мутирующий
  ``/api/``-POST обязан прислать ``X-CSRF-Token``, зеркалящий ``csrf``-cookie.
  Хендлер для этого ничего не делает.
* **Ошибки** — ``{'error': snake}``, как во всём ``/api/``.

Тело: ``{source, file_url, page_url?, post_id?, post_date?, tags,
tags_by_category?}``. ``tags`` со стены приходят ПРОБЕЛОМ-разделёнными
(``artist_feed_posts._post`` склеивает их через ``' '``), а ``files.tags`` —
CSV, поэтому разделитель нормализуется здесь: ни база, ни общий путь загрузки
не должны знать о двух формах.
"""

import re
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from ..logging_setup import get_logger
from ..schemas import TaskIdResponse
from ..services.download_post import is_downloadable_source
from ..tasks.content_search_manager import start_background_task
from ..tasks.new_feed_download import bg_download_wall_post
from .admin import require_server_download

log = get_logger(__name__)

new_download_router = APIRouter()

#: ``files.tags`` — один текстовый столбец; десятки тысяч символов в теле POST
#: не являются ни одним настоящим постом и только раздувают строку.
MAX_TAGS_LENGTH = 8000


def normalize_tags(raw: object) -> str:
    """CSV из того, что прислал клиент: список, запятые или пробелы."""
    if isinstance(raw, (list, tuple)):
        tokens = [str(item).strip() for item in raw]
    else:
        tokens = [tok for tok in re.split(r'[,\s]+', str(raw or ''))]
    out: list[str] = []
    for token in tokens:
        if token and token not in out:
            out.append(token)
    return ','.join(out)


@new_download_router.post('/api/new/download', response_model=TaskIdResponse)
async def api_new_download(request: Request, user: dict = Depends(require_server_download())):
    """Start downloading one wall post's ORIGINAL. Returns ``task_id``."""
    try:
        data = await request.json()
    except Exception:
        return JSONResponse(status_code=400, content={'error': 'invalid_json'})
    if not isinstance(data, dict):
        return JSONResponse(status_code=400, content={'error': 'invalid_data'})

    source = str(data.get('source') or '').strip().lower()
    file_url = str(data.get('file_url') or '').strip()
    if not source:
        return JSONResponse(status_code=400, content={'error': 'source_required'})
    if not file_url:
        return JSONResponse(status_code=400, content={'error': 'file_url_required'})
    if not is_downloadable_source(source):
        # joyreactor is a whole-post download behind its own endpoint; an id the
        # registry does not know has no client at all. Neither can be guessed.
        return JSONResponse(status_code=400, content={'error': 'unknown_source'})
    if urlparse(file_url).scheme not in ('http', 'https'):
        return JSONResponse(status_code=400, content={'error': 'invalid_url'})

    tags = normalize_tags(data.get('tags'))
    if len(tags) > MAX_TAGS_LENGTH:
        return JSONResponse(status_code=400, content={'error': 'tags_too_long'})
    post_id = str(data.get('post_id') or data.get('id') or '').strip()
    post_date = data.get('post_date', data.get('created_at'))
    page_url = str(data.get('page_url') or '').strip()
    tags_by_category = data.get('tags_by_category') or {}

    log.debug(
        '[ArtistWall] download requested',
        source=source, post_id=post_id, url=file_url[:120],
        user=user.get('username', ''),
    )
    task_id = start_background_task(
        'wall', bg_download_wall_post,
        source=source,
        file_url=file_url,
        tags=tags,
        post_id=post_id,
        post_date=post_date,
        page_url=page_url,
        tags_by_category=tags_by_category,
    )
    from ..services import metrics

    metrics.record_download(source)
    return {'task_id': task_id}
