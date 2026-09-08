/**
 * Shared color/tag-chip helpers (P6).
 * Canonical home for category colors + chip styling. All bundles import
 * from here — never duplicate inline.
 */

export const CATEGORY_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  translator: '#ff8800',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

export const CATEGORY_LABELS: Record<string, string> = {
  artist: 'Artist',
  character: 'Character',
  copyright: 'Copyright',
  translator: 'Translator',
  general: 'General',
  meta: 'Meta',
  language: 'Language',
  category: 'Category',
  uncategorized: 'Uncategorized',
}

/**
 * Convert a hex color to rgba with the given alpha.
 * Tolerant: 3-digit hex, missing '#', invalid input falls back to gray.
 */
export const FALLBACK_CAT_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  translator: '#ff8800',
  general: '#cccccc',
  meta: '#999999',
  language: '#aa66cc',
  category: '#ffaa00',
  uncategorized: '#666666',
}

export function chipBg(hex: string, alpha: number): string {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return `rgba(128,128,128,${alpha})`
  const num = parseInt(h, 16)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r},${g},${b},${alpha})`
}

/** Alias kept for Lightbox-era call sites. */
export function hexToRgba(hex: string, alpha: number): string {
  return chipBg(hex, alpha)
}

/**
 * Inline style for a colored tag chip: category text color + translucent
 * bg/border derived from chipBg.
 */
export function chipStyle(color: string): Record<string, string> {
  return { color, background: chipBg(color, 0.15), borderColor: chipBg(color, 0.35) }
}
