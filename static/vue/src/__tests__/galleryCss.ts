/**
 * Shared stylesheet readers for the ported gallery guards.
 *
 * NOT A SUITE: `vitest.config.ts` collects only `*.test` / `*.spec`, so a plain
 * module here is never run as tests. Extracted for the same reason
 * `tokenSources.ts` exists — the guard suites are at the project's 250-line
 * ceiling and every one of them needs the same two functions.
 *
 * ── WHY `node:fs` AND NOT `?raw` ──────────────────────────────────────────────
 * `vitest.config.ts` here does NOT enable `css: true`, and Vite's CSS plugin
 * intercepts `?raw` on a `.css` import, so `import css from './X.css?raw'`
 * yields an EMPTY STRING under this setup — a green assertion of nothing. The
 * mockup's specs used that form because the mockup's vitest config served it;
 * here every sheet is read off disk instead. The same receipt is already
 * recorded in `tokenSources.ts`, `MediaVaultCorners.test.ts` and
 * `GalleryPortTokensAndBackground.test.ts`.
 *
 * `@types/node` IS installed in this build, so `node:fs` imports pass `vue-tsc`.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The ported gallery's component directory — `views/gallery/ui/`. */
export const UI_DIR = join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'ui')

/** The ported gallery's pure layer — `views/gallery/core/`. */
export const CORE_DIR = join(import.meta.dirname, '..', 'mediavault', 'views', 'gallery', 'core')

/** A file from `ui/` as text. `''` on failure, so a guard fails on its own assertion. */
export function readUi(file: string): string {
  try {
    return readFileSync(join(UI_DIR, file), 'utf8')
  } catch {
    return ''
  }
}

/** Every `.vue` / `.css` file `ui/` actually ships, as `{ name: source }`. */
export function readUiDir(): Map<string, string> {
  const names = readdirUi()
  return new Map(names.map((name) => [name, readUi(name)]))
}

function readdirUi(): string[] {
  try {
    return readdirSync(UI_DIR).filter((f) => f.endsWith('.vue') || f.endsWith('.css'))
  } catch {
    return []
  }
}

/**
 * Block comments removed WHOLESALE.
 *
 * This project's prose carries `{` and `}` inside CSS comments, so any rule
 * parser that scans raw text desynchronises on them and silently returns the
 * wrong rule. Stripping first is what makes `cssBlock` trustworthy, and it is
 * also what lets an ABSENCE assertion (`not.toContain`) be about code: prose
 * quotes the code it explains, so an absence check over raw source finds the
 * thing it forbids in the sentence explaining its removal.
 */
export function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Same, for SFCs: `/* *\/` blocks plus whole-line `//` runs. */
export function stripSfcComments(src: string): string {
  return stripComments(src).replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Body of the rule whose selector list is EXACTLY `selector`, so
 * `.gv-sidebar:not(...) .gv-panel` is never mistaken for `.gv-panel`.
 *
 * Escapes the selector, requires the literal `{` right after optional
 * whitespace, and takes everything up to the first `}` — which is safe only on
 * comment-stripped source, because a nested at-rule inside the matched rule
 * would end the match early. Callers that need at-rule bodies use
 * `atRuleBody`.
 */
export function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`${esc}\\s*\\{([^}]*)\\}`).exec(stripComments(source))
  return m?.[1] ?? ''
}

/** Body of an at-rule with BRACE BALANCING, so a nested block cannot end it early. */
export function atRuleBody(source: string, prelude: string): string {
  const clean = stripComments(source)
  const start = clean.indexOf(prelude)
  if (start < 0) return ''
  const open = clean.indexOf('{', start)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < clean.length; i += 1) {
    if (clean[i] === '{') depth += 1
    else if (clean[i] === '}' && --depth === 0) return clean.slice(open + 1, i)
  }
  return ''
}

/** One declaration's value, whitespace-collapsed, or `null` when not declared. */
export function declaration(rule: string, property: string): string | null {
  const m = new RegExp(`(?:^|[;{}\\s])${property}\\s*:\\s*([^;]+)`).exec(rule)
  return m === null ? null : (m[1] as string).replace(/\s+/g, ' ').trim()
}
