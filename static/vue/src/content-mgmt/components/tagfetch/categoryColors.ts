export const CATEGORY_COLORS: Record<string, string> = {
  artist: '#ff4444',
  character: '#44cc44',
  copyright: '#4488ff',
  meta: '#999',
}

export const CATEGORY_LABELS: Record<string, string> = {
  artist: 'Artist',
  character: 'Character',
  copyright: 'Copyright',
  meta: 'Meta',
}

export function chipBg(color: string | undefined): string {
  if (!color) return 'var(--surface2, rgba(255,255,255,0.06))'
  return `${color}22`
}
