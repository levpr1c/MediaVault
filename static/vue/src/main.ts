import { mountLightbox } from './lightbox/mount'
import './style.css'

// ── Shell bundle (bridge) ──
// The authenticated HTML shells used to load twelve `static/legacy/*.js` files
// as separate `<script>` tags. They are TypeScript modules under `src/shell/`
// now and ship in this bundle, which `templates/base.html` loads once. Import
// order inside `src/shell/index.ts` is the old script order — that is the
// contract, not a detail. `src/shell/boot.ts` is the one exception: it is a
// separate classic entry because it must run before first paint.
import './shell'

/* ── Lightbox singleton (state + window.Lb + app + popstate) ── */
mountLightbox()
