<script setup lang="ts">
// ASSEMBLY ONLY. No behaviour, no store access, no layout maths, no state.
//
// This mirrors the reference's `GalleryView.vue:96-120`, which is a composition
// root and nothing else — every behaviour lives in the component it mounts.
//
// ── THE SEAM CONTRACT ────────────────────────────────────────────────────────
// Each seam below is a mounted element that publishes its own stable
// `data-slot`, so this file stays assembly only and a probe can find a seam by
// name. Nothing is threaded in from here: the children read the store, or take
// a literal such as `placement`. The order is load-bearing — filling one seam
// cannot disturb another.
//
// "Each" is the word doing the work, and it is a claim about six other files
// that nobody re-reads when they edit one of them. It goes stale silently: a
// child drops its attribute, this header still reads true, and the probe finds
// nothing and reports the seam missing. So when a probe misses a seam, read
// `[...document.querySelectorAll('[data-slot]')].map(e => e.dataset.slot)`
// against this list first — and fix the child or this paragraph. Narrowing the
// claim to "every seam except…" is how the exception becomes permanent.

import { PhCaretLeft, PhCaretRight, PhUploadSimple } from '@phosphor-icons/vue'
import { computed, ref } from 'vue'

import { can, readShellPerms } from '@/shared/perms'

import GalleryBackground from './GalleryBackground.vue'
import GalleryChrome from './GalleryChrome.vue'
import GalleryEmptyState from './GalleryEmptyState.vue'
import GalleryGrid from './GalleryGrid.vue'
import GalleryPagination from './GalleryPagination.vue'
import GallerySidebar from './GallerySidebar.vue'
import MobileChrome from './MobileChrome.vue'
import SettingsToolbar from './SettingsToolbar.vue'
import UploadModal from './UploadModal.vue'
import { t } from './gallery-i18n'
import { useGalleryMobileView } from './use-gallery-mobile-view'
import { useGallerySidebarToggle } from './use-gallery-sidebar-toggle'

// The sidebar's open state, from its ONE holder. This is the seam's exception to
// "no store access": the toggle below has to read and flip something, and the
// something is `store.sidebarOpen` via the view-local hook — never a local copy.
// See `use-gallery-sidebar-toggle.ts` for why the hook exists. (The phone hook
// below borrows the very same pair through the same hook — it adds a READER of
// the state, never a second holder.)
//
// Destructured rather than namespaced (`sidebar.open`), because a ref nested in a
// plain object is NOT unwrapped by `strictTemplates`: `:aria-expanded` needs the
// boolean, not the `ComputedRef`. Top-level setup refs unwrap in both the template
// and its types, so these two names are the unwrapped values everywhere below.
const { open: sidebarOpen, toggle: toggleSidebar } = useGallerySidebarToggle()

// The phone breakpoint, and the one state a phone has to correct: a drawer
// restored open from the desktop prefs. The hook owns both facts (media query +
// the single close), so this file stays assembly only. See its header.
const { phone } = useGalleryMobileView()

/**
 * ── «ДОБАВИТЬ ФАЙЛ В БИБЛИОТЕКУ» (2026-12-08) ────────────────────────────────
 * One modal, two entry points: the desktop chrome strip and the phone bar. The
 * modal owns the whole flow (`UploadModal.vue`), so this file only owns WHETHER
 * it is open — the same split as every other seam in this view.
 *
 * The affordance is front-gated on `download`, the permission the endpoint
 * enforces (`require_permission('download')`). `shared/perms` fails CLOSED on a
 * shell with no payload, so a session that cannot upload never sees the button;
 * the server stays the authority either way.
 */
const uploadOpen = ref(false)
const canUpload = computed<boolean>(() => can(readShellPerms(), 'download'))

function openUpload(): void {
  uploadOpen.value = true
}
</script>

<template>
  <!--
    The mockup mounts `GalleryBackground` here, NOT in `GalleryView.vue`. It is
    mounted in the mockup's `App.vue`, the app root, as a SIBLING of `GalleryView`
    — and that sibling slot is the seam this port lost, because MediaVault's app
    root is `MediaVaultApp.vue`, which stage 1 owns and this task must not edit. A
    gallery that shipped without the ground would not BE the mockup, so the
    sibling relationship is reproduced HERE instead: the two are siblings again,
    with the ground behind the view and `.gv-view`'s own `z-index: 1` still the
    stacking answer that `GalleryView.vue`'s comment below describes. What sits in
    that slot is a static vignette since 2026-11-14; the sibling relationship is
    what this paragraph is about and it did not change.

