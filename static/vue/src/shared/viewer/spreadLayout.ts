/**
 * Разворотная раскладка комикса (D2, перенесена в shared/viewer в F1).
 *
 * Правила: первая страница (индекс 0) — обложка, всегда отдельно; дальше
 * страницы группируются парами (1,2), (3,4), …; последняя страница
 * остаётся отдельно, если её 0-based индекс нечётный (пара не собралась).
 *
 *   buildSpreadLayout(5) → [[0], [1,2], [3,4]]
 *   buildSpreadLayout(6) → [[0], [1,2], [3,4], [5]]
 *
 * Опциональный предикат `isSingle` (F1 — видео-страницы): страница, для
 * которой он возвращает true, НИКОГДА не попадает в пару — получает
 * собственную одиночную группу (видео-страницы рендерятся по одной, чтобы
 * не гонять два видео рядом):
 *
 *   buildSpreadLayout(5, i => i === 2) → [[0], [1], [2], [3,4]]
 *   buildSpreadLayout(5, i => i === 1) → [[0], [1], [2,3], [4]]
 *
 * Возвращает группы 0-based индексов страниц — чистая функция, покрыта
 * unit-тестами (см. src/__tests__/ComicViewerSpread.test.ts).
 */
export function buildSpreadLayout(n: number, isSingle?: (pageIdx: number) => boolean): number[][] {
  if (n <= 0) return []
  const groups: number[][] = [[0]]
  let i = 1
  while (i < n) {
    if (isSingle?.(i)) {
      groups.push([i])
      i += 1
    } else if (i + 1 < n && !isSingle?.(i + 1)) {
      groups.push([i, i + 1])
      i += 2
    } else {
      groups.push([i])
      i += 1
    }
  }
  return groups
}
