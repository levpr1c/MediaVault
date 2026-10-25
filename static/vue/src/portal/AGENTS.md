# portal SPA (`static/vue/src/portal/`)

**По `git ls-files`: 12 файлов в git / 3938 LOC / 4 `.ts` + 7 `.vue` + 1 `.css`, 0 подкаталогов.** Отдаёт ТРИ страницы (home / login / setup) из ОДНОГО бандла. Своя сборка `vite.portal.config.ts` -> `dist/portal/assets/portal.{js,css}`, отдаётся через `templates/{home,login,setup}.html`. **Ни vue-router, ни Pinia.** Вход `portal.ts:4` sniff-ит `#mv-home ?? #mv-setup ?? #mv-login`; `mount.ts:14-22` синхронно монтирует ровно один из трёх компонентов. `routes.ts` — статическая таблица `href` для ПОЛНЫХ ЗАГРУЗОК СТРАНИЦ между SPA, не роутер. Хранилище — голый `reactive()` (`store.ts:27`). **Без Tailwind.** Авторитет по дизайну — `desing-v2.md` в корне репо.

```
portal/
├── style.css     2431   58% of the folder. ALL tokens live here, none in the SFCs
├── SetupApp.vue   747   3-step first-run wizard; one 880px card
├── HomeApp.vue    329   2x2 app-tile grid, parallax, quick-access panel
├── LoginApp.vue   198   glass card + 2FA second step
├── PortalToolbar.vue 95 + AccountDropdown.vue 77  theme/lang; logout, outside-click close
├── routes.ts      102   SECTIONS: id, i18n key, href, icon, perm
├── store.ts        53   role / permissions / mediaDirEmpty
├── PortalBackground.vue 17  pure CSS mesh (login/setup), no three.js
├── WarningBanner.vue   30  store.mediaDirEmpty -> role="alert"
└── mount.ts 22 + portal.ts 5   pick component by sniffed mount id
```

## ОДИН БАНДЛ, ДВА ТОКЕН-ДИАЛЕКТА — ТАБЛИЦА РАСХОЖДЕНИЙ

Портал — ЖИВОЕ дизайн-направление; settings — МЁРТВОЕ (`desing-v2.md:3-7`). Токен-диалект портала НЕ переносим. Замерено по собственным `:root` пяти сборок:
| Токен | portal (`portal/style.css`) | mediavault / admin / settings | content-mgmt |
|---|---|---|---|
| accent | `--accent: #6366f1` `:28`, светлая `#4f46e5` `:72` | `#64b5f6` | `#f59e0b` |
| текстовая пара | `--fg: #e7e7f5` `:30` + `--fg-dim: #9d9db8` `:31` | `--text` (4 вхождения) + `--text2` (2 вхождения) | как слева |
| bg | `linear-gradient(160deg,#0b0b18 0%,#101029 100%)` `:37` | `#121212` | `#121212` |
| radius | `--radius: 20px` `:51` + `--radius-sm: 12px` `:52` | `8px` | `8px` |
| decor | `--g1..--g6` `:38-43`, `--conic` `:44`, `--grain-op` `:47` | нет | нет |

Замеры подтверждают полный раскол: у портала 2 вхождения `--fg:` и 0 `--text`; у остальных четырёх 0 `--fg` и 4 `--text*`. Порталу также принадлежат `--glass-bg` `--glass-border` `--input-bg` `--input-border` `--shadow` `--danger` `--success`, причём `--shadow` здесь — буквальный box-shadow, а в mediavault — ЦВЕТ (`desing-v2.md:71`).

**Внутри портала поверх глобального — ещё два диалекта.** Home использует scoped M3-блок `.v2c` `:1002-1045` (индиго `--v2c-primary #6366f1`, поверхности `#1a1c26 / #1e2030 / #262836`). Login и setup используют `.m3p-scope` `:1715+`, который АМБЕР (`--m3p-accent: #f59e0b`). Селектор, выбирающий между ними, — `class="m3p-scope"` на mount-div, и живёт он в ШАБЛОНЕ БЭКЕНДА, а не в каком-либо `.vue`: несут его `templates/login.html:27` и `templates/setup.html:27`, а `templates/home.html:27` — голый `<div id="mv-home">`. Правка того класса перекрашивает страницу.

## ГДЕ СМОТРЕТЬ

