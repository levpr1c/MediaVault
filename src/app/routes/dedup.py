"""Dedup routes: dedup, rehash, find-duplicates, remove-duplicates.

Экспорт: dedup_router
"""

import asyncio
import os

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from PIL import Image, ImageOps
from sqlalchemy import text

from ..auth import require_admin
from ..config import _DB_PATH, _safe_media_path
from ..database import get_async_session, _relocate_or_clean
from ..logging_setup import get_logger
from ..schemas import (DeduplicateResult, FindDuplicatesResult, RehashResult, RemoveDuplicatesResult)
from ..state import settings as _settings, rehash_progress, spawn_task
from ..services.media_helpers import compute_dhash as _compute_dhash
from ..services.trash import trash_file as _trash_file

log = get_logger(__name__)

dedup_router = APIRouter()


# ── Локальные хелперы ──

def _has_sample_prefix(name):
    return name.lower().startswith('sample_')


def _has_real_tags(tags_str):
    if not tags_str:
        return False
    return any(t.strip() for t in tags_str.split(','))


# ── Подтверждение кандидатов по пикселям (владелец, 2026-11-28) ──
#
# phash — ГРУБЫЙ ФИЛЬТР КАНДИДАТОВ, а не доказательство. Живой пример: два
# РАЗНЫХ рисунка (оба вид сзади, но на одном платье на попе, на другом нет),
# оба 1553x2048, получили один dhash `b2b27071716168e8`, и группа предлагала
# отправить один из них в корзину.
#
# Поэтому каждая группа с >1 файлом подтверждается на пикселях. ВАЖНО: метрика
# ЛОКАЛЬНАЯ, не средняя по кадру. Разница здесь — один локальный элемент
# (платье), и средняя ошибка по всему кадру её размывает: у этой пары глобальная
# MAD на 64x64 равна 3.82 — при пороге 5.0 средняя метрика склеила бы её снова
# (проверено: mutation-запуск с глобальной MAD валит оба теста на эту пару).
# Картинки уменьшаются до 64x64 в 8-битную серую, делятся на блоки 8x8 px
# (8x8 = 64 блока), и сравнивается САМЫЙ ХУДШИЙ блок по MAD (0..255).
# Платье, появившееся на попе, даёт один-два блока с ошибкой 15-26, тогда как
# перекодирование не трогает ни один блок сильнее ~3.
#
# ЗАМЕР НА ЖИВОМ КОРПУСЕ (2026-11-28, 3017 строк, 1739 страниц комиксов
# исключены, 5 групп-кандидатов), худший блок:
#   • побайтово идентичные файлы / эта же картинка, перекодированная JPEG
#     q40 и уменьшенная до 90% — 0.00 и не выше 0.59 (на синтетике q20 и
#     scale75 — 2.89, это потолок шума);
#   • та же арт с цензурной правкой — 9.94;
#   • пара владельца (платье на попе против обнажённой) — 25.92.
# Порог 5.0: в 1.7 раза выше измеренного потолка шума (2.89) и чуть ниже
# геометрической середины между шумом и цензурной парой
# (sqrt(2.89*9.94) = 5.36). Пару владельца он превышает в 5.2 раза.
_CONFIRM_GRID = 64
_CONFIRM_BLOCK = 8
_CONFIRM_BLOCK_LIMIT = 5.0
# Потолок декодирований на ОДИН запрос: подтверждение идёт по кандидатам, но
# если фантастическая БД отдаст сотни файлов с одним phash, лучше не
# подтвердить группу (не предлагать удаление), чем держать запрос минутами.
# 600 декодирований — примерно 20 с худшего случая на этой машине; живой
# корпус сегодня требует 10.
_CONFIRM_MAX_DECODES = 600
# Разброс (max-min) серой сетки ниже порога = пустая/почти пустая страница.
# Такой файл не несёт содержимого, по которому его можно опознать, поэтому в
# подтверждённые группы он не попадает вовсе. Это и есть правило, которое
# удерживает белые/чёрные страницы от склейки: блок-метрика на однородном
# кадре равна нулю ВЕЗДЕ, так что без этого правила две пустые страницы
# подтвердили бы друг друга.
_FLAT_SPREAD = 8


def _confirm_signature(full_path):
    """64x64 серая подпись файла или None, если файл не декодируется.

    `draft` просит JPEG-декодер отдать сразу уменьшенную картинку — это
    главный источник экономии на полноразмерных сканах; для PNG/GIF он
    безвреден.
    """
    try:
        with Image.open(full_path) as im:
            im.draft('L', (_CONFIRM_GRID * 4, _CONFIRM_GRID * 4))
            im = ImageOps.exif_transpose(im).convert('L')
            small = im.resize((_CONFIRM_GRID, _CONFIRM_GRID), Image.Resampling.BILINEAR)
            return small.tobytes()
    except Exception as exc:
        log.debug('find-duplicates: cannot decode for pixel confirmation', path=full_path, error=exc)
        return None


