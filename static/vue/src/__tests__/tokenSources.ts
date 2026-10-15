import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/* Shared readers for the mediavault token-layer suites.
 *
 * NOT A SUITE: `vitest.config.ts` collects only `*.test` / `*.spec`, so a plain
 * module here is never run as tests. Extracted from `MediaVaultTokens.test.ts`,
 * which sits exactly on the 250-line ceiling and could not record the `--cat-*`
 * consumer without making room.
 *
 * WHY `node:fs` AND NOT `?raw`: `?raw` on a `.css` import returns "" under this
 * vitest + Vite setup (the CSS plugin intercepts it), so every token assertion
 * reads the stylesheet off disk via `process.cwd()`. Same receipt as
 * `MediaVaultFonts` / `MediaVaultCorners`. */

/** Honest narrowing instead of non-null: throws a legible error, returns T. */
export function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`)
  return value
}

/** Drops CSS comments, or a token would be "found" inside prose. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** A stylesheet off disk. '' on failure, so a guard fails on its own assertion. */
export function readCss(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Body of a CSS rule by exact selector, so a renamed class fails instead of
 *  matching a sibling by accident. */
export function cssBlock(source: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = source.match(new RegExp(esc + '\\s*\\{([^}]*)\\}'))
  return m ? required(m, `block ${selector}`)[1] as string : ''
}

/** Value of a custom property inside a block. null = not declared. */
export function tokenIn(block: string, name: string): string | null {
  const m = block.match(new RegExp(`(?:^|;)\\s*--${name}\\s*:([^;]*)`))
  return m ? (m[1] as string).trim() : null
}

/* ── The self-reference classifier ──────────────────────────────────────────
   A token is only genuinely ANCHORED if `:root` declares it, because a view
   reading `var(--x, fallback)` with no declaration makes the reference CYCLIC
   → guaranteed-invalid → the browser drops the whole declaration. */

export type Kind = 'fallback' | 'bare' | 'none'

/** Production sources: `__tests__` skipped, `.css` comments stripped. */
export function sourcesUnder(dir: string): Array<[string, string]> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.name === '__tests__') return []
    if (entry.isDirectory()) return sourcesUnder(path)
    if (!/\.(vue|css|ts)$/.test(entry.name)) return []
    const raw = readFileSync(path, 'utf8')
    return [[path, entry.name.endsWith('.css') ? stripComments(raw) : raw] as [string, string]]
  })
}

/** Files where `--name` is read as `var(--name, …)` / as `var(--name)`. */
export function refSites(source: ReadonlyArray<[string, string]>, name: string, withFallback: boolean): string[] {
  const re = withFallback ? new RegExp(`var\\(--${name}\\s*,`) : new RegExp(`var\\(--${name}\\s*\\)`)
  return source.filter(([, text]) => re.test(text)).map(([path]) => path)
}

export function kindOf(source: ReadonlyArray<[string, string]>, name: string): Kind {
  if (refSites(source, name, true).length > 0) return 'fallback'
  return refSites(source, name, false).length > 0 ? 'bare' : 'none'
}