<script setup lang="ts">
/**
 * TagManagerView — thin shell of the tag manager page (T08 split).
 *
 * Owns everything SHARED between the two tabs and delegates the main
 * content to tab components:
 *
 *   • Tab state, synced with the ?mode= query param (?mode=comics ↔
 *     comics tab; router-driven, deep-linkable).
 *   • TagsSidebarPanel (LEFT panel) — single instance fed by the shared
 *     categories/tag-search state; chip drags start here.
 *   • TabSwitcher — projected into the active tab's `tabs` slot so it
 *     keeps its exact DOM position (first child of the toolbar row).
 *   • The single useFileFilters() instance — passed to FilesTab as one
 *     typed prop; server pagination contract lives in the composable.
 *   • Bootstrap loading: categories / popular tags / untagged count,
 *     then the first gallery fetch.
 *
 * Main content:
 *   • components/tabs/FilesTab.vue        — masonry file grid + toolbar
 *   • components/tabs/ComicsTaggerTab.vue — comics grid + page viewer
 *
 * Drag-and-drop bridge: the sidebar emits dragStart here; the dragged
 * tag is mirrored down to the active tab via the `dragTag` prop (fallback
 * when dataTransfer is unavailable) and cleared when the tab emits
 * `dragEnd` after consuming a drop.
 *
 * API: GET /api/categories, GET /api/popular_tags,
 *      GET /api/gallery?page&per_page&q&untagged&folders=gallery,downloads&sort&comics_scope=exclude
 *      (also once at per_page=1 to size the «Без тегов» badge),
 *      GET /api/content-mgmt/files-without-tags is NOT used here any more: it
 *      filters nothing, so its count included the comic pages the grid omits.
 *
 * The `comics_scope=exclude` on that gallery call is what keeps this tab a list
 * of standalone files: pages inside a comic archive belong to the comics tab,
 * and only the `comic_pages` table can identify them (1200 of the 1251 sit under
 * `Downloads/HentaiChan/…` with `source_site` NULL). It is sent by the
 * composable on every request, so no toolbar switch here can reintroduce them.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { PhTag } from '@phosphor-icons/vue'
import TagsSidebarPanel from '../components/TagsSidebarPanel.vue'
import TabSwitcher from '../components/tabs/TabSwitcher.vue'
import FilesTab from '../components/tabs/FilesTab.vue'
import ComicsTaggerTab from '../components/tabs/ComicsTaggerTab.vue'
import { CATEGORY_COLORS } from '../components/tagfetch/categoryColors'
import { useFileFilters } from '../composables/useFileFilters'
import type { CategoryVm } from '../components/tabs/tab-types'
import { errorText, readApiError } from '../utils'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

// ── Types ────────────────────────────────────────────────────────────────────

interface CategoriesResponse {
  categories?: Array<{ name: string; color?: string }>
  members?: Record<string, string[]>
}

interface PopularTagsResponse {
  tags?: Array<{ name: string; count: number }>
}

// ── Tab state (synced with ?mode= query param) ───────────────────────────────

const activeTab = ref<'files' | 'comics'>(route.query.mode === 'comics' ? 'comics' : 'files')

// Boolean mirrors for template bindings (v-if narrowing makes direct
// `activeTab === 'comics'` comparisons a TS2367 error inside branches)
const isFiles = computed(() => activeTab.value === 'files')

function syncTabFromRoute(): void {
  activeTab.value = route.query.mode === 'comics' ? 'comics' : 'files'
}

watch(() => route.query.mode, syncTabFromRoute)

function setTab(tab: 'files' | 'comics'): void {
  activeTab.value = tab
  const query = { ...route.query }
  // `page` belongs to the files list, so it does not ride along into the comics
  // tab. Back returns to the entry that still carries it.
  delete query.page
  if (tab === 'comics') query.mode = 'comics'
  else delete query.mode
  // PUSH, not replace: the tab is a place the reader can go back from. The
  // route watcher above keeps `activeTab` in step with Back/Forward.
  void router.push({ query })
}

// ── Tags state ───────────────────────────────────────────────────────────────

const categories = ref<CategoryVm[]>([])
const popularTags = ref<string[]>([])
const tagSearch = ref('')
/** tag → category name, built at load time for chip coloring. */
const tagCategoryMap = ref<Record<string, string>>({})

