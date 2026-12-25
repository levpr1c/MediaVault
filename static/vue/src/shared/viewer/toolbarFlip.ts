/**
 * Toolbar swap FLIP bookkeeping for the Lightbox.
 *
 * The desktop viewer renders TWO `LightboxToolbar` instances:
 *   • the normal toolbar inside `.lightbox-media` (absolute, bottom of the
 *     media column);
 *   • the zoom-overlay toolbar (fixed, bottom-centre of the viewport).
 *
 * They are swapped with `v-if` the instant zoom toggles, which used to make the
 * toolbar teleport. This module lets the outgoing instance leave its measured
 * box behind and the incoming instance pick it up on its own mount, so the
 * toolbar can FLIP from the old rect to the new one with transform only.
 *
 * The hand-off is deliberately short-lived: a rect older than `FRESH_MS` is
 * discarded, so closing the viewer (which unmounts the toolbar without a
 * replacement) cannot leak a stale starting box into the next open.
 */

export interface ToolbarRectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface ToolbarFlipState {
  x: number
  y: number
  scaleX: number
  scaleY: number
}

interface StoredRect {
  rect: ToolbarRectLike
  at: number
}

const FRESH_MS = 180
const store = new Map<string, StoredRect>()

function hasBox(rect: ToolbarRectLike | null | undefined): rect is ToolbarRectLike {
  return !!rect
    && Number.isFinite(rect.left)
    && Number.isFinite(rect.top)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width > 0
    && rect.height > 0
}

export function rememberToolbarRect(
  key: string,
  rect: DOMRect | ToolbarRectLike | null,
  now: number = Date.now(),
): void {
  if (!hasBox(rect)) return
  store.set(key, {
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    at: now,
  })
}

export function consumeToolbarFlip(
  key: string,
  current: DOMRect | ToolbarRectLike | null,
  now: number = Date.now(),
): ToolbarFlipState | null {
  const entry = store.get(key)
  store.delete(key)
  if (!entry) return null
  if (now - entry.at > FRESH_MS) return null
  if (!hasBox(current)) return null

  const x = entry.rect.left - current.left
  const y = entry.rect.top - current.top
  const scaleX = entry.rect.width / current.width
  const scaleY = entry.rect.height / current.height
  const identity = Math.abs(x) < 0.5
    && Math.abs(y) < 0.5
    && Math.abs(scaleX - 1) < 0.005
    && Math.abs(scaleY - 1) < 0.005
  if (identity) return null
  return { x, y, scaleX, scaleY }
}

/** Test seam only: forget any pending hand-off. */
export function clearToolbarFlip(): void {
  store.clear()
}
