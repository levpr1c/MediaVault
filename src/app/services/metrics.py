"""Метрики Prometheus для MediaVault.

Чисто библиотечный модуль: объявляет все метрики на дефолтном
prometheus_client.REGISTRY и предоставляет хелперы для записи и
экспорта (collect_snapshot — JSON-safe dict для дашборда,
render_prometheus — text exposition для /metrics).

Без FastAPI-зависимостей: роуты и app.state на верхнем уровне НЕ
импортируются (только lazy внутри функций при необходимости) —
потребители (middleware, аналитика, снапшот-таск) импортируют модуль
напрямую, без циклов.

Экспорт: classify_user_agent, record_source_status, record_search,
normalize_search_sources, normalize_site_name, record_download,
collect_snapshot, render_prometheus + все метрики как module-level объекты.
"""

import resource
import time
from typing import Any

from collections.abc import Callable
from typing import TypeVar, cast

from prometheus_client import REGISTRY, Counter, Gauge, Histogram
from prometheus_client.exposition import generate_latest

# ── Идемпотентная регистрация ──────────────────────────────────────────


_TMetric = TypeVar('_TMetric')


def _create(metric_cls: Callable[..., _TMetric], name: str, *args, **kwargs) -> _TMetric:
    """Создать и зарегистрировать метрику на дефолтном REGISTRY.

    Повторный импорт/релоад модуля не должен падать с
    "Duplicated timeseries in CollectorRegistry": при ValueError
    переиспользуем уже зарегистрированный коллектор (имя → коллектор
    лежит во внутреннем реестре REGISTRY._names_to_collectors).
    """
    try:
        return metric_cls(name, *args, **kwargs)
    except ValueError:
        existing = REGISTRY._names_to_collectors.get(name)
        if existing is not None:
            # Имя занято этой же метрикой (повторный импорт модуля) —
            # существующий коллектор совместим с исходным классом.
            return cast(_TMetric, existing)
        raise


# ── Инфраструктура процесса ────────────────────────────────────────────

_START_TS = time.time()

# process_cpu_seconds: базовое имя уже зарегистрировано встроенным
# process-коллектором дефолтного REGISTRY (prometheus-client >= 0.26
# резервирует base + _total/_created имена). _create в этом случае —
# no-op: вернёт встроенный коллектор, который при каждом скрейпе и так
# отдаёт ru_utime + ru_stime из /proc. Встроенные python_info/process_*
# НЕ переопределяем.
process_uptime_seconds = _create(
    Gauge, 'process_uptime_seconds', 'Uptime of the MediaVault process in seconds.')
process_memory_bytes = _create(
    Gauge, 'process_memory_bytes', 'Peak resident set size (RSS) of the process in bytes.')
process_cpu_seconds = _create(
    Counter, 'process_cpu_seconds', 'Total user and system CPU time spent in seconds.')


def _refresh_process_metrics() -> None:
    """Обновить process-гауги актуальными значениями перед экспортом."""
    process_uptime_seconds.set(time.time() - _START_TS)
    rusage = resource.getrusage(resource.RUSAGE_SELF)
    # ru_maxrss на Linux в килобайтах → байты
    process_memory_bytes.set(rusage.ru_maxrss * 1024)


# ── HTTP ────────────────────────────────────────────────────────────────

http_requests_total = _create(
    Counter, 'http_requests_total',
    'Total HTTP requests served.',
    ['method', 'status', 'path'],
)
http_request_duration_seconds = _create(
    Histogram, 'http_request_duration_seconds',
    'HTTP request latency in seconds.',
    ['method', 'path'],
)
http_errors_total = _create(
    Counter, 'http_errors_total',
    'Total HTTP responses with status >= 400.',
    ['method', 'status'],
)

# ── БД ──────────────────────────────────────────────────────────────────

db_size_bytes = _create(Gauge, 'db_size_bytes', 'Size of the SQLite database file in bytes.')
files_total = _create(Gauge, 'files_total', 'Total number of media files in the database.')
comics_total = _create(Gauge, 'comics_total', 'Total number of comics.')
users_total = _create(Gauge, 'users_total', 'Total number of users.')
tags_total = _create(Gauge, 'tags_total', 'Total number of distinct tags.')
untagged_files_total = _create(Gauge, 'untagged_files_total', 'Number of files without any tags.')