| Задача | Расположение |
|---|---|
| Глобальные токены (тёмная) | `style.css:26-61`, под комментарием `Do not remove.` (`:25`) |
| Светлая тема | `style.css:70-99`, объявлена после `:root` при равной специфичности, решает порядок в исходнике |
| Токены M3 у home | `style.css:1002-1045` (`.v2c`), раскладка `:1048`, fixed-декор `:1058` |
| Токены login/setup | `style.css:1715+` (`.m3p-scope`); только glass-карточке разрешён `backdrop-filter` (`:1745-1747`) |
| Перф-переопределения токенов | `style.css:2084-2087` (`--perf-blur-card`, `--perf-blur-blur`) |
| Волна темы | `shared/fx/themeWave` задаёт `--x`/`--y`; портал забирает их через `:root[style*="--x:"]` `:2044`, чтобы его правила `::view-transition-*` никогда не столкнулись с правилами другой сборки. Кроссдокументный opt-in `@view-transition { navigation: auto; }` `:1851` даёт login -> home переход |
| Ярусы эффектов | бэкенд `effects_level` 0..3 (`src/app/services/settings_ops.py:57`, применяется `:78`), рендерится как `html[data-effects-level]`; CSS чтит 0/1/2 в `:2175` `:2195` `:2213`, легаси `data-no-effects` в `:174` `:178`. Уровень 3 = полный. e2e фиксирует куку `mv-effects-level=1` |
| Навигация + гейтинг | `routes.ts:41-88` `SECTIONS`; `routeVisible` `:90`, `visibleRoutes` `:96`, `sectionVisible` `:100` |
| Персистенция темы | `PortalToolbar.vue:24` localStorage-ключ `mv-theme`, самопочинка DOM `:47-49`, fire-and-forget POST `:60-66` |

## HOME FREEZE — регион под байтовой защитой

`style.css:987` `/*! HOME-FREEZE-START */` до `:1702` `/*! HOME-FREEZE-END */`. `tests/e2e/home-freeze.spec.ts:126` вырезает тот регион из обоих — `tests/e2e/__fixtures__/home-freeze/portal.baseline.css` и собранной `dist/portal/assets/portal.css` — и на `:149` ассертит байтовое равенство. Тот же сьют, кроме того, снимает скриншоты `/` с `maxDiffPixels: 0` в 4 комбинациях. Всё новое — ПОСЛЕ `:1702`, потому перф-`:root` и сидит на `:2084` и сам так пишет на `:2081`.

## СОГЛАШЕНИЯ

- Новый токен портала: определяй его после `HOME-FREEZE-END`. Копируй ЗНАЧЕНИЯ между сборками, никогда ИМЕНА (`desing-v2.md:93` называет `--fg`/`--fg-dim` дубликатом роли `--text` и отказывается его переносить).
- Шаблоны бэкенда владеют mount-div и его scope-классом. Правка `templates/*.html` — это и правка стилей портала.
- Каждая анимация требует ОБА гейта — `prefers-reduced-motion` и `effects-level`. Никакого `prefers-color-scheme` нигде (упоминается только в ассертах тестов).
- `backdrop-filter` — только на карточке login, никогда не на каждом тайле (`desing-v2.md:314`).
- Иконки `@phosphor-icons/vue`, только `weight="duotone"`, размеры 14 / 16 / 18 / 20 / 24 / 28.
- «Пилюли» `999px` / `9999px` — счётные бейджи и чипы, не контролы.
- Ключи i18n живут под неймспейсом `portal.*` (`routes.ts:3`); имена токенов никогда не локализуются.

## АНТИ-ПАТТЕРНЫ — ЭТОТ ПРОЕКТ

- Не считай имя токена переносимым. `--fg` существует только в портале; `--text2` в `:root` портала НЕ определён, поэтому `style.css:649` `.portal-hint { color: var(--text2) }` разрешается в `inherit`, а не в `transparent`. Тот баг невидим — потому и выжил (`desing-v2.md:295`).
- Не править внутри `HOME-FREEZE`. Осознанный редизайн -> перегенерировать `__fixtures__/home-freeze/portal.baseline.css`, по сообщению падения в `home-freeze.spec.ts:153`. **ЗАМЕРЕНО 2026-10-15: путь той перегенерации сейчас МЁРТВ, а гард красный по причинам, старше любой работы над баннером.** Vite 8.2.2 минифицирует CSS через lightningcss, который выбрасывает комментарии `/*!`, так что свежая `dist/portal/assets/portal.css` не несёт НИ ОДНОГО маркера `HOME-FREEZE`, тогда как закоммиченный фиксчер (обе копии, байт-в-байт) их всё ещё носит. Поэтому сьют падает внутри `sliceOf` на `home-freeze.spec.ts:140` — `marker /*! HOME-FREEZE-START */ missing` — ДО любого байтового сравнения. Воспроизведено прогоном против свежей сборки портала. Копировать собранный CSS поверх фиксчера НЕ лечит это; это лишь уничтожает последний сохранившийся снапшот. Два кандидата в фикс, ни один не взят: `build.cssMinify: false` в `vite.portal.config.ts` (маркеры выживают, портал отдаёт неминифицированный CSS) либо перевязка гарда на регион ИСХОДНИКА `style.css` вместо вывода сборки.
- Баннер предупреждения о хранилище (`style.css:1248` главное правило + его части `-dot` `:1324` / `-text` `:1337` / light `:1349`; замороженный регион на этом рабочем дереве — `:990-1789`, а фикс 2026-10-16 дописан на `:2432`) сидит ВНУТРИ замороженного региона и 2026-10-15 был переодет в язык карточек T18: локальные токены `--v2c-bn-*`, радиусы 12 (панель) / 6 (чип), грань с prism-градиентом под маской `mask-composite: exclude` (рецепт скопирован из `.m3p-login-card::before`), янтарная пара плюс собственное переопределение `[data-theme='light']`. Home НЕ несёт `.m3p-scope` (только `templates/login.html:27` / `setup.html:27`), поэтому те значения объявлены на самом `.v2c-banner` и никогда не наследуются от m3p-секции. Раннее заявление, хранится лишь как запись того, что оно НЕ могло доказать: «проверено в настоящем браузере (Playwright **Firefox** — chromium в этой среде не установлен — против собранного `portal.css` и точной копии подмножества DOM страницы home): тёмная + светлая на 1440x900, ширины 390 и 320, и `effects-level=0`; `documentElement.scrollWidth - innerWidth === 0` во всех случаях». **Тот прогон не мог увидеть дефект центровки — и не увидел.** Две причины, обе структурные: он снимал СТАТИЧЕСКУЮ копию подмножества DOM home, поэтому там не было `motion-v` и, стало быть, инлайн-стилистики, оказавшейся причиной; и он смотрел только на `documentElement.scrollWidth - innerWidth`, чего элемент `position: fixed` не касается.
- **Баннер в настоящем приложении не был отцентрован до 2026-10-16.** Замороженное правило центрует через `left: 50%` + `transform: translateX(-50%)` (`:1261-1262`), но `WarningBanner.vue` — `motion.div`, и motion-v пишет `transform: none` ИНЛАЙН, как только spring устаканивается (замер инлайн-стиля: `opacity: 1; transform: none;`). Инлайн перебивает таблицу стилей, `translateX(-50%)` исчезает, и ЛЕВЫЙ КРАЙ баннера попадает ровно на центр вьюпорта. Замер на НАСТОЯЩЕМ бандле (`templates/home.html`, отрендеренный с `media_dir_empty: true`, плюс собранные `portal.js` / `portal.css`), Playwright Firefox, 2026-10-16: 1440 → left 720, 900 → left 450, 390 → left 195, 320 → left 160 — то есть центр бокса сидел в **+215.5 / +215.5 / +179 / +144 px** правее центра вьюпорта. `docOverflow` был **0 на каждой ширине и до, и после фикса** — ровно поэтому старая проверка была к нему слепа.
- **ПОЧИНЕНО 2026-10-16, только CSS.** `.v2c-banner` теперь центрируется ПОЗИЦИОНИРОВАНИЕМ, а не трансформом — `left: 0; right: 0; margin-inline: auto` (вместе с замороженным `width: max-content`) дописано на `:2432`, строго ПОСЛЕ `HOME-FREEZE-END`, по собственному соглашению этого файла. Замороженный срез байт-в-байт (sha256 региона `HOME-FREEZE-START..END` не изменился; diff — 39 добавленных строк, 0 удалений), значит снапшот гарда остаётся валидным для того, что в нём сохранилось. Независимость от transform, поэтому inline-стиль motion-v больше не вернёт сдвиг, и spring по `y` по-прежнему работает. Перезамерено на том же стенде при 1440 / 900 / 390 / 320: смещение центра баннера **0 px** на всех четырёх; отступы на телефоне симметричны (`390 → left 16 / right 374`); переполнения документа нет. Скриншоты на 1440 и 390 осмотрены, а не только проассерчены. Гард: `src/__tests__/WarningBannerCentring.test.ts` — ассертит, что ДЕЙСТВУЮЩЕЕ (последне-объявленное) правило `.v2c-banner` центрует маржинами, держит `width: max-content` и сидит после `HOME-FREEZE-END`. У happy-dom нет layout-движка, поэтому тот гард — исходный контракт, а НЕ геометрическое доказательство; цифры выше — из браузерного прогона.
- **Баннер рисуется ТОЛЬКО на HOME — никогда на login, никогда на setup.** Единственная точка монтирования — `HomeApp.vue:164`, а `window.MV_HOME_CONFIG` (единственный источник `media_dir_empty`, читается в `store.ts:42`) инжектится одним лишь `templates/home.html:26`; конфиг-скрипта в `login.html` / `setup.html` нет, а `LoginApp.vue` / `SetupApp.vue` `WarningBanner` никогда не импортируют. Подтверждено живьём 2026-10-16 через Playwright Firefox: `/login` → 0 `.v2c-banner`; `/setup` → 303 на `/login`, когда пользователь существует, то есть до него там тогда даже не добраться. ОТДЕЛЬНЫЙ легаси-баннер несёт то же сообщение в `static/legacy/shared/init.js:42-90` (`#mediaDirWarning`, full-width `div`, `justify-content: center`, стало быть уже отцентрован) и рисуется только при `page !== 'home'` на легаси-страницах — он не элемент портала, и портал его никогда не показывает.
- Три имени классов баннера — несущие нагрузку API: `WarningBanner.test.ts` находит `.v2c-banner` / `.v2c-banner-text` / `.v2c-banner-dot` по имени и ассертит `role="alert"`. Сам `WarningBanner.vue` рестилем 2026-10-15 НЕ тронут — тот был целиком по CSS — и фикс центровки 2026-10-16 так же целиком по CSS: компонент, его использование `motion-v` и все три имени классов не изменялись.
- Не вешай градиент, привязанный к вьюпорту, на прокручиваемую сетку. Градиентный `--bg` корректен для страницы и был явно ОТВЕРГНУТ как база галереи: на прокрутке в тысячу элементов он показывает видимый шов и перекрашивает весь вьюпорт на каждую страницу (`desing-v2.md:67`). Наоборот, не «уплощай» `.portal-bg` у home.
- Не добавляй `transform`, `filter`, `backdrop-filter` или `will-change: transform` к `.v2c` (`style.css:1048`). У неё только `position: relative` — именно поэтому `position: fixed; z-index: -1` у `.v2c-bg` (`:1058`) сегодня и работает: любое из тех четырёх свойств превращает `fixed` в `absolute`, и декор уезжает со скроллом. В файле 8 декоративных слоёв `position: fixed` (`:120` `:163` `:870` `:905` `:1058` `:1107` `:1142` `:1236`).
- Не импортируй сюда `shared/perms` в ожидании того же ответа. `store.ts:33-37` `hasPerm(perm)` читает ТОЛЬКО `store.permissions[perm] === true` без фолбэка на `ROLE_PRESETS`, тогда как `shared/perms.ts:84-94` падает в пресет роли. Модератор без явной записи видим в shared и скрыт в портале. Портал вообще не импортирует `shared/perms`; `routes.ts:19` использует свой собственный.
- Не сливай персистенцию темы с `shared/AppHeader.vue` молча: `AppHeader` POST'ит `/api/theme` без localStorage, `PortalToolbar` хранит `mv-theme` и сам чинит DOM.
- Не добавляй роутер, Pinia-хранилище, Tailwind, `window.innerWidth` или npm-зависимость без явного одобрения.
## КОМАНДЫ

