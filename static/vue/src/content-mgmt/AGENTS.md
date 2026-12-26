# content-mgmt SPA (`static/vue/src/content-mgmt/`)

- Точка входа `src/content-mgmt/content-mgmt.ts`; единая сборка `vite.config.ts`; `vite.content-mgmt.config.ts` удалён. Стили — `content-mgmt/style.css` (Tailwind v4 — одна из двух сборок, где он разрешён; glass-токены `--glass-*`).
- 56 code-файлов / 18 023 LOC. Вьюхи: `TagManagerView`, `TagCategoriesView`, `TagFetchView`, `TagFetchAutoView`, `TagFetchManualView`, `ComicsEditorView` (удалённого `ComicsWizardView.vue` нет).
- Роутер: 7 маршрутов + редирект (см. `router` в папке); API-слой — `api/`; общие компоненты — `components/`.
- Комиксы/тег-менеджер/тег-фетч используют `shared/` (Lightbox, modal, notify, viewer), но со своими токенами.
- Плагинные вкладки/ростеры источников удалены; источник сайта — `src/sources/`.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Не тащить mediavault-токены в content-mgmt: локальные имена/диалекты расходятся, но цвета обе сборки берут из `src/shared/theme/theme.css` (`--th-*`); свои цветовые литералы не добавлять — новый цвет сначала в `theme.css`.
- Удалённые `ComicsWizardView.vue` и plugin-endpoints не возвращать.
- Формы/запросы к API — через `shared/api`, ошибки показывать пользователю, не глотать.