def _confirm_block_error(a, b):
    """Худший блок двух подписей: максимум MAD по блокам 8x8 px, шкала 0..255.

    Локальность — суть метрики: один изменившийся элемент кадра (платье,
    цензурная правка) обязан поднять хотя бы один блок, даже если средняя
    ошибка по кадру остаётся низкой.
    """
    worst = 0.0
    for by in range(0, _CONFIRM_GRID, _CONFIRM_BLOCK):
        for bx in range(0, _CONFIRM_GRID, _CONFIRM_BLOCK):
            total = 0
            for y in range(by, by + _CONFIRM_BLOCK):
                base = y * _CONFIRM_GRID
                for x in range(bx, bx + _CONFIRM_BLOCK):
                    total += abs(a[base + x] - b[base + x])
            block = total / (_CONFIRM_BLOCK * _CONFIRM_BLOCK)
            if block > worst:
                worst = block
    return worst


def _is_flat(sig):
    """Пустая/почти пустая страница: по ней нечего подтверждать."""
    return (max(sig) - min(sig)) < _FLAT_SPREAD


def _confirmed_subgroups(items, budget):
    """Разбить группу-кандидата на подтверждённые подгруппы.

    `items` — список `(file_dict, full_path)`. Возвращает список подгрупп (каждая
    — список file_dict длиной >1) и остаток бюджета декодирований.

    Файл, который не декодировался или оказался пустым, в результат не попадает:
    предлагать к удалению файл, который не удалось проверить, нельзя.
    """
    sigs = []
    for f, full in items:
        if budget <= 0:
            log.warning('find-duplicates: decode budget exhausted, group not confirmed', group_key=f.get('path'))
            return [], budget
        budget -= 1
        sig = _confirm_signature(full)
        if sig is None:
            continue
        if _is_flat(sig):
            continue
        sigs.append((f, sig))

    n = len(sigs)
    if n < 2:
        return [], budget

    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(n):
        for j in range(i + 1, n):
            if _confirm_block_error(sigs[i][1], sigs[j][1]) <= _CONFIRM_BLOCK_LIMIT:
                ri, rj = find(i), find(j)
                if ri != rj:
                    parent[ri] = rj

    buckets = {}
    for i in range(n):
        buckets.setdefault(find(i), []).append(sigs[i][0])
    return [members for members in buckets.values() if len(members) > 1], budget


# ── Удаление дубликатов по имени+размеру. Теги дубля объединяются с оригиналом. ──

@dedup_router.post('/api/deduplicate', response_model=DeduplicateResult)
async def api_deduplicate(request: Request, admin_user: dict = Depends(require_admin)):
    if not os.path.exists(_DB_PATH):
        return JSONResponse(status_code=400, content={'error': 'db not found'})
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text("SELECT path, name, COALESCE(tags,'') as tags, COALESCE(size,0) as sz FROM files ORDER BY name, sz")
            )
        ).fetchall()
        seen = {}
        remove = []
        for path, name, tags, sz in rows:
            parent = os.path.dirname(path)
            key = (name, sz, parent)
            if key in seen:
                prev_path, prev_tags = seen[key]
                merged = prev_tags
                dup_tags = tags
                if dup_tags:
                    if merged:
                        merged = ','.join(sorted(set(merged.split(',') + dup_tags.split(','))))
                    else:
                        merged = dup_tags
                log.debug('dedup: merging ->', path=path, prev_path=prev_path)
                await session.execute(
                    text('UPDATE files SET tags = :tags WHERE path = :path'),
                    {'tags': merged, 'path': prev_path},
                )
                remove.append(path)
            else:
                seen[key] = (path, tags)
        for p in remove:
            await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': p})
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': p})
        await session.commit()
    log.info('dedup: removed duplicates', count=len(remove))
    return {'ok': True, 'removed': len(remove)}


# ── Perceptual hash rehash (compute missing) ──

