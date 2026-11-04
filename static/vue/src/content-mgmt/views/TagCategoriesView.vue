<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  PhCircleNotch,
  PhFolderSimple,
  PhMagnifyingGlass,
  PhWarningCircle,
} from '@phosphor-icons/vue'
import { CATEGORY_COLORS, chipBg } from '../components/tagfetch/categoryColors'
import { errorText, notify, readApiError } from '../utils'

const { t } = useI18n()

interface CategoryVm {
  name: string
  color: string
  count: number
  members: string[]
}

/** Preset → allowed category columns. 'all' = no preset filtering. */
const PRESETS = {
  comics: ['translator', 'general', 'copyright', 'character'],
  files: ['artist', 'general', 'character', 'copyright', 'meta', 'uncategorized'],
} as const
type PresetKey = 'all' | keyof typeof PRESETS

const categories = ref<CategoryVm[]>([])
const loading = ref(true)
const loadError = ref('')
const query = ref('')
const activePreset = ref<PresetKey>('all')

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const [catResp, popResp] = await Promise.all([
      fetch('/api/categories'),
      fetch('/api/popular_tags'),
    ])
    if (!catResp.ok) throw new Error(String(catResp.status))
    const data = (await catResp.json()) as {
      categories?: { name: string; color?: string }[]
      members?: Record<string, string[]>
    }
    const members = data.members ?? {}
    const cats: CategoryVm[] = (data.categories ?? []).map((c) => {
      const tags = members[c.name] ?? []
      return {
        name: c.name,
        color: c.color || CATEGORY_COLORS[c.name] || CATEGORY_COLORS.uncategorized,
        count: tags.length,
        members: tags,
      }
    })

    // Legacy «Uncategorized» section FIRST: popular tags not present in any
    // category's members — purely client-side, no DB writes. Popular-tags
    // failure stays silent (legacy .catch(() => {})) so categories still show.
    let orphans: string[] = []
    if (popResp.ok) {
      const popData = (await popResp.json()) as { tags?: { name?: string }[] }
      const known = new Set(cats.flatMap((c) => c.members))
      orphans = (popData.tags ?? [])
        .map((entry) => entry.name)
        .filter((name): name is string => !!name && !known.has(name))
    }
    cats.unshift({ name: 'uncategorized', color: '#999999', count: orphans.length, members: orphans })
    categories.value = cats
  } catch (err) {
    loadError.value = errorText(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => { void load() })

const filtered = computed<CategoryVm[]>(() => {
  // Preset filter FIRST: narrow to the preset's columns, then apply the
  // query inside those columns. 'all' keeps the current behavior.
  const presetList: readonly string[] | null = activePreset.value === 'all' ? null : PRESETS[activePreset.value]
  const base = presetList === null
    ? categories.value
    : categories.value.filter((c) => presetList.includes(c.name))
  const q = query.value.trim().toLowerCase()
  if (!q) return base
  return base
    .map((c) => ({ ...c, members: c.members.filter((m) => m.toLowerCase().includes(q)) }))
    .filter((c) => c.members.length > 0 || c.name.toLowerCase().includes(q))
})

// Intentional variant: no text color (colored bg keeps default text). Do not unify with shared chipStyle.
function chipStyle(color: string): Record<string, string> {
  return { background: chipBg(color, 0.15), borderColor: chipBg(color, 0.35) }
}

// ── Drop-on-Uncategorized: remove tag from ALL categories ────────────────────
// Pattern: TagManagerView.onDragStart — dataTransfer carries the tag name.
// Backend contract (tagfetch.py api_categories_post): action 'remove_tag'
// with NO category field deletes the tag from every category at once.

const dropActive = ref(false)
const removing = ref(false)

function onChipDragStart(event: DragEvent, tag: string): void {
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', tag)
    event.dataTransfer.effectAllowed = 'copy'
  }
}

function onCardDragOver(event: DragEvent, cat: CategoryVm): void {
  if (cat.name !== 'uncategorized') return // only Uncategorized is a drop target
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropActive.value = true
}

function onCardDragLeave(event: DragEvent, cat: CategoryVm): void {
  if (cat.name !== 'uncategorized') return
  const target = event.currentTarget
  if (target instanceof Element && event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return
  dropActive.value = false
}

async function onCardDrop(event: DragEvent, cat: CategoryVm): Promise<void> {
  if (cat.name !== 'uncategorized') return
  event.preventDefault()
  dropActive.value = false
  const tag = (event.dataTransfer?.getData('text/plain') ?? '').trim()
  if (!tag) return
  await removeFromAllCategories(tag)
}

async function removeFromAllCategories(tag: string): Promise<void> {
  if (removing.value) return
  // Snapshot BEFORE mutating — deep-enough copy for rollback.
  const snapshot = categories.value.map((c) => ({ ...c, members: [...c.members] }))
  let touched = false
  for (const cat of categories.value) {
    const idx = cat.members.indexOf(tag)
    if (idx !== -1) {
      cat.members.splice(idx, 1)
      cat.count = cat.members.length
      touched = true
    }
  }
  if (!touched) return
  removing.value = true
  try {
    const resp = await fetch('/api/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove_tag', tag }),
    })
    if (!resp.ok) throw new Error(await readApiError(resp, String(resp.status)))
    notify(t('cm.tagCategories.tagRemoved', { tag }), 'success')
  } catch (err) {
    categories.value = snapshot // rollback optimistic removal
    notify(`${t('cm.tagCategories.removeFailed')} ${errorText(err)}`, 'error')
  } finally {
    removing.value = false
  }
}
</script>

<template>
  <section class="tc-page glass-panel fx-stagger">
    <!-- ═══ Head: caps label + a count of what the grid is showing ═══ -->
    <header class="tc-page-head">
      <h1 class="tc-page-title">{{ t('cm.tagCategories.title') }}</h1>
      <span v-if="!loading && !loadError && filtered.length > 0" class="tc-page-count">
        <PhFolderSimple :size="12" :aria-hidden="true" />
        {{ filtered.length }}
      </span>
    </header>

    <div class="tc-toolbar">
      <div class="tc-search">
        <PhMagnifyingGlass class="tc-search-icon" :aria-hidden="true" />
        <input v-model="query" type="search" :placeholder="t('cm.tagCategories.searchPlaceholder')">
      </div>

      <div class="tc-presets" role="group" :aria-label="t('cm.tagCategories.title')">
        <button
          type="button"
          class="tc-preset"
          :class="{ 'tc-preset--active': activePreset === 'all' }"
          :aria-pressed="activePreset === 'all'"
          @click="activePreset = 'all'"
        >{{ t('cm.tagCategories.presetAll') }}</button>
        <button
          type="button"
          class="tc-preset"
          :class="{ 'tc-preset--active': activePreset === 'comics' }"
          :aria-pressed="activePreset === 'comics'"
          @click="activePreset = 'comics'"
        >{{ t('cm.tagCategories.presetComics') }}</button>
        <button
          type="button"
          class="tc-preset"
          :class="{ 'tc-preset--active': activePreset === 'files' }"
          :aria-pressed="activePreset === 'files'"
          @click="activePreset = 'files'"
        >{{ t('cm.tagCategories.presetFiles') }}</button>
      </div>
    </div>

    <div v-if="loadError" class="tc-error">
      <PhWarningCircle :size="18" :aria-hidden="true" />
      <span>{{ t('cm.tagCategories.loadError') }} {{ loadError }}</span>
    </div>
    <div v-else-if="loading" class="tc-empty">
      <PhCircleNotch :size="18" class="tc-spin" :aria-hidden="true" />
      <span>{{ t('cm.common.loading') }}</span>
    </div>
    <div v-else-if="filtered.length === 0" class="tc-empty">
      <PhFolderSimple :size="22" :aria-hidden="true" />
      <span>{{ t('cm.tagCategories.noCategories') }}</span>
    </div>

    <div v-else class="tc-grid">
      <section
        v-for="cat in filtered"
        :key="cat.name"
        class="tc-card fx-corner"
        :class="{ 'tc-card--droptarget': cat.name === 'uncategorized', 'tc-card--dropactive': cat.name === 'uncategorized' && dropActive }"
        @dragover="onCardDragOver($event, cat)"
        @dragleave="onCardDragLeave($event, cat)"
        @drop="onCardDrop($event, cat)"
      >
        <header class="tc-head">
          <span class="tc-dot" :style="{ background: cat.color }" />
          <span class="tc-name">{{ cat.name === 'uncategorized' ? t('cm.tags.uncategorized') : cat.name }}</span>
          <span class="tc-count">{{ cat.count }}</span>
        </header>
        <div v-if="cat.members.length > 0" class="tc-chips">
          <span
            v-for="tag in cat.members"
            :key="tag"
            class="tc-chip"
            draggable="true"
            :style="chipStyle(cat.color)"
            @dragstart="onChipDragStart($event, tag)"
          >{{ tag }}</span>
        </div>
        <div v-else class="tc-nomembers">{{ t('cm.tagCategories.empty') }}</div>
      </section>
    </div>
  </section>
</template>

<style scoped>

