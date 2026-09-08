/**
 * Shared tag parsing/escaping helpers (P6).
 * Null-safe variants — canonical home. Import from here, never duplicate.
 */

export function parseTags(str: string): string[] {
  if (!str || !str.trim()) return []
  return str.split(',').map(t => t.trim()).filter(Boolean)
}

export function esc(str: string): string {
  if (!str) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
}
