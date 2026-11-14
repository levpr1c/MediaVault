/**
 * The picker's vocabulary: `GET /api/categories`, once per page.
 *
 * ── WHY THIS ENDPOINT AND NOT `/api/new/tags` ───────────────────────────────
 * The brief's rule is «multi-select of LOCAL tags from `/api/categories`», and the
 * reason is legibility: the wall's tags must be tags this install actually has
 * files for, because a tag with no dated local file contributes NOTHING to the
 * wall (`boundary.source === 'none'`). A typeahead over everything the sources
 * know would happily offer eight tags that all render as silence. `members` is
 * the only list of local tags, and it arrives in one request.
 *
 * ── ONE REQUEST, THREE GROUPS, ONE INDEX ────────────────────────────────────
 * The picker draws three groups (artist / copyright / character) and the TILE
 * needs a tag→family lookup for every post on the wall. Both are built here from
 * the same payload, so a chip's colour and its picker heading cannot disagree.
 * The index is lower-cased because that is the only difference between how the
 * category table and a source spell the same tag.
 *
 * A failed fetch is not a page failure: the wall still works, the picker says it
 * has no vocabulary yet, and chip colours fall back to `general`. That is why the
 * status is exposed and not thrown.
 */

import { computed, ref, type ComputedRef, type Ref } from 'vue'

import { createNewWallApi, type NewWallApi } from './api'
import type { CategoryGroup } from './types'
import { categoryOf } from './wall-logic'
import { FALLBACK_CAT_COLORS } from '../../../shared/color'

export type CategoriesStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface UseCategories {
  status: Ref<CategoriesStatus>
  /** The picker's three headings, in the brief's order, each with at least one tag. */
  pickerGroups: ComputedRef<CategoryGroup[]>
  /** Family of a tag (`artist` / `copyright` / `character` / …), `general` when unknown. */
  familyOf: (tag: string) => string
  /** Hex for a family, from the server's own colour when it sent one. */
  colourOf: (family: string) => string
  load: () => Promise<void>
}

/**
 * The picker's headings. Same three the brief names, in the same order: an artist
 * is what a reader looks for first, then the series, then the character.
 */
const PICKER_FAMILIES: readonly string[] = ['artist', 'copyright', 'character']

export function useCategories(api: NewWallApi = createNewWallApi()): UseCategories {
  const groups = ref<CategoryGroup[]>([])
  const byTag = ref<Record<string, string>>({})
  const status = ref<CategoriesStatus>('idle')

  const pickerGroups = computed<CategoryGroup[]>(() =>
    PICKER_FAMILIES.flatMap((family) => groups.value.filter((group) => group.name === family)),
  )

  function familyOf(tag: string): string {
    const family = byTag.value[tag.trim().toLowerCase()]
    return categoryOf(family)
  }

  function colourOf(family: string): string {
    const group = groups.value.find((entry) => entry.name === family)
    if (group !== undefined && group.colour !== '') return group.colour
    return FALLBACK_CAT_COLORS[family] ?? '#888888'
  }

  async function load(): Promise<void> {
    status.value = status.value === 'ready' ? 'ready' : 'loading'
    try {
      const body = await api.categories()
      groups.value = body.groups
      byTag.value = body.byTag
      status.value = 'ready'
    } catch {
      // No vocabulary is a usable page: the picker says so, the wall still runs.
      groups.value = []
      byTag.value = {}
      status.value = 'error'
    }
  }

  return { status, pickerGroups, familyOf, colourOf, load }
}
