# `scripts/tag_suggest.py` — local booru tagger (experiment)

Throwaway probe, **not wired into the app**. It loads a SmilingWolf WD tagger
(ONNX) and proposes booru tags for local images. No new dependency lands in
`pyproject.toml`; run it in an ephemeral environment:

```bash
# 20 untagged images straight from the live DB, JSONL to a file
uv run --with onnxruntime --with numpy --with pillow python scripts/tag_suggest.py \
    --download --from-db --untagged-only --limit 20 --threads 4 --output /tmp/out.jsonl

# benchmark (ms/img, 1/2/4 threads, peak RSS -> stderr)
uv run --with onnxruntime --with numpy --with pillow python scripts/tag_suggest.py \
    --download --benchmark --from-db --untagged-only --limit 16

# build the int8 copy once, then use it (~4x smaller, ~1.45x faster)
uv run --with onnxruntime --with numpy --with pillow --with onnx \
    python scripts/tag_suggest.py --download --quantize --limit 1 --from-db --untagged-only
```

DB-relative paths are resolved against `media_dir` from
`~/.config/MediaVault/settings.json` (override with `--media-dir`); the DB is
opened read-only. Tags keep underscores because that is what `files.tags` and
tagfetch already store.

## Model choice — measured, 2026-11-08

Machine: Ryzen 5 PRO 5650U (6c/12t, AVX2, 15 W). Pure inference, min of 8 reps,
448×448, one image, 4 threads. `load avg` was 6-9 from unrelated work, so these
are minimums, not averages.

| model | file size | infer @1t | @2t | @4t | peak RSS |
|---|---|---|---|---|---|
| `wd-vit-tagger-v3` fp32 | 379 MB | 1823 ms | 1051 ms | **817 ms** | 2.1 GB |
| `wd-vit-tagger-v3` int8 | **97 MB** | 1196 ms | 751 ms | **565 ms** | 0.7 GB |
| `wd-swinv2-tagger-v3` (467 MB) | 467 MB | 1840 ms | 1207 ms | 990 ms | 2.4 GB |
| `wd-v1-4-moat-tagger-v2` (326 MB) | 326 MB | 2138 ms | 1463 ms | 1177 ms | 2.5 GB |

**Chosen: `wd-vit-tagger-v3`, dynamic-int8.** It is both the fastest and the
newest/most accurate of the four; the "smallest" candidate (`moat-v2`) is the
*slowest* here, so size is not a proxy for speed. int8 keeps the top tags and
the rating intact on spot checks (5/5 files: same leading tags, same rating)
while cutting the model 3.9× and RSS 3×. End-to-end with decode
(20 images, 4 threads): **665 ms/img, 557 MB RSS**.

## A8-8650B estimate — extrapolation, not a measurement

The target has 4 Excavator cores @3.2 GHz, AVX (128-bit) + FMA3 but **no AVX2**.
The model is ~123 GFLOP/image (patch-embed 16×16 conv + ViT-B/16 GEMMs), so the
estimate can be derived from hardware limits instead of hand-waving:

* A8 peak: 32 fp32 flop/cycle (2 modules × 2×128-bit FMA) × 3.2 GHz ≈ **102 GFLOP/s**
  theoretical, ~25-40 % reachable on ViT-sized GEMMs → 26-41 GFLOP/s.
* ⇒ **≈3-4.7 s/img at 4 threads (fp32)**, i.e. **4-6× the 817 ms measured here**.
* int8 may cut that to ~2-3 s/img, but only *if* MLAS engages its int8 kernels;
  without AVX2/VNNI it can silently fall back to float paths. **Unverified.**

Treat that as an extrapolation from peak FLOPs plus this machine's efficiency,
not a measurement. It also contradicts the "0.6-1.2 s/img" expectation for the
A8 by roughly 5×. **Benchmark on the real box before designing around it** —
2832 images at 3-4.7 s/img is 2.6-3.7 h of solid CPU.

## Explicit content

Not censored, as required. On 10 random *untagged* rows: 6 `explicit`, 4
`questionable`, zero `general`/`sensitive`. Emitted tags include `sex`, `penis`,
`nipples`, `cum`, `cum_in_pussy`, `pussy`, `nude`, `uncensored`, `vaginal`.

Relevance sanity check (8 files that already carry human tags, top-20 at
threshold 0.35): mean precision 0.68, recall 0.31 — fine for a suggestion queue,
not for auto-tagging without review.

## Before wiring into tagfetch

1. On-box benchmark on the A8 (and decide whether 3-5 s/img is acceptable).
2. Runtime dependency decision: `onnxruntime` (~23 MB wheel) + `numpy` +
   `pillow` into the locked env, or a sidecar/optional extra.
3. Concurrency: one session is ~0.5-0.7 GB RSS int8; do not spawn a session per
   worker. Reuse a single session, cap at ~1 image per 2-3 s, and yield to the
   server (this is CPU-bound, unlike the current HTTP-bound tagfetch).
4. Human-in-the-loop UI: these are *suggestions*. Precision 0.68 means ~1 in 3
   wrong tags, so they must be shown for acceptance, not written silently.
5. Map to the existing vocabulary: model tags are Danbooru-style; `files.tags`
   holds the same style, but nothing here normalises case/aliases.
