/**
 * Разворотная раскладка комикса (D2).
 *
 * Правила: первая страница (индекс 0) — обложка, всегда отдельно; дальше
 * страницы группируются парами (1,2), (3,4), …; последняя страница
 * остаётся отдельно, если её 0-based индекс нечётный (пара не собралась).
 *
 *   buildSpreadLayout(5) → [[0], [1,2], [3,4]]
 *   buildSpreadLayout(6) → [[0], [1,2], [3,4], [5]]
 *
 * Возвращает группы 0-based индексов страниц — чистая функция, покрыта
 * unit-тестами (см. src/__tests__/ComicViewerSpread.test.ts).
 */
export function buildSpreadLayout(n: number): number[][] {
  if (n <= 0) return []
  const groups: number[][] = [[0]]
  for (let i = 1; i < n; i += 2) {
    groups.push(i + 1 < n ? [i, i + 1] : [i])
  }
  return groups
}