@dedup_router.post('/api/rehash', response_model=RehashResult)
async def api_rehash(request: Request, admin_user: dict = Depends(require_admin)):
    if rehash_progress['status'] == 'running':
        return JSONResponse(status_code=400, content={'error': 'rehash already running'})
    async with get_async_session() as session:
        rows = (
            await session.execute(
                text("SELECT path FROM files WHERE type='image' AND (phash IS NULL OR phash = '')")
            )
        ).fetchall()
    if not rows:
        return {'ok': True, 'done': 0, 'total': 0}
    total = len(rows)
    rehash_progress.clear()
    rehash_progress.update({'status': 'running', 'done': 0, 'total': total, 'error': ''})
    media_dir = _settings.get('media_dir', '')

    async def _run():
        from ..services.workers import compute_phash_async
        try:
            async with get_async_session() as session:
                for i, (row,) in enumerate(rows):
                    if rehash_progress['status'] != 'running':
                        break
                    full = os.path.join(media_dir, row) if media_dir else row
                    if os.path.exists(full):
                        ph = await compute_phash_async(full)
                        if ph:
                            await session.execute(
                                text('UPDATE files SET phash = :phash WHERE path = :path'),
                                {'phash': ph, 'path': row},
                            )
                    if i % 50 == 0:
                        await session.commit()
                    rehash_progress['done'] = i + 1
                await session.commit()
                rehash_progress['status'] = 'done'
        except Exception as e:
            log.error('rehash error', error=e)
            rehash_progress['status'] = 'error'
            rehash_progress['error'] = str(e)

    spawn_task('rehash', _run())
    return {'ok': True, 'total': total}


@dedup_router.get('/api/rehash-progress', response_model=dict)
async def api_rehash_progress(request: Request, admin_user: dict = Depends(require_admin)):
    return rehash_progress


# ── Smart duplicate detection (phash + cross-folder + sample_XXX) ──

@dedup_router.post('/api/find-duplicates', response_model=FindDuplicatesResult)
async def api_find_duplicates(request: Request, admin_user: dict = Depends(require_admin)):
    async with get_async_session() as session:
        media_dir = _settings.get('media_dir', '')
        rows = (
            await session.execute(
                text("SELECT path, name, type, COALESCE(size,0) as sz, COALESCE(phash,'') as phash, COALESCE(folder_type,'') as folder_type, COALESCE(tags,'') as tags, COALESCE(width,0) as w, COALESCE(height,0) as h FROM files")
            )
        ).fetchall()

        # ── СТРАНИЦЫ КОМИКСОВ В ДЕДУПЛИКАЦИЮ НЕ ВХОДЯТ (владелец, 2026-11-28)
        #
        # «Файлы из папки комиксов могут быть как на русском, так и на английском, а
        # система считает их как бы одинаковыми». Механизм ровно такой: страницы
        # РАЗНЫХ комиксов с одинаковой картинкой (перевод одной и той же страницы, а
        # также пустые белые/чёрные страницы) дают один и тот же phash, и группа
        # предлагала отправить в корзину целую страницу одного из изданий.
        #
        # Правило: страница — не дубликат библиотеки, а часть издания. Её адрес
        # записан в `comic_pages`, поэтому фильтр точный, без эвристик по имени и без
        # попыток угадать язык: любой файл, который является страницей комикса,
        # исключается из группировки. Внутри одного издания одинаковых страниц не
        # бывает по построению, а разные издания сравнивать бессмысленно.
        comic_page_paths = {
            str(r[0])
            for r in (
                await session.execute(text('SELECT file_path FROM comic_pages'))
            ).fetchall()
        }
        if comic_page_paths:
            before = len(rows)
            rows = [r for r in rows if str(r[0]) not in comic_page_paths]
            if before != len(rows):
                log.debug(
                    'find-duplicates: комиксные страницы исключены',
                    skipped=before - len(rows),
                )

        # Stale records: files in DB no longer on disk → try relocate, else delete
        valid_rows = []
        stale_found = 0
        relocated = 0
        for row in rows:
            path = row[0]
            full = _safe_media_path(path, _settings, allow_restricted=True)
            if full is not None:
                valid_rows.append(row)
            else:
                new_path = await _relocate_or_clean(path)
                if new_path:
                    relocated += 1
                    new_row = list(row)
                    new_row[0] = os.path.relpath(new_path, media_dir) if media_dir else new_path
                    valid_rows.append(tuple(new_row))
                else:
                    stale_found += 1
        if relocated:
            log.debug('find-duplicates: relocated files by basename', relocated=relocated)
        if stale_found:
            log.debug(
                'find-duplicates: removed stale DB records (not found anywhere)',
                stale_found=stale_found,
            )
        rows = valid_rows

        # Auto-compute phash for files missing it (images only)
        compute_count = 0
        for i, (path, name, ftype, sz, phash, folder_type, tags, w, h) in enumerate(rows):
            if not phash and ftype == 'image':
                full = _safe_media_path(path, _settings, allow_restricted=True)
                if full is not None:
                    ph = await asyncio.to_thread(_compute_dhash, full)
                    if ph:
                        await session.execute(
                            text('UPDATE files SET phash = :phash WHERE path = :path'),
                            {'phash': ph, 'path': path},
                        )
                        rows[i] = (path, name, ftype, sz, ph, folder_type, tags, w, h)
                        compute_count += 1
                        if compute_count % 50 == 0:
                            await session.commit()
        await session.commit()
    # Group by phash only (cross-folder by design). phash — кандидатный фильтр;
    # каждая группа с >1 файлом ПОДТВЕРЖДАЕТСЯ на пикселях ниже.
    phash_groups = {}
    for path, name, ftype, sz, phash, folder_type, tags, w, h in rows:
        if phash:
            phash_groups.setdefault(phash, []).append(
                {'path': path, 'name': name, 'size': sz, 'type': ftype, 'folder_type': folder_type,
                 'tags': tags, 'width': w, 'height': h}
            )

    def _rank_subgroup(flist):
        for f in flist:
            f['is_sample'] = _has_sample_prefix(f['name'])
        flist.sort(key=lambda x: (x['is_sample'], not _has_real_tags(x.get('tags', '')), -x['size']))
        tag_mask = [_has_real_tags(f.get('tags', '')) for f in flist]
        any_without = any(not t for t in tag_mask)
        for i, f in enumerate(flist):
            f['keeper'] = tag_mask[i] if any_without else (i == 0)
        return flist

    groups = []
    decode_budget = _CONFIRM_MAX_DECODES
    for phash, flist in phash_groups.items():
        if len(flist) < 2:
            continue
        items = []
        for f in flist:
            full = _safe_media_path(f['path'], _settings, allow_restricted=True)
            if full is None:
                continue
            items.append((f, full))
        if len(items) < 2:
            continue
        subgroups, decode_budget = _confirmed_subgroups(items, decode_budget)
        for idx, members in enumerate(subgroups):
            key = 'phash:' + phash[:8]
            if len(subgroups) > 1:
                # Один phash мог распасться на несколько подтверждённых групп;
                # ключ — идентификатор группы в UI, поэтому он обязан быть
                # уникальным (иначе выбор «кого оставить» схлопнется).
                key = f'{key}:{idx + 1}'
            groups.append({'key': key, 'files': _rank_subgroup(members), 'type': 'phash'})
    return {'ok': True, 'groups': groups, 'total': len(groups), 'computed': compute_count}


