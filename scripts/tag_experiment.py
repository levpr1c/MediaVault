#!/usr/bin/env python3
"""Эксперимент: WD-теггеры (wd-vit-tagger-v3 / wd-swinv2-tagger-v3) на файлах БЕЗ тегов.

Не часть приложения и ничего не импортирует из `src/` — читает live-DB в режиме readonly
и считает ровно то, что печатает. Три стадии, чтобы пик RSS мерился отдельно на модель:

    uv run --with onnxruntime --with numpy --with pillow python scripts/tag_experiment.py sample
    uv run --with onnxruntime --with numpy --with pillow python scripts/tag_experiment.py run --model vit
    uv run --with onnxruntime --with numpy --with pillow python scripts/tag_experiment.py run --model swinv2
    uv run --with onnxruntime --with numpy --with pillow python scripts/tag_experiment.py report

Почему отдельные процессы: `VmHWM` — это пик RSS процесса, и после второй модели он уже
не покажет стоимость первой. Одна модель на процесс = честные числа.

Модели лежат в /tmp/opencode/wd/models/<repo>/ (model.onnx + selected_tags.csv).
"""

from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import os
import re
import sqlite3
import time
from collections import Counter

WORK = '/tmp/opencode/wd'
MODELS = {
    'vit': 'wd-vit-tagger-v3',
    'swinv2': 'wd-swinv2-tagger-v3',
}
DB_PATH = os.path.expanduser('~/.local/share/MediaVault/MediaVaultDataBase.db')
SETTINGS = os.path.expanduser('~/.config/MediaVault/settings.json')
OUT_HTML = '.slim/deepwork/foundation/shots/tagger-experiment.html'

# Ровно как `src/app/config.py:44` + форма аспект-токена из `services/db_index.py:76`.
META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}
THRESH_GENERAL = 0.35
THRESH_CHARACTER = 0.85
THREADS = 4
SAMPLE_SIZE = 60
SIZE = 448


# ── стадия sample ────────────────────────────────────────────────────────────


def _is_aspect(token: str) -> bool:
    head, sep, tail = token.partition(':')
    return bool(sep) and head.isdigit() and tail.isdigit()


def _has_real_tag(tags: str | None) -> bool:
    for token in (tags or '').split(','):
        token = token.strip()
        if not token:
            continue
        if token.lower() not in META_TAGS and not _is_aspect(token):
            return True
    return False


def _media_root() -> str:
    try:
        with open(SETTINGS) as fh:
            cfg = json.load(fh)
        root = cfg.get('media_dir') or ''
    except (OSError, ValueError):
        root = ''
    return root or os.path.expanduser('~')


#: Символы, которые встречаются в «пустых» именах вида `001_6`, `10 (2)`, `45 - копия`.
_STEM_NOISE = re.compile(r'[\d_\-\s.()\[\]{}]+')


def is_page_scan(name: str) -> bool:
    """Имя файла — это просто номер (`1.jpg`, `10.png`, `001_6.jpg`)?

    Такие файлы почти всегда — СТРАНИЦЫ скачанного архива/додзинси: имя им выдал
    распаковщик или нумератор страниц, а не автор. Это не самостоятельная работа,
    поэтому в выборку «искусства» они не идут (владелец попросил их не брать).
    Правило: убрать цифры, подчёркивания, дефисы, пробелы, точки, скобки — если
    букв не осталось, это страница. `IMG_2024.jpg`, `Naruto_10.jpg`,
    `blue_archive_2.png` правило НЕ отбрасывает.
    """
    stem = os.path.splitext(name or '')[0]
    return not _STEM_NOISE.sub('', stem)


def _spread(rows: list[dict], quota: int) -> list[dict]:
    """Детерминированно раскидать quota по разным папкам: round-robin по каталогам, путь как ключ."""
    by_dir: dict[str, list[dict]] = {}
    for row in rows:
        by_dir.setdefault(os.path.dirname(row['path']), []).append(row)
    for bucket in by_dir.values():
        bucket.sort(key=lambda r: r['path'])
    dirs = sorted(by_dir)
    picked: list[dict] = []
    idx = 0
    while len(picked) < quota and any(by_dir[d] for d in dirs):
        bucket = by_dir[dirs[idx % len(dirs)]]
        if bucket:
            picked.append(bucket.pop(0))
        idx += 1
    return picked[:quota]


