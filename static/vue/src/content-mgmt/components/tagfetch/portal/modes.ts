/**
 * The four tagfetch modes — ONE list, so the tab strip, the deep link and the
 * defaults cannot disagree.
 *
 * A mode is a lens over one page, not a route: the only URL state is `?mode=`,
 * which keeps a deep link working without adding SPA paths to the backend's
 * `_LIVE_CM_SPA_PATHS` allow-list. `bulk` is the default, because it is the one
 * action that needs nothing chosen first: pick a folder, press the button.
 */
export type PortalMode = 'search' | 'iqdb' | 'auto' | 'bulk'

export const PORTAL_MODES: readonly PortalMode[] = ['bulk', 'auto', 'iqdb', 'search']

export const DEFAULT_MODE: PortalMode = 'bulk'

/** i18n key of each tab label. */
export const MODE_LABEL: Record<PortalMode, string> = {
  search: 'cm.tagfetch.portal.tabs.search',
  iqdb: 'cm.tagfetch.portal.tabs.iqdb',
  auto: 'cm.tagfetch.portal.tabs.auto',
  bulk: 'cm.tagfetch.portal.tabs.bulk',
}
