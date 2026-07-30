import { provide, inject, ref, type InjectionKey, type Ref } from 'vue'

/* ── Injection keys ── */

export const MEDIA_URL_FN_KEY: InjectionKey<(path: string) => string> = Symbol('mediaUrlFn')

export const PREFIX_KEY: InjectionKey<string> = Symbol('prefix')

export const MANGA_MODE_KEY: InjectionKey<Ref<boolean>> = Symbol('mangaMode')

export const SET_CONTAINER_SIZE_KEY: InjectionKey<(w: number, h: number) => void> = Symbol('setContainerSize')

export const IS_FULLSCREEN_KEY: InjectionKey<Ref<boolean>> = Symbol('isFullscreen')

/* ── Default URL resolver ── */
/* Reads (window as any).CONFIG?.cacheBuster on every call — do not capture in closure */

function defaultMediaUrlFn(path: string): string {
  if (!path?.trim()) return ''
  if (path.startsWith('/api/') || path.startsWith('http://') || path.startsWith('https://')) return path
  const b = (window as any).CONFIG?.cacheBuster
  return '/api/media?path=' + encodeURIComponent(path) + (b ? '&cb=' + b : '')
}

/* ── provideMediaUrl ── */

export function provideMediaUrl(fn?: (path: string) => string): void {
  provide(MEDIA_URL_FN_KEY, fn || defaultMediaUrlFn)
}

/* ── useMediaUrl ── */

export function useMediaUrl(): (path: string) => string {
  const fn = inject(MEDIA_URL_FN_KEY, null)
  return fn ?? defaultMediaUrlFn
}

/* ── provideShellState ── */

export function provideShellState(
  prefix: string,
  mangaModeRef: Ref<boolean>,
  setContainerSize: (w: number, h: number) => void,
  isFullscreenRef?: Ref<boolean>,
): void {
  provide(PREFIX_KEY, prefix)
  provide(MANGA_MODE_KEY, mangaModeRef)
  provide(SET_CONTAINER_SIZE_KEY, setContainerSize)
  if (isFullscreenRef) provide(IS_FULLSCREEN_KEY, isFullscreenRef)
}

/* ── ShellState return type ── */

export interface ShellState {
  prefix: string
  mangaMode: Ref<boolean>
  setContainerSize: (w: number, h: number) => void
  isFullscreen: Ref<boolean>
}

/* ── useShellState ── */

export function useShellState(): ShellState {
  const prefix = inject(PREFIX_KEY, 'lb')
  const mangaMode = inject(MANGA_MODE_KEY, null)
  const setContainerSize = inject(SET_CONTAINER_SIZE_KEY, null)
  const isFullscreen = inject(IS_FULLSCREEN_KEY, null)

  return {
    prefix,
    mangaMode: mangaMode ?? ref(false),
    setContainerSize: setContainerSize ?? (() => {}),
    isFullscreen: isFullscreen ?? ref(false),
  }
}
