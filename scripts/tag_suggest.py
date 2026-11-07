#!/usr/bin/env python3
"""Standalone booru-tag suggester on WD tagger ONNX models.

Not part of the app: no imports from ``src/``, no entry in ``pyproject.toml``.
Run it in an ephemeral environment, e.g.::

    uv run --with onnxruntime --with numpy --with pillow \\
        python scripts/tag_suggest.py --download --benchmark

Output is JSONL, one record per image::

    {"path": "...", "rating": "explicit",
     "rating_scores": {"general": 0.01, ...},
     "tags": [{"tag": "1girl", "score": 0.98, "category": "general"}]}

Tag names keep the CSV's underscores, because that is the vocabulary the live
``files.tags`` column and ``tagfetch`` already use; ``--tag-format spaces``
restores the model card's display form.

Preprocessing follows the model card's reference implementation
(``SmilingWolf/wd-tagger`` ``app.py``): compose alpha on white, pad to a square
with white, BICUBIC resize to the model's input side (448 for v3), RGB->BGR,
float32 in 0..255, NHWC.
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import json
import os
import resource
import sqlite3
import sys
import time
import urllib.request

DEFAULT_REPO = 'SmilingWolf/wd-vit-tagger-v3'
DEFAULT_CACHE = os.path.expanduser('~/.cache/mediavault-tagger')
DEFAULT_DB = os.path.expanduser('~/.local/share/MediaVault/MediaVaultDataBase.db')
DEFAULT_SETTINGS = os.path.expanduser('~/.config/MediaVault/settings.json')

# Same set as src/app/config.py:44 — a row carrying only these is "untagged".
META_TAGS = {'sound', 'animated', 'photo', 'video', 'gif'}
CATEGORY_NAMES = {0: 'general', 3: 'copyright', 4: 'character', 9: 'rating'}
RATING_ORDER = ('general', 'sensitive', 'questionable', 'explicit')
IMAGE_EXT = ('.jpg', '.jpeg', '.png', '.webp', '.bmp', '.avif')

# The model card keeps these verbatim when it renders 'spaces' form.
KAOMOJIS = {'0_0', '(o)_(o)', '+_+', '+_-', '._.', '<o>_<o>', '<|>_<|>', '=_=', '>_<', '3_3',
            '6_9', '>_o', '@_@', '^_^', 'o_o', 'u_u', 'x_x', '|_|', '||_||'}


# ── model / labels ──────────────────────────────────────────────────────────

def ensure_model(model_dir: str, repo: str) -> tuple[str, str]:
    """Download ``model.onnx`` + ``selected_tags.csv`` into ``model_dir`` once."""
    model_path = os.path.join(model_dir, 'model.onnx')
    csv_path = os.path.join(model_dir, 'selected_tags.csv')
    os.makedirs(model_dir, exist_ok=True)
    for name, dest in (('model.onnx', model_path), ('selected_tags.csv', csv_path)):
        if os.path.exists(dest) and os.path.getsize(dest) > 1024:
            continue
        url = f'https://huggingface.co/{repo}/resolve/main/{name}'
        print(f'downloading {url}', file=sys.stderr)
        tmp = dest + '.part'
        with urllib.request.urlopen(url, timeout=120) as resp, open(tmp, 'wb') as f:
            while chunk := resp.read(1 << 20):
                f.write(chunk)
        os.replace(tmp, dest)
        print(f'  -> {dest} ({os.path.getsize(dest) / 1e6:.0f} MB)', file=sys.stderr)
    return model_path, csv_path


def quantize_int8(model_dir: str) -> tuple[str, str]:
    """Write a dynamic-int8 copy next to the fp32 model; ~4x smaller, ~1.45x faster."""
    from onnxruntime.quantization import QuantType, quantize_dynamic

    src_model = os.path.join(model_dir, 'model.onnx')
    src_csv = os.path.join(model_dir, 'selected_tags.csv')
    out_dir = model_dir.rstrip('/') + '-int8'
    os.makedirs(out_dir, exist_ok=True)
    model_path = os.path.join(out_dir, 'model.onnx')
    csv_path = os.path.join(out_dir, 'selected_tags.csv')
    if not (os.path.exists(model_path) and os.path.getsize(model_path) > 1024):
        print(f'quantizing -> {model_path}', file=sys.stderr)
        t0 = time.perf_counter()
        quantize_dynamic(src_model, model_path, weight_type=QuantType.QInt8)
        print(f'  {os.path.getsize(model_path) / 1e6:.0f} MB in {time.perf_counter() - t0:.1f}s',
              file=sys.stderr)
    if not os.path.exists(csv_path):
        with open(src_csv, 'rb') as fsrc, open(csv_path, 'wb') as fdst:
            fdst.write(fsrc.read())
    return model_path, csv_path


def load_labels(csv_path: str, tag_format: str) -> tuple[list[str], list[int], dict[int, str]]:
    names: list[str] = []
    categories: list[int] = []
    with open(csv_path, newline='') as f:
        for row in csv.DictReader(f):
            name = row['name']
            if tag_format == 'spaces' and name not in KAOMOJIS:
                name = name.replace('_', ' ')
            names.append(name)
            categories.append(int(row['category']))
    index_of = {idx: CATEGORY_NAMES.get(cat, 'general') for idx, cat in enumerate(categories)}
    return names, categories, index_of


def make_session(model_path: str, threads: int):
    import onnxruntime as ort

    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return ort.InferenceSession(model_path, so, providers=['CPUExecutionProvider'])


# ── preprocessing (model card reference path) ───────────────────────────────

def prepare_image(path: str, target: int):
    import numpy as np
    from PIL import Image

    with Image.open(path) as raw:
        img = raw.convert('RGBA')
    canvas = Image.new('RGBA', img.size, (255, 255, 255, 255))
    canvas.alpha_composite(img)
    img = canvas.convert('RGB')

    max_dim = max(img.size)
    pad_left = (max_dim - img.size[0]) // 2
    pad_top = (max_dim - img.size[1]) // 2
    padded = Image.new('RGB', (max_dim, max_dim), (255, 255, 255))
    padded.paste(img, (pad_left, pad_top))
    if max_dim != target:
        padded = padded.resize((target, target), Image.BICUBIC)

    arr = np.asarray(padded, dtype=np.float32)[:, :, ::-1]  # RGB -> BGR
    return np.expand_dims(arr, axis=0)


def predict(session, arr, names, index_of, thresholds, max_tags, rating_name):
    import numpy as np

    inp = session.get_inputs()[0].name
    out = session.get_outputs()[0].name
    probs = session.run([out], {inp: arr})[0][0].astype(np.float32)

    rating_scores = {}
    picked = []
    for idx, score in enumerate(probs):
        cat = index_of[idx]
        if cat == 'rating':
            rating_scores[names[idx]] = float(score)
            continue
        if float(score) >= thresholds.get(cat, thresholds['general']):
            picked.append({'tag': names[idx], 'score': round(float(score), 4), 'category': cat})

    picked.sort(key=lambda t: -t['score'])
    if max_tags:
        picked = picked[:max_tags]
    rating = rating_name or (max(rating_scores, key=rating_scores.get) if rating_scores else 'unknown')
    return {'rating': rating, 'rating_scores': {k: round(v, 4) for k, v in rating_scores.items()},
            'tags': picked}


# ── input selection ────────────────────────────────────────────────────────

def resolve_media_dir(cli_value: str | None) -> str:
    if cli_value:
        return os.path.abspath(cli_value)
    try:
        with open(DEFAULT_SETTINGS) as f:
            configured = json.load(f).get('media_dir') or ''
    except (OSError, json.JSONDecodeError):
        configured = ''
    if not configured:
        sys.exit('no --media-dir given and settings.json has no media_dir')
    return os.path.abspath(configured)


def _strip_meta_expr(col: str) -> str:
    expr = col
    for _ in range(2):  # twice: ',photo,photo,' needs two passes to fully collapse
        for tag in sorted(META_TAGS):
            expr = f"replace({expr}, ',{tag},', ',')"
    return f"trim({expr}, ',')"


def paths_from_db(args) -> list[str]:
    db = os.path.expanduser(args.db)
    if not os.path.exists(db):
        sys.exit(f'DB not found: {db}')
    media_dir = resolve_media_dir(args.media_dir)
    order = {'mtime': 'mtime DESC', 'name': 'name ASC', 'random': 'RANDOM()'}[args.order]

    sql = "SELECT path FROM files WHERE type='image' AND COALESCE(path,'') <> ''"
    params: list[str] = []
    if args.untagged_only:
        wrapped = "',' || COALESCE(tags,'') || ','"
        sql += f" AND {_strip_meta_expr(wrapped)} = ''"
    if args.match_tags:
        terms = [t.strip() for t in args.match_tags.split(',') if t.strip()]
        sql += ' AND (' + ' OR '.join("tags LIKE ?" for _ in terms) + ')'
        params.extend(f'%{t}%' for t in terms)
    sql += f' ORDER BY {order}'

    conn = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
    try:
        rows = conn.execute(sql, params).fetchall()
    finally:
        conn.close()

    wanted = len(rows) if not args.limit else min(args.limit, len(rows))
    out: list[str] = []
    for (rel,) in rows:
        full = rel if os.path.isabs(rel) else os.path.join(media_dir, rel)
        if os.path.exists(full):
            out.append(full)
            if len(out) >= wanted:
                break
    if len(out) < wanted:
        print(f'warning: only {len(out)} of {wanted} DB rows exist on disk', file=sys.stderr)
    return out


def iter_inputs(paths: list[str]) -> list[str]:
    found: list[str] = []
    for p in paths:
        p = os.path.abspath(os.path.expanduser(p))
        if os.path.isdir(p):
            for root, _dirs, files in os.walk(p):
                found.extend(os.path.join(root, f) for f in sorted(files)
                             if f.lower().endswith(IMAGE_EXT))
        elif os.path.isfile(p):
            found.append(p)
        else:
            print(f'skip (missing): {p}', file=sys.stderr)
    return found


# ── benchmark ──────────────────────────────────────────────────────────────

def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0  # Linux: KiB


def benchmark(args, model_path, names, index_of, targets: list[str], target: int) -> None:
    t0 = time.perf_counter()
    session = make_session(model_path, args.threads)
    print(f'# model load: {(time.perf_counter() - t0) * 1000:.0f} ms', file=sys.stderr)
    print(f'{"threads":>7} {"ms/img":>8} {"prep":>7} {"infer":>7} {"img/s":>7} {"peakRSS":>8}',
          file=sys.stderr)
    for threads in args.benchmark_threads:
        sess = session if threads == args.threads else make_session(model_path, threads)
        predict(sess, prepare_image(targets[0], target), names, index_of,
                {'general': 0.35, 'character': 0.85}, 0, None)  # warmup
        prep_ms = infer_ms = 0.0
        for path in targets:
            t = time.perf_counter()
            arr = prepare_image(path, target)
            t1 = time.perf_counter()
            predict(sess, arr, names, index_of, {'general': 0.35, 'character': 0.85}, 0, None)
            t2 = time.perf_counter()
            prep_ms += (t1 - t) * 1000
            infer_ms += (t2 - t1) * 1000
        n = len(targets)
        total = prep_ms + infer_ms
        print(f'{threads:>7} {total / n:>8.1f} {prep_ms / n:>7.1f} {infer_ms / n:>7.1f} '
              f'{1000 * n / total:>7.2f} {peak_rss_mb():>7.0f}M', file=sys.stderr)


# ── main ───────────────────────────────────────────────────────────────────

def parse_thresholds(spec: str) -> dict[str, float]:
    out: dict[str, float] = {'general': 0.35, 'character': 0.85, 'copyright': 0.85}
    for part in spec.split(','):
        if not part.strip():
            continue
        key, _, val = part.partition('=')
        out[key.strip()] = float(val)
    return out


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description='Suggest booru tags for local images (WD tagger ONNX).')
    p.add_argument('images', nargs='*', help='image files and/or directories')
    p.add_argument('--repo', default=DEFAULT_REPO, help='Hugging Face repo id')
    p.add_argument('--model-dir', default='', help='cache dir (default: per-repo under ~/.cache)')
    p.add_argument('--download', action='store_true', help='fetch model.onnx + selected_tags.csv if absent')
    p.add_argument('--quantize', action='store_true',
                   help='use//build a dynamic-int8 copy in <model-dir>-int8 (needs the onnx package)')
    p.add_argument('--from-db', action='store_true', help='pick images from the MediaVault files table')
    p.add_argument('--db', default=DEFAULT_DB)
    p.add_argument('--media-dir', default='', help='root that DB-relative paths resolve against')
    p.add_argument('--untagged-only', action='store_true', help='only rows with no non-meta tag')
    p.add_argument('--match-tags', default='', help='only rows whose tags contain any of these (CSV)')
    p.add_argument('--order', default='mtime', choices=['mtime', 'name', 'random'])
    p.add_argument('--limit', type=int, default=0, help='max files (0 = all)')
    p.add_argument('--threads', type=int, default=4, help='intra-op threads (default 4 = A8 core count)')
    p.add_argument('--threshold', default='general=0.35,character=0.85',
                   help='per-category cutoffs, e.g. general=0.35,character=0.85')
    p.add_argument('--max-tags', type=int, default=0, help='cap emitted tags per image (0 = no cap)')
    p.add_argument('--tag-format', default='underscore', choices=['underscore', 'spaces'])
    p.add_argument('--rating', default='', help="force a rating label instead of argmax")
    p.add_argument('--output', default='', help='JSONL file (default: stdout)')
    p.add_argument('--benchmark', action='store_true', help='report ms/img + thread scaling (stderr)')
    p.add_argument('--benchmark-threads', default='1,2,4', help='thread counts to sweep')
    return p


def main() -> int:
    args = build_parser().parse_args()
    args.benchmark_threads = [int(x) for x in args.benchmark_threads.split(',') if x.strip()]
    thresholds = parse_thresholds(args.threshold)

    model_dir = args.model_dir or os.path.join(DEFAULT_CACHE, args.repo.replace('/', '_'))
    if args.download:
        model_path, csv_path = ensure_model(model_dir, args.repo)
    else:
        model_path = os.path.join(model_dir, 'model.onnx')
        csv_path = os.path.join(model_dir, 'selected_tags.csv')
        if not (os.path.exists(model_path) and os.path.exists(csv_path)):
            sys.exit(f'model not found in {model_dir} — rerun with --download')

    if args.quantize:
        model_path, csv_path = quantize_int8(model_dir)

    names, categories, index_of = load_labels(csv_path, args.tag_format)
    targets = paths_from_db(args) if args.from_db else iter_inputs(args.images)
    if not args.benchmark and args.limit:
        targets = targets[:args.limit]
    if not targets:
        sys.exit('no input images')

    session = make_session(model_path, args.threads)
    target = int(session.get_inputs()[0].shape[1])

    if args.benchmark:
        benchmark(args, model_path, names, index_of, targets[:max(1, min(len(targets), 12))], target)
        targets = targets[:args.limit] if args.limit else targets
        if not targets:
            return 0

    started = time.perf_counter()
    done = 0
    with contextlib.ExitStack() as stack:
        sink = stack.enter_context(open(args.output, 'w')) if args.output else sys.stdout
        for path in targets:
            arr = prepare_image(path, target)
            record = predict(session, arr, names, index_of, thresholds, args.max_tags,
                             args.rating or None)
            record = {'path': path, **record}
            sink.write(json.dumps(record, ensure_ascii=False) + '\n')
            done += 1
            if done % 25 == 0:
                sink.flush()
                print(f'  {done}/{len(targets)}  '
                      f'{(time.perf_counter() - started) * 1000 / done:.0f} ms/img',
                      file=sys.stderr)

    elapsed = time.perf_counter() - started
    print(f'# {done} images in {elapsed:.1f}s = {1000 * elapsed / max(done, 1):.1f} ms/img, '
          f'peak RSS {peak_rss_mb():.0f} MB, threads={args.threads}', file=sys.stderr)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