# ── Источники ───────────────────────────────────────────────────────────

source_status = _create(
    Gauge, 'source_status', 'Source availability: 1 up, 0 down.', ['site'])
source_latency_ms = _create(
    Gauge, 'source_latency_ms', 'Last measured source latency in milliseconds.', ['site'])

# ── Кеши ────────────────────────────────────────────────────────────────

api_cache_size = _create(Gauge, 'api_cache_size', 'Number of entries in the API response cache.')
md5_cache_size = _create(Gauge, 'md5_cache_size', 'Number of entries in the MD5 hash cache.')

# ── Скан ────────────────────────────────────────────────────────────────

scan_progress = _create(Gauge, 'scan_progress', 'Scan progress as a fraction from 0.0 to 1.0.')
scan_is_running = _create(Gauge, 'scan_is_running', '1 while a scan is running, 0 otherwise.')
last_scan_duration_seconds = _create(
    Gauge, 'last_scan_duration_seconds', 'Duration of the last completed scan in seconds.')

# ── Миниатюры ───────────────────────────────────────────────────────────

thumb_regen_progress = _create(
    Gauge, 'thumb_regen_progress',
    'Thumbnail regeneration progress as a fraction from 0.0 to 1.0.')

# ── Аналитика (агрегаты, без имён пользователей в лейблах) ─────────────

logins_total = _create(
    Counter, 'logins_total', 'Total successful logins.', ['device', 'role'])
searches_total: Counter = _create(
    Counter, 'searches_total',
    'Content searches by requested source (one increment per source token).',
    ['source', 'type'])
downloads_total = _create(
    Counter, 'downloads_total', 'Total downloads by source site.', ['site'])
scans_total = _create(
    Counter, 'scans_total', 'Total scans started.', ['kind'])
thumb_regens_total = _create(
    Counter, 'thumb_regens_total', 'Total thumbnail regeneration runs.', ['kind'])


# ── Хелперы ─────────────────────────────────────────────────────────────

# Третье контрольное сканирование (HIGH): `?sites=` из запроса уходил в лейбл
# `searches_total{source}` КАК ЕСТЬ, а prometheus_client держит каждый child
# навсегда — обычный аккаунт с правом `search` мог растить память процесса без
# предела (один воркер, рестарта нет). Правило теперь одно на весь модуль:
# **значение из запроса никогда не становится лейблом напрямую** — сначала оно
# приводится к ЗАКРЫТОМУ словарю ниже, всё остальное схлопывается в 'other'.
# Поэтому число детей ограничено структурой, а не поведением клиента:
# MAX_SOURCE_CHILDREN = len(SOURCE_TOKENS) + 1.
SOURCE_TOKENS: tuple[str, ...] = (
    'rule34', 'danbooru', 'nhentai', 'ehentai', 'joyreactor', 'hentaichan',
    'yandere', 'realbooru', 'gelbooru', 'e621',
)
SOURCE_TOKEN_SET = frozenset(SOURCE_TOKENS)
OTHER_LABEL = 'other'

#: Жёсткий потолок числа детей любого диагностического лейбла, питаемого
#: данными запроса. Не «мягкая цель»: нормализаторы ниже физически не могут
#: выдать значение вне этого набора.
MAX_SOURCE_CHILDREN = len(SOURCE_TOKENS) + 1

# Короткие коды источников из тела/строки запроса → канонический токен.
# `hentailive` — токен плагинной эпохи, который клиент всё ещё может прислать.
_SOURCE_ALIASES = {
    'r34': 'rule34',
    'dan': 'danbooru',
    'nh': 'nhentai',
    'eh': 'ehentai',
    'jr': 'joyreactor',
    'hentailive': 'hentaichan',
    'yande.re': 'yandere',
}


def _bounded_token(value: str) -> str:
    """Один токен источника из закрытого словаря; всё прочее → 'other'."""
    token = (value or '').strip().lower()
    token = _SOURCE_ALIASES.get(token, token)
    return token if token in SOURCE_TOKEN_SET else OTHER_LABEL


