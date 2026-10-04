import { onBeforeUnmount, onMounted } from 'vue'
import { useGallery } from '../../stores/useGallery'
import type { Ref } from 'vue'
import { attachVideoPreview } from '../../components/gallery/useLightboxBridge'

/* Старт/-teardown вида как отдельная функция. Смысл в симметрии: подписки,
 * которые onMounted открывает, обязан закрыть onBeforeUnmount, и держать их
 * в паре читается надёжнее, чем растянутый блок из двух хуков в файле, где
 * между ними живёт вся клавиатура.
 *
 * Передать сюда можно только функции вида (onGridKeydown и т.п.): сам ключевой
 * контракт — в GalleryV2View.vue, и прятать его в модуль нельзя. */

type GalleryStore = ReturnType<typeof useGallery>

export interface V2Lifecycle {
  gallery: GalleryStore
  /** Корневой узел оболочки: к нему цепляются focusin/click и hover-мост. */
  root: Ref<HTMLElement | null>
  isAllMode: Readonly<Ref<boolean>>
  resolvePerPage: () => void
  onGridKeydown: (e: KeyboardEvent) => void
  onPaletteKey: (e: KeyboardEvent) => void
  onFocusIn: (e: FocusEvent) => void
  onClick: (e: MouseEvent) => void
}

/** W4-1 hover video preview (D-G1-YES): делегированный автозапуск на ЛЕГACY
 *  плитках v2 (bridge по умолчанию целится в v1 .flow-tile, поэтому селекторы
 *  v2 едут параметром). Снос на leave + уход из вьюпорта живёт в мосте, а
 *  detach здесь закрывает размонтирование (никаких осиротевших плееров).
 *  V3Tile приносит собственный hover-слой (.gv3-hover, оригинал монтируется
 *  на mouseenter), поэтому стена в селекторы НАМЕРЕННО не входит: два
 *  превью на одну плитку мешали бы друг другу. */
const PREVIEW_SELECTORS = {
  tileSelector: '.gv2-card, .gv2-bento-card',
  stageSelector: '.gv2-ph, .gv2-bento-ph',
}

export function bootGalleryView(deps: V2Lifecycle): void {
  const { gallery, root, isAllMode, resolvePerPage } = deps
  let detachPreview: (() => void) | null = null
  let alive = true

  onMounted(async () => {
    /* Свежий монт подхватывает закладки ?layout= / ?q=, записанные ДО монта.
     * (W1-1: запрос принадлежит полю V2Sidebar — оболочка не держит копии.) */
    gallery.readFromURL()
    resolvePerPage()
    /* D-PERPAGE: ?page= honored только в постраничных режимах — All всегда
     * стартует с чанка 1 (цикл догрузки шагает page++ сам). */
    if (isAllMode.value && gallery.page !== 1) gallery.setPage(1)
    await gallery.fetchPage()
    /* Размонтировали, пока шёл await: onBeforeUnmount уже отписался, а
     * продолжение ожившего бы метода подписало бы ОКОННЫЕ слушатели уже на
     * мёртвый компонент — они остались бы жить до перезагрузки страницы и
     * накапливались бы по одной паре на каждый уход со страницы. */
    if (!alive) return
    window.addEventListener('keydown', deps.onGridKeydown)
    window.addEventListener('keydown', deps.onPaletteKey)
    /* W1-5 (B-07): DOM-фокус (обход Tab, указатель) синхронизирует roving
     * индекс — focusin и click всплывают к корню оболочки. */
    root.value?.addEventListener('focusin', deps.onFocusIn as EventListener)
    root.value?.addEventListener('click', deps.onClick as EventListener)
    if (root.value) {
      detachPreview = attachVideoPreview(root.value, () => gallery.items, PREVIEW_SELECTORS)
    }
  })

  onBeforeUnmount(() => {
    alive = false
    window.removeEventListener('keydown', deps.onGridKeydown)
    window.removeEventListener('keydown', deps.onPaletteKey)
    root.value?.removeEventListener('focusin', deps.onFocusIn as EventListener)
    root.value?.removeEventListener('click', deps.onClick as EventListener)
    detachPreview?.()
    detachPreview = null
  })
}