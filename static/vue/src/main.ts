import { mountLightbox } from './lightbox/mount'
import './style.css'

// ── Legacy-импорты (bridge) ──
// Импортируем legacy vanilla-JS модули намеренно: шаблоны (templates/*.html)
// всё ещё подключают их напрямую через <script>, а эти модули полагаются на
// глобальные объекты (window.Lb, window.Shared, _i18nData) и порядок загрузки.
// Оставляем до полной миграции шаблонов на Vue — это решение пользователя.
import '../../legacy/shared/gallery/lightbox'
import '../../legacy/shared/find-originals'
import '../../legacy/tagfetch/auto/auto'

/* ── Lightbox singleton (state + window.Lb + app + popstate) ── */
mountLightbox()
