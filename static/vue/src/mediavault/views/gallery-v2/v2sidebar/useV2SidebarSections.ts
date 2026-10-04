import { computed, ref } from 'vue'
import type { Ref } from 'vue'
import { useGallery } from '../../../stores/useGallery'
import type {
  CategoriesPayload,
  PopularTagEntry,
  PopularTagsPayload,
} from './sidebarApi'

type GalleryStore = ReturnType<typeof useGallery>

/* Sections in server order, top-20 page tags per group by in-memory page
 * frequency (D-TOP20); displayed counts are global popular counts with local
 * page-count fallback. Full ranked lists stay in memory; V2Sidebar renders
 * the first V2_SIDEBAR_TOP20 with a "+N more" expander (legacy tags.js:162-174
 * maxShow + more line, here a toggle button). Split out of V2Sidebar.vue. */

export interface V2Section {
  name: string
  color: string
  total: number
  tags: PopularTagEntry[]
}

/** Per-group cap — legacy renderCategorizedTags maxShow (tags.js:162). */
const V2_SIDEBAR_TOP20 = 20

/** Inline chip style — server category color verbatim (v1 TagSidebar idiom).
 *  Exported because V2TagChip.vue owns the chip that wears it. */
export function chipStyle(color: string): Record<string, string> {
  return {
    color,
    'border-color': color,
    'background-color': `color-mix(in srgb, ${color} 12%, transparent)`,
  }
}

/** Grouping + expander state for the wrapping tag chips. */
export function useV2SidebarSections(
  gallery: GalleryStore,
  cats: Ref<CategoriesPayload>,
  pop: Ref<PopularTagsPayload>,
) {
  /** Expanded groups (show the full ranked list past the top-20 cap). */
  const expanded: Ref<string[]> = ref<string[]>([])

  const sections = computed<V2Section[]>(() => {
    const globalCounts = new Map<string, number>()
    for (const entry of pop.value.tags ?? []) {
      if (entry && typeof entry.name === 'string') globalCounts.set(entry.name, entry.count ?? 0)
    }
    const hasPopular = (pop.value.tags ?? []).length > 0
    const pageCounts = new Map<string, number>()
    for (const item of gallery.items) {
      for (const raw of (item.tags || '').split(',')) {
        const tag = raw.trim()
        if (!tag) continue
        pageCounts.set(tag, (pageCounts.get(tag) ?? 0) + 1)
      }
    }
    const members = cats.value.members ?? {}
    const catMap = cats.value.cat_map ?? {}
    const colors = cats.value.cat_colors ?? {}
    const listed = cats.value.categories ?? []
    const baseNames: string[] =
      listed.length > 0 ? listed.map((c) => c.name) : Object.keys(members).sort()
    if (baseNames.length === 0) return []
    const fallbackGroup = baseNames.includes('general') ? 'general' : baseNames[0]!
    const buckets = new Map<string, Map<string, number>>()
    for (const [tag, local] of pageCounts) {
      let group = catMap[tag]
      if (!group || (!members[group] && !baseNames.includes(group))) {
        let found = ''
        for (const name of baseNames) {
          if ((members[name] ?? []).includes(tag)) {
            found = name
            break
          }
        }
        group = found || fallbackGroup
      }
      let bucket = buckets.get(group)
      if (!bucket) {
        bucket = new Map<string, number>()
        buckets.set(group, bucket)
      }
      bucket.set(tag, local)
    }
    const names = [...baseNames]
    for (const key of [...buckets.keys()].sort()) {
      if (!names.includes(key)) names.push(key)
    }
    const out: V2Section[] = []
    for (const name of names) {
      const bucket = buckets.get(name)
      if (!bucket || bucket.size === 0) continue
      const ranked = [...bucket.entries()].sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
      )
      const color =
        colors[name] ?? listed.find((c) => c.name === name)?.color ?? '#8b8ba3'
      out.push({
        name,
        color,
        total: ranked.length,
        tags: ranked.map(([tag, local]) => ({
          name: tag,
          count: hasPopular ? (globalCounts.get(tag) ?? local) : local,
        })),
      })
    }
    return out
  })

  /** Visible rows: top-20 default, full list once expanded. */
  function visibleTags(s: V2Section): PopularTagEntry[] {
    if (expanded.value.includes(s.name)) return s.tags
    return s.tags.slice(0, V2_SIDEBAR_TOP20)
  }

  /** Hidden remainder behind the "+N more" expander. */
  function moreCount(s: V2Section): number {
    return Math.max(0, s.total - V2_SIDEBAR_TOP20)
  }

  function isExpanded(name: string): boolean {
    return expanded.value.includes(name)
  }

  function toggleExpand(name: string): void {
    expanded.value = isExpanded(name)
      ? expanded.value.filter((n) => n !== name)
      : [...expanded.value, name]
  }

  /** Tagrow click -> toggle store query filter, re-click resets. */
  function toggleTag(tag: string): void {
    gallery.setQuery(gallery.query === tag ? '' : tag)
    void gallery.fetchPage()
  }

  return { sections, visibleTags, moreCount, isExpanded, toggleExpand, toggleTag }
}
