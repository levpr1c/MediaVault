/**
 * The five file states — hue AND dot shape AND a word, so nothing depends on
 * colour alone (`TAGFETCH-MOCKUP-NOTES.md` §5).
 *
 * The colours are DATA, not theme tokens, and they live in one module for the
 * same reason `categoryColors.ts` does: three surfaces (library strip, queue
 * rows, mode 02's outcomes) draw the same five states, and five copies of a hex
 * is how they drift. Each colour is used at 10–14 % as a wash plus a hairline;
 * a SOLID fill is reserved for primary actions and progress, which is why
 * «не найдено» never reads as a button.
 *
 * `proposed` is violet and `void` is blue — deliberately outside the build's
 * amber, because amber means "do this". Nothing here paints a primary control.
 */
export type FileState = 'ready' | 'unresolved' | 'never' | 'void' | 'proposed'

export interface StateTone {
  /** Ink + dot colour on the dark base theme. */
  color: string
  /**
   * The same state on the light theme. #7fd08a on white is 1.7:1, so the light
   * column is genuinely darker ink rather than the dark values reused — the
   * build ships a light theme and a state pill has to stay readable in it.
   */
  light: string
  /** i18n key of the word next to the dot. */
  labelKey: string
}

export const STATE_TONES: Record<FileState, StateTone> = {
  ready: { color: '#7fd08a', light: '#2f7d43', labelKey: 'cm.tagfetch.portal.states.ready' },
  unresolved: { color: '#f7b955', light: '#9a5b00', labelKey: 'cm.tagfetch.portal.states.unresolved' },
  never: { color: '#a3a3a3', light: '#555555', labelKey: 'cm.tagfetch.portal.states.never' },
  void: { color: '#83b6ff', light: '#2b5cb8', labelKey: 'cm.tagfetch.portal.states.noVerdict' },
  proposed: { color: '#bda7ff', light: '#5b3fa8', labelKey: 'cm.tagfetch.portal.states.proposed' },
}

/**
 * What the queue can actually say today. `untagged_state()`
 * (`services/tagfetch_helpers.py`) maps `scan_results.tags_found` to just two
 * values, so «без вердикта» is unreachable per row and «предложено» has no
 * writer at all. Both are rendered in the legend and marked — the vocabulary is
 * honest about what the data cannot produce instead of hiding two states.
 */
export const PRODUCIBLE_STATES: readonly FileState[] = Object.freeze(['never', 'unresolved'])
