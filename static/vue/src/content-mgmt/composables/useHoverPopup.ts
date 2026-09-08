import { ref, type Ref } from 'vue'

const POPUP_H = 165
const POPUP_MARGIN = 8

/**
 * Hover popup over file rows (TagFetchManualView).
 * Extracted from content-mgmt/views/TagFetchManualView.vue verbatim.
 */
export function useHoverPopup(hostRef: Ref<HTMLElement | null>) {
  const hoverName = ref('')
  const hoverPath = ref('')
  const hoverTop = ref(8)

  function hideHover(): void {
    hoverPath.value = ''
    hoverName.value = ''
  }

  function onHover(path: string, name: string, rowEl?: HTMLElement): void {
    if (!path) {
      hideHover()
      return
    }
    hoverPath.value = path
    hoverName.value = name
    const host = hostRef.value
    if (rowEl && host) {
      // Visual position of the row within .tfm-left (accounts for list scroll).
      const rowTop = rowEl.getBoundingClientRect().top - host.getBoundingClientRect().top
      const maxTop = Math.max(POPUP_MARGIN, host.clientHeight - POPUP_H - POPUP_MARGIN)
      hoverTop.value = Math.min(Math.max(rowTop, POPUP_MARGIN), maxTop)
    }
  }

  /** Scroll does not bubble — capture-phase listener catches inner list scrolls. */
  function onDocScroll(ev: Event): void {
    if (ev.target instanceof Node && hostRef.value?.contains(ev.target)) hideHover()
  }

  return { hoverName, hoverPath, hoverTop, hideHover, onHover, onDocScroll }
}