// ── Files state (single composable instance, passed to FilesTab) ─────────────

const filters = useFileFilters()
const { fetchGallery, fetchUntaggedTotal, loadPrefs, loadError, loading } = filters
const noTagsCount = ref(0)

// ── Drag state (sidebar is shell-owned; tabs consume drops) ──────────────────

const dragTag = ref('')
const dragCategory = ref('')

function onDragStart(event: DragEvent, tag: string, category: string): void {
  dragTag.value = tag
  dragCategory.value = category
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', tag)
    event.dataTransfer.effectAllowed = 'copy'
  }
}

function clearDrag(): void {
  dragTag.value = ''
  dragCategory.value = ''
}

/** FilesTab flipped a previously-untagged file to tagged. */
function onFileTagged(): void {
  noTagsCount.value = Math.max(0, noTagsCount.value - 1)
}

// ── Tag helpers ──────────────────────────────────────────────────────────────

/** Tags grouped by category, filtered by the tag search box. */
const displayTags = computed<CategoryVm[]>(() => {
  const q = tagSearch.value.trim().toLowerCase()
  if (!q) return categories.value
  return categories.value
    .map(c => ({ ...c, members: c.members.filter(m => m.toLowerCase().includes(q)) }))
    .filter(c => c.members.length > 0)
})

/**
 * Head readout: the number of tags the sidebar is actually showing right now.
 * Derived from `displayTags` on purpose — a count that is computed from the
 * array it summarises cannot disagree with it while the search is narrowing.
 */
const shownTagCount = computed<number>(() =>
  displayTags.value.reduce((sum, cat) => sum + cat.members.length, 0),
)

// ── Data loading ─────────────────────────────────────────────────────────────

async function fetchJson<T>(resp: Response, fallback: string): Promise<T> {
  if (!resp.ok) throw new Error(await readApiError(resp, fallback))
  return await resp.json() as T
}