RESOLVED 2026-10-11, HERE rather than in the shell. The blocker was never the
     tokens — `.v2c-bg` reads `--v2c-bg` and nothing else (`GalleryBackground.vue`),
     which `mediavault/style.css` declares, so the layer
     had colour and still painted nothing. It was
     STACKING: `.mv-shell` (`MediaVaultApp.vue:57`) is `background: var(--bg)`,
     which is opaque, and `.mv-main` (`MediaVaultApp.vue:63-68`) is
     `position: relative` with `z-index: auto`, so NEITHER is a stacking context.
     With no stacking context between `.v2c-bg` and the root, its `z-index: -1`
     placed it behind `.mv-shell`'s own background instead of behind the gallery,
     and an opaque `#121212` covering the layer is indistinguishable from a
     gallery with no background at all.

     The mockup never hit this because its `.app` (`App.vue:29`) declares no
     background and no `z-index`, so there was nothing opaque to fall behind.

     `isolation: isolate` below is the fix, and it is deliberately on THIS file
     rather than on `.mv-shell`: `MediaVaultApp.vue` owns the SPA shell for all
     five of its routes, and making the shell a stacking context there would
     change the containing block for every other view as well. Isolating the
     gallery instead means `.gv-view` becomes the stacking context, its own
     background paints first, and `.v2c-bg`'s `z-index: -1` now resolves against
     the gallery — which is the answer it was written for. Same one-declaration
     mechanism the comment here previously proposed for the shell, applied at the
     narrowest scope that fixes it.
  -->
  <div class="gv-stack">
    <GalleryBackground />

    <div class="gv-view">
    <!--
      SLOT header — NOT MOUNTED HERE, and that is the seam.
      The mockup's `AppHeader.vue` held the wordmark, the nav, the theme toggle and
      the SIDEBAR COLLAPSE TOGGLE. None of it is ported: MediaVault's shell already
      renders the only header (`MediaVaultApp.vue:30` → `shared/AppHeader.vue`), the
      owner did not ask for a second one, and `GalleryViewSeamGuard.test.ts:47-52`
      asserts the string `AppHeader` never appears in the gallery view. The theme
      toggle needs no gallery-side answer for the same reason — the app header's
      own `toggleTheme()` + `useThemeWave` (`shared/AppHeader.vue:45-60`) is the
      mechanism, and it is the one already wired.

      WHAT IS LOST, AND IT IS NO LONGER THE COLLAPSE CONTROL. The wordmark, the nav
      and the theme toggle all still have their answer outside the gallery — the
      shell renders the only header — and nothing here is invented to replace them.
      The SIDEBAR COLLAPSE TOGGLE, though, was in this list until 2026-10-12 and is
      not any more: the owner asked for it in the gallery (see the `#panel` slot
      below), so it is the one control that came back without its header, and it
      sits in the chrome strip rather than beside the header because the header is
      not this view's to edit. `GalleryUiChromeControls` still asserts no `<header>`
      and no `data-testid="sidebar-toggle"` here, which is the correct guard on the
      thing that would actually be a second header — not on the control itself.
    -->

    <div class="gv-body">
      <!--
        SLOT sidebar. GallerySidebar.vue takes no props — it reads the store
        itself — and publishes `data-slot="sidebar"`.

        It is here in the TEMPLATE and nowhere in the LAYOUT, and it is a FLEX
        ITEM again — the left one. Above 599.98px `GallerySidebar.css` gives it
        276px of in-flow width — the 260px card plus the 16px it floats by — so
        the wall is measured around it and its column count moves with the
        collapse: measured on the running app, 7 masonry columns open and 8
        collapsed at 1920px. That repack is not a problem to solve here, it is the
        thing `use-grid-layout`'s `ResizeObserver` and its 200ms trailing debounce
        exist to absorb, and below 599.98px the same component leaves the flow
        entirely and becomes a fixed drawer, so the repack stops with it.
      -->
      <GallerySidebar />

      <div class="gv-main">
        <!--
          PHONE CHROME — the compact bar, and the ONLY chrome below 600px.
          The desktop silhouette is unmounted there rather than hidden: its
          eighteen controls and its notch are the thing the phone frame replaces,
          and leaving them in the DOM behind `display: none` would keep eighteen
          controls in no view at all. Above 600px this component is not mounted,
          so desktop is byte-for-byte what it was: notch, 8px drop, autohide.
        -->
        <MobileChrome v-if="phone" @upload="openUpload" />

        <!--
          SLOT chrome — `GalleryChrome.vue`. The toolbar row and the top pager are
          CONTENT over one filled silhouette, and this wrapper is what makes them one
          shape: the SVG is the figure, these two are drawn on it. Neither row is
          inside the other, which `chrome-controls.spec.ts:81` asserts and which keeps
          a settings strip from inheriting a navigation landmark.

          The component publishes `data-slot="chrome"` on its own root; the two seams
          below keep publishing theirs.
        -->
        <GalleryChrome v-if="!phone">
          <!--
            SLOT toolbar. SettingsToolbar.vue takes no props — the store is its
            only input — and publishes `data-slot="toolbar"`. The grid's own box is
            measured, never the viewport's.
          -->
          <template #panel>
            <!--
              SLOT sidebar toggle, FIRST inside the chrome panel frame. THE OWNER'S
              CALL, 2026-10-12: «в самое начало панели сверху (не хедер)» — at the very
              start of the top panel, NOT the header. This is the whole of the change:
              the control used to be the last child of `.gv-body`, absolutely docked
              at the row's left edge, and it is now the strip's first control. Its
              own long-form WHY lives on the button itself, below; the two facts
              that belong HERE rather than there are these.

              IT IS INSIDE THE PANEL FRAME AND NOT INSIDE `.gv-toolbar`, and that is
              load-bearing rather than tidy. `.gv-toolbar` is the strip's own
              horizontal SCROLL CONTAINER (`SettingsToolbar.css`'s `overflow-x: auto`,
              forced by seven nowrap groups against ~1.1k of column), so a control
              rendered as one of its children could scroll out of reach at the very
              widths where the strip is already overflowing. `.gv-chrome__panel` is
              OUTSIDE that scroller: it is the frame the toolbar scrolls inside, and
              a flex item of it never moves. The toggle therefore costs the strip
              42px of its 100% basis and scrolls the rest — it never wraps the
              strip, never grows the panel, and never disappears.

              IT ARRIVES THROUGH THE SLOT, so it is CONTENT over the one silhouette
              rather than a sibling of it. That is the property `GalleryChrome`
              exists to keep ("one outline has no interior edge to draw",
              `chrome-shape.ts`'s header): a second element beside the `<svg>`
              would have been a second box to measure and possibly a second edge,
              while this one is drawn on exactly the figure the toolbar is drawn on.
            -->
            <button
              class="gv-sidebar-toggle fx-spring"
              type="button"
              data-testid="gallery-sidebar-toggle"
              :aria-expanded="sidebarOpen"
              aria-controls="gv-sidebar-panel"
              :aria-label="sidebarOpen ? t('mv.gallery.sidebarHide') : t('mv.gallery.tagsTitle')"
              @click="toggleSidebar()"
            >
              <PhCaretLeft v-if="sidebarOpen" :size="18" aria-hidden="true" focusable="false" />
              <PhCaretRight v-else :size="18" aria-hidden="true" focusable="false" />
            </button>
            <SettingsToolbar />

            <!--
              THE UPLOAD DOOR, LAST IN THE PANEL FRAME — the mirror of the
              sidebar toggle's position (first) and for the same measured reason:
              it is a flex item of `.gv-chrome__panel`, OUTSIDE the toolbar's own
              horizontal scroller (`SettingsToolbar.css`'s `overflow-x: auto`), so
              it never scrolls out of reach at the widths where the strip is
              already overflowing. Same 32px box, same hairline, same
              `pointer-events: auto` — the frame is `pointer-events: none`.

              Front-gated on `download` (see `canUpload` above): the server
              enforces it, this only avoids offering a door that answers 403.
            -->
            <button
              v-if="canUpload"
              class="gv-upload"
              type="button"
              data-testid="gallery-upload"
              :aria-label="t('mv.gallery.uploadTitle')"
              :title="t('mv.gallery.uploadTitle')"
              @click="openUpload"
            >
              <PhUploadSimple :size="18" aria-hidden="true" focusable="false" />
            </button>
          </template>

          <!--
            SLOT pagination above. GalleryPagination.vue takes only `placement`,
            and derives its own `data-slot` from it, so one component fills both
            seams without hard-coding either name.
          -->
          <template #notch>
            <GalleryPagination placement="above-wall" />
          </template>
        </GalleryChrome>

        <!--
          SLOT pagination above — THE PHONE FORM (2026-11-29).
          On a phone the chrome is not mounted at all, so the seam `#notch` above
          fills does not exist and the only pager was the one at the FOOT of the wall.
          The owner: «сверху страницы (в самом начале) тоже нету пагинации, а это
          удобно очень». This is that seam, in the same component and off the same
          store — it publishes `data-slot="pagination-above"` too, so a probe asking
          "is there a pager above the wall" is answered identically at both form
          factors (only one of the two can be in the DOM: `v-if` here is the exact
          negation of the chrome's).

          It is IN FLOW, deliberately: no `sticky`, no `fixed`, no second copy of
          `MobileChrome`'s auto-hide. It sits at the START of the wall, which is what
          was asked for — a reader at the top of a page should not have to travel to
          the foot to move.
        -->
        <GalleryPagination v-if="phone" placement="above-wall-phone" />

        <!--
          SLOT wall. GalleryGrid.vue takes no props — the store and
          `useGridLayout` are its only inputs — and publishes `data-slot="wall"`.
          It is the one seam carrying runtime-written attributes as well: the
          composable stamps `data-column-count` and `data-grid-mode` onto the
          same node, so the seam name and the collapse seam are one element by
          design rather than by coincidence.
        -->
        <GalleryGrid />

        <!--
          SLOT empty. GalleryEmptyState.vue takes no props and publishes
          `data-slot="empty"`. Its ROOT is always mounted, whatever the reason
          — at `data-state="none"` and `height: 0` beside a full wall of tiles.
          Only the body inside it is gated, so the wrapper reserves no space
          when there is nothing to say. An element that appears only when it has
          something to report cannot be waited for: a probe polling for
          `[data-slot="empty"]` would have to catch it mid-state, which is the
          race the always-mounted root exists to remove.
        -->
        <GalleryEmptyState />

        <!-- SLOT pagination below — same component, `placement="below-wall"`. -->
        <GalleryPagination placement="below-wall" />
      </div>
      <!--
        `</div>`, not `</main>`. THE PORT'S SECOND FORCED SEAM, and it is the same
        one the mockup's `<main>` above was: MediaVault's shell already owns the
        page's only main landmark — `MediaVaultApp.vue:46` wraps the routed view in
        `<main class="mv-main">`. A second `<main>` inside it gives the page two main
        landmarks, which is an accessibility defect and not a styling preference; the
        mockup could use one because its `App.vue` had no `<main>` at all. The class,
        the flex row and every declaration below are untouched — only the element
        name changes.

        THE ROW IS BACK TO EXACTLY TWO CHILDREN, and that is the shape
        `GalleryUiSidebarGeometry` has always destructured (`[sidebar, main] = body.children`).
        It held a third — the sidebar toggle — until 2026-10-12, when the owner moved
        it to the start of the chrome strip (see the `#panel` slot above). The row is
        now the sidebar and the main column and nothing else, so a sibling inserted
        here would be the SECOND new element rather than the first, and it would not
        silently renumber the two the guard reads.
      -->
      </div>

      <!--
        THE UPLOAD MODAL. Mounted at the view root and OUTSIDE `.gv-body`, so it
        never becomes a third flex item of the row `GalleryUiSidebarGeometry`
        destructures (`[sidebar, main] = body.children`). A `<dialog>` is promoted
        to the top layer when opened, so its position in this tree is about
        ownership, not stacking: the view opens it and the view closes it.
      -->
      <UploadModal :open="uploadOpen" @close="uploadOpen = false" />
    </div>
  </div>
</template>

<style scoped>
/*
  ── THE THREE TOKENS THE APP LAYER DOES NOT DECLARE ────────────────────────────
  Every other token the ported files read — `--v2c-surface`, `--v2c-on-surface`,
  `--v2c-shadow`, `--v2c-primary`, `--border`, `--radius-md`, `--font-display` —
  is already defined by `mediavault/style.css:42-131` (dark) and `:137-194`
  (light). Those are NOT re-declared here: a second copy of a value the app already
  owns is a second answer to the same question, and it would be the `--primary`
  defect class this project has already been bitten by.

  THESE THREE, though, resolve to NOTHING in this build — measured, not guessed:
  `grep -- --v2c-state-hover|--ease-out|--focus-ring src/mediavault/style.css`
  returns no declaration, while the ported stylesheets read all three. An undefined
  custom property inside `color-mix()` or `transition:` is not an error the browser
  reports — the declaration is simply dropped.

  So they are declared HERE, on this view's root, where they INHERIT down to every
  seam below and cannot escape the gallery. The values are the mockup's own, from
  its `styles/tokens.css:95-98, 245` — transcribed, not re-derived.

  ── A FOURTH ONE USED TO BE HERE, AND THAT WAS THE WHITE-CHIP DEFECT ──────────
  `--v2c-accent: var(--v2c-primary)` sat on this rule until 2026-10-11, and it was
  a trap rather than a fix. It is a token MediaVault does not declare anywhere:
  `style.css:42-131` publishes the ten `--v2c-*` of the M3 scale and `--v2c-accent`
  is not one of them. Declaring it here made every consumer depend on this file's
  scoped style reaching them, which is exactly the coupling a token layer exists to
  remove — and it is invisible in review, because the declaration is right there
  next to the reads it feeds.

  All 21 reads in `ui/` now name `--v2c-primary` directly, in
  `var(--v2c-primary, #6366f1)` form: `--v2c-primary` is the accent role in this
  scale and is the only `--v2c-*` with a light override (`style.css:162`, `#4338ca`),
  so the hairline follows the theme through the token layer instead of through one
  indirection declared 200 lines away. `#6366f1` is that same token's dark value
  (`style.css:77`) — a fallback that is never reached while the sheet loads, and
  the project's sanctioned escape hatch when a token might be missing.
  `GalleryUiTokens.test.ts` pins both halves: no `--v2c-accent` anywhere under `ui/`,
  and every read of it replaced rather than deleted.
*/
.gv-view {
  --v2c-state-hover: rgba(255, 255, 255, 0.08);
  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --focus-ring: 0 0 0 3px color-mix(in srgb, var(--v2c-primary) 45%, transparent);

  /* ─── TYPOGRAPHY, BOUND TO THE OWNER'S TWO-FAMILY TOKENS (2026-10-11) ────────
     RESTORED, NOT INVENTED. `mediavault/AGENTS.md` §"TWO OWNED SETTINGS" records
     this as an owner decision dated 2026-10-08: Medeo Sans for body, Unbounded
     for headings, ratified and pinned by `__tests__/MediaVaultFonts.test.ts`. The
     gallery port lost it because the mockup ships its own typography, so every
     ported component carries a stack that never asks the host app for a font.

     Why it is bound HERE and not per component. The whole gallery is one subtree
     under this box, so one declaration reaches every seam — sidebar, chrome,
     toolbar, both pagers, the wall, the empty state — and nothing outside it.
     Writing `font-family` into eighteen files would be eighteen chances to get the
     stack wrong; writing it into the token layer is forbidden (`mediavault/AGENTS.md`
     §"DESIGN TOKENS": ADD tokens, never rename or delete; the layer is frozen).

     Why the FALLBACK LITERAL and not the bare `var(--font)`. Same self-reference
     invariant `GalleryEmptyState.css:44-56` records for `--font-display`: this
     build's contract is `var(--token, <literal>)`. A bare `var(--x)` is CYCLIC if
     `--x` is ever removed from `:root`, which is guaranteed-invalid, and the
     browser drops the whole declaration — the gallery would fall back to the UA
     serif with nothing in the console to say why. The literal is `style.css:66`'s
     own value, `'Medeo Sans', sans-serif`.

     Headings do NOT come from here. Unbounded is for headings and the header
     wordmark ONLY (`style.css:69-76`), and applying it at the root would put
     Unbounded on every chip, button and page number in the app. The two heading
     surfaces in the ported gallery bind it themselves: `.gv-heading`
     (`GallerySidebar.css`) and `.gv-empty__title` (`GalleryEmptyState.css`). */
  font-family: var(--font, 'Medeo Sans', sans-serif);

  /*
    Full-bleed: no `max-width`, no container cap, on any level. The reference bans
    both (`GalleryView.vue:53-65`) and a capped gallery wall at 1440px leaves a
    dead band the tiles never use.
  */
  position: relative;
  /* Above the `z-index: -1` background layer — the static vignette, since
     2026-11-14. There is no grain overlay in this build: `.grain` has no rule
     anywhere under `mediavault/`, which is why the stub `<div>` went with the
     blobs. */
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 100vh;
}

/* ─── FORM CONTROLS ARE NOT INHERITED, SO THE ROOT SAYS THE FAMILY AGAIN ────────
   THE DEFECT (measured 2026-10-12 in Chromium at 1440px). The inheritance chain
   is unbroken and correct all the way down — `.gv-stack`, `.gv-view`, `.gv-main`,
   `.gv-wall` each compute `Medeo Sans, sans-serif` — and then it BREAKS at
   `BUTTON.gv-tile`, which computes `Noto Sans`. 59 controls: every `.gv-chip` in
   the sidebar, every tile, the scrim, both pagers, the toolbar toggles. A scan of
   all author rules found `directRules: []` for the tile — nothing in this subtree
   sets a family on it, which is the tell.

   Cause: `font-family` is an INHERITED property, and `<button>` / `<input>` /
   `<select>` / `<textarea>` are FORM CONTROLS. The UA stylesheet hands them the
   platform UI font through a `font` shorthand, and a shorthand assignment beats
   inheritance, so the chain stops at each one. `--font` was never the problem — it
   is declared once in `mediavault/style.css:66` and resolves, and Medeo Sans is
   genuinely loaded at 6 weights. No correction to the token layer can reach these
   elements, because inheritance is not the mechanism that applies to them at all.

   Stated HERE, once, for the whole subtree, rather than per component: a future
   `<button>` in the gallery is correct by default, and the four existing
   `font-family: inherit` declarations
   (`SettingsToolbar.css:121`, `GalleryPagination.css:254`,
   `GalleryEmptyState.css:115`, `GallerySidebarSearch.vue:164`) stay as they are —
   they bind one control each, this binds the RULE.

   Four `:deep()` arms and not one `:is()`: a scoped SFC rule compiles to
   `.gv-view <compound>[data-v-<this component>]`, and the chips, the tiles and the
   pager buttons are rendered by CHILD components whose internals carry THEIR scope
   id, never this one — so without `:deep()` the rule would match `.gv-view` itself
   and nothing else, and would read as correct in review.

   `var(--font, …)` rather than `inherit` is the same computed value — `.gv-view`
   declares it one rule above, so re-reading the token and inheriting it agree —
   and the token form is this gallery's contract everywhere else
   (`GalleryUiFontTokenFallbacks.test.ts`, `GalleryUiFontPurity.test.ts`).

   `font-size` is deliberately NOT reset here. `font-size: inherit` on a type
   selector outranks a class rule, so it would silently beat `.gv-btn`'s own `14px`
   (`SettingsToolbar.css:123`) and `.gsb-input`'s `12px`; every control in the
   gallery declares the size it wants, and the UA's `13.333px` is a separate
   question from the family. */
.gv-view :deep(button),
.gv-view :deep(input),
.gv-view :deep(select),
.gv-view :deep(textarea) {
  font-family: var(--font, 'Medeo Sans', sans-serif);
}

/* ─── THE STACKING BOUNDARY THAT MAKES THE BACKGROUND VISIBLE ────────────────
   Added 2026-10-11 (owner: «также они должны ПЕРЕНЕСТИ ФОН»). Read the template
   comment above before changing anything here.

   `position: relative` is what makes this box the CONTAINING BLOCK for
   `GalleryBackground`'s `.v2c-bg`, which is `position: fixed` (`GalleryBackground.vue:18`)
   — claimed to be load-bearing twice over, not just for stacking. It was load-bearing
   ONCE. Read both halves before changing anything here, because the second one was
   the wrong CSS:

     1. STACKING. `isolation: isolate` makes `.gv-stack` a stacking context, so
        `.v2c-bg`'s `z-index: -1` resolves against THIS box instead of against the
        root. Without it, `position: fixed` has no ancestor stacking context
        between it and the canvas, so `-1` puts the layer behind `.mv-shell`'s
        opaque `background: var(--bg)` (`MediaVaultApp.vue:57`) and the gallery
        shows nothing. The mockup never hit this — its `.app` root (`App.vue:29`)
        has no background and no z-index, so there was nothing opaque to hide
        behind.

      2. CONTAINMENT — **THIS PARAGRAPH WAS WRONG UNTIL 2026-10-12, AND IT IS WHY
         THE HEADER WAS OCCLUDED.** It used to read "making this box the containing
         block keeps the field inside the gallery column", as though `position:
         relative` did that. It does not: a containing block for a `position: fixed`
         descendant comes from `transform`, `perspective`, `filter`,
         `backdrop-filter`, `will-change` or `contain`, and `position: relative`
         is none of them. So `.v2c-bg` stayed VIEWPORT-anchored, `inset: 0` put its
         box at y=0, and the field painted straight over `header.app-header` — which
         was never hidden, only covered: `.gv-stack` is a positioned stacking
         context, so it paints at step 8 of the root's paint order, after the static
         header's background (step 4) and its text (step 5).

         The fix is NOT the one this paragraph used to imply, because every real
         containing-block property is either banned here (`filter` /
         `backdrop-filter`) or re-anchors the sidebar's own fixed drawer and scrim
         (`contain: paint`), and because anchoring a viewport-SIZED field to a box
         as tall as the whole gallery would make it scroll away instead of staying
         fixed to the viewport — the requirement the owner stated when the field was
         still two blobs («также они должны ПЕРЕНЕСТИ ФОН»), and one the switch to a
         static vignette did not change. So the field stays viewport-anchored
         and viewport-sized, and its `inset` clears the header by its measured
         height (`GalleryBackground.vue`, `inset: 56px 0 0`). It is a duplicated
         number, deliberately: the shell is not editable from this view, and
         `GalleryUiHeaderClearance.test.ts` reads `shared/AppHeader.vue` off disk
         and fails the moment the two stop agreeing.

   Why a wrapper at all: `isolation` on `.gv-view` alone CANNOT work. `.v2c-bg`
   is a SIBLING of `.gv-view` (see the template), not a descendant, so isolating
   `.gv-view` would build the stacking context on a box the layer is not inside.
   The stacking context has to be their COMMON ancestor, and this view's own root
   is the only element in the gallery that can be one — `MediaVaultApp.vue`'s
   `.mv-shell` belongs to the shell and to all five routes, so isolating there
   would change the containing block for every other view too.

   `width: 100%` + `min-height: 100vh` mirror `.gv-view` exactly, so the wrapper
   is invisible as a box: the layer fills the same area the gallery already
   occupied and no layout shifts. `display: block` is the default and is left
   unstated rather than added for show. */
.gv-stack {
  position: relative;
  isolation: isolate;
  width: 100%;
  min-height: 100vh;
}

/* The flex ROW: sidebar | main. Full-bleed, so the sidebar's width is the only
   thing between the main column and the viewport edge. Two in-flow children
   above 599.98px and one below, where the sidebar is a fixed drawer and this row
   holds nothing but the wall. */
.gv-body {
  /* NO `position` — and that is a change, dated 2026-10-12.
     The row declared `position: relative` for exactly one reason: it was the
     containing block for the absolutely-docked sidebar toggle, which floated at
     its left edge and cost the wall zero width. The owner moved that control to the
     start of the chrome strip, where it is IN FLOW, and nothing else in this row is
     positioned:
       · `.gv-sidebar` is a static flex item above 599.98px and `position: fixed`
         below it — and `position: relative` was never a containing block for a
         fixed descendant anyway (no transform/filter/contain on this box);
       · `.gv-panel` is `sticky`/`relative` within the sidebar's own box;
       · `.gv-scrim` is `position: fixed` and reaches the viewport regardless;
       · everything inside `.gv-main` is positioned against `.gv-main`, `.gv-chrome`
         or the tile, never against this row.
     So the declaration was inert for every other element and is deleted rather than
     left behind a WHY that names a control which is no longer here. */
  display: flex;
  flex-direction: row;
  align-items: stretch;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  min-height: 0;
}

/* `.gv-sidebar` has NO rule here, and that is an ownership decision rather than
   an omission. Its geometry is the whole of its own file — column width, drawer
   insets, card, scrim, both collapses — and this file owns the row it sits in.
   `GallerySidebar.css` therefore declares `flex: 0 0 auto` and `min-width: 0`
   itself, once, where the rest of its box is declared; a second copy here would
   be a second answer to "how wide is the sidebar" that only survives by both
   copies agreeing. */

.gv-main {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  /*
    THE load-bearing declaration in this file. A flex item's automatic minimum
    size is its min-content width, so without `min-width: 0` this column
    refuses to shrink below the packed wall's intrinsic width and the
    `ResizeObserver` never sees a shrink at all.

    It is load-bearing twice over now. A viewport resize is one reason, and it is
    the reason it always was. The other is the sidebar collapse: the sidebar
    column's width disappearing has to reach the observer, or the wall would sit
    there at the old column count with the space it was just given back going
    unused. That is the stream the 200ms trailing debounce in `useGridLayout`
    coalesces, and it is why this file's comment here used to exist at all.

    The 16px gutter is FINAL, not a placeholder, and it is the gutter for the
    WHOLE wall. It is also the clearance between the sidebar's right edge and the
    chrome silhouette's left edge, which is the contract the owner asked for: the
    silhouette sits in THIS column, so its left edge is the sidebar's width plus
    these 16px, at every width, and it cannot cross over the sidebar. There is
    no left inset beyond the 16px because the column itself is the inset: the
    sidebar spends its `--gsb-inset` INSIDE its own width, so its card's right
    edge — and the column's — are the same x, and the wall gains no hidden
    column. Measured at 1920px: sidebar column 0..276, card 16..276, silhouette
    292, so the card's 16px left inset costs the wall nothing.
  */
  min-width: 0;
  padding: 16px;
}

/* ─── THE SIDEBAR TOGGLE ─────────────────────────────────────────────────────
   A 32px square, IN FLOW as the first item of `.gv-chrome__panel`'s row — the
   strip's first control, which is where the owner asked for it
   («в самое начало панели сверху», 2026-10-12).

   IT IS IN FLOW NOW, and the previous answer to that — `position: absolute; left: 0;
   top: 16px` on the row — is gone for the same reason the old one was chosen and
   then dropped. Out of flow was the answer to "a button must not cost the wall
   width"; but this control no longer sits beside the wall at all, it sits INSIDE a
   strip that is already a scroll container and already gives up width to the
   seven groups it holds. A floating square there would have been painted over the
   strip's first group (Density), so the strip would either cover it or the control
   would cover a control. Being the row's first item is the arrangement the owner
   asked for and the one that has no collision to solve.

   ── WHY IT CANNOT MOVE THE SILHOUETTE ────────────────────────────────────────
   `GalleryChrome.vue` builds ONE path from this panel's own measured box, so
   anything that changed the panel's height would redraw the whole figure — and the
   notch with it. Three numbers make the move free, and all three are asserted in
   `GalleryUiSidebarToggle.test.ts` rather than trusted:
     · the toggle is 32px and the toolbar row is 41 (`SettingsToolbar.css`'s 33 +
       3 + 3 + the ring's 2), so the frame's height is still the toolbar's;
     · `align-items: center` on `.gv-chrome__panel` (`GalleryChrome.css`) is what
       keeps the 32px box from STRETCHING to the cross size — the default
       `stretch` would make it 41 tall and read as a different control;
     · the strip takes `flex: 1 1 auto` against the toggle's `flex: none`, so the
       free space is absorbed by the scroller and the panel's WIDTH is unchanged
       too. `.gv-toolbar` keeps `min-width: 0`, so that shrink can go all the way
       to zero and the strip scrolls instead of pushing the chrome wider.

   The 10px left margin is the same inset the strip itself uses — `SettingsToolbar.css`'s
   `padding: 3px 10px` — and for the same reason: the silhouette's top corners are
   drawn at `RADIUS = 13`, so a control flush to the frame's left edge would sit
   against the arc rather than inside the card.

   `pointer-events: auto` is NOT optional. `.gv-chrome__panel` carries
   `pointer-events: none` (`GalleryChrome.css`) because it is a frame over a moving
   background; the toolbar re-enables itself for exactly this reason, and a control
   inside the frame that forgot to would be invisible and dead.

   THE PRESS. `fx-spring`, MediaVault's own gated spring (`mediavault/style.css`),
   applied as a class and NOT reimplemented. The hover hairline snaps — it declares
   no `transition`, because a local one would need a reduced-motion gate and this
   file is asserted to carry zero of them (`GalleryUiFxMotionGates`). The collapse
   the click triggers is the sidebar's own 0.35s flight, already gated in
   `GallerySidebar.css`, so the only motion on this control is somebody else's.

   The focus ring is the pager and search controls' own pattern: a 2px accent
   outline, never `box-shadow` (the tile's `--focus-ring` shadow belongs to the
   tile) and never `outline: none` (the accessibility floor fails any
   `:focus-visible` rule whose outline computes to zero width). */
.gv-sidebar-toggle {
  /* `flex: none` is what makes the shrink arithmetic above exact: with a default
     `flex-shrink: 1` this box would give up a slice of its 32px to the strip's
     basis and render a 30px-wide button. */
  flex: none;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  margin: 0 0 0 10px;
  color: var(--v2c-on-surface);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 8px;
  cursor: pointer;
  pointer-events: auto;
}

/* The strip's own hover, transcribed from `.gv-btn`'s: an accent HAIRLINE on a
   transparent background, never a filled pill. `SettingsToolbar.css` states the
   argument — the reference calls this surface "a hairline" — and this control now
   sits among those controls, so it borrows their treatment rather than keeping a
   glass card that used to float over the wall and has nothing to float over now. */
.gv-sidebar-toggle:hover {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-on-surface);
}

.gv-sidebar-toggle:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 1px;
}

.gv-sidebar-toggle svg {
  width: 18px;
  height: 18px;
}

/* ── THE UPLOAD DOOR ─────────────────────────────────────────────────────────
   The sidebar toggle's own recipe, mirrored to the other end of the strip: a
   32px box, `flex: none` so the toolbar's basis absorbs the shrink, the same
   accent HAIRLINE instead of a filled pill, and `pointer-events: auto` because
   `.gv-chrome__panel` is `pointer-events: none` (a frame over a moving
   background). The 10px margin is the strip's own inset, so the control sits
   inside the silhouette's 13px corner arc rather than against it.

   THE COLOR IS `--v2c-on-surface-variant`, not the toggle's `on-surface`: the
   toggle changes STATE (it collapses the panel) and this one opens a door, so it
   reads as secondary until hover. Hover promotes it to the same on-surface ink. */
.gv-upload {
  flex: none;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  margin: 0 10px 0 4px;
  color: var(--v2c-on-surface-variant);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--v2c-primary, #6366f1) 8%, transparent);
  border-radius: 8px;
  cursor: pointer;
  pointer-events: auto;
}

.gv-upload:hover {
  border-color: color-mix(in srgb, var(--v2c-primary, #6366f1) 22%, transparent);
  color: var(--v2c-on-surface);
}

.gv-upload:focus-visible {
  outline: 2px solid var(--v2c-primary, #6366f1);
  outline-offset: 1px;
}

.gv-upload svg {
  width: 18px;
  height: 18px;
}
</style>