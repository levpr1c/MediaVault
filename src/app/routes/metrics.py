"""HTTP-метрики Prometheus: GET /metrics + middleware сбора метрик.

Экспорт: metrics_router, register_metrics_middleware

Dual-auth для GET /metrics: admin-сессия (cookie) ИЛИ
Authorization: Bearer <metrics_token> (токен из настроек; пустой токен
в настройках = доступ только по cookie).
"""

import hmac
import json
import re
import time

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response
from prometheus_client import REGISTRY
from sqlalchemy import text

from ..auth import require_admin
from ..config import load_settings
from ..database import get_async_session
from ..logging_setup import get_logger
from ..schemas import PointsResponse
from ..services import metrics

log = get_logger(__name__)

metrics_router = APIRouter()

# Числовые сегменты пути → {id}: ограничивает кардинальность path-лейбла
# (иначе /api/admin/users/5 и /api/admin/users/7 плодили бы бесконечные
# серии http_requests_total).
_ID_SEGMENT_RE = re.compile(r'/\d+(?=/|$)')
# Равно опасны сегменты, которые клиент придумывает САМ, а не сервер:
# `/thumbs/<произвольный путь файла>` и хеш-идентификаторы `/api/samples/<hex>/…`.
# Оба давали по новой серии на каждый уникальный запрос, а `prometheus_client`
# не забывает ни одного ребёнка.
_OPAQUE_SEGMENT_RE = re.compile(r'/(?:[0-9a-f]{16}|[0-9a-f]{40})(?=/|$)')
_THUMBS_PREFIX = '/thumbs/'
# Потолок на число различных path-серий: даже после нормализации путь может
# прийти из незнакомого маршрута, и тогда лишние значения схлопываются в один
# бакет вместо роста памяти процесса до перезапуска.
MAX_PATH_CHILDREN = 200
_path_children: set[str] = set()

# Метод запроса тоже уходит в лейбл, но он приходит ОТ КЛИЕНТА: `FOO /` —
# валидный запрос, поэтому `request.method.lower()` как есть давал по новому
# ребёнку на каждый выдуманный токен (http_requests_total,
# http_request_duration_seconds, http_errors_total), без авторизации.
# Здесь повторён ЗАКРЫТЫЙ СЛОВАРЬ из services/metrics.py (`SOURCE_TOKENS` /
# `_bounded_token` / `OTHER_LABEL`), а не потолок `MAX_PATH_CHILDREN`: набор
# методов известен и конечен, поэтому ограничивать нечего — лишнее просто
# схлопывается в `other`, и число детей задано структурой, а не клиентом.
METHOD_TOKENS: tuple[str, ...] = (
    'get', 'head', 'post', 'put', 'patch', 'delete', 'options',
)
METHOD_TOKEN_SET = frozenset(METHOD_TOKENS)
OTHER_METHOD_LABEL = 'other'


def _normalize_method(method: str) -> str:
    """Метод только из закрытого словаря; всё прочее → 'other'."""
    token = (method or '').strip().lower()
    return token if token in METHOD_TOKEN_SET else OTHER_METHOD_LABEL


def _normalize_path(path: str) -> str:
    """Свести путь к шаблону маршрута, а не к тому, что прислал клиент.

    Шаги по порядку: весь `/thumbs/…` — это одно значение (там живёт путь файла),
    числовые и hex-сегменты становятся `{id}`, а если после этого различных
    значений всё равно больше `MAX_PATH_CHILDREN`, остальные уходят в `{other}`.
    """
    if path.startswith(_THUMBS_PREFIX):
        return '/thumbs/{path}'
    normalized = _ID_SEGMENT_RE.sub('/{id}', path)
    normalized = _OPAQUE_SEGMENT_RE.sub('/{id}', normalized)
    if normalized in _path_children:
        return normalized
    if len(_path_children) >= MAX_PATH_CHILDREN:
        return '{other}'
    _path_children.add(normalized)
    return normalized


def _authorized(request: Request) -> bool:
    """Dual-auth: admin-сессия ИЛИ валидный Bearer metrics_token.

    Роли admin и god обе обладают admin-правами (D5: первый аккаунт = god;
    require_admin в auth.py принимает ('admin', 'god')).
    """
    if request.session.get('role') in ('admin', 'god'):
        return True
    header = request.headers.get('authorization', '')
    if header.startswith('Bearer '):
        token = header[len('Bearer '):].strip()
        expected = load_settings().get('metrics_token', '')
        if token and expected and hmac.compare_digest(token.encode(), expected.encode()):
            return True
    return False


def _label_summary(name: str, label: str) -> dict[str, float]:
    """Суммы сэмплов метрики name по значениям label (без *_created).

    collect_snapshot() агрегирует label-метрики суммой — для дашборда
    нужны разбивки (логины по устройствам, загрузки по сайтам).
    """
    out: dict[str, float] = {}
    for metric in REGISTRY.collect():
        for sample in metric.samples:
            if sample.name == name:
                key = sample.labels.get(label, 'unknown')
                out[key] = out.get(key, 0.0) + sample.value
    return out


def _histogram_buckets(name: str) -> list[dict[str, float | str]]:
    """Кумулятивные _bucket-сэмплы гистограммы name: [{le, count}].

    collect_snapshot() исключает histogram/summary — бакеты латентности
    собираем отдельно (сумма по всем комбинациям остальных лейблов,
    +Inf отбрасывается).
    """
    buckets: dict[str, float] = {}
    for metric in REGISTRY.collect():
        for sample in metric.samples:
            if sample.name == f'{name}_bucket':
                le = sample.labels.get('le', '')
                if le and le != '+Inf':
                    buckets[le] = buckets.get(le, 0.0) + sample.value
    return [
        {'le': le, 'count': buckets[le]}
        for le in sorted(buckets, key=float)
    ]


@metrics_router.get('/metrics')
async def metrics_endpoint(request: Request):
    """Prometheus text exposition. Без auth → 403 (не редирект)."""
    if not _authorized(request):
        return JSONResponse(status_code=403, content={'error': 'forbidden'})
    return Response(
        content=metrics.render_prometheus(),
        media_type='text/plain; version=0.0.4',
    )


@metrics_router.get('/api/admin/metrics', response_model=dict)
async def admin_metrics_endpoint(_: dict = Depends(require_admin)):
    """JSON-снапшот метрик для Vue-дашборда (admin-only).

    collect_snapshot() + аддитивные разбивки, которых в снапшоте нет
    (счётчики агрегируются суммой, histogram исключается): логины по
    устройствам, загрузки по сайтам, бакеты латентности.
    """
    snap = metrics.collect_snapshot()
    snap['logins_by_device'] = _label_summary('logins_total', 'device')
    snap['downloads_by_site'] = _label_summary('downloads_total', 'site')
    snap['latency_buckets'] = _histogram_buckets('http_request_duration_seconds')
    return snap


@metrics_router.get('/api/admin/metrics/history', response_model=PointsResponse)
async def admin_metrics_history_endpoint(
    request: Request,
    hours: int = 24,
    _: dict = Depends(require_admin),
):
    """Точки metrics_history за последние hours часов (admin-only).

    hours — сколько часов истории отдавать (минимум 1). Каждая точка:
    {ts, name, value, labels}; labels парсятся в dict ('' → {}).
    """
    hours = max(1, hours)
    cutoff = int(time.time()) - hours * 3600
    points = []
    async with get_async_session() as session:
        result = await session.execute(
            text('SELECT ts, name, value, labels FROM metrics_history WHERE ts >= :cutoff ORDER BY ts'),
            {'cutoff': cutoff},
        )
        for ts, name, value, labels in result:
            points.append({
                'ts': ts,
                'name': name,
                'value': value,
                'labels': json.loads(labels) if labels else {},
            })
    return {'points': points}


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
            method = _normalize_method(request.method)
            status = str(response.status_code)
            metrics.http_requests_total.labels(
                method=method, status=status, path=path).inc()
            metrics.http_request_duration_seconds.labels(
                method=method, path=path).observe(time.monotonic() - t0)
            if response.status_code >= 400:
                metrics.http_errors_total.labels(
                    method=method, status=status).inc()
        except Exception as e:
            log.error('metrics middleware error', error=e)
        return response