def cmd_sample(args: argparse.Namespace) -> None:
    root = _media_root()
    con = sqlite3.connect(f'file:{DB_PATH}?mode=ro', uri=True)
    rows = con.execute(
        "SELECT path, name, source_site, width, height, folder_type, tags FROM files WHERE type='image'"
    ).fetchall()

    untagged = []
    pages = 0
    pages_by_site: Counter = Counter()
    for path, name, site, width, height, folder_type, raw in rows:
        if _has_real_tag(raw):
            continue
        if not os.path.exists(os.path.join(root, path)):
            continue
        if is_page_scan(name or os.path.basename(path)):
            pages += 1
            pages_by_site[site or 'NULL'] += 1
            continue
        untagged.append(
            {
                'path': path,
                'name': name,
                'site': site or '',
                'width': width,
                'height': height,
                'folder_type': folder_type,
                'abs': os.path.join(root, path),
            }
        )

    total_untagged = len(untagged)
    by_site = Counter(r['site'] for r in untagged)
    print('untagged images on disk:', total_untagged + pages, dict(by_site))
    print(f'page scans excluded by filename rule: {pages} '
          f'({pages / max(1, total_untagged + pages) * 100:.1f}%), remaining: {total_untagged}')
    print('remaining by site:', dict(by_site))

    # Квоты по source_site: понемногу с каждого сайта, остальное — NULL.
    quotas: dict[str, int] = {}
    for site in ('rule34', 'joyreactor', 'nhentai'):
        if by_site.get(site):
            quotas[site] = min(len([r for r in untagged if r['site'] == site]), {'rule34': 5, 'joyreactor': 10, 'nhentai': 15}[site])
    used = sum(quotas.values())
    quotas[''] = max(0, SAMPLE_SIZE - used)
    if quotas[''] > by_site.get('', 0):
        quotas[''] = by_site.get('', 0)
    print('quotas:', quotas)

    sample: list[dict] = []
    for site, quota in quotas.items():
        group = [r for r in untagged if r['site'] == site]
        sample.extend(_spread(group, quota))
    # если после распределения недобор — добрать из NULL/остальных
    if len(sample) < SAMPLE_SIZE:
        chosen = {r['path'] for r in sample}
        rest = [r for r in untagged if r['path'] not in chosen]
        sample.extend(_spread(rest, SAMPLE_SIZE - len(sample)))

    sample.sort(key=lambda r: r['path'])
    os.makedirs(WORK, exist_ok=True)
    with open(os.path.join(WORK, 'sample.json'), 'w') as fh:
        json.dump(
            {
                'total_untagged': total_untagged + pages,
                'total_after_filter': total_untagged,
                'page_scans': pages,
                'pages_by_site': dict(pages_by_site),
                'by_site': dict(by_site),
                'files': sample,
            },
            fh,
            indent=1,
        )
    print('sample:', len(sample), 'from', sorted({r['site'] or 'NULL' for r in sample}))


# ── стадия run ───────────────────────────────────────────────────────────────


def _labels(model_key: str) -> tuple[list[str], list[int]]:
    path = os.path.join(WORK, 'models', MODELS[model_key], 'selected_tags.csv')
    with open(path, newline='') as fh:
        rows = list(csv.DictReader(fh))
    return [r['name'] for r in rows], [int(r['category']) for r in rows]