def normalize_site_name(site: str) -> str:
    """Привести код источника к каноническому токену лейбла.

    r34→rule34, dan→danbooru, nh→nhentai, eh→ehentai, jr→joyreactor,
    hentailive→hentaichan, yandere остаётся yandere; всё, чего нет в
    SOURCE_TOKENS, — 'other' (НЕ «как есть»: произвольная строка в лейбле —
    это и есть находка HIGH).
    """
    return _bounded_token(site)


def normalize_search_sources(sites_param: str) -> tuple[str, ...]:
    """Канонический набор источников для лейбла `searches_total{source}`.

    `?sites=` — свободный текст клиента: 'r34,dan', 'dan, r34', 'garbage'.
    Всё приводится к подмножеству SOURCE_TOKENS (+ 'other'), дедуплицируется и
    выдаётся в КАНОНИЧЕСКОМ порядке (порядок SOURCE_TOKENS, затем 'other').
    Пустой набор → ('other',), чтобы запрос без сайтов считался одним поиском,
    а не нулём.
    """
    found: set[str] = set()
    for raw in (sites_param or '').split(','):
        if raw.strip():
            found.add(_bounded_token(raw))
    if not found:
        return (OTHER_LABEL,)
    return tuple(token for token in (*SOURCE_TOKENS, OTHER_LABEL) if token in found)


def record_search(sites_param: str, search_type: str) -> None:
    """Инкремент searches_total: ОДИН ребёнок на канонический источник запроса.

    Семантика счётчика меняется вместе с этой границей: это «касания
    источник-поиск», а не «поиски». Строка `?sites=` из запроса в лейбл не
    попадает никогда (см. SOURCE_TOKENS).
    """
    for token in normalize_search_sources(sites_param):
        searches_total.labels(source=token, type=search_type).inc()


def record_download(site: str) -> None:
    """Инкремент downloads_total с нормализованным именем сайта."""
    downloads_total.labels(site=normalize_site_name(site)).inc()


def classify_user_agent(ua: str) -> str:
    """Классифицировать User-Agent по типу устройства.

    tablet — содержит ipad/tablet; mobile — содержит mobile/android/iphone
    (регистронезависимо); иначе desktop.
    """
    lowered = ua.lower()
    if 'ipad' in lowered or 'tablet' in lowered:
        return 'tablet'
    if 'mobile' in lowered or 'android' in lowered or 'iphone' in lowered:
        return 'mobile'
    return 'desktop'


def record_source_status(site: str, ok: bool, latency_ms: float | None) -> None:
    """Записать статус доступности источника (0/1) и задержку в мс.

    latency_ms=None — задержка не обновляется (например, источник
    недоступен и измерять нечего).
    """
    source_status.labels(site=site).set(1.0 if ok else 0.0)
    if latency_ms is not None:
        source_latency_ms.labels(site=site).set(float(latency_ms))


def collect_snapshot() -> dict[str, Any]:
    """Снять снапшот метрик → JSON-safe dict для дашборда.

    Ключи — имена метрик. Для label-метрик — агрегированная сумма по
    всем комбинациям лейблов; единственное исключение — source_status,
    который возвращается как {site: value}. Counter'ы отдают суммы
    (_created-сэмплы исключаются), gauges — текущие значения.
    Histogram/Summary в снапшот не входят.
    """
    _refresh_process_metrics()
    from .. import state as _app_state  # lazy: избегаем cycle import

    if _app_state.last_scan_duration is not None:
        last_scan_duration_seconds.set(_app_state.last_scan_duration)
    out: dict[str, Any] = {}
    for metric in REGISTRY.collect():
        if metric.type in ('histogram', 'summary'):
            continue
        samples = [s for s in metric.samples if not s.name.endswith('_created')]
        if not samples:
            continue
        # Ключ — прометеусовое имя метрики: это имя сэмпла (у counter'ов
        # оно с суффиксом _total, напр. http_requests_total), а не
        # metric.name (collect() отдаёт имя без суффикса).
        name = samples[0].name
        if name == 'source_status':
            out[name] = {s.labels.get('site', 'unknown'): s.value for s in samples}
        else:
            out[name] = sum(s.value for s in samples)
    return out


def render_prometheus() -> str:
    """Отдать текущее состояние дефолтного REGISTRY в формате Prometheus text."""
    _refresh_process_metrics()
    return generate_latest(REGISTRY).decode('utf-8')
