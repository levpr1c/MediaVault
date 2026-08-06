"""HTTP-метрики Prometheus: GET /metrics + middleware сбора метрик.

Экспорт: metrics_router, register_metrics_middleware

Dual-auth для GET /metrics: admin-сессия (cookie) ИЛИ
Authorization: Bearer <metrics_token> (токен из настроек; пустой токен
в настройках = доступ только по cookie).
"""

import re
import time

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse, Response

from ..config import load_settings
from ..helpers import log_error
from ..services import metrics

metrics_router = APIRouter()

# Числовые сегменты пути → {id}: ограничивает кардинальность path-лейбла
# (иначе /api/admin/users/5 и /api/admin/users/7 плодили бы бесконечные
# серии http_requests_total).
_ID_SEGMENT_RE = re.compile(r'/\d+(?=/|$)')


def _normalize_path(path: str) -> str:
    """Нормализовать путь: числовые сегменты заменяются на {id}."""
    return _ID_SEGMENT_RE.sub('/{id}', path)


def _authorized(request: Request) -> bool:
    """Dual-auth: admin-сессия ИЛИ валидный Bearer metrics_token."""
    if request.session.get('role') == 'admin':
        return True
    header = request.headers.get('authorization', '')
    if header.startswith('Bearer '):
        token = header[len('Bearer '):].strip()
        expected = load_settings().get('metrics_token', '')
        if token and expected and token == expected:
            return True
    return False


@metrics_router.get('/metrics')
async def metrics_endpoint(request: Request):
    """Prometheus text exposition. Без auth → 403 (не редирект)."""
    if not _authorized(request):
        return JSONResponse(status_code=403, content={'error': 'forbidden'})
    return Response(
        content=metrics.render_prometheus(),
        media_type='text/plain; version=0.0.4',
    )


def register_metrics_middleware(app: FastAPI) -> None:
    """Зарегистрировать middleware, считающий HTTP-метрики на каждый запрос.

    requests/duration/errors берутся из src/app/services/metrics.py.
    Сбой сбора метрик не должен ломать сам запрос (try/except → call_next
    уже выполнен, ответ возвращается как есть).
    """
    @app.middleware('http')
    async def metrics_middleware(request: Request, call_next):
        t0 = time.monotonic()
        response = await call_next(request)
        try:
            path = _normalize_path(request.url.path)
            method = request.method.lower()
            status = str(response.status_code)
            metrics.http_requests_total.labels(
                method=method, status=status, path=path).inc()
            metrics.http_request_duration_seconds.labels(
                method=method, path=path).observe(time.monotonic() - t0)
            if response.status_code >= 400:
                metrics.http_errors_total.labels(
                    method=method, status=status).inc()
        except Exception as e:
            log_error('metrics middleware error: %s', e)
        return response
