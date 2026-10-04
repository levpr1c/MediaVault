/* Разбор CSV тегов с отделением META от контентных.
 *
 * Источник истины — backend `src/app/config.py:43` (`META_TAGS`) и
 * `config.py:44` (`ASPECT_RATIO_RE`); фронтовый дубль того же правила —
 * `FlowTile.vue:56-60`.
 *
 * Зачем отдельный модуль, а не правка `orderedGalleryTags`
 * (`useLightboxBridge.ts:180`): та функция — общий источник для gen1 и 4
 * сьютов, её контракт «только split/trim» запинен тестами. Здесь НОВАЯ
 * функция рядом; `orderedGalleryTags` не тронут.
 *
 * Зачем фильтр: в живом корпусе 2728 из 2832 строк несут только META-тег
 * `photo`, то есть любая отрисовка сырого `files.tags` как чипа показывает
 * бесполезную таблетку на ~96% карточек. */

export const META: ReadonlySet<string> = new Set([
  'sound',
  'animated',
  'photo',
  'video',
  'gif',
])

/** Теги вида `16:9` — серверные авто-теги пропорций, контентными не считаются. */
const ASPECT_RATIO_RE = /^\d+:\d+$/

export function isMetaTag(tag: string): boolean {
  return META.has(tag) || ASPECT_RATIO_RE.test(tag)
}

/** Legacy-идиома разбора (Shared.parseTags / FlowTile.vue:44-48). */
function splitCsv(csv: string): string[] {
  return (csv || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}

/** Только контентные теги — их и рисуем чипами. */
export function contentTags(csv: string): string[] {
  return splitCsv(csv).filter((t) => !isMetaTag(t))
}

/** Только META-теги — по ним решается «формат/технические свойства». */
export function metaTags(csv: string): string[] {
  return splitCsv(csv).filter(isMetaTag)
}
