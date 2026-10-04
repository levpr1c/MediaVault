import type { Ref } from 'vue'
import type { GalleryItem } from '../../stores/useGallery'

/* Чистые помощники фокуса вида. Ни DOM-состояния, ни Vue: всё, что нужно
 * решить по узлу события или по контейнеру, живёт здесь, а индексы и запись в
 * tabindex остаются во виде (у него окно-слушатель и корень).
 *
 * ИДЕНТИЧНОСТЬ — ТОЛЬКО ПО data-path. Резолвить плитку по индексу соседа
 * запрещено: группировка по колонкам убила соответствие «индекс = позиция»
 * (useLightboxBridge.ts:356-360), а порядок DOM в выровненных рядах вообще
 * равен порядку items. */

/** Контейнер с data-path, ближайший к узлу события (или сам узел). */
export function tileFrom(target: EventTarget | null, selector: string): HTMLElement | null {
  const el = target as Element | null
  const tile = el?.closest?.(selector) as HTMLElement | null
  return tile ?? null
}

/** Все контейнеры плиток под корнем, в порядке DOM. */
export function tilesIn(root: HTMLElement | null, selector: string): HTMLElement[] {
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
}

/** Плитка, которой вид владеет фокусом: не внутри стены выровненных рядов
 *  (у неё собственный roving на .gv3-hit) и не внутри колоночной сетки. */
export function isViewOwned(tile: HTMLElement): boolean {
  return tile.closest('[data-wall="justified"]') === null
}

/** Запись галереи по каноническому пути плитки. */
export function itemByPath(
  items: readonly GalleryItem[],
  path: string | null,
): GalleryItem | null {
  if (!path) return null
  return items.find((it) => it.path === path) ?? null
}

/** Клавиатура не должна перехватывать ввод в текстовых полях. */
export function isTypingTarget(e: Event): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  const tag = (t.tagName || '').toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable
}

/** Канонический путь roving-плитки стены (единственного tabindex=0) либо null.
 *  Нужен как запасной источник для Enter: после смены набора DOM плиток
 *  пересоздаётся, настоящий фокус падает на body, а пользователь всё ещё
 *  смотрит на ту же по индексу плитку — Enter должен открыть её, а не молчать. */
export function wallRovingPath(root: HTMLElement | null): string | null {
  return (
    root?.querySelector('[data-wall="justified"] [tabindex="0"]')?.getAttribute('data-path') ?? null
  )
}

/** Ввести фокус в стену выровненных рядов. Roving-фокус у неё свой, поэтому у
 *  её плиток focusables() пусто и глобальный j/k без этой точки входа умер бы
 *  вне грида. Входим на ТЕКУЩУЮ roving-плитку (единственную с tabindex=0), а не
 *  на первую/последнюю: дальше навигацией занимается стена, и вход не должен
 *  перескакивать мимо того, на чём грид уже стоит. */
export function focusWallRoving(root: HTMLElement | null): boolean {
  if (!wallRovingPath(root)) return false
  const hit = root?.querySelector<HTMLElement>('[data-wall="justified"] [tabindex="0"]')
  if (!hit) return false
  hit.focus()
  return true
}

/** Синхронизация roving-индекса с плиткой, до которой дошли DOM-фокус или
 *  указатель (W1-5 B-07): фокус не двигаем и ничего не скроллим, j/k продолжат от
 *  синхронизированного индекса — поэтому Enter не прочитает индекс, оставшийся
 *  от прежнего обхода.
 *
 *  Плитки стены выровненных рядов пропускаются: её roving-фокус ведёт она
 *  сама, и запись tabindex отсюда дала бы на стене ДВА tabindex=0. */
export function createTileFocusSync(
  focusIdx: Ref<number>,
  root: Ref<HTMLElement | null>,
  list: () => HTMLElement[],
): (tile: HTMLElement | null) => void {
  return (tile) => {
    if (!tile || tile.closest('[data-wall="justified"]') !== null) return
    const path = tile.getAttribute('data-path')
    if (!path) return
    const tiles = list()
    const idx = tiles.findIndex((el) => el.getAttribute('data-path') === path)
    if (idx < 0) return
    focusIdx.value = idx
    tiles.forEach((el, i) => el.setAttribute('tabindex', i === idx ? '0' : '-1'))
  }
}