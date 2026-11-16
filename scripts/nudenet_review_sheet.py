#!/usr/bin/env python3
"""Лист РУЧНОЙ разметки для порогов NudeNet: 1000 файлов → один self-contained HTML.

Зачем. Вердикт конвейера = классификатор (`anime_rating`, 3 класса) + NudeNet как
страховка, которая умеет только ПРИНУДИТЕЛЬНО добавить `r18`. Пороги детектора
(сейчас :data:`rating_model.NUDENET_FORCE` = 0.80) нельзя подобрать по цифрам:
в БД лежит итоговый вердикт, а не скоры, а скор детектора немонотонен по
согласию с моделью и тегами. Нужна человеческая правда по каждому файлу.

Что делает. Читает БД `mode=ro`, гоняет NudeNet на всех изображениях, собирает
три корзины и пишет:

* ``index.html`` — все миниатюры внутри файла (base64), открывается по ``file://``
  без сети; три кнопки Порно/Мягкое/Обычное, клавиши 1/2/3, j/k, фильтры,
  localStorage, выгрузка ``labels.json``. Страница САМОДОСТАТОЧНА: ни одного
  внешнего запроса — картинки ``data:``, CSS/JS инлайн, favicon ``data:,``.
  Поэтому её можно отдавать локальным review-сервером с ЛЮБОГО origin (в т.ч.
  отличного от :5050) — CORS и блокировки смешанного контента не возникают.
  «Скопировать JSON» кладёт тот же payload в readonly-``textarea``
  (``user-select: all``, выделение по фокусу) — разметку можно прислать
  вставкой, а не файлом. Прогресс и обе кнопки выгрузки — в липкой шапке;
* ``data.json`` — те же записи без base64, чтобы анализировать, не парся HTML.

Корзины (по ТЗ владельца):
  A (~600) — NudeNet нашёл ЛЮБОЙ явный класс со скором ≥ 0.35; сортировка по
             максимуму скора DESC (самые «уверенные» находки первыми);
  B (~200) — классификатор сказал `r18` (``content_rating3``), а детектор не
             нашёл ничего ≥ 0.35 — решения ТОЛЬКО модели; сортировка по
             ``content_rating_score`` DESC (сначала самые уверенные);
  C (~200) — случайная выборка файлов, где НЕ сработал ни один сигнал
             (детектор < 0.35 и модель не сказала r18), ``random.seed(20261116)``,
             чтобы в листе были и обычные файлы. Если A/B недобрали — добираем из C.
             Переполнение A/B (находки ниже топ-600, r18 без детектора) в C НЕ
             попадает: иначе «обычная» корзина была бы на 2/3 не обычной.

НИЧЕГО не пишет в БД, не трогает продуктовый код, не поднимает сервер. Сервер на
``127.0.0.1:5050`` должен УЖЕ работать — отсюда берутся миниатюры
(``GET /api/thumbnail``). Всё пишется только в ``/tmp/opencode/nudenet-review/``.

Запуск:
    uv run python scripts/nudenet_review_sheet.py
    uv run python scripts/nudenet_review_sheet.py --rescan   # без кэша скана
"""

from __future__ import annotations

import argparse
import base64
import html
import io
import json
import os
import random
import sqlite3
import sys
import time

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(_ROOT, 'src'))

import requests  # noqa: E402
from PIL import Image  # noqa: E402

from app import config  # noqa: E402
from app.services import rating_model  # noqa: E402

OUT_DIR = '/tmp/opencode/nudenet-review'
HTML_NAME = 'index'
HTML_PATH = os.path.join(OUT_DIR, f'{HTML_NAME}.html')
DATA_PATH = os.path.join(OUT_DIR, 'data.json')  # переопределяется --name
CACHE_PATH = os.path.join(OUT_DIR, 'scan_cache.json')
CACHE_VERSION = 1

BASE_URL = 'http://127.0.0.1:5050'
LOGIN_USER = 'admin'
LOGIN_PASSWORD = 'adminadmin'

#: Порог корзины A и признака «детектор сказал порно» (решение владельца).
A_MIN = 0.35
A_TARGET = 600
B_TARGET = 200
TOTAL = 1000
SEED = 20261116

#: Теги, из-за которых файл нельзя считать фотографией (photo-like).
PHOTO_TAGS = frozenset({'3d', 'render', 'fake_screenshot', 'realistic'})

#: 300 px и q55 — компромисс: медиана ~9 KB, лист на 1000 карточек ~11 МиБ.
THUMB_SIDE = 300
THUMB_QUALITY = 55

PLACEHOLDER_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180">'
    '<rect width="100%" height="100%" fill="#16161a"/>'
    '<text x="50%" y="50%" fill="#6b6b76" font-size="14" text-anchor="middle" '
    'dominant-baseline="middle">нет миниатюры</text></svg>'
)


# ── БД ───────────────────────────────────────────────────────────────────────


def db_path() -> str:
    return os.path.join(config._DB_DIR, 'MediaVaultDataBase.db')