/* ═══════════════════════════════════════════════════════════════════════════
   Tag categories — vision 2f, the same language the comics screen speaks.

   No second shell: navigation is the header the shell already renders. The
   port is surface-level only:
     • one floating glass panel on the `.tm-blob` atmosphere (`.glass-panel`
       gives fill / hairline / blur / shadow; this block adds radius + rhythm);
     • a caps section header closed by a hairline, with a count badge on
       `--surface2` — never accent-filled (amber under white text is 2.2:1);
     • cards stay FLAT (`--surface` + hairline) — glass is chrome only;
     • loading / error / empty are icon-over-text in the middle of the panel;
     • one motion vocabulary (`--transition`), gated at the bottom.
   ═══════════════════════════════════════════════════════════════════════════ */

/* min-height (not height): the card grid must be able to grow past the panel
   and let `.cm-main` scroll, while a short page still reads as a panel. */
.tc-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 20px;
  padding: 20px;
  border-radius: var(--radius-panel);
  min-height: calc(100% - 40px);
}

/* ═══ Head: caps title + count, closed by a hairline ═══ */
.tc-page-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
}

.tc-page-title {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text);
}

.tc-page-count {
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

.tc-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

/* Inner controls are FLAT translucent plates, not a second glass: they live
   inside the panel and must not compete with it. */
.tc-search {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 360px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--surface) 80%, transparent);
  transition: border-color var(--transition), box-shadow var(--transition);
}
.tc-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}
.tc-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
}
.tc-search input::placeholder { color: var(--text2); }
.tc-search-icon { width: 16px; height: 16px; color: var(--text2); flex-shrink: 0; }

/* Preset segmented control (M3 pattern, mirrors TabSwitcher). */
.tc-presets {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--surface) 80%, transparent);
}
.tc-preset {
  padding: 5px 12px;
  border: none;
  border-radius: var(--radius-chip);
  background: transparent;
  color: var(--text2);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition), color var(--transition);
}
.tc-preset:hover:not(.tc-preset--active) { color: var(--text); background: var(--surface2); }
/* `--accent-contrast`, never `#fff`: dark amber under white is 2.2:1, and the
   light theme's amber (#b45309) takes white instead. */
.tc-preset--active { background: var(--accent); color: var(--accent-contrast); }
.tc-preset:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-glow), inset 0 0 0 1px var(--accent);
}

/* Reduced motion: preset highlight appears instantly (idiom B). */
@media (prefers-reduced-motion: reduce) {
  .tc-preset { transition: none !important; }
}

.tc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 14px;
  overflow-x: auto;
}

/* fx-corner host: position:relative + border + radius required (utility
   ::before is inset:0 absolute). Cards stay flat — a wall of blurred tiles
   over the animated blob is the recorded jank case. */
.tc-card {
  position: relative;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  background: var(--surface);
  transition: border-color var(--transition), box-shadow var(--transition);
}
.tc-card:hover {
  border-color: color-mix(in srgb, var(--accent) 22%, transparent);
  box-shadow: 0 2px 8px var(--shadow);
}

.tc-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.tc-dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
.tc-name { font-size: 15px; font-weight: 700; text-transform: capitalize; }
.tc-count {
  margin-left: auto;
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  background: var(--surface2);
  color: var(--text2);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.tc-chip {
  padding: 2px 9px;
  border: 1px solid transparent;
  border-radius: var(--radius-chip);
  font-size: 12px;
  color: var(--text);
  cursor: grab;
  overflow-wrap: anywhere;
  transition: filter var(--transition);
}
/* The fill and the hairline are inline (`chipBorderStyle`), so hover brightens
   instead of recolouring — the category colour stays the category's. */
.tc-chip:hover { filter: brightness(1.15); }
.tc-chip:active { cursor: grabbing; }

/* Drop hint on the Uncategorized card only: a hairline that becomes the
   accent and a wash of the same accent. */
.tc-card--droptarget { transition: border-color var(--transition), background var(--transition); }
.tc-card--dropactive {
  border-color: var(--accent);
  background: var(--accent-glow);
  box-shadow: 0 0 0 2px var(--accent-glow);
}

/* Reduced motion: drop-target hint appears instantly (idiom B). */
@media (prefers-reduced-motion: reduce) {
  .tc-card--droptarget,
  .tc-card,
  .tc-search,
  .tc-chip { transition: none !important; }
}

/* ═══ States: loading / error / empty — icon over text, centred ═══ */
.tc-nomembers {
  padding: 10px 0 2px;
  color: var(--text2);
  font-size: 13px;
}
.tc-empty,
.tc-error {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
  color: var(--text2);
  font-size: 13px;
  text-align: center;
}
.tc-error { color: var(--danger); }
.tc-empty svg,
.tc-error svg { opacity: 0.75; }

.tc-spin { animation: tc-spin 1s linear infinite; }
@keyframes tc-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .tc-spin { animation: none; }
}

@media (max-width: 900px) {
  .tc-page {
    margin: 12px;
    padding: 12px;
    min-height: calc(100% - 24px);
  }
}
</style>