@dedup_router.post('/api/remove-duplicates', response_model=RemoveDuplicatesResult)
async def api_remove_duplicates(request: Request, admin_user: dict = Depends(require_admin)):
    data = await request.json()
    if data is None:
        return JSONResponse(status_code=400, content={'error': 'invalid json'})
    paths = data.get('paths', [])
    if not paths:
        return JSONResponse(status_code=400, content={'error': 'no paths'})
    async with get_async_session() as session:
        deleted = 0
        for p in paths:
            full = _safe_media_path(p, _settings, allow_restricted=True)
            if full is None:
                log.warning('remove-duplicates: skip path outside allowed roots', path=p)
                continue
            try:
                st = os.stat(full)
                st2 = os.stat(full)
                if (st.st_ino, st.st_size, st.st_mtime) != (st2.st_ino, st2.st_size, st2.st_mtime):
                    log.warning(
                        'remove-duplicates: file changed between stat and remove, skip',
                        path=p,
                    )
                    continue
            except FileNotFoundError:
                log.warning('remove-duplicates: file vanished before remove, skip', path=p)
                continue
            except OSError as e:
                # The file is still on disk, so the DB row must stay too: dropping
                # it would hide a real file from the gallery with no way back
                # short of a rescan. Only FileNotFoundError above removes a row
                # whose file is gone.
                log.warning(
                    'remove-duplicates: could not delete file, keeping DB row',
                    path=p,
                    error=e,
                )
                continue
            # Never unlink a media file: it moves into <media_dir>/.mv-trash/.
            # A failed move leaves the file where it is, so the row stays too.
            entry = await _trash_file(full, reason='remove_duplicates', settings=_settings)
            if entry is None:
                log.warning('remove-duplicates: could not trash, keeping DB row', path=p)
                continue
            await session.execute(text('DELETE FROM file_tags WHERE path = :path'), {'path': p})
            await session.execute(text('DELETE FROM files WHERE path = :path'), {'path': p})
            deleted += 1
        await session.commit()
    log.info('remove-duplicates: moved files to trash (DB rows removed)', deleted=deleted)
    return {'ok': True, 'removed': deleted}
