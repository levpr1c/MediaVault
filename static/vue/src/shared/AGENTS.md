# shared/ кросс-сборочный слой (`static/vue/src/shared/`)

- 33 code-файла / 5 972 LOC. Импортируется из нескольких SPA-точек входа одной сборки (`admin`, `content-mgmt`, `mediavault`, `portal`, `settings`) и из `lightbox/mount`.
- Ключевое: `AppHeader.vue` + `BrandWordmark.vue` (+ `Sfx`/SfwPlate), `modal/` (`ModalShell`, `useModalMotion`), `notify/` (`NotifyHost`, toast-стек), `viewer/ComicViewer.vue`, `lightbox`-мост, `sfw/` (shared SFW state + `test_sfw`), `api.ts`, `color.ts`, `tagChipStyle.ts` (`tagChipWash`, `tagChipStyle`), `tagOrder.ts` (`CATEGORY_ORDER`: artist/character/copyright/general/meta — общий порядок для content-mgmt/лайтбокса; в галерее Obsidian свой порядок), `themeSource.ts` (`uiTheme`), `perms.ts` (`hasPerm`), `viewer`.
- **Темы/цвета:** `theme/theme.css` — единственный канонический файл цветов всех SPA (`--th-*`, dark/light, Obsidian, портал, категории, бейджи). Каждая SPA-сборка импортирует его в своём `style.css` и только алиасит локальные имена токенов. Компоненты/стили не хардкодят цвета вне `theme.css`; при добавлении цвета сначала добавь токен в `theme.css`.
- Одна сборка (`vite.config.ts`, `BUILD_STEP=apps` + `shell`); «шести сборок» и `static/legacy`, `desing-v2.md` больше нет.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Общий слой не должен зависеть от конкретной SPA-сборки; токены/темы читать через `var(...)` с fallback или `uiTheme`.
- Не дублировать общие компоненты в разделах; не менять `CATEGORY_ORDER` без синхронной проверки `LightboxTagOrder`.
- Анимации — motion-v + `useReducedMotion`/CSS gate; `prefers-reduced-motion` обязателен.
- Тесты: `bunx vitest run`; общие тесты лежат в `src/__tests__/`.
