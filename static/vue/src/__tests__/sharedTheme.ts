/**
 * Resolves the ONE canonical theme file (`src/shared/theme/theme.css`) when
 * checking contract snapshots that assert *effective colours*, not spelling.
 *
 * Since every SPA aliases its own token names to `--th-*`, a source assertion
 * like `--accent: #64b5f6` in `mediavault/style.css` is now a two-hop read:
 * `--accent` → `var(--th-blue)` → `#64b5f6`. These helpers follow that chain
 * so the tests keep proving the same colours / contrast ratios while the
 * palette lives in exactly one file. NOT A SUITE: `vitest.config.ts` collects
 * only `*.test` / `*.spec`.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cssBlock, declaration, stripComments } from './galleryCss'

export type ThemeMode = 'dark' | 'light'

export const SHARED_THEME_CSS = readFileSync(
  join(import.meta.dirname, '..', 'shared', 'theme', 'theme.css'),
  'utf8',
)

const CLEAN_SHARED = stripComments(SHARED_THEME_CSS)

/** `:root` + (for light) `[data-theme="light"]` declarations of the canonical file. */
export function sharedBlock(mode: ThemeMode = 'dark'): string {
  return mode === 'light'
    ? `${cssBlock(CLEAN_SHARED, ':root')}\n${cssBlock(CLEAN_SHARED, '[data-theme="light"]')}`
    : cssBlock(CLEAN_SHARED, ':root')
}

/** Declaration of a `--th-*` token in the canonical file, for the given mode. */
export function sharedDeclaration(name: string, mode: ThemeMode = 'dark'): string | null {
  const light = mode === 'light' ? declaration(cssBlock(CLEAN_SHARED, '[data-theme="light"]'), name) : null
  return light ?? declaration(cssBlock(CLEAN_SHARED, ':root'), name)
}

/**
 * Replace every `var(--th-*)` in `value` with its canonical value, recursively.
 * Non-`--th-*` vars (app aliases) are left untouched — call `resolvedToken`
 * for those.
 */
export function resolveShared(value: string, mode: ThemeMode = 'dark', seen = new Set<string>()): string {
  return value.replace(/var\((--th-[a-z0-9-]+)\)/g, (_match, name: string) => {
    if (seen.has(name)) return `var(${name})`
    const raw = sharedDeclaration(name, mode)
    if (raw === null) return `var(${name})`
    return resolveShared(raw, mode, new Set([...seen, name]))
  })
}

/** Body of `selector` from `css`, with all `--th-*` references resolved. */
export function resolvedBlock(css: string, selector: string, mode: ThemeMode = 'dark'): string {
  return resolveShared(cssBlock(css, selector), mode)
}

/** One declaration's effective value (canonical `--th-*` resolved). */
export function resolvedDeclaration(
  css: string,
  selector: string,
  property: string,
  mode: ThemeMode = 'dark',
): string | null {
  const raw = declaration(cssBlock(css, selector), property)
  return raw === null ? null : resolveShared(raw, mode)
}

/** Effective hex of a custom property, following `var(--th-*)` aliases. */
export function resolvedHex(
  css: string,
  selector: string,
  name: string,
  mode: ThemeMode = 'dark',
): string {
  return resolvedDeclaration(css, selector, name, mode) ?? ''
}

/** Canonical shared CSS prepended to an app sheet — valid CSS cascade for browser fixtures. */
export function withSharedTheme(css: string): string {
  return `${SHARED_THEME_CSS}\n${css}`
}
