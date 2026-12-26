# portal SPA (`static/vue/src/portal/`)

- 23 code-файла / 2 774 LOC. Один бандл `portal.ts`, 3 страницы по mount-id sniffing (login / setup / home); единая сборка `vite.config.ts` (`BUILD_STEP=apps`); `vite.portal.config.ts` удалён.
- Локальные имена токенов — в `src/portal/style.css` (`--accent`, `--radius: 20px`, `--fg/--fg-dim`), но их цвета алиасятся на единый `src/shared/theme/theme.css` (`--th-*`); свои hex/rgba не добавлять. `desing-v2.md` удалён и НЕ является дизайн-авторитетом; `static/legacy/shared/init.js` удалён.
- Компоненты/страницы: `HomeApp.vue`, `portal.ts`/`mount.ts`, setup-wizard, login; общие — `shared/AppHeader`, `shared/BrandWordmark`, `shared/notify`, `shared/modal`.

## СОГЛАШЕНИЯ / АНТИ-ПАТТЕРНЫ
- Не ссылаться на удалённые файлы (`desing-v2.md`, `static/legacy`, `vite.portal.config.ts`).
- Не переносить сюда токены mediavault без явного решения по дизайн-системе.
- Пакетный менеджер — Bun: `bun run build`, `bun run test` (не `npm run`).