async function loadData(): Promise<void> {
  try {
    const [catResp, popResp] = await Promise.all([
      fetch('/api/categories'),
      fetch('/api/popular_tags'),
    ])
    const catData = await fetchJson<CategoriesResponse>(catResp, t('cm.tagfetch.loadFailed'))
    const popData = await fetchJson<PopularTagsResponse>(popResp, t('cm.tagfetch.loadFailed'))

    categories.value = (catData.categories ?? []).map(c => ({
      name: c.name,
      color: c.color || CATEGORY_COLORS[c.name] || CATEGORY_COLORS.uncategorized,
      members: catData.members?.[c.name] ?? [],
    }))
    tagCategoryMap.value = {}
    for (const cat of categories.value) {
      for (const tag of cat.members) tagCategoryMap.value[tag] = cat.name
    }

    popularTags.value = (popData.tags ?? []).map(entry => entry.name)
    const known = new Set(categories.value.flatMap(c => c.members))
    const orphans = popularTags.value.filter(name => !known.has(name))
    if (orphans.length > 0) {
      categories.value.push({
        name: 'uncategorized',
        color: CATEGORY_COLORS.uncategorized,
        members: orphans,
      })
    }

    // The badge beside the «Без тегов» switch is the size of the set that
    // switch shows — asked of the gallery with the SAME filters the grid uses,
    // comic-page exclusion included. See `fetchUntaggedTotal`.
    noTagsCount.value = await fetchUntaggedTotal()
    await fetchGallery()
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

// ── Bootstrap ────────────────────────────────────────────────────────────────

onMounted(() => {
  loadPrefs()
  void loadData()
})
</script>

<template>
  <section class="tm-page glass-panel">
    <!-- ═══ Head: caps label + a count that cannot disagree with the list ═══ -->
    <header class="tm-head">
      <h1 class="tm-head-title">{{ t('cm.nav.manageTags') }}</h1>
      <span v-if="shownTagCount > 0" class="tm-head-count">
        <PhTag :size="12" :aria-hidden="true" />
        {{ shownTagCount }}
      </span>
    </header>

    <!-- ═══ FILES TAB: tags sidebar + masonry grid ═══ -->
    <div v-if="isFiles" class="tm-layout">
      <!-- ── LEFT PANEL: tag categories sidebar (shared component) ── -->
      <TagsSidebarPanel
        v-model:search="tagSearch"
        :categories="displayTags"
        @drag-start="onDragStart"
      />

      <FilesTab
        :filters="filters"
        :display-tags="displayTags"
        :tag-category-map="tagCategoryMap"
        :no-tags-count="noTagsCount"
        :drag-tag="dragTag"
        @file-tagged="onFileTagged"
        @drag-end="clearDrag"
      >
        <template #tabs>
          <TabSwitcher :active="activeTab" @set="setTab" />
        </template>
      </FilesTab>
    </div>

    <!-- ═══ COMICS TAB: tags sidebar + masonry grid + page viewer ═══ -->
    <div v-else class="tm-comics">
      <!-- ── LEFT PANEL: draggable tag chips (shared component) ── -->
      <TagsSidebarPanel
        v-model:search="tagSearch"
        :categories="displayTags"
        @drag-start="onDragStart"
      />

      <ComicsTaggerTab
        :categories="categories"
        :display-tags="displayTags"
        :tag-category-map="tagCategoryMap"
        :drag-tag="dragTag"
        @drag-end="clearDrag"
      >
        <template #tabs>
          <TabSwitcher :active="activeTab" @set="setTab" />
        </template>
      </ComicsTaggerTab>
    </div>
  </section>
</template>

<style scoped>

/* ═══════════════════════════════════════════════════════════════════════════
   Tags management — vision 2f, same language as the comics screen.

   No second shell: page navigation is the header the shell already renders
   (`ContentMgmtApp.vue` `#nav`). What changes here is only the surface the
   content sits on:
     • the view is ONE floating glass panel (`.glass-panel` supplies fill,
       hairline, blur and shadow; this block adds radius and rhythm) on the
       `.tm-blob` atmosphere the shell paints behind `.cm-main`;
     • a caps section header closed by a hairline, with a count badge that is
       a pill on `--surface2` — never accent-filled, because amber under white
       text is 2.2:1;
     • everything inside the panel stays FLAT (`--surface` + hairline): glass
       is chrome, and a wall of blurred tiles over an animated blob is the
       recorded jank case.
   ═══════════════════════════════════════════════════════════════════════════ */

/* ═══ Page panel ═══
   `height` (not min-height) on purpose: this page owns its own scrolling —
   FilesTab keeps its wall in a scroller with the pagination pinned under it —
   so the panel must be a definite box. 40px = the two 20px margins. */
.tm-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: calc(100% - 40px);
  margin: 20px;
  padding: 20px;
  border-radius: var(--radius-panel);
}

/* ═══ Head: caps title + count, closed by a hairline ═══ */
.tm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.tm-head-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text);
}

.tm-head-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 9px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* ═══ Two-panel layout ═══ */
.tm-layout {
  display: flex;
  flex: 1;
  gap: 12px;
  min-height: 0;
}

/* Comics variant mirrors .tm-layout: sidebar column + right panel in a row */
.tm-comics {
  display: flex;
  flex: 1;
  gap: 12px;
  min-height: 0;
}

/* ═══ Responsive ═══ */

/* Narrow screens: stack panels vertically */
@media (max-width: 900px) {
  .tm-page {
    margin: 12px;
    padding: 12px;
    height: calc(100% - 24px);
  }

  .tm-layout,
  .tm-comics {
    flex-direction: column;
  }
}
</style>
