// ── Static source label maps ───────────────────────────────────
//
// Built-in source identity is frozen server-side in `src/sources/`, so these
// labels are the whole story — there is no API that can supply more. This was
// the surviving core of the old `usePlugins` hook, whose one fetch
// (`/api/content-mgmt/plugin-sources`) always returned `{sources: []}`; that
// endpoint is gone, so the hook went with it.

/** Short display labels for built-in sources */
export const SOURCE_LABELS: Record<string, string> = {
  // The local library. `Local` not `Lib`: on a 40px card header the shorthand
  // has to read as a WORD, and the reader is already on a page called Search.
  library: 'Local',
  r34: 'R34',
  dan: 'Dan',
  nhentai: 'NH',
  hentaichan: 'HC',
  eh: 'EH',
  realbooru: 'Real',
  gelbooru: 'Gel',
  e621: 'E621',
  yandere: 'Yan',
  jr: 'JR',
}

/** Full site name labels for built-in sources */
export const SITE_LABELS: Record<string, string> = {
  library: 'Library',
  r34: 'Rule34',
  dan: 'Danbooru',
  nhentai: 'NHentai',
  hentaichan: 'HentaiChan',
  eh: 'E-Hentai',
  realbooru: 'Realbooru',
  gelbooru: 'Gelbooru',
  e621: 'E621',
  yandere: 'Yande.re',
  jr: 'JoyReactor',
}
