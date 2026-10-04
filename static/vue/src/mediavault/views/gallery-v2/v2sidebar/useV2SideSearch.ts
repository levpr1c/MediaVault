import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { GALLERY_QUERY_DEBOUNCE_MS, useGallery } from '../../../stores/useGallery'
import type { PopularTagsPayload } from './sidebarApi'

type GalleryStore = ReturnType<typeof useGallery>

/* Autocomplete (W2-1) ports v1 SearchBar.vue:72-177 logic verbatim in shape:
 * local top-10 substring scan over loaded items, fallback over the sidebar's
 * single mount GET of /api/popular_tags (W0-2 owner, module-cached: zero extra
 * network, never per-keystroke), 150ms debounce to the store, ArrowUp/Down wrap
 * + Enter pick + mousedown-fill + Esc refocus, clear-X, no-match hint, ARIA
 * combobox. Split out of V2Sidebar.vue; the input itself stays in the SFC (its
 * data-testid is asserted against the SFC source). */

/** Dropdown cap — v1 SearchBar.vue SEARCH_SUGGEST_MAX (legacy gallery.js:703). */
const V2_SEARCH_SUGGEST_MAX = 10

interface V2Suggest {
  name: string
  count: number
}

export function useV2SideSearch(gallery: GalleryStore, pop: Ref<PopularTagsPayload>) {
  /** Local input mirror; the store stays the source of truth for outsiders. */
  const input: Ref<string> = ref<string>(gallery.query)
  const open = ref<boolean>(false)
  const highlighted = ref<number>(-1)
  /** Input handle for Esc-returns-focus (v1 SearchBar.vue T17c pattern). */
  const inputEl: Ref<HTMLInputElement | null> = ref<HTMLInputElement | null>(null)

  // Store is the source of truth from outside (tagrow/palette write setQuery
  // directly) — mirror it back into the input (v1 SearchBar.vue:65-70 idiom).
  watch(
    () => gallery.query,
    (q) => {
      if (q !== input.value) input.value = q
    },
  )

  /** Local scan: substring over tags of loaded items + counters (v1 :72-90). */
  const localMatches = computed<V2Suggest[]>(() => {
    const q = input.value.trim().toLowerCase()
    if (!q) return []
    const counts = new Map<string, number>()
    for (const item of gallery.items) {
      for (const raw of (item.tags || '').split(',')) {
        const tag = raw.trim()
        if (!tag) continue
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    const out: V2Suggest[] = []
    for (const [name, count] of counts) {
      if (name.toLowerCase().includes(q)) out.push({ name, count })
    }
    out.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    return out.slice(0, V2_SEARCH_SUGGEST_MAX)
  })

  /**
   * Server fallback: filter the sidebar's single mount GET of popular_tags
   * (W0-2 shape {tags:[{name,count}]}, module-cached in loadV2PopularTags).
   * Applied ONLY when the local scan is empty; empty/fail payloads degrade
   * to silent item-tags mode, never a retry loop, never per-keystroke fetch.
   */
  const fallbackMatches = computed<V2Suggest[]>(() => {
    const q = input.value.trim().toLowerCase()
    if (!q || localMatches.value.length > 0) return []
    return (pop.value.tags ?? [])
      .filter((t) => t.name.toLowerCase().includes(q))
      .slice(0, V2_SEARCH_SUGGEST_MAX)
  })

  const suggestions = computed<V2Suggest[]>(() =>
    localMatches.value.length > 0 ? localMatches.value : fallbackMatches.value,
  )

  const showDropdown = computed<boolean>(
    () => open.value && input.value.trim().length > 0 && suggestions.value.length > 0,
  )

  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function clearSearchTimer(): void {
    if (searchTimer) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
  }

  /** Side-search wiring: debounced setQuery + fetchPage. */
  function onSideInput(e: Event): void {
    input.value = (e.target as HTMLInputElement).value
    open.value = true
    highlighted.value = -1
    clearSearchTimer()
    searchTimer = setTimeout(() => {
      searchTimer = null
      gallery.setQuery(input.value)
      void gallery.fetchPage()
    }, GALLERY_QUERY_DEBOUNCE_MS)
  }

  function commit(value: string): void {
    clearSearchTimer()
    input.value = value
    open.value = false
    highlighted.value = -1
    gallery.setQuery(value)
    void gallery.fetchPage()
  }

  /** Mousedown-fill: fires before input blur (legacy gallery.js:711). */
  function pickSuggestion(name: string): void {
    commit(name)
  }

  function onSearchKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      inputEl.value?.focus()
      open.value = false
      highlighted.value = -1
      return
    }
    if (!showDropdown.value) {
      if (e.key === 'Enter') commit(input.value)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      highlighted.value = (highlighted.value + 1) % suggestions.value.length
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      highlighted.value =
        (highlighted.value - 1 + suggestions.value.length) % suggestions.value.length
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const pick =
        highlighted.value >= 0 ? suggestions.value[highlighted.value]!.name : input.value
      commit(pick)
    }
  }

  function onSearchBlur(): void {
    // Delayed close — mousedown on an option fires first.
    setTimeout(() => {
      open.value = false
    }, 120)
  }

  function clearSearch(): void {
    commit('')
  }

  onBeforeUnmount(() => {
    clearSearchTimer()
  })

  return {
    input,
    open,
    highlighted,
    inputEl,
    suggestions,
    showDropdown,
    onSideInput,
    onSearchKeydown,
    onSearchBlur,
    pickSuggestion,
    clearSearch,
  }
}