```bash
cd static/vue && npx vite build --config vite.portal.config.ts   # portal only -> ../dist/portal/assets/portal.{js,css}
cd static/vue && npm run build                                    # vue-tsc gates all six, then all six builds
cd static/vue && npx playwright test --config tests/e2e/playwright.config.ts home-freeze
cd static/vue && npm run test -- portal HomeApp WarningBanner      # vitest, no server needed
uv run python src/run.py                                          # :5050; e2e self-skips without it
```

## ЗАМЕТКИ

- **Предупреждение о рабочем дереве.** `portal/style.css` несёт НЕЗАКОММИЧЕННЫЙ diff (11 добавлений, 19 удалений), меняющий рукописные правила `@font-face` на `@import '@ibm/plex-sans/css/ibm-plex-sans-all.min.css'` + три веса `@fontsource/unbounded` на `:8-11`. `mediavault/style.css` несёт diff того же класса. Оба гнут правило «без новых зависимостей»; помечено, не нормализовано. Хуже: diff портала УДАЛЯЕТ три строки `@font-face` с `Unbounded-*.woff2`, лежащие сразу за `HOME-FREEZE-START`, поэтому байтовый гард на `home-freeze.spec.ts:126` на следующей сборке портала УПАДЁТ, пока фиксчер не перегенерирован.
- `desing-v2.md` (корень репо, 355 строк) В GIT и чист, не удалён. Раздел 14 — обязательный для агентов список DO / DON'T; раздел 12 перечисляет неподтверждённые заявления и известные дефекты, включая тот, что НИ ОДИН брейкпоинт не подтверждён реальным рендером. Все номера строк выше — числа РАБОЧЕГО ДЕРЕВА: здесь `style.css` — 2263 строки, у HEAD — 2271, где `:root` начинается с `:32`.
- 5 vitest-файлов касаются портала: `src/__tests__/{portal,HomeApp,WarningBanner,WarningBannerCentring}.test.ts` и `src/__tests__/security/unauthorized.test.ts`. `PortalBackground.vue` рендерится только когда `<html>` несёт `data-three-bg="1"` (флаг `three_bg` на бэкенде); `data-no-effects` убивает его из CSS без всякого JS.