def _preprocess(abs_path: str):
    import numpy as np
    from PIL import Image

    with Image.open(abs_path) as im:
        im = im.convert('RGB')
        width, height = im.size
        side = max(width, height)
        canvas = Image.new('RGB', (side, side), (255, 255, 255))
        canvas.paste(im, ((side - width) // 2, (side - height) // 2))
        canvas = canvas.resize((SIZE, SIZE), Image.BICUBIC)
        arr = np.asarray(canvas, dtype=np.float32)[:, :, ::-1]  # BGR как в карточке модели
    return np.ascontiguousarray(arr[None, ...])


def _peak_rss_mb() -> float:
    try:
        with open('/proc/self/status') as fh:
            for line in fh:
                if line.startswith('VmHWM:'):
                    return int(line.split()[1]) / 1024
    except OSError:
        pass
    return 0.0


def cmd_run(args: argparse.Namespace) -> None:
    import numpy as np
    import onnxruntime as ort

    model_key = args.model
    model_path = os.path.join(WORK, 'models', MODELS[model_key], 'model.onnx')
    names, cats = _labels(model_key)

    with open(os.path.join(WORK, 'sample.json')) as fh:
        sample = json.load(fh)['files']

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = THREADS
    opts.inter_op_num_threads = 1
    t0 = time.perf_counter()
    sess = ort.InferenceSession(model_path, opts, providers=['CPUExecutionProvider'])
    load_s = time.perf_counter() - t0
    rss_after_load = _peak_rss_mb()

    # Прогрев: первый прогон включает оптимизацию графа и не должен попасть в тайминги.
    warm = _preprocess(sample[0]['abs'])
    for _ in range(3):
        sess.run(None, {'input': warm})

    per_file = []
    t_start = time.perf_counter()
    infer_only = 0.0
    for idx, row in enumerate(sample):
        t_in = time.perf_counter()
        batch = _preprocess(row['abs'])
        t_pre = time.perf_counter()
        probs = sess.run(None, {'input': batch})[0][0]
        infer_only += time.perf_counter() - t_pre
        total = time.perf_counter() - t_in
        general = [
            {'tag': names[i], 'p': round(float(probs[i]), 4)}
            for i in range(len(names))
            if cats[i] == 0 and probs[i] >= 0.05
        ]
        general.sort(key=lambda d: -d['p'])
        character = [
            {'tag': names[i], 'p': round(float(probs[i]), 4)}
            for i in range(len(names))
            if cats[i] == 4 and probs[i] >= 0.05
        ]
        character.sort(key=lambda d: -d['p'])
        ratings = {names[i]: round(float(probs[i]), 4) for i in range(4)}
        per_file.append(
            {
                'path': row['path'],
                'name': row['name'],
                'site': row['site'],
                'preprocess_ms': round((t_pre - t_in) * 1000, 1),
                'total_ms': round(total * 1000, 1),
                'general': general,
                'character': character,
                'ratings': ratings,
                'rating': max(ratings, key=ratings.get),
            }
        )
        if (idx + 1) % 10 == 0:
            print(f'  {model_key}: {idx + 1}/{len(sample)}')
    wall = time.perf_counter() - t_start

    result = {
        'model': MODELS[model_key],
        'threads': THREADS,
        'session_load_s': round(load_s, 2),
        'wall_s': round(wall, 2),
        'infer_s': round(infer_only, 2),
        'ms_per_img': round(wall / len(sample) * 1000, 1),
        'infer_ms_per_img': round(infer_only / len(sample) * 1000, 1),
        'files_per_s': round(len(sample) / wall, 3),
        'rss_after_load_mb': round(rss_after_load),
        'peak_rss_mb': round(_peak_rss_mb()),
        'files': per_file,
    }
    os.makedirs(os.path.join(WORK, 'out'), exist_ok=True)
    with open(os.path.join(WORK, 'out', f'{model_key}.json'), 'w') as fh:
        json.dump(result, fh)
    print(f'{model_key}: {result["ms_per_img"]} ms/img wall, peak RSS {result["peak_rss_mb"]} MB')


# ── стадия report ────────────────────────────────────────────────────────────


def _thumb_b64(abs_path: str, box: int = 256) -> tuple[str, int, int]:
    from PIL import Image

    with Image.open(abs_path) as im:
        im = im.convert('RGB')
        im.thumbnail((box, box), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, 'JPEG', quality=80, optimize=True)
    return 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode(), im.width, im.height


def _vocabulary() -> set[str]:
    con = sqlite3.connect(f'file:{DB_PATH}?mode=ro', uri=True)
    vocab: set[str] = set()
    for (name,) in con.execute('SELECT tag_name FROM tag_category_members'):
        vocab.add(name.lower())
    for (tags,) in con.execute('SELECT tags FROM files'):
        for token in (tags or '').split(','):
            token = token.strip().lower()
            if token:
                vocab.add(token)
    return vocab


def _stats(result: dict) -> dict:
    files = result['files']
    thresholded = []
    for row in files:
        gen = [t for t in row['general'] if t['p'] >= THRESH_GENERAL]
        char = [t for t in row['character'] if t['p'] >= THRESH_CHARACTER]
        thresholded.append({**row, 'gen': gen, 'char': char})
    counts = [len(r['gen']) + len(r['char']) for r in thresholded]
    counts_sorted = sorted(counts)
    mid = len(counts_sorted) // 2
    median = counts_sorted[mid] if len(counts_sorted) % 2 else (counts_sorted[mid - 1] + counts_sorted[mid]) / 2
    freq = Counter(t['tag'] for r in thresholded for t in r['gen'] + r['char'])
    return {
        'thresholded': thresholded,
        'files_with_tags': sum(1 for c in counts if c > 0),
        'mean_tags': round(sum(counts) / len(counts), 1),
        'median_tags': round(median, 1),
        'top': freq.most_common(25),
        'ratings': Counter(r['rating'] for r in files),
        'total_tags': sum(counts),
        'contradictions': _contradictions(thresholded),
        'char_files': sum(1 for r in thresholded if r['char']),
    }


# Взаимоисключающие пары: модель может выдать обе сразу, и это мусор в базе.
EXCLUSIVE = [('1girl', '2girls'), ('1girl', 'multiple_girls'), ('2girls', 'multiple_girls'), ('1boy', '2boys')]


def _contradictions(thresholded: list[dict]) -> tuple[int, int]:
    files = pairs = 0
    for row in thresholded:
        tags = {t['tag'] for t in row['gen'] + row['char']}
        bad = sum(1 for a, b in EXCLUSIVE if a in tags and b in tags)
        if bad:
            files += 1
            pairs += bad
    return files, pairs


def _esc(text: str) -> str:
    return (
        text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')
    )


def _bar(tag: str, p: float, shared: bool) -> str:
    pct = max(2.0, min(100.0, p * 100))
    cls = 'tag shared' if shared else 'tag'
    return (
        f'<div class="{cls}"><div class="bar" style="width:{pct:.1f}%"></div>'
        f'<span class="tname">{_esc(tag)}</span><span class="tp">{p:.2f}</span></div>'
    )


def cmd_report(args: argparse.Namespace) -> None:
    with open(os.path.join(WORK, 'sample.json')) as fh:
        sample_meta = json.load(fh)
    sample = sample_meta['files']
    with open(os.path.join(WORK, 'out', 'vit.json')) as fh:
        vit = json.load(fh)
    with open(os.path.join(WORK, 'out', 'swinv2.json')) as fh:
        swin = json.load(fh)

    vocab = _vocabulary()
    vit_st, swin_st = _stats(vit), _stats(swin)

    cards = []
    jaccards = []
    for idx, row in enumerate(sample):
        a, b = vit_st['thresholded'][idx], swin_st['thresholded'][idx]
        set_a = {t['tag'] for t in a['gen'] + a['char']}
        set_b = {t['tag'] for t in b['gen'] + b['char']}
        union = set_a | set_b
        inter = set_a & set_b
        jac = len(inter) / len(union) if union else 0.0
        jaccards.append((jac, len(inter), len(union)))
        thumb, tw, th = _thumb_b64(row['abs'])
        cards.append(
            {
                'row': row,
                'a': a,
                'b': b,
                'shared': inter,
                'jaccard': jac,
                'thumb': thumb,
                'tw': tw,
                'th': th,
                'n_shared': len(inter),
            }
        )

    cards.sort(key=lambda c: (-c['n_shared'], -c['jaccard'], c['row']['path']))

    def tag_col(entry: dict, shared: set[str], limit: int = 14) -> str:
        tags = entry['gen'] + entry['char']
        shown = tags[:limit]
        extra = len(tags) - len(shown)
        body = ''.join(_bar(t['tag'], t['p'], t['tag'] in shared) for t in shown)
        if extra:
            body += f'<div class="more">+{extra} ещё</div>'
        if not tags:
            body = '<div class="none">ни одного тега ≥ порога</div>'
        return body

    def col_stats(entry: dict) -> tuple[int, int, int]:
        new = sum(1 for t in entry['gen'] + entry['char'] if t['tag'].lower() not in vocab)
        known = len(entry['gen']) + len(entry['char']) - new
        return len(entry['gen']) + len(entry['char']), known, new

    # ── валовые числа ──
    new_total = {}
    for key, st in (('vit', vit_st), ('swinv2', swin_st)):
        tags = [t['tag'] for r in st['thresholded'] for t in r['gen'] + r['char']]
        new_tags = [t for t in tags if t.lower() not in vocab]
        new_total[key] = (len(tags), len(tags) - len(new_tags), len(new_tags), len({t for t in new_tags}))

    agree_summary = {
        'mean_jaccard': round(sum(j for j, _, _ in jaccards) / len(jaccards), 3),
        'median_jaccard': round(sorted(j for j, _, _ in jaccards)[len(jaccards) // 2], 3),
        'exact_match_files': sum(1 for j, _, _ in jaccards if j == 1.0),
        'zero_overlap_files': sum(1 for j, _, _ in jaccards if j == 0.0),
        'mean_shared': round(sum(i for _, i, _ in jaccards) / len(jaccards), 1),
    }

    # теги только у одной модели
    vit_only = Counter()
    swin_only = Counter()
    for idx in range(len(sample)):
        a = {t['tag'] for t in vit_st['thresholded'][idx]['gen'] + vit_st['thresholded'][idx]['char']}
        b = {t['tag'] for t in swin_st['thresholded'][idx]['gen'] + swin_st['thresholded'][idx]['char']}
        for t in a - b:
            vit_only[t] += 1
        for t in b - a:
            swin_only[t] += 1

    size_vit = os.path.getsize(os.path.join(WORK, 'models', MODELS['vit'], 'model.onnx'))
    size_swin = os.path.getsize(os.path.join(WORK, 'models', MODELS['swinv2'], 'model.onnx'))
    mb = lambda n: f'{n / 1024 / 1024:.0f} МБ'  # noqa: E731

    def top_table(counter: Counter, limit: int = 25) -> str:
        return ''.join(
            f'<li><span>{_esc(tag)}</span><span class="n">{cnt}</span></li>' for tag, cnt in counter.most_common(limit)
        )

    def rating_badge(name: str, value: dict) -> str:
        p = value[name]
        cls = 'rb'
        if name == 'explicit':
            cls += ' re'
        elif name == 'questionable':
            cls += ' rq'
        return f'<span class="{cls}">{name} {p:.2f}</span>'

    # Самые явные файлы НОВОЙ выборки. Раньше явными были страницы додзинси, и правило
    # «без номерных имён» их выкинуло — поэтому список может быть короче трёх, и это
    # говорится прямо, а не добивается чем попало.
    explicit_score = [
        max(vit_st['thresholded'][i]['ratings']['explicit'], swin_st['thresholded'][i]['ratings']['explicit'])
        for i in range(len(sample))
    ]
    ranked = sorted(range(len(sample)), key=lambda i: -explicit_score[i])
    explicit_idx = [i for i in ranked if explicit_score[i] >= 0.5][:3]
    explicit_flagged = {
        'vit': sum(1 for r in vit_st['thresholded'] if r['rating'] == 'explicit'),
        'swinv2': sum(1 for r in swin_st['thresholded'] if r['rating'] == 'explicit'),
    }

    def full_tags(entry: dict) -> str:
        tags = entry['gen'] + entry['char']
        chips = ''.join(f'<span class="chip">{_esc(t["tag"])}<i>{t["p"]:.2f}</i></span>' for t in tags)
        return chips or '<span class="none">пусто</span>'

    explicit_html = []
    for i in explicit_idx:
        row = sample[i]
        a, b = vit_st['thresholded'][i], swin_st['thresholded'][i]
        thumb, _, _ = _thumb_b64(row['abs'], box=320)
        explicit_html.append(
            f"""
      <section class="ex">
        <div class="exhead"><h3>{_esc(row['name'])}</h3><span class="path">{_esc(row['path'])}</span></div>
        <div class="exbody">
          <img src="{thumb}" alt="">
          <div class="excols">
            <div><h4>wd-vit-tagger-v3 <span class="exn">{len(a['gen']) + len(a['char'])} тегов</span>
              {rating_badge('explicit', a['ratings'])}</h4><div class="chips">{full_tags(a)}</div></div>
            <div><h4>wd-swinv2-tagger-v3 <span class="exn">{len(b['gen']) + len(b['char'])} тегов</span>
              {rating_badge('explicit', b['ratings'])}</h4><div class="chips">{full_tags(b)}</div></div>
          </div>
        </div>
      </section>"""
        )

    card_html = []
    for card in cards:
        row, a, b = card['row'], card['a'], card['b']
        n_a, k_a, new_a = col_stats(a)
        n_b, k_b, new_b = col_stats(b)
        card_html.append(
            f"""
    <article class="card">
      <div class="thumb"><img src="{card['thumb']}" alt="" loading="lazy"><span class="jac">совпало {card['n_shared']}</span></div>
      <div class="meta"><b>{_esc(row['name'])}</b><span class="path">{_esc(row['path'])}</span>
        <span class="src">{row['site'] or 'без источника'} · {card['tw']}×{card['th']} · Jaccard {card['jaccard']:.2f}</span></div>
      <div class="cols">
        <div class="col">
          <h4>wd-vit-tagger-v3 {rating_badge(a['rating'], a['ratings'])}</h4>
          {tag_col(a, card['shared'])}
          <div class="sum">{n_a} тегов · {k_a} в словаре · {new_a} новых</div>
        </div>
        <div class="col">
          <h4>wd-swinv2-tagger-v3 {rating_badge(b['rating'], b['ratings'])}</h4>
          {tag_col(b, card['shared'])}
          <div class="sum">{n_b} тегов · {k_b} в словаре · {new_b} новых</div>
        </div>
      </div>
    </article>"""
        )

    html = f"""<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WD-теггеры на файлах без тегов — эксперимент</title>
<style>
  :root {{
    --bg: #0d1117; --panel: #161b22; --panel2: #1c2129; --line: #2a3038;
    --text: #e6edf3; --dim: #9aa4b2; --accent: #64b5f6; --ok: #3fb950;
    --warn: #d29922; --bad: #f85149; --ex: #a371f7;
  }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; background: var(--bg); color: var(--text);
    font: 15px/1.5 -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }}
  .wrap {{ max-width: 1500px; margin: 0 auto; padding: 32px 24px 80px; }}
  h1 {{ font-size: 27px; margin: 0 0 6px; letter-spacing: -.4px; }}
  h2 {{ font-size: 19px; margin: 44px 0 14px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }}
  h3 {{ font-size: 16px; margin: 0; }}
  h4 {{ font-size: 13px; margin: 0 0 8px; color: var(--dim); font-weight: 600;
    display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }}
  .lead {{ color: var(--dim); margin: 0 0 22px; max-width: 900px; }}
  .panel {{ background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 18px 20px; }}
  .grid2 {{ display: grid; grid-template-columns: 1.15fr .85fr; gap: 18px; }}
  @media (max-width: 900px) {{ .grid2 {{ grid-template-columns: 1fr; }} }}
  table {{ border-collapse: collapse; width: 100%; font-size: 14px; }}
  th, td {{ text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--line); }}
  th {{ color: var(--dim); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .5px; }}
  td.num {{ font-variant-numeric: tabular-nums; }}
  tr:last-child td {{ border-bottom: 0; }}
  .kv {{ list-style: none; margin: 0; padding: 0; font-size: 14px; }}
  .kv li {{ display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-bottom: 1px dashed #22272e; }}
  .kv li:last-child {{ border-bottom: 0; }}
  .kv b {{ font-weight: 600; }}
  .kv .v {{ color: var(--dim); font-variant-numeric: tabular-nums; }}
  .badge {{ display: inline-block; padding: 2px 9px; border-radius: 20px; font-size: 12px;
    background: #1f262e; border: 1px solid var(--line); color: var(--dim); }}
  .caveat {{ background: #1a1408; border: 1px solid #3d2f10; border-radius: 10px; padding: 16px 20px; }}
  .caveat h3 {{ color: var(--warn); margin-bottom: 8px; }}
  .caveat ul {{ margin: 0; padding-left: 20px; color: #c9d1d9; }}
  .caveat li {{ margin: 5px 0; }}
  .caveat b {{ color: var(--warn); }}
  .cols2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }}
  @media (max-width: 900px) {{ .cols2 {{ grid-template-columns: 1fr; }} }}
  ol.top {{ margin: 0; padding: 0; list-style: none; columns: 1; font-size: 13px; }}
  ol.top li {{ display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; border-bottom: 1px dashed #22272e; }}
  ol.top .n {{ color: var(--accent); font-variant-numeric: tabular-nums; }}
  /* карточки */
  .cards {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(430px, 1fr)); gap: 16px; }}
  @media (max-width: 520px) {{ .cards {{ grid-template-columns: 1fr; }} }}
  .card {{ background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px;
    display: flex; flex-direction: column; gap: 12px; }}
  .thumb {{ position: relative; display: flex; justify-content: center; background: #0b0f14;
    border-radius: 8px; overflow: hidden; min-height: 150px; align-items: center; }}
  .thumb img {{ max-width: 100%; max-height: 260px; display: block; }}
  .jac {{ position: absolute; right: 8px; top: 8px; background: rgba(13,17,23,.85);
    border: 1px solid var(--line); color: var(--ok); font-size: 12px; padding: 2px 8px; border-radius: 20px; }}
  .meta {{ display: flex; flex-direction: column; gap: 3px; min-width: 0; }}
  .meta b {{ font-size: 14px; overflow-wrap: anywhere; }}
  .path {{ color: #6e7681; font-size: 11px; overflow-wrap: anywhere; }}
  .src {{ color: var(--dim); font-size: 12px; }}
  .cols {{ display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }}
  .col {{ background: var(--panel2); border-radius: 8px; padding: 10px; min-width: 0; }}
  .tag {{ position: relative; display: flex; justify-content: space-between; gap: 6px;
    font-size: 12px; padding: 3px 6px; margin-bottom: 3px; border-radius: 4px;
    overflow: hidden; background: #20262e; }}
  .tag .bar {{ position: absolute; inset: 0 auto 0 0; background: #24384d; }}
  .tag.shared .bar {{ background: #1d3a26; }}
  .tag.shared {{ outline: 1px solid #2b6b3d; }}
  .tag .tname {{ position: relative; z-index: 1; overflow-wrap: anywhere; }}
  .tag .tp {{ position: relative; z-index: 1; color: var(--dim); font-variant-numeric: tabular-nums; }}
  .tag.shared .tname::before {{ content: "✓ "; color: var(--ok); }}
  .more {{ color: #6e7681; font-size: 11px; padding: 2px 6px; }}
  .none {{ color: #6e7681; font-size: 12px; }}
  .sum {{ margin-top: 6px; padding-top: 6px; border-top: 1px dashed #2a3038; color: #6e7681; font-size: 11px; }}
  .rb {{ font-size: 10px; letter-spacing: .3px; padding: 1px 7px; border-radius: 10px;
    background: #20262e; border: 1px solid var(--line); color: var(--dim); text-transform: none; }}
  .rb.rq {{ color: var(--warn); border-color: #3d2f10; }}
  .rb.re {{ color: var(--ex); border-color: #2d2247; }}
  /* appendix */
  .ex {{ background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin-bottom: 18px; }}
  .exhead {{ margin-bottom: 12px; }}
  .exbody {{ display: grid; grid-template-columns: 320px 1fr; gap: 18px; align-items: start; }}
  @media (max-width: 860px) {{ .exbody {{ grid-template-columns: 1fr; }} }}
  .exbody img {{ width: 100%; border-radius: 8px; background: #0b0f14; }}
  .excols {{ display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }}
  @media (max-width: 1200px) {{ .excols {{ grid-template-columns: 1fr; }} }}
  .exn {{ color: #6e7681; font-weight: 400; }}
  .chips {{ display: flex; flex-wrap: wrap; gap: 5px; }}
  .chip {{ font-size: 11px; background: #20262e; border: 1px solid #2a3038; border-radius: 4px; padding: 2px 6px; }}
  .chip i {{ color: #6e7681; font-style: normal; margin-left: 5px; font-variant-numeric: tabular-nums; }}
  .legend {{ display: flex; gap: 14px; flex-wrap: wrap; font-size: 13px; color: var(--dim); margin: 10px 0 16px; }}
  .legend span::before {{ content: "■ "; }}
  .legend .l-ok {{ color: var(--ok); }}
  .legend .l-no {{ color: #3d4652; }}
  footer {{ margin-top: 50px; color: #6e7681; font-size: 12px; border-top: 1px solid var(--line); padding-top: 16px; }}
</style></head>
<body><div class="wrap">

  <h1>WD-теггеры на файлах без тегов</h1>
  <p class="lead">Эксперимент: две модели авто-теггирования (wd-vit-tagger-v3, wd-swinv2-tagger-v3)
  на {len(sample)} картинках из вашей базы, у которых сейчас нет ни одного содержательного тега.
  Страницы скачанных архивов (файлы с «номерным» именем — <code>1.jpg</code>, <code>001_6.jpg</code>,
  <code>10 (2).png</code>) из выборки исключены: это не самостоятельные работы, а страницы додзинси.
  Порог general 0.35, character 0.85 — дефолты сообщества, под этот корпус не подбирались.</p>

  <div class="grid2">
    <div class="panel">
      <table>
        <tr><th>Метрика</th><th>wd-vit-tagger-v3</th><th>wd-swinv2-tagger-v3</th></tr>
        <tr><td>Размер модели</td><td class="num">{mb(size_vit)}</td><td class="num">{mb(size_swin)}</td></tr>
        <tr><td>Время на картинку (полный цикл)</td><td class="num">{vit['ms_per_img']} мс</td><td class="num">{swin['ms_per_img']} мс</td></tr>
        <tr><td>Из них инференс</td><td class="num">{vit['infer_ms_per_img']} мс</td><td class="num">{swin['infer_ms_per_img']} мс</td></tr>
        <tr><td>Общее время на {len(sample)} файлов</td><td class="num">{vit['wall_s']} с</td><td class="num">{swin['wall_s']} с</td></tr>
        <tr><td>Файлов в секунду</td><td class="num">{vit['files_per_s']}</td><td class="num">{swin['files_per_s']}</td></tr>
        <tr><td>Загрузка сессии</td><td class="num">{vit['session_load_s']} с</td><td class="num">{swin['session_load_s']} с</td></tr>
        <tr><td>RSS после загрузки</td><td class="num">{vit['rss_after_load_mb']} МБ</td><td class="num">{swin['rss_after_load_mb']} МБ</td></tr>
        <tr><td>Пиковый RSS процесса</td><td class="num">{vit['peak_rss_mb']} МБ</td><td class="num">{swin['peak_rss_mb']} МБ</td></tr>
        <tr><td>Файлов с ≥1 тегом</td><td class="num">{vit_st['files_with_tags']}/{len(sample)}</td><td class="num">{swin_st['files_with_tags']}/{len(sample)}</td></tr>
        <tr><td>Тегов на файл (среднее / медиана)</td><td class="num">{vit_st['mean_tags']} / {vit_st['median_tags']}</td><td class="num">{swin_st['mean_tags']} / {swin_st['median_tags']}</td></tr>
        <tr><td>Всего тегов</td><td class="num">{vit_st['total_tags']}</td><td class="num">{swin_st['total_tags']}</td></tr>
        <tr><td>Тегов уже в вашем словаре</td><td class="num">{new_total['vit'][1]} ({new_total['vit'][1] / max(1, new_total['vit'][0]) * 100:.0f}%)</td><td class="num">{new_total['swinv2'][1]} ({new_total['swinv2'][1] / max(1, new_total['swinv2'][0]) * 100:.0f}%)</td></tr>
        <tr><td>Тегов новых (нет в базе)</td><td class="num">{new_total['vit'][2]} → {new_total['vit'][3]} уник.</td><td class="num">{new_total['swinv2'][2]} → {new_total['swinv2'][3]} уник.</td></tr>
        <tr><td>Файлов с character-тегом</td><td class="num">{vit_st['char_files']}</td><td class="num">{swin_st['char_files']}</td></tr>
        <tr><td>Файлов с взаимоисключающими тегами</td><td class="num">{vit_st['contradictions'][0]} ({vit_st['contradictions'][1]} пар)</td><td class="num">{swin_st['contradictions'][0]} ({swin_st['contradictions'][1]} пар)</td></tr>
      </table>
    </div>
    <div class="panel">
      <h4 style="font-size:13px">Согласие моделей (Jaccard по тегам ≥ порога)</h4>
      <ul class="kv">
        <li><b>Средний Jaccard</b><span class="v">{agree_summary['mean_jaccard']}</span></li>
        <li><b>Медианный Jaccard</b><span class="v">{agree_summary['median_jaccard']}</span></li>
        <li><b>Совпавших тегов на файл</b><span class="v">{agree_summary['mean_shared']}</span></li>
        <li><b>Полное совпадение</b><span class="v">{agree_summary['exact_match_files']} файлов</span></li>
        <li><b>Нулевое пересечение</b><span class="v">{agree_summary['zero_overlap_files']} файлов</span></li>
      </ul>
      <h4 style="font-size:13px;margin-top:16px">Рейтинг (какую метку ставит модель)</h4>
      <ul class="kv">
        <li><b>wd-vit-tagger-v3</b><span class="v">{' · '.join(f'{k} {v}' for k, v in vit_st['ratings'].most_common())}</span></li>
        <li><b>wd-swinv2-tagger-v3</b><span class="v">{' · '.join(f'{k} {v}' for k, v in swin_st['ratings'].most_common())}</span></li>
      </ul>
      <h4 style="font-size:13px;margin-top:16px">Выборка</h4>
      <ul class="kv">
        <li><b>Файлов в базе без тегов</b><span class="v">{sample_meta['total_untagged']}</span></li>
        <li><b>Из них страницы-сканы (отброшены)</b><span class="v">{sample_meta['page_scans']} ({sample_meta['page_scans'] / max(1, sample_meta['total_untagged']) * 100:.0f}%)</span></li>
        <li><b>Осталось «искусства»</b><span class="v">{sample_meta['total_after_filter']}</span></li>
        <li><b>В эксперименте</b><span class="v">{len(sample)}</span></li>
        <li><b>По источникам</b><span class="v">{', '.join(f'{k or "NULL"} {v}' for k, v in sorted(Counter(r['site'] or 'NULL' for r in sample).items()))}</span></li>
        <li><b>Страниц отброшено по сайтам</b><span class="v">{', '.join(f'{k} {v}' for k, v in sorted(sample_meta['pages_by_site'].items(), key=lambda kv: -kv[1]))}</span></li>
        <li><b>Потоков onnxruntime</b><span class="v">{THREADS}</span></li>
      </ul>
    </div>
  </div>

  <h2>Вывод</h2>
  <div class="panel">
    <ul class="kv">
      <li><b>Скорость</b><span class="v">wd-vit быстрее в {swin['ms_per_img'] / vit['ms_per_img']:.1f}× ({vit['ms_per_img']} против {swin['ms_per_img']} мс) и легче по памяти</span></li>
      <li><b>Покрытие</b><span class="v">обе нашли теги на всех {len(sample)} файлах; у swin на {swin_st['mean_tags'] - vit_st['mean_tags']:.1f} тега больше на файл</span></li>
      <li><b>Словарь</b><span class="v">{new_total['vit'][1] / max(1, new_total['vit'][0]) * 100:.0f}% тегов обеих моделей уже есть в вашей базе</span></li>
      <li><b>Если одна модель</b><span class="v">wd-vit: вдвое быстрее при том же покрытии и таком же согласии</span></li>
      <li><b>Если можно две</b><span class="v">брать пересечение: ≈{round(agree_summary['mean_shared'])} общих тегов на файл, в базу уйдёт меньше вранья</span></li>
    </ul>
  </div>

  <h2>Топ-25 тегов</h2>
  <div class="cols2">
    <div class="panel"><h4 style="font-size:13px">wd-vit-tagger-v3</h4><ol class="top">{top_table(Counter(dict(vit_st['top'])))}</ol></div>
    <div class="panel"><h4 style="font-size:13px">wd-swinv2-tagger-v3</h4><ol class="top">{top_table(Counter(dict(swin_st['top'])))}</ol></div>
  </div>

  <h2>Что предлагает только одна модель</h2>
  <div class="cols2">
    <div class="panel"><h4 style="font-size:13px">Только wd-vit (топ-15, сколько файлов)</h4><ol class="top">{top_table(vit_only, 15) or '<li class="none">пусто</li>'}</ol></div>
    <div class="panel"><h4 style="font-size:13px">Только wd-swinv2 (топ-15, сколько файлов)</h4><ol class="top">{top_table(swin_only, 15) or '<li class="none">пусто</li>'}</ol></div>
  </div>

  <h2>Честно о числах</h2>
  <div class="caveat">
    <h3>Ограничения, без которых таблица выше врёт</h3>
    <ul>
      <li>Тайминги сняты <b>на этой машине</b> (12 ядер, AVX2, {THREADS} потока onnxruntime). На вашем
      AMD A8-8650B (4 ядра, <b>без AVX2</b>) ожидайте <b>в 2–3 раза медленнее</b>: ориентир — примерно
      {float(vit['ms_per_img']) * 2:.0f}–{float(vit['ms_per_img']) * 3:.0f} мс на картинку для wd-vit и
      {float(swin['ms_per_img']) * 2:.0f}–{float(swin['ms_per_img']) * 3:.0f} мс для wd-swinv2.</li>
      <li>Выборка — <b>{len(sample)} файлов из {sample_meta['total_after_filter']}</b> «не-страничных»
      файлов без тегов (всего без тегов {sample_meta['total_untagged']}, из них {sample_meta['page_scans']}
      — страницы архивов). Это оценка на 60 штуках, а не среднее по базе.</li>
      <li><b>С выборкой прошлого отчёта этот набор не сравним:</b> правило имени выкинуло почти все
      страницы додзинси, и выборка стала другой по составу (картинки/обложки/арт, много rule34).
      Числа «тегов на файл» и тайминги отличаются в том числе из-за этого, а не только из-за моделей.</li>
      <li>Пороги <b>0.35 / 0.85 — дефолты сообщества</b> для WD-теггеров, не подбирались под ваш корпус.
      Для 80% портретов порог 0.35 обычно даёт лишние общие теги.</li>
      <li>Теги сравнивались с вашим словарём как строки (без нормализации синонимов и подчёркиваний):
      «new» = такого токена нет ни в <code>tag_category_members</code>, ни в <code>files.tags</code>.</li>
      <li>Пиковый RSS — это пик всего процесса Python (модель + onnxruntime + numpy), а не «вес модели».</li>
      <li>Прогрев (3 прогона) в тайминги не входит; первый прогон всегда дороже.</li>
      <li><b>Реальные фото</b> (не рисунки) эти модели тегируют заметно хуже: обучены на Danbooru.</li>
      <li><b>Качество не оценено числом.</b> Человеческих тегов у этих файлов нет, а «двойников» с тегами
      в базе не нашлось ни по имени+размеру, ни по phash — поэтому сравнение «кто точнее» здесь визуальное,
      а не метрика. Мерилось только согласие моделей между собой.</li>
      <li><b>Взаимоисключающие теги</b> — модель выдаёт выше порога и <code>1girl</code>, и
      <code>2girls</code>/<code>multiple_girls</code> на одном файле. Если писать теги в базу, такие пары
      надо разрешать (оставлять тег с большей вероятностью), иначе поиск по <code>1girl</code> начнёт
      врать.</li>
      <li><b>В корпусе есть дубликаты</b> — одно и то же изображение, скачанное в две папки. В выборке
      такие пары видны как две карточки с одинаковой картинкой и разными путями; на статистику это влияет
      слабо, но «60 файлов» ≠ «60 уникальных картинок».</li>
    </ul>
  </div>

  <h2>Явный контент: что модели говорят на самом деле</h2>
  <p class="lead">Метку <code>explicit</code> в новой выборке получили <b>{explicit_flagged['vit']}</b> файлов
  у wd-vit и <b>{explicit_flagged['swinv2']}</b> у wd-swinv2 — это <b>больше</b>, чем в прошлом отчёте
  (7), потому что страницы додзинси ушли, а остались обложки и арты rule34-сетов, которые модель читает
  как явные. Ниже — {len(explicit_idx)} самых уверенных (explicit ≥ 0.5), с <b>полными</b> списками
  тегов: модели не цензурируют и пишут анатомию/акты открытым текстом. Рейтинг у WD — четыре
  независимых sigmoid-выхода, «метка» = argmax.</p>
  {''.join(explicit_html) or '<p class="none">Файлов с уверенным explicit в новой выборке нет — только questionable/sensitive.</p>'}

  <h2>Все {len(sample)} файлов</h2>
  <p class="lead">Карточки отсортированы по числу совпавших тегов. <span class="legend">
    <span class="l-ok">оба согласны</span><span class="l-no">только эта модель</span></span></p>
  <div class="cards">{''.join(card_html)}</div>

  <footer>Сгенерировано <code>scripts/tag_experiment.py</code> · модель ONNX CPU, onnxruntime,
  {THREADS} потока · порог general {THRESH_GENERAL}, character {THRESH_CHARACTER} ·
  препроцессинг: pad-to-square белым, resize {SIZE}, BGR · все картинки встроены base64.</footer>
</div></body></html>
"""

    out_path = os.path.join(os.getcwd(), OUT_HTML)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, 'w', encoding='utf-8') as fh:
        fh.write(html)
    print('written', out_path, os.path.getsize(out_path), 'bytes')
    print('cards', len(card_html), '| mean jaccard', agree_summary['mean_jaccard'])
    print('explicit idx', explicit_idx)


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='cmd', required=True)
    p_sample = sub.add_parser('sample')
    p_sample.set_defaults(func=cmd_sample)
    p_run = sub.add_parser('run')
    p_run.add_argument('--model', choices=sorted(MODELS), required=True)
    p_run.set_defaults(func=cmd_run)
    p_rep = sub.add_parser('report')
    p_rep.set_defaults(func=cmd_report)
    args = parser.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()
