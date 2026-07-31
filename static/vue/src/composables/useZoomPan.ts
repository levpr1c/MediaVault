import { computed, ref, type ComputedRef, type Ref } from 'vue'

/**
 * useZoomPan — framework-agnostic zoom + pan state for fullscreen viewers.
 *
 * Single source of truth for `{scale, x, y}`. Every interaction (wheel, drag,
 * buttons) goes through one `setTransform()` write point — exactly ONE ref
 * update per zoom/pan step, no watch chains (avoids the oscillation mistake).
 *
 * Pan is clamped so the scaled content never detaches from its container:
 * `|x| <= (scale - 1) * baseW / 2`, same for y with baseH. The base size is
 * read from `containerRef` (or 0 → no pan when no container is provided).
 *
 * Wheel zooms to the cursor: the content point under the pointer keeps its
 * position, so x/y are adjusted consistently with the scale factor.
 */

export const ZOOM_MIN = 1
export const ZOOM_MAX = 5
export const ZOOM_STEP = 0.25

const WHEEL_FACTOR_IN = 1.1
const WHEEL_FACTOR_OUT = 0.9

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export interface UseZoomPanReturn {
  scale: Ref<number>
  x: Ref<number>
  y: Ref<number>
  zoomIn: () => void
  zoomOut: () => void
  reset: () => void
  onWheel: (e: WheelEvent) => void
  onPointerDown: (e: PointerEvent) => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
  isZoomed: ComputedRef<boolean>
  /** true while a drag gesture is active (pointerdown → pointerup) */
  isDragging: Ref<boolean>
}

export function useZoomPan(containerRef: Ref<HTMLElement | null> | null = null): UseZoomPanReturn {
  const scale = ref(ZOOM_MIN)
  const x = ref(0)
  const y = ref(0)
  const isDragging = ref(false)

  const isZoomed = computed(() => scale.value > 1.001)

  /* ─── Drag gesture state (module-local, not reactive) ─── */
  let dragStartClientX = 0
  let dragStartClientY = 0
  let dragOriginX = 0
  let dragOriginY = 0

  /* ─── Pan bounds ─── */
  function maxPan(axis: 'w' | 'h', sc: number): number {
    const el = containerRef?.value
    const base = el ? (axis === 'w' ? el.clientWidth : el.clientHeight) : 0
    return ((sc - 1) * base) / 2
  }

  function clampPan(vx: number, vy: number, sc: number): { x: number; y: number } {
    return {
      x: clamp(vx, -maxPan('w', sc), maxPan('w', sc)),
      y: clamp(vy, -maxPan('h', sc), maxPan('h', sc)),
    }
  }

  /* ─── Single write point: one ref update per zoom/pan step ─── */
  function setTransform(sc: number, vx: number, vy: number): void {
    const p = clampPan(vx, vy, sc)
    scale.value = sc
    x.value = p.x
    y.value = p.y
  }

  /* ─── Zoom buttons / reset ─── */
  function zoomIn(): void {
    setTransform(Math.min(ZOOM_MAX, scale.value + ZOOM_STEP), x.value, y.value)
  }

  function zoomOut(): void {
    setTransform(Math.max(ZOOM_MIN, scale.value - ZOOM_STEP), x.value, y.value)
  }

  function reset(): void {
    setTransform(ZOOM_MIN, 0, 0)
  }

  /* ─── Wheel: zoom to cursor, content point under pointer stays fixed ─── */
  function onWheel(e: WheelEvent): void {
    const factor = e.deltaY < 0 ? WHEEL_FACTOR_IN : WHEEL_FACTOR_OUT
    const newScale = clamp(scale.value * factor, ZOOM_MIN, ZOOM_MAX)
    const el = containerRef?.value
    const hasCursor = Number.isFinite(e.clientX) && Number.isFinite(e.clientY)

    // Synthetic wheel events may carry no pointer coordinates — fall back to
    // center zoom instead of poisoning x/y with NaN.
    if (!el || !hasCursor) {
      setTransform(newScale, x.value, y.value)
      return
    }

    const rect = el.getBoundingClientRect()
    const w = rect.width || el.clientWidth
    const h = rect.height || el.clientHeight
    const mouseX = e.clientX - rect.left - w / 2
    const mouseY = e.clientY - rect.top - h / 2
    const ratio = newScale / scale.value
    const nx = mouseX - (mouseX - x.value) * ratio
    const ny = mouseY - (mouseY - y.value) * ratio
    setTransform(newScale, nx, ny)
  }

  /* ─── Pointer drag ─── */
  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    isDragging.value = true
    dragStartClientX = e.clientX
    dragStartClientY = e.clientY
    dragOriginX = x.value
    dragOriginY = y.value
  }

  function onPointerMove(e: PointerEvent): void {
    if (!isDragging.value) return
    const dx = e.clientX - dragStartClientX
    const dy = e.clientY - dragStartClientY
    setTransform(scale.value, dragOriginX + dx, dragOriginY + dy)
  }

  function onPointerUp(): void {
    isDragging.value = false
  }

  return {
    scale,
    x,
    y,
    zoomIn,
    zoomOut,
    reset,
    onWheel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    isZoomed,
    isDragging,
  }
}