def load_images() -> list[dict]:
    """Все изображения с полями, которые нужны листу. Только чтение."""
    con = sqlite3.connect(f'file:{db_path()}?mode=ro', uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute(
            'select path, tags, width, height, content_kind, content_rating, '
            'content_rating3, content_rating_score, content_rating_gap '
            "from files where type = 'image' order by path"
        ).fetchall()
    finally:
        con.close()
    return [dict(row) for row in rows]


# ── Скан детектора ───────────────────────────────────────────────────────────


def load_cache(use_cache: bool) -> dict:
    if not use_cache or not os.path.isfile(CACHE_PATH):
        return {}
    try:
        with open(CACHE_PATH, encoding='utf-8') as fh:
            raw = json.load(fh)
    except (OSError, ValueError):
        return {}
    if raw.get('version') != CACHE_VERSION:
        return {}
    files = raw.get('files')
    return files if isinstance(files, dict) else {}


def save_cache(scanned: dict) -> None:
    tmp = CACHE_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump({'version': CACHE_VERSION, 'files': scanned}, fh, ensure_ascii=False)
    os.replace(tmp, CACHE_PATH)


def scan(images: list[dict], settings: dict, use_cache: bool) -> tuple[dict, int]:
    """NudeNet по каждому изображению. Возвращает {path: запись} и число пропусков.

    Порог детектора — библиотечный 0.20 + NMS внутри :func:`rating_model._detections`;
    «срабатыванием» здесь считается явный класс ≥ :data:`A_MIN`, поэтому
    сохраняются ВСЕ детекции, а не только прошедшие принуждение 0.80.
    """
    cache = load_cache(use_cache)
    scanned: dict[str, dict] = {}
    runtime = rating_model._get_region_runtime()
    started = time.monotonic()
    misses = 0
    reused = 0

    for index, row in enumerate(images, 1):
        rel = row['path']
        abs_path = config._safe_media_path(rel, settings, allow_restricted=True)
        entry = None
        if abs_path and os.path.isfile(abs_path):
            try:
                stat = os.stat(abs_path)
            except OSError:
                stat = None
            if stat is not None:
                cached = cache.get(rel)
                if (cached and cached.get('mtime') == int(stat.st_mtime)
                        and cached.get('size') == stat.st_size
                        and isinstance(cached.get('dets'), list)):
                    entry = cached
                    reused += 1
                else:
                    try:
                        arr = rating_model._prepare_region(abs_path, runtime['side'])
                        raw = runtime['session'].run(
                            [runtime['output']], {runtime['input']: arr},
                        )
                        dets = rating_model._detections(raw)
                    except Exception:
                        dets = None
                    if dets is not None:
                        explicit = [
                            float(d['score']) for d in dets
                            if d['class'] in rating_model.REGION_EXPLICIT_CLASSES
                        ]
                        entry = {
                            'mtime': int(stat.st_mtime),
                            'size': stat.st_size,
                            'dets': [{'class': d['class'], 'score': float(d['score'])}
                                     for d in dets],
                            'max_explicit': round(max(explicit, default=0.0), 3),
                        }
        if entry is None:
            misses += 1
        else:
            scanned[rel] = entry
        if index % 100 == 0:
            rate = (time.monotonic() - started) / index
            print(f'  скан [{index}/{len(images)}] {rate * 1000:.0f} мс/файл, '
                  f'из кэша {reused}, недоступно {misses}, '
                  f'осталось ~{int(rate * (len(images) - index))} с', flush=True)

    elapsed = time.monotonic() - started
    print(f'  скан готов: {len(scanned)} файлов за {elapsed:.0f} с, '
          f'из кэша {reused}, недоступно {misses}', flush=True)
    save_cache(scanned)
    return scanned, misses


# ── Выборка ──────────────────────────────────────────────────────────────────


PHOTO_LIKE_TAGS: frozenset[str] = frozenset({
    '3d', '3d_(artwork)', '3d_animation', '3d_model', 'render', 'realistic',
    'fake_screenshot', 'photorealistic',
})


def is_3d(row: dict) -> bool:
    """3D-рендер по тегам. Это НЕ то же самое, что «реальное фото».

    Владелец разделил их прямо: «половина — это не 3D фото, а реальное». Поэтому
    наборы разведены: `is_3d` — теги 3d/render/fake_screenshot, `is_real` —
    `content_kind='real'`. Смешивать их значило бы мерить среднюю температуру.
    """
    tokens = {t.strip().lower() for t in (row.get('tags') or '').split(',') if t.strip()}
    return bool(tokens & PHOTO_LIKE_TAGS)


def is_real(row: dict) -> bool:
    """Реальная фотография либо фотореалистичный материал по вердикту вида."""
    return row.get('content_kind') == 'real'


def is_photolike(row: dict) -> bool:
    """Фото-подобная строка: 3D-рендер по тегам ИЛИ content_kind='real'.

    Нужна потому, что `anime_rating` обучена на рисовке и на фотореалистичном
    материале завышает: `3320d082…` (3D-рендер, ролики Overwatch) она назвала
    r18 с 0.91, а владелец разметил как safe. Отдельная разметка этого класса —
    единственный способ решить, нужна ли для него другая модель.
    """
    tokens = {t.strip().lower() for t in (row.get('tags') or '').split(',') if t.strip()}
    return bool(tokens & PHOTO_LIKE_TAGS) or (row.get('content_kind') == 'real')


def select(scanned: dict, by_path: dict[str, dict]) -> tuple[dict, dict]:
    """Корзины A/B/C + настоящие размеры выборок и число кандидатов."""
    order = [rel for rel in scanned if rel in by_path]

    eligible_a = sorted(
        (rel for rel in order if scanned[rel]['max_explicit'] >= A_MIN),
        key=lambda rel: (-scanned[rel]['max_explicit'], rel),
    )
    bucket_a = eligible_a[:A_TARGET]
    in_a = set(bucket_a)

    eligible_b = sorted(
        (rel for rel in order
         if by_path[rel]['content_rating3'] == 'r18'
         and scanned[rel]['max_explicit'] < A_MIN
         and rel not in in_a),
        key=lambda rel: (-(by_path[rel]['content_rating_score'] or 0.0), rel),
    )
    bucket_b = eligible_b[:B_TARGET]

    # C — «остальное»: файлы, где НИ ОДИН сигнал не сработал (детектор < A_MIN и
    # модель не сказала r18). Именно это даёт «обычные» файлы в листе: остаток
    # после корзин включает ещё и переполнение A/B (319 находок детектора ниже
    # топ-600 и 739 r18 без детектора), и случайная выборка из него была бы на
    # 2/3 не «обычной».
    a_pool = set(eligible_a)
    b_pool = set(eligible_b)
    ordinary = [rel for rel in order if rel not in a_pool and rel not in b_pool]
    need = max(0, TOTAL - len(bucket_a) - len(bucket_b))
    rng = random.Random(SEED)
    bucket_c = rng.sample(ordinary, min(need, len(ordinary)))

    counts = {
        'A': len(bucket_a), 'B': len(bucket_b), 'C': len(bucket_c),
        'total': len(bucket_a) + len(bucket_b) + len(bucket_c),
        'eligible_a': len(eligible_a), 'eligible_b': len(eligible_b),
        'rest': len(ordinary),
    }
    return {'A': bucket_a, 'B': bucket_b, 'C': bucket_c}, counts


# ── Миниатюры ────────────────────────────────────────────────────────────────


def make_session() -> requests.Session:
    session = requests.Session()
    try:
        response = session.post(
            f'{BASE_URL}/api/login',
            json={'username': LOGIN_USER, 'password': LOGIN_PASSWORD},
            timeout=10,
        )
    except requests.RequestException as exc:
        raise SystemExit(
            f'Сервер {BASE_URL} не отвечает ({exc}). Он ДОЛЖЕН быть уже запущен — '
            'скрипт его не поднимает.'
        ) from exc
    if response.status_code == 200:
        return session
    if response.status_code == 400 and 'no_users' in response.text:
        return session  # нулевой пользователь = открытый доступ
    raise SystemExit(
        f'логин не удался: {response.status_code} {response.text[:160]}'
    )


def placeholder_b64() -> str:
    return base64.b64encode(PLACEHOLDER_SVG.encode('utf-8')).decode('ascii')


def fetch_thumb(session: requests.Session, rel: str) -> tuple[bool, str | None]:
    """Миниатюра с сервера → ≤320 px по длинной стороне → WebP base64."""
    try:
        response = session.get(
            f'{BASE_URL}/api/thumbnail', params={'path': rel}, timeout=90,
        )
    except requests.RequestException:
        return False, None
    if response.status_code != 200 or not response.content:
        return False, None
    try:
        img = Image.open(io.BytesIO(response.content)).convert('RGB')
        img.thumbnail((THUMB_SIDE, THUMB_SIDE), Image.LANCZOS)
        buffer = io.BytesIO()
        img.save(buffer, 'WEBP', quality=THUMB_QUALITY, method=6)
        data = buffer.getvalue()
    except Exception:
        return False, None
    return True, base64.b64encode(data).decode('ascii')


# ── Записи ───────────────────────────────────────────────────────────────────


def photo_like(tags: str | None) -> bool:
    parts = {part.strip().lower() for part in (tags or '').split(',') if part.strip()}
    return bool(parts & PHOTO_TAGS)


def build_records(selection: dict, scanned: dict, by_path: dict, settings: dict,
                  session: requests.Session) -> tuple[list[dict], dict]:
    records: list[dict] = []
    started = time.monotonic()
    failed_thumbs = 0
    failed_predict = 0
    drift = 0
    buckets = tuple(selection)
    total = sum(len(selection[key]) for key in buckets)
    done = 0

    for bucket in buckets:
        for rel in selection[bucket]:
            row = by_path[rel]
            done += 1
            abs_path = config._safe_media_path(rel, settings, allow_restricted=True)
            model: dict[str, float] = {}
            if abs_path and os.path.isfile(abs_path):
                try:
                    model = {k: round(float(v), 4)
                             for k, v in rating_model._predict(abs_path).items()}
                except Exception:
                    failed_predict += 1
            model3 = max(model, key=model.get) if model else None
            gap = 0.0
            if len(model) >= 2:
                ordered = sorted(model.values(), reverse=True)
                gap = round(ordered[0] - ordered[1], 4)
            db3 = row['content_rating3']
            if model3 and db3 and model3 != db3:
                drift += 1
            thumb_ok, thumb = fetch_thumb(session, rel)
            if not thumb_ok:
                failed_thumbs += 1
            dets = scanned[rel]['dets']
            max_explicit = scanned[rel]['max_explicit']
            diverge = (max_explicit >= A_MIN) != (model3 == 'r18')
            records.append({
                'path': rel,
                'short': '/'.join(rel.split('/')[-2:]),
                'bucket': bucket,
                'content_kind': row['content_kind'],
                'photo_like': photo_like(row['tags']),
                'db_rating': row['content_rating'],
                'db_rating3': db3,
                'db_score': row['content_rating_score'],
                'db_gap': row['content_rating_gap'],
                'model': model,
                'model3': model3,
                'gap': gap,
                'nudenet': dets,
                'max_explicit': max_explicit,
                'diverge': diverge,
                'width': row['width'],
                'height': row['height'],
                'thumb_ok': thumb_ok,
                'thumb': thumb,
            })
            if done % 100 == 0:
                rate = (time.monotonic() - started) / done
                print(f'  записи [{done}/{total}] {rate * 1000:.0f} мс/файл, '
                      f'осталось ~{int(rate * (total - done))} с', flush=True)

    stats = {
        'thumbs_failed': failed_thumbs,
        'predict_failed': failed_predict,
        'model_db_drift': drift,
    }
    return records, stats


# ── HTML ─────────────────────────────────────────────────────────────────────

CSS = """
*{box-sizing:border-box}
:root{color-scheme:dark}
body{margin:0;background:#101012;color:#e6e6e6;font:13px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}
header{position:sticky;top:0;z-index:20;background:rgba(16,16,18,.97);border-bottom:1px solid #2a2a2e;padding:8px 14px}
.intro{padding:12px 14px 0}
h1{font-size:15px;margin:0 0 3px;font-weight:600}
.stats{color:#9a9aa2;font-size:12px;margin-bottom:2px}
.bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{background:#1d1d21;border:1px solid #303036;color:#c9c9d1;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer}
.chip:hover{border-color:#4a4a54}
.chip.on{background:#2d4a7a;border-color:#4d7fc4;color:#fff}
#prog{color:#ffcc66;font-weight:600}
.actions{margin-left:auto;display:flex;gap:6px}
#copyjson{background:#2f6f4f;border:1px solid #3d8f66;color:#eafff2;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:12px}
#export{background:#26262c;border:1px solid #3a3a44;color:#d6d6e0;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:12px}
#copyjson:hover,#export:hover{filter:brightness(1.2)}
#jsonbox{margin-top:8px;display:flex;flex-direction:column;gap:6px}
#jsonbox[hidden]{display:none}
#jsonrow{display:flex;gap:8px;align-items:center}
#jsonnote{font-size:11px;color:#8fbf9a}
#jsonclose{margin-left:auto;background:#2a2a30;border:1px solid #3a3a44;color:#cfcfd6;border-radius:6px;padding:3px 10px;font-size:11px;cursor:pointer}
#jsonarea{width:100%;height:150px;background:#0b0b0d;color:#cfd6e0;border:1px solid #303036;border-radius:6px;padding:8px;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;resize:vertical;user-select:all}
.hint{color:#7f7f88;font-size:11px;margin-top:4px}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(248px,1fr));gap:12px;padding:12px}
.card{background:#17171b;border:1px solid #26262c;border-radius:8px;overflow:hidden;display:flex;flex-direction:column;outline:none;position:relative}
.card[hidden]{display:none}
.card:focus{border-color:#5b9bd5;box-shadow:0 0 0 2px #2b5b85}
.card[data-truth="r18"]{border-color:#c1483f;box-shadow:inset 0 0 0 2px #c1483f}
.card[data-truth="r15"]{border-color:#b8912f;box-shadow:inset 0 0 0 2px #b8912f}
.card[data-truth="safe"]{border-color:#3f8a58;box-shadow:inset 0 0 0 2px #3f8a58}
.imgwrap{background:#0a0a0c;display:flex;align-items:center;justify-content:center;height:190px}
.imgwrap img{max-width:100%;max-height:190px;display:block}
.meta{padding:6px 8px;display:flex;flex-direction:column;gap:3px;flex:1}
.p{font-size:11px;color:#cfcfd6;word-break:break-all;line-height:1.3}
.row{display:flex;gap:4px;flex-wrap:wrap;align-items:center}
.badge{background:#22222a;border-radius:4px;padding:0 5px;font-size:10px;color:#9f9fb0}
.badge.kind{color:#8ec9ff}
.badge.photo{background:#3a2a12;color:#ffc46b}
.badge.bkt{background:#2a2340;color:#c3aaff}
.truth{font-size:10px;padding:0 5px;border-radius:4px;margin-left:auto}
.truth.on{color:#fff}
#toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:50;
  background:#26262c;border:1px solid #4a4a54;color:#fff;border-radius:8px;
  padding:8px 16px;font-size:13px;font-weight:600;box-shadow:0 6px 24px rgba(0,0,0,.5)}
#toast[hidden]{display:none}
#toast[data-kind="r18"]{background:#8c2f2b;border-color:#c1483f}
#toast[data-kind="r15"]{background:#7d6417;border-color:#b8912f}
#toast[data-kind="safe"]{background:#2f6b45;border-color:#3f8a58}
#pbar{width:120px;height:6px;background:#26262c;border-radius:3px;overflow:hidden;flex:0 0 auto}
#pbar i{display:block;height:100%;width:0;background:#ffcc66;transition:width .15s linear}
.fc{color:#8f8f98;font-size:11px}
#storewarn{background:#5d3a12;border-bottom:1px solid #8a5a1c;color:#ffd9a0;
  padding:6px 14px;font-size:12px;position:sticky;top:0;z-index:21}
#storewarn[hidden]{display:none}
.truth.r18{background:#8c2f2b}
.truth.r15{background:#7d6417}
.truth.safe{background:#2f6b45}
.scores{font-size:10px;color:#8b8b98;display:flex;gap:6px;flex-wrap:wrap}
.scores b{color:#d6d6e0;font-weight:600}
.db{font-size:10px;color:#7c7c8a}
.det{font-size:10px;color:#8b8b98;line-height:1.5}
.det .d{display:inline-block;background:#1e1e24;border-radius:3px;padding:0 4px;margin:0 2px 2px 0;white-space:nowrap}
.det .x{background:#3a1c1c;color:#ff9a8f}
.btns{display:grid;grid-template-columns:1fr 1fr 1fr;gap:1px;background:#26262c}
.btns button{border:0;padding:7px 0;font-size:11px;cursor:pointer;color:#ddd;background:#1c1c22}
.btns .b18{color:#ffb1a8}
.btns .b15{color:#ffd98a}
.btns .bsafe{color:#a6e3b6}
.btns button:hover{filter:brightness(1.45)}
.foot{padding:14px;color:#6f6f79;font-size:11px;text-align:center}
""".strip()

JS = """
(function(){
  const KEY='nvr_labels_v1', FKEY='nvr_filter_v1';
  // Lavish отдаёт артефакт в sandbox-iframe БЕЗ allow-same-origin, и там любое
  // обращение к localStorage бросает SecurityError — не «возвращает null», а
  // именно бросает. Одна непойманная строка убивала весь скрипт: страница
  // рисовалась, а обработчики не навешивались вовсе. Поэтому весь доступ идёт
  // через эти две обёртки, а при недоступном хранилище работает память окна и
  // в шапке появляется предупреждение «сохранить нельзя».
  const MEM={};
  let storageOk=true;
  function lsGet(k){
    try{return localStorage.getItem(k);}catch(e){storageOk=false;return (k in MEM)?MEM[k]:null;}
  }
  function lsSet(k,v){
    try{localStorage.setItem(k,v);}catch(e){storageOk=false;MEM[k]=v;}
  }
  const cards=Array.from(document.querySelectorAll('.card'));
  const paths=new Set(cards.map(c=>c.dataset.path));
  let labels={};
  try{labels=JSON.parse(lsGet(KEY)||'{}')||{};}catch(e){labels={};}
  let filter=lsGet(FKEY)||'all';
  const VIS={
    all:()=>true,
    unlabelled:c=>!labels[c.dataset.path],
    diverge:c=>c.dataset.diverge==='1',
    photo:c=>c.dataset.photo==='1'
  };
  const prog=document.getElementById('prog');
  const exportBtn=document.getElementById('export');
  const copyBtn=document.getElementById('copyjson');
  const jsonBox=document.getElementById('jsonbox');
  const jsonArea=document.getElementById('jsonarea');
  const jsonNote=document.getElementById('jsonnote');
  const jsonClose=document.getElementById('jsonclose');
  let cursor=cards[0]||null;

  function save(){lsSet(KEY,JSON.stringify(labels));}
  function markedCount(){let n=0;for(const p of paths){if(labels[p]){n++;}}return n;}
  function plural(n){
    const a=Math.abs(n)%100, b=a%10;
    if(a>10&&a<20){return 'записей';}
    if(b===1){return 'запись';}
    if(b>=2&&b<=4){return 'записи';}
    return 'записей';
  }
  function buildRows(){
    const rows=[];
    for(const r of META){
      const t=labels[r.path];
      if(t){rows.push({path:r.path,truth:t,model3:r.model3,nudenet:r.nudenet});}
    }
    return rows;
  }
  function updateProgress(){
    const n=markedCount();
    const suffix=n?' ('+n+')':'';
    prog.textContent=n;
    const total=cards.length||1;
    const bar=document.querySelector('#pbar i');
    if(bar){bar.style.width=(n/total*100).toFixed(1)+'%';}
    const fc=document.getElementById('fcount');
    if(fc){fc.textContent='в фильтре '+visible().length;}
    document.title=n+' / '+total+' размечено';
    exportBtn.textContent='Выгрузить JSON'+suffix;
    copyBtn.textContent='Скопировать JSON'+suffix;
  }
  function paint(c){
    const t=labels[c.dataset.path]||'';
    c.dataset.truth=t;
    const b=c.querySelector('.truth');
    if(!b){return;}
    b.textContent=t==='r18'?'Порно':t==='r15'?'Мягкое':t==='safe'?'Обычное':'';
    b.className='truth'+(t?' on '+t:'');
  }
  const toastEl=document.getElementById('toast');
  let toastTimer=0;
  function toast(t,n){
    if(!toastEl){return;}
    toastEl.textContent=(t==='r18'?'Порно':t==='r15'?'Мягкое':'Обычное')
      +' · записано '+n+' из 1000';
    toastEl.dataset.kind=t;
    toastEl.hidden=false;
    clearTimeout(toastTimer);
    toastTimer=setTimeout(function(){toastEl.hidden=true;},1400);
  }
  function mark(c,t){labels[c.dataset.path]=t;save();paint(c);updateProgress();return markedCount();}
  function visible(){return cards.filter(c=>!c.hidden);}
  function focusCard(c){
    if(!c){return;}
    cursor=c;
    c.focus();
    c.scrollIntoView({block:'nearest'});
  }
  function step(delta){
    const v=visible();
    if(!v.length){return;}
    let i=v.indexOf(cursor);
    if(i<0){i=delta>0?-1:0;}
    i=Math.min(v.length-1,Math.max(0,i+delta));
    focusCard(v[i]);
  }
  function applyFilter(){
    const f=VIS[filter]?filter:'all';
    filter=f;
    for(const c of cards){c.hidden=!VIS[f](c);}
    lsSet(FKEY,f);
    for(const b of document.querySelectorAll('.chip')){
      b.classList.toggle('on',b.dataset.f===f);
    }
    if(cursor&&cursor.hidden){const v=visible();cursor=v[0]||null;}
  }
  function activeCard(){
    const a=document.activeElement;
    return (a&&a.closest)?a.closest('.card'):null;
  }

  for(const b of document.querySelectorAll('.chip')){
    b.addEventListener('click',function(){filter=b.dataset.f;applyFilter();});
  }
  for(const c of cards){
    paint(c);
    c.addEventListener('focus',function(){cursor=c;});
    c.addEventListener('click',function(e){
      const t=e.target.closest?e.target.closest('button[data-t]'):null;
      if(t){toast(t.dataset.t,mark(c,t.dataset.t));cursor=c;return;}
      cursor=c;
    });
  }
  document.addEventListener('keydown',function(e){
    if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey){return;}
    const tag=(document.activeElement&&document.activeElement.tagName)||'';
    if(tag==='TEXTAREA'||tag==='INPUT'){return;}
    const k=e.key;
    if(k==='1'||k==='2'||k==='3'){
      const c=activeCard()||cursor;
      if(!c){return;}
      const tt={'1':'r18','2':'r15','3':'safe'}[k];
      const nn=mark(c,tt);
      cursor=c;
      toast(tt,nn);
      step(1);
      e.preventDefault();
    }else if(k==='j'||k==='k'){
      step(k==='j'?1:-1);
      e.preventDefault();
    }
  });
  exportBtn.addEventListener('click',function(){
    const blob=new Blob([JSON.stringify(buildRows(),null,1)],{type:'application/json'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download='labels.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
  });

  copyBtn.addEventListener('click',function(){
    const rows=buildRows();
    jsonArea.value=JSON.stringify(rows,null,1);
    jsonBox.hidden=false;
    jsonNote.textContent='выделено '+rows.length+' '+plural(rows.length)+' — Ctrl+C';
    jsonArea.focus();
    jsonArea.select();
    let done=false;
    try{done=document.execCommand('copy');}catch(e){done=false;}
    if(done){
      jsonNote.textContent='скопировано — '+rows.length+' '+plural(rows.length);
    }else if(navigator.clipboard&&navigator.clipboard.writeText){
      navigator.clipboard.writeText(jsonArea.value).then(function(){
        jsonNote.textContent='скопировано — '+rows.length+' '+plural(rows.length);
      },function(){});
    }
  });
  jsonArea.addEventListener('focus',function(){jsonArea.select();});
  jsonArea.addEventListener('click',function(){jsonArea.select();});
  jsonClose.addEventListener('click',function(){jsonBox.hidden=true;});

  applyFilter();
  if(!storageOk){
    const w=document.getElementById('storewarn');
    if(w){w.hidden=false;}
  }
  if(!visible().length){filter='all';applyFilter();}
  if(cursor&&cursor.hidden){cursor=visible()[0]||null;}
  updateProgress();
  window.__review={labels:labels,mark:mark,step:step,setFilter:function(f){filter=f;applyFilter();},
    count:markedCount,rows:buildRows};
})();
""".strip()


def esc(value) -> str:
    return html.escape(str(value if value is not None else ''))


def model3_from(record: dict) -> str:
    return record['model3'] or '—'


def card_html(record: dict, thumb: str | None) -> str:
    det_parts = []
    for det in record['nudenet']:
        cls = esc(det['class'])
        explicit = ' x' if det['class'] in rating_model.REGION_EXPLICIT_CLASSES else ''
        det_parts.append(
            f'<span class="d{explicit}">{cls} {float(det["score"]):.2f}</span>'
        )
    det_html = ' '.join(det_parts) if det_parts else '<span class="d">— детекций нет</span>'

    if record['model']:
        top = max(record['model'], key=record['model'].get)
        score_parts = []
        for label in ('safe', 'r15', 'r18'):
            value = record['model'].get(label, 0.0)
            score_parts.append(
                f'<span><b>{label}</b> {value:.2f}</span>' if label == top
                else f'<span>{label} {value:.2f}</span>'
            )
        scores_html = ' '.join(score_parts) + f' <span>gap {record["gap"]:.2f}</span>'
    else:
        scores_html = '<span>модель не отработала</span>'

    badges = [f'<span class="badge bkt">{record["bucket"]}</span>']
    if record['content_kind']:
        badges.append(f'<span class="badge kind">{esc(record["content_kind"])}</span>')
    if record['photo_like']:
        badges.append('<span class="badge photo">photo-like</span>')
    if record['diverge']:
        badges.append('<span class="badge bkt">детектор≠модель</span>')

    db_score = record['db_score']
    db_line = (
        f'БД: {esc(record["db_rating"] or "—")} / {esc(record["db_rating3"] or "—")}'
        f' · {float(db_score):.3f}' if db_score not in (None, '') else
        f'БД: {esc(record["db_rating"] or "—")} / {esc(record["db_rating3"] or "—")}'
    )

    image = f'data:image/webp;base64,{thumb}' if thumb else ''
    size = f'{record["width"]}×{record["height"]}' if record['width'] else '—'
    thumb_note = '' if record['thumb_ok'] else ' · <span style="color:#c1483f">миниатюры нет</span>'

    return (
        f'<article class="card" data-i="{esc(record["i"])}" data-path="{esc(record["path"])}" '
        f'data-diverge="{1 if record["diverge"] else 0}" '
        f'data-photo="{1 if record["photo_like"] else 0}" tabindex="0">'
        f'<div class="imgwrap"><img loading="lazy" alt="" src="{image}"></div>'
        f'<div class="meta">'
        f'<div class="p" title="{esc(record["path"])}">{esc(record["short"])}</div>'
        f'<div class="row">{"".join(badges)}<span class="truth"></span></div>'
        f'<div class="scores">{scores_html}</div>'
        f'<div class="db">{db_line} · {size}{thumb_note}</div>'
        f'<div class="det">{det_html}</div>'
        f'</div>'
        f'<div class="btns">'
        f'<button class="b18" data-t="r18">Порно</button>'
        f'<button class="b15" data-t="r15">Мягкое</button>'
        f'<button class="bsafe" data-t="safe">Обычное</button>'
        f'</div></article>'
    )


def render_html(records: list[dict], counts: dict, stats: dict, scan_stats: dict) -> None:
    total = len(records)
    if counts.get('P'):
        header_stats = (
            f'фото-подобных (3d/real): {counts["P"]} · '
            f'скан: {scan_stats["scanned"]} изображений, недоступно {scan_stats["misses"]}'
        )
    else:
        header_stats = (
            f'A: {counts["A"]} (кандидатов {counts["eligible_a"]}) · '
            f'B: {counts["B"]} (кандидатов {counts["eligible_b"]}) · '
            f'C: {counts["C"]} (обычных кандидатов {counts.get("rest", 0)}) · '
            f'скан: {scan_stats["scanned"]} изображений, недоступно {scan_stats["misses"]}'
        )
    notes = (
        f'Миниатюр не получено: {stats["thumbs_failed"]}; '
        f'модель не отработала: {stats["predict_failed"]}; '
        f'живая модель расходится с content_rating3: {stats["model_db_drift"]}.'
    )
    meta = [
        {
            'path': record['path'],
            'model3': record['model3'],
            'nudenet': record['nudenet'],
        }
        for record in records
    ]
    meta_json = json.dumps(meta, ensure_ascii=False).replace('<', '\\u003c')

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(HTML_PATH, 'w', encoding='utf-8') as fh:
        fh.write(
            '<!doctype html><html lang="ru"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<link rel="icon" href="data:,">'
            f'<title>NudeNet review — {total}</title>'
            f'<style>{CSS}</style></head><body>'
        )
        fh.write('<header>')
        fh.write('<div class="bar">')
        fh.write(f'<span>размечено <b id="prog">0</b> из {total}</span>')
        fh.write('<div id="pbar"><i></i></div>')
        fh.write('<span id="fcount" class="fc"></span>')
        fh.write('<button class="chip" data-f="all">все</button>')
        fh.write('<button class="chip" data-f="unlabelled">не размеченные</button>')
        fh.write('<button class="chip" data-f="diverge">детектор и модель расходятся</button>')
        fh.write('<button class="chip" data-f="photo">photo-like</button>')
        fh.write('<span class="actions">'
                 '<button id="copyjson">Скопировать JSON</button>'
                 '<button id="export">Выгрузить JSON</button>'
                 '</span>')
        fh.write('</div>')
        fh.write('<div id="jsonbox" hidden>'
                 '<div id="jsonrow"><span id="jsonnote"></span>'
                 '<button id="jsonclose">закрыть</button></div>'
                 '<textarea id="jsonarea" readonly spellcheck="false"></textarea>'
                 '</div>')
        fh.write('</header>')
        fh.write('<div id="toast" hidden></div>')
        fh.write('<div id="storewarn" hidden>Хранилище браузера недоступно (sandbox) — '
                 'метки живут только в этой вкладке, обязательно нажми «Скопировать JSON» '
                 'до закрытия</div>')
        fh.write('<div class="intro">')
        fh.write(f'<h1>Ручная разметка NudeNet — {total} файлов</h1>')
        fh.write(f'<div class="stats">{header_stats}</div>')
        fh.write('<div class="hint">1 — Порно (r18) · 2 — Мягкое (r15) · 3 — Обычное (safe) · '
                 'j/k — вперёд/назад · метки и фильтр запоминаются в localStorage · '
                 'цифры в модели — вероятности классификатора, det — все находки NudeNet '
                 f'(порог библиотеки 0.20). {notes}</div>')
        fh.write('</div><main id="grid">')
        for index, record in enumerate(records):
            record['i'] = index
            fh.write(card_html(record, record.get('thumb')))
        fh.write('</main>')
        fh.write(f'<div class="foot">Сгенерировано {time.strftime("%Y-%m-%d %H:%M")} · '
                 f'корзина A — любой явный класс NudeNet ≥ {A_MIN}; '
                 f'B — r18 модели без детектора; C — случайные остальные (seed {SEED}).</div>')
        fh.write(f'<script>const META={meta_json};</script>')
        fh.write(f'<script>{JS}</script>')
        fh.write('</body></html>')


def payload(records: list[dict], counts: dict, stats: dict) -> dict:
    clean = []
    for record in records:
        item = {key: value for key, value in record.items() if key != 'thumb'}
        clean.append(item)
    return {
        'generated_at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'selection': counts,
        'stats': stats,
        'thresholds': {'a_min': A_MIN,
                       'force': dict(rating_model.REGION_FORCE_BY_CLASS)},
        'records': clean,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rescan', action='store_true',
                        help='игнорировать кэш скана NudeNet')
    parser.add_argument('--set', dest='which', default='buckets',
                        choices=('buckets', '3d', 'real', 'photolike'),
                        help='что выбирать: корзины A/B/C (по умолчанию), только '
                             '3D-рендеры по тегам, только content_kind=real, или '
                             'оба фото-подобных класса вместе')
    parser.add_argument('--name', default='index',
                        help='имя html-файла без расширения (новое имя = новый URL, '
                             'браузер не отдаст закэшированную копию)')
    args = parser.parse_args()
    global HTML_NAME, HTML_PATH
    HTML_NAME = args.name
    HTML_PATH = os.path.join(OUT_DIR, f'{args.name}.html')
    global DATA_PATH
    DATA_PATH = os.path.join(OUT_DIR, f'{args.name}.json')

    os.makedirs(OUT_DIR, exist_ok=True)
    settings = config.load_settings()
    images = load_images()
    print(f'изображений в БД: {len(images)}', flush=True)
    by_path = {row['path']: row for row in images}

    session = make_session()
    scanned, misses = scan(images, settings, use_cache=not args.rescan)

    picker = {'3d': is_3d, 'real': is_real, 'photolike': is_photolike}.get(args.which)
    if picker is not None:
        keep = [rel for rel in scanned if rel in by_path and picker(by_path[rel])]
        keep.sort()
        selection = {'A': [], 'B': [], 'C': [], 'P': keep}
        counts = {'A': 0, 'B': 0, 'C': 0, 'P': len(keep),
                  'eligible_a': len(keep), 'eligible_b': 0, 'total': len(keep)}
    else:
        selection, counts = select(scanned, by_path)
    print(f'выборка: A={counts["A"]} (из {counts["eligible_a"]}) '
          f'B={counts["B"]} (из {counts["eligible_b"]}) C={counts["C"]} '
          f'итого {counts["total"]}', flush=True)

    records, stats = build_records(selection, scanned, by_path, settings, session)
    scan_stats = {'scanned': len(scanned), 'misses': misses}

    with open(DATA_PATH, 'w', encoding='utf-8') as fh:
        json.dump(payload(records, counts, dict(stats, **scan_stats)), fh,
                  ensure_ascii=False, indent=1)

    # base64 уходит в HTML, в data.json его нет — освобождаем перед рендером.
    render_html(records, counts, stats, scan_stats)

    size = os.path.getsize(HTML_PATH)
    print(f'\nготово: {HTML_PATH} ({size / (1024 * 1024):.2f} МиБ), '
          f'{DATA_PATH} ({os.path.getsize(DATA_PATH) / 1024:.0f} КиБ)')
    print(f'выборка: P={counts.get("P", 0)} A={counts["A"]} B={counts["B"]} C={counts["C"]} '
          f'| миниатюр нет: {stats["thumbs_failed"]}')
    print(f'открыть: file://{HTML_PATH}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
