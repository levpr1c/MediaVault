# Дизайн-система

Самодостаточный документ. Всё, что нужно, чтобы собрать на нём интерфейс
**в любом проекте**, без доступа к исходникам, из которых он вырос.
Числа проверены расчётом контраста по WCAG 2.1; места, где значение
приблизительное, помечены явно.

---

## 0. Как перенести

Порядок обязателен: **сначала токены, потом компоненты.** Экраны, которые
взяли компоненты и оставили чужие токены, выглядят как соседний продукт.

1. Скопируйте **§2.1** (`:root`) и **§2.5** (светлая тема) целиком.
2. Скопируйте остальные токены, без которых рецепты ниже не работают:
   **§3.1** шрифты · **§4.1** отступы · **§5.1** тени · **§5.3** стекло ·
   **§6.2** декор · **§10.1** кривые и длительности.
3. Подключите шрифты: `font-display: swap`, подмножества latin + cyrillic
   + cyrillic-ext, веса 400/500/600/700 основного и 400–700 дисплейного.
   Без `@font-face` страница молча уедет в `system-ui`.
4. Скопируйте рецепты нужных компонентов из §8–§9.
5. Замените содержимое: тексты, иконки, акценты — по карте замен §1.
6. Прогоните приёмку §14.

Зависимостей нет: чистый CSS, системные шрифты, любая иконографика.
Анимации пружинами — необязательны; в чистом CSS берите кривые §10.1.

### 1. Карта замен

| Что в системе | Чем заменяется у вас |
|---|---|
| Индиго-акцент и его 5 ролей | Ваш акцент. Обязателен **сет из 6 токенов** (§2.3) — не один цвет |
| 6 слоёв интерфейса (§7.2) | Ваши. Шкала обязательна, конкретные числа — нет |
| 4 уровня декора (§6.2) | Ваши. Уровень `0` обязан существовать |
| 3 брейкпоинта + `pointer: coarse` | Ваши. Считайте от ширины самого узкого поддерживаемого экрана, а не от десктопа |
| Шрифтовая пара «гротеск + дисплейный» | Любая пара. Дисплейный — только ≥24px (§3.3) |
| Формы: поле, сегменты, список, переключатель | Ваши. Новый вид контрола запрещён без состояний §7.4 |

Не переносится: любые упоминания конкретных эндпоинтов, ключей хранилища,
ролей прав и имён файлов. Это свойства хоста, а не системы.

---

## 0.5 Что документ НЕ покрывает

Обязательно к прочтению до переноса: «любая страница» означает «любая
страница, кроме перечисленного». Для пунктов ниже либо берите решения
хоста, либо дорабатывайте отдельно.

| Не покрыто | Что делать |
|---|---|
| **RTL и направление письма** | Рецепты используют логические свойства (`margin-inline-start`, `inset-inline-start`, `text-align: start`). Декоративные пятна в §6.2 заданы физическими `left`/`right` — в RTL их надо отразить вручную. Направление в системе не тестировалось |
| **Печать** | `@media print` нет. Минимум для печати: убрать декор и `backdrop-filter`, белый фон, чёрный текст, раскрыть скрытые меню |
| **Таблицы данных** | Рецепта нет вообще. Нужен: `scope` на заголовках, моноширинные цифры `font-variant-numeric: tabular-nums`, липкая шапка, выравнивание чисел вправо |
| **Уведомления (тосты)** | Слой принадлежит хосту, своего не заводим. Рецепта нет намеренно: у каждого хоста свой тост-контейнер со своим `z-index` |
| **Сложные контролы** | Чекбокс, радио, ползунок, тумблер, многострочное поле, `select`, дата — не покрыты. Собирайте из паттернов §7.3–§7.4; новый вид контрола запрещён без полного набора состояний |
| **Свои шрифты** | §3 задаёт стек и правила, но не подключает файлы. Хост подключает свои `@font-face` |
| **Лайтбокс, лайтплеер, скины тем, legacy-код** | Вне системы |
| **3D, canvas, WebGL-декор** | Вне системы |
| **Длинные слова и переносы** | `text-wrap: balance/pretty`, `overflow-wrap: anywhere` и `hyphens: auto` не расставлены — расставьте сами на текстовых блоках |
| **Битые изображения** | Fallback не описан. Минимум: рамка `--ds-border` и `aspect-ratio`, чтобы сетка не прыгала |
| **Режимы контраста ОС** | `forced-colors` и `prefers-contrast: more` не обработаны |

### Маркировка утверждений

Каждое числовое утверждение несёт метку:

- `[измерено]` — пересчитано по формуле WCAG 2.1 или снято в браузере.
  Всё в §2.3 — измерено.
- `[выведено]` — канонический выбор этого документа, а не измерение.
  Шкала радиусов §2.4, раскладка по полкам, брейкпоинты §4.4.
- `[не проверено]` — заявлено, но не подтверждено рендером на целевой
  странице. **Переносите и проверяйте сами:** брейкпоинты §4.4,
  соотношения радиусов §2.4, поведение декора на слабом GPU.

Числа без метки — ошибка документа, а не ваш промах.

---

## 1. Принципы

1. **Тёмная тема — базовая, светлая — переопределение.** Селектор
   `html[data-theme="light"]`, специфичность `(0,1,1)` — она перебивает
   `:root` `(0,1,0)` **вне зависимости от порядка исходников**. Это важно,
   когда страница подключает несколько файлов стилей: полагаться на порядок
   подключения нельзя. Автоматическая тема по системе запрещена.
2. **Поверхности тональные, а не серые.** Лестница поверхностей — холодный
   сине-серый, а не нейтральный. На превью нейтральный серый даёт грязный
   стык, тональный — нет.
3. **Стекло — режим слоя, а не цвет.** `backdrop-filter` допустим на
   липких панелях поверх прокручиваемого контента, но **никогда** на
   повторяющемся элементе сетки: сотня карточек с блюром упираются в GPU.
   Бюджет: не более одного `backdrop-filter` на экран.
4. **Акцент — не цвет текста по умолчанию.** Акцент имеет 6 ролей (§2.3).
   Заливка кнопки белым текстом и мелкий текст акцентом — разные токены,
   потому что средний насыщенный тон не даёт контраста 4.5 ни с белым,
   ни с фоном.
5. **Движение подтверждает причинность, а не украшает.** Одна длительность
   на смысл, одна кривая на смысл. Всё за `prefers-reduced-motion` (§10.4).
6. **Плотность — параметр, а не тема.** Один и тот же экран может иметь
   компактную и просторную раскладку; токены задают шкалу (§4.3).

---

## 2. Токены

Пространство имён — `--ds-` (design system). Голые `--accent`, `--bg`
и подобные не используются: в типичном проекте они уже заняты чужим
значением, и переопределение ломает чужой код молча.

### 2.1 Базовый слой

```css
:root {
  color-scheme: dark;

  /* --- Фон --- */
  --ds-bg:            #121212;   /* однотонная база, всегда */
  --ds-surface:       #1a1c26;   /* карточки, панели */
  --ds-surface-2:     #1e2030;   /* вложенные блоки, поля, скелетоны */
  --ds-surface-3:     #262836;   /* приподнятое: меню, тулбар, hover */

  /* --- Текст --- */
  --ds-text:          #e0e0e0;
  --ds-text-2:        #999999;   /* подписи, второстепенное */

  /* --- Границы --- */
  --ds-border:        #333333;   /* разделители, не интерактив (1.34 — не рамка) */
  --ds-border-light:  #6b6b6b;   /* рамки интерактивов: 3.18 на --ds-surface */

  /* --- Семантика --- */
  --ds-danger:        #ef5350;
  --ds-danger-hover:  #ff6b6b;
  --ds-success:       #66bb6a;
  --ds-warning:       #f59e0b;   /* баннер, не блокирующий; danger — для ошибок */
}
```

**Почему база однотонная.** Градиент привязан к размеру элемента-носителя.
На длинной прокручиваемой странице он либо растягивается (и при прокрутке
видно полосу, которая ползёт вместе с контентом), либо требует
`position: fixed`-слоя. Однотонная база этих проблем не имеет, а
декоративный слой выносится в §6 и включается явно.

### 2.2 Акцент — шесть ролей

Ключевое решение системы. Одна роль — один токен. Смешивать роли
нельзя: средний насыщенный тон не проходит контраст ни для мелкого
текста, ни для белой подписи на заливке.

| Роль | Токен | Где применяется |
|---|---|---|
| Границы, иконки, мелкий текст, бренд | `--ds-accent` | ссылки, чекбоксы, иконки, подписи 12–15px |
| Тот же, в hover | `--ds-accent-hover` | наведение на ссылку/иконку |
| Заливка кнопки, подпись белая | `--ds-accent-fill` | primary-кнопка, активный сегмент |
| Заливка в hover | `--ds-accent-fill-hover` | та же кнопка под курсором |
| Подпись на своём контейнере | `--ds-accent-on-container` | текст чипа на подложке своего тона |
| Кольцо фокуса | `--ds-focus` | `:focus-visible` |

```css
:root {
  --ds-accent:            #818cf8;
  --ds-accent-hover:      #a5b4fc;
  --ds-accent-fill:       #4f46e5;
  --ds-accent-fill-hover: #3730a3;
  --ds-accent-on-container: #a5b4fc;
  --ds-focus:             #818cf8;
}
```

**Правило направления hover.** Направление зависит от роли, а не от темы:

- **Голый акцент** двигается к цвету текста страницы: в тёмной теме
  светлее, в светлой темнее. Он ни на чём не лежит, ему нужно отделиться
  от фона.
- **Заливка** двигается от текста, который на ней лежит. Подпись на заливке
  всегда белая, поэтому заливка всегда темнеет — в обеих темах.

```css
html[data-theme="light"] {
  --ds-accent:            #4f46e5;
  --ds-accent-hover:      #3730a3;   /* темнее — в светлой теме так контрастнее */
  --ds-accent-on-container: #3730a3;
  --ds-focus:             #4f46e5;
  /* --ds-accent-fill и его hover НЕ переопределяются:
     пара #4f46e5 → #3730a3 валидна в обеих темах (белая подпись 6.29 → 9.93) */
}
```

### 2.3 Измеренный контраст

WCAG 2.1, AA = 4.5 для мелкого текста, 3.0 для крупного (≥24px или
≥18.66px bold) и для границ интерактивных элементов.

| Пара | Тёмная | Светлая | Итог |
|---|---|---|---|
| `--ds-text` на `--ds-bg` | 14.19 | 15.96 | AAA |
| `--ds-text` на `--ds-surface` | 12.85 | 17.40 | AAA |
| `--ds-text-2` на `--ds-bg` | 6.58 | 5.27 | AA |
| `--ds-text-2` на `--ds-surface` | 5.95 AA | 5.74 AA | AA |
| `--ds-accent` на `--ds-bg` | 6.28 | 5.77 | AA |
| `--ds-accent` на `--ds-surface-3` | 4.89 | 5.02 | AA |
| `--ds-accent-hover` на `--ds-bg` | 9.40 | 9.11 | AAA |
| белая на `--ds-accent-fill` | 6.29 | 6.29 | AA |
| белая на `--ds-accent-fill-hover` | 9.93 | 9.93 | AAA |
| `--ds-accent-on-container` на своём контейнере | 6.72 AA | 7.38 AAA | AA |
| `--ds-focus` на `--ds-bg` | 6.28 | 5.77 | AA (нужно ≥3.0) |
| `--ds-focus` на `--ds-surface-3` | 4.89 | 5.02 | AA (нужно ≥3.0) |
| `--ds-danger` на `--ds-surface` | 4.87 | 5.62 | AA |
| `--ds-danger-hover` на `--ds-surface` | 6.11 AA | 6.57 AA | AA |
| `--ds-success` на `--ds-bg` | 7.92 AAA | 4.70 AA | AA |
| `--ds-border` на `--ds-surface` | 1.34 | 1.36 | ниже 3.0 — рамка не граница |
| `--ds-border-light` на `--ds-surface` | 3.18 AA | 3.03 AA | годен для интерактивов |

**Два вывода, которые обязательны к соблюдению:**

- `--ds-border` **не граница интерактивного элемента**. Контраст 1.34
  делает её невидимой. Для кнопок и полей рамка обязана быть
  `--ds-border-light` (3.18 / 3.03) либо `--ds-focus`.
- `--ds-success` требует **светлого** шага. Зелёный `#66bb6a` на светлом
  фоне даёт 2.17 и не читается.

### 2.4 Радиусы — одна шкала

Шесть значений. Выбор — не вкусовой, а по длинной стороне элемента.

| Токен | Значение | Длинная сторона | Что берёт |
|---|---|---|---|
| `--ds-radius-xs` | `4px` | < 24px | полоски, маркеры, квадратные превью |
| `--ds-radius-sm` | `8px` | ≤ 48px | кнопка, поле, сегмент, пункт меню |
| `--ds-radius-md` | `12px` | ≤ 120px | чип, бейдж, icon-box 56px |
| `--ds-radius-lg` | `16px` | ≤ 260px | карточка 165px, выпадающий список, баннер |
| `--ds-radius-xl` | `20px` | > 260px | плитка 300–520px, панель, hero |
| `--ds-radius-pill` | `50%` | любой | аватар, счётчик, прогресс-сегмент |

```css
/* Объявление обязательно: без него каждый var(--ds-radius-*) даёт 0,
   и все радиусы молча схлопываются в прямой угол. */
:root {
  --ds-radius-xs:   4px;
  --ds-radius-sm:   8px;
  --ds-radius-md:   12px;
  --ds-radius-lg:   16px;
  --ds-radius-xl:   20px;
  --ds-radius-pill: 50%;
}

/* Потолок: круглый элемент не должен превращать углы в «каплю».
   Селектор обязателен — голая декларация без него невалидна и
   «съедает» следующее за ней правило. */
.ds-tile, .ds-panel, .ds-modal { border-radius: min(var(--ds-radius-lg), 50%); }
```

Соотношение радиуса к размеру — то, что делает форму читаемой:

| Элемент | Радиус | Доля длинной стороны |
|---|---|---|
| карточка 165px | 12px | 7.3% |
| карточка 165px | 16px | **9.7%** ← верно |
| карточка 165px | 20px | 12.1% ← «клякса» |
| плитка 300px | 20px | 6.7% ← верно |

### 2.5 Светлая тема

```css
html[data-theme="light"] {
  color-scheme: light;

  --ds-bg:           #f5f5f5;
  --ds-surface:      #ffffff;
  --ds-surface-2:    #eef0fa;
  --ds-surface-3:    #e2e5f5;

  --ds-text:         #1a1a1a;
  --ds-text-2:       #666666;

  --ds-border:       #dddddd;
  --ds-border-light: #949494;   /* 3.03 на белой поверхности */

  --ds-danger:       #c62828;   /* #d64545 даёт 4.38 на белом — мимо */
  --ds-danger-hover: #b71c1c;   /* белая подпись 6.57; #ff6b6b даёт 2.78 — мимо */
  --ds-success:      #2e7d32;   /* 4.70 на #f5f5f5; #66bb6a даёт 2.17 */
  --ds-shadow-color: rgba(0,0,0,0.1);
}
```

**В блоке светлой темы только цвет.** Радиусы, тени, кривые, длительности
одинаково читаются на обоих фонах и не переопределяются. Тени собираются из
`--ds-shadow-color` (§5.1), поэтому меняется он, а не готовые тени.

---

## 3. Типографика

### 3.1 Семейства

```css
:root {
  --ds-font:         'IBM Plex Sans', system-ui, sans-serif;
  --ds-font-display: 'Unbounded', 'IBM Plex Sans', system-ui, sans-serif;
}
```

`font-display: swap`. Подмножества — latin + cyrillic + cyrillic-ext, этого
достаточно для английского и русского без отдельной загрузки.

**Дисплейный шрифт — только на крупном.** Он нечитаем в 13px и ухудшает
контраст, если в него уходит функциональная подпись. Прало: дисплейный
шрифт только ≥24px либо ≥18.66px bold, и только для вордмарка и крупных
заголовков. Всё остальное — гротеск.

### 3.2 Базовые значения

```css
html, body {
  color: var(--ds-text);
}
body {
  font: 400 15px/1.5 var(--ds-font);
  background: var(--ds-bg);
  -webkit-font-smoothing: antialiased;
}
```

### 3.3 Шкала ролей

| Роль | Семейство | Размер | Вес | Трекинг | Примечание |
|---|---|---|---|---|---|
| Заголовок hero | display | `clamp(2.3rem, 6vw, 4.4rem)` | 800 | `-0.02em` | |
| Заголовок секции | display | 20px | 700 | `-0.01em` | |
| Заголовок карточки | гротеск | 17px | 600 | — | не 15.5px: на 15.5 карточка читается как подпись |
| Основной текст | гротеск | 15px | 400 | — | |
| Метка, eyebrow | гротеск | 11px | 700 | `0.14em` | uppercase |
| Описание | гротеск | 12.5px | 400 | — | |
| Чип, бейдж | гротеск | 11px | 600 | `0.04em` | |
| Подпись в панели | гротеск | 11px | 700 | `0.18em` | uppercase |

---

## 4. Пространство, сетка, адаптив

### 4.1 Лестница отступов

Шаг 4 с полутойками. **Лестницу нельзя нарушать** — именно из-за этого
в исходных документах числа плодились: 14, 18, 28, 34.

```css
:root {
  --ds-space-1: 4px;    --ds-space-2: 8px;    --ds-space-3: 12px;
  --ds-space-4: 16px;   --ds-space-5: 20px;   --ds-space-6: 24px;
  --ds-space-7: 32px;   --ds-space-8: 40px;   --ds-space-9: 48px;
  --ds-space-half: 6px;
}
```

Назначения: межэлементные зазоры внутри группы — `--ds-space-2…3`;
поля карточки — `--ds-space-4…5`; разрыв между секциями — `--ds-space-7…9`;
зазор сетки — `--ds-space-3` (12px).

### 4.2 Контейнер

```css
.ds-container {
  width: min(1060px, calc(100% - var(--ds-space-7)));
  margin-inline: auto;
}
```

### 4.3 Сетка

```css
/* Адаптивная сетка карточек. minmax в 240px даёт 4 колонки в 1060px —
   если нужно строго 2, задавайте число колонок явно. */
.ds-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--ds-space-3);
}
```

Плотность — параметр. Для плотной сетки (медиагалерея) колонка 165px
идёт по полке `--ds-radius-lg`.

### 4.4 Брейкпоинты

Три ширины плюс одна указательная. Считаются от самого узкого
поддерживаемого экрана.

| Условие | Что меняется |
|---|---|
| `min-width: 900px` | сетка 2+ колонок, панель уходит в боковую |
| `max-width: 700px` | сетка в одну колонку, тулбар в горизонтальную прокрутку |
| `max-width: 560px` | отступы 14px, панель выдвижной |
| `pointer: coarse` | `backdrop-filter` снимается, анимации фона выключаются |

**Не задавайте два брейкпоинта в 20px друг от друга** для сеток одного
экрана: они гарантированно пересекутся на промежутке и дадут два
противоречащих правила. Правило `min-width: 900px` и правило
`max-width: 920px` на одном элементе — прямая ошибка.

---

## 5. Тени, границы, размывы

### 5.1 Тени собираются из цвета

Одно имя — два разных типа CSS. Если токен тени содержит
`0 4px 12px rgba(...)`, а где-то ещё `rgba(0,0,0,0.3)`, это два
разных смысла под одним именем, и рано или поздно одно перебьёт другое.
Поэтому цвет и размеры разделены.

```css
:root {
  --ds-shadow-color: rgba(0,0,0,0.3);
  --ds-shadow-sm: 0 1px 2px  var(--ds-shadow-color);
  --ds-shadow-md: 0 4px 12px var(--ds-shadow-color);
  --ds-shadow-lg: 0 12px 32px var(--ds-shadow-color);
  --ds-shadow-xl: 0 24px 70px var(--ds-shadow-color);
}
```

| Размер | Где |
|---|---|
| `sm` | чипы, поля в фокусе, тонкие разделители |
| `md` | карточка в покое, hover |
| `lg` | оверлей поверх контента, всплывающая панель |
| `xl` | **максимум один герой на экран** |

Значение `70px` из старых версий выбрасывалось как «слишком большое» —
но карточка входа и есть герой. Правильное решение — не отбрасывать
размер, а ограничить его одним элементом на экран.

Смещение тени не суммируется. Не складывайте `sm` и `md`.

### 5.2 Границы

- `--ds-border` — разделители, рамки неинтерактивных блоков.
- `--ds-border-light` — вложенные рамки, рамки интерактивных элементов.
- Граница кнопки/поля — только токеном с контрастом ≥3:0 к её фону.

### 5.3 Размывы — две несмешиваемые шкалы

| Шкала | Значения | Что берёт |
|---|---|---|
| Стекло | `8px` / `18px` / `36px` | поля, меню, панели, модалка |
| Декор | `24px` / `40px` | пятна фонового слоя |

Смешивать нельзя: размыв 96px на декоре и 96px на стекле — разные
вещи по стоимости и по восприятию.

```css
/* Стекло как режим слоя: берёт цвет базы, а не свой */
:root { --ds-glass-bg: color-mix(in srgb, var(--ds-bg) 58%, transparent); }

/* Модификатор, а не переопределение базового .ds-panel из §8.2: иначе
   порядок подключения решал бы, кто победил, — а §1, принцип 1 это запрещает. */
.ds-panel--glass { backdrop-filter: blur(18px) saturate(1.4); }
/* Составной селектор обязателен: на равной специфичности базовый
   .ds-panel из §8.2 перебил бы модификатор порядком подключения. */
.ds-panel.ds-panel--glass { background: var(--ds-glass-bg); }
```

Подложка под стеклом — смесь базы и декора. В тёмной теме декор темнее
базы, поэтому контраст текста на стекле не хуже однотонной поверхности
(текст-2 на `--ds-surface`: 5.95 тёмная, 5.74 светлая). В светлой теме
декор светлее базы — там стекло допустимо только над тёмным содержимым.

---

## 6. Фон и декор

### 6.1 База

```css
body { background: var(--ds-bg); }
```

Однотонная база — по построению, а не по бенчмарку. Она не имеет
стоимости и не имеет артефактов.

### 6.2 Декор — отдельный необязательный слой

Декор включается на конкретных участках страницы и имеет ручки.

**Две независимые ручки:**

| Ручка | Атрибут | Значения | Смысл |
|---|---|---|---|
| Где можно | `data-decor` на `<html>` | `off` (по умолчанию) · `header` · `hero` · `page` | пёстрый фон только за шапкой и пустыми состояниями |
| Сколько можно | `data-effects-level` | `0` · `1` · `2` | сколько стоит декор |

| level | пятна | размыв | зерно | потолок blur стекла | тени |
|---|---|---|---|---|---|
| `0` | 0 | — | нет | нет | нет |
| `1` | 1 | 24px | нет | 8px | sm, md |
| `2` | 2 | 40px | да | 18px | sm, md, lg, xl |

```css
/* Ручки обязательны: без этих правил переключатель не делает ничего,
   и пункт приёмки «level 0 = плоский фон» невыполним. */

/* Где можно: пёстрый фон только за шапкой и пустыми состояниями.
   Гард `:not([data-effects-level="0"]):not([data-no-effects])` обязателен:
   без него правило размещения перебивает выключатели по специфичности,
   и декор остаётся видимым ровно там, где его должны были погасить. */
html:not([data-effects-level="0"]):not([data-no-effects]):not([data-decor="header"]):not([data-decor="hero"]):not([data-decor="page"]) .decor { display: none; }
html:not([data-effects-level="0"]):not([data-no-effects])[data-decor="header"] .decor { clip-path: inset(0 0 62% 0); }
html:not([data-effects-level="0"]):not([data-no-effects])[data-decor="hero"]   .decor { position: absolute; height: 620px; inset: 0 auto auto 0; right: 0; bottom: auto; }
html:not([data-effects-level="0"]):not([data-no-effects])[data-decor="page"]   .decor { display: block; }

/* Сколько можно.
   В списках очистки — ВСЕ элементы, у которых есть тень или размыв,
   иначе «плоский режим» врёт. `.ds-btn` здесь НЕЛЬЗЯ: у кнопки своя
   заливка, и подмена фона оставит белую подпись на светлой подложке
   (1.14:1). Чипы, плашки и баннеры красятся через color-mix — им подмена
   нужна. Потолок размыва — только для стеклянных слоёв, иначе обычная
   панель в повторяющейся сетке получит backdrop-filter (нарушение §1,
   принцип 3). */
html[data-effects-level="0"] :is(.decor, .grain) { display: none; }
html[data-effects-level="0"] :is(.ds-panel, .ds-panel--glass, .ds-modal, .ds-menu,
                                  .ds-banner, .ds-tip, .ds-thumb, .ds-tile, .ds-skeleton) {
  backdrop-filter: none; box-shadow: none;
}
html[data-effects-level="0"] :is(.ds-tag, .ds-notice, .ds-banner) { background: var(--ds-surface-2); }
html[data-effects-level="0"] :is(.ds-tile, .ds-thumb) { border-color: var(--ds-border-light); }
html[data-effects-level="0"] .decor::before,
html[data-effects-level="0"] .decor::after { animation: none; filter: none; opacity: 0; }
html[data-effects-level="1"] .decor::after,
html[data-effects-level="1"] .grain { display: none; }
html[data-effects-level="1"] :is(.ds-panel--glass, .ds-modal) { backdrop-filter: blur(8px); }
html[data-effects-level="2"] { --ds-grain-opacity: .04; --ds-decor-blur: 40px; }

/* Глобальный выключатель хоста и скрытая вкладка */
html[data-no-effects] :is(.decor, .grain) { display: none; }
html[data-no-effects] :is(.ds-panel, .ds-panel--glass, .ds-modal, .ds-menu, .ds-banner, .ds-tip) { backdrop-filter: none; }
/* animation-play-state НЕ наследуется: гасить надо сами псевдоэлементы.
   Псевдоэлементы недопустимы внутри :is() — весь селектор молча
   отбрасывается. Только явный перечень. */
html.page-hidden .decor::before,
html.page-hidden .decor::after,
html.page-hidden .ds-banner__dot,
html.page-hidden .ds-wordmark { animation-play-state: paused; }
```

Уровень `0` — это не «выключить анимацию», а «убрать всё дорогое»: фон,
размывы, тени. Текст и рамки остаются, иначе страница теряет структуру.

```css
:root {
  --ds-decor-opacity: .42;
  --ds-decor-blur: 24px;        /* level 1; level 2 поднимает до 40px */
  --ds-decor-drift: 30s;
  --ds-grain-opacity: 0;        /* 0 = зерно выключено */
}
html[data-theme="light"] { --ds-decor-opacity: .22; }
```

**Пятна.** Ровно два, фиксированный слой, `aria-hidden`:

```css
.decor { position: fixed; inset: 0; z-index: -1; pointer-events: none; }
.decor::before, .decor::after {
  content: ''; position: absolute; border-radius: 50%;
  filter: blur(var(--ds-decor-blur, 24px));
  opacity: var(--ds-decor-opacity);
  will-change: transform;
}
.decor::before {
  width: 560px; height: 560px; left: -140px; top: -160px;
  background: radial-gradient(circle at 35% 35%, var(--ds-accent), transparent 70%);
  animation: decor-drift-a var(--ds-decor-drift) ease-in-out infinite alternate;
}
.decor::after {
  width: 620px; height: 620px; right: -160px; bottom: -200px;
  background: radial-gradient(circle at 65% 65%, #d946ef, transparent 70%);
  animation: decor-drift-b calc(var(--ds-decor-drift) * 1.25) ease-in-out infinite alternate;
}
@keyframes decor-drift-a { to { transform: translate(80px, 50px) scale(1.1); } }
@keyframes decor-drift-b { to { transform: translate(-70px, -60px) scale(1.08); } }
```

Второе пятно — **фиксированный фуксия**, не акцент. Акцент там, где
пользователь что-то выбирает; пятно — фон.

**Длительности пятен различаются на 25%**, иначе они выровняются по фазе
и будут пульсировать вместе вместо независимого дрейфа.

### 6.3 Зерно — необязательный рецепт, не слой системы

```css
/* Только на level 2. Ниже контента. Никогда не внутри одного
   контекста наложения со скроллящимся контентом. */
html[data-effects-level="2"] { --ds-grain-opacity: .04; }
html[data-effects-level="2"] .grain {
  position: fixed; inset: 0; z-index: 0; pointer-events: none;
  opacity: var(--ds-grain-opacity); mix-blend-mode: soft-light;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='3'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}
```

Почему не в системе: `mix-blend-mode` требует читать подложку, поэтому
слой блендинга над прокручиваемой сеткой заставляет браузер пересчитывать
блендинг вьюпорта против каждого прокручиваемого узла. Это ровно тот
случай, который запрещён для стекла (§5.3), только дороже.

### 6.4 Ловушка: fixed внутри трансформированного предка

`position: fixed` вырождается в `absolute` внутри любого предка с
`transform`, `filter`, `backdrop-filter` или `contain: paint`. Пятна
отлипают от вьюпорта и едут вместе с контентом. **Проверяйте на целевой
странице до сдачи** — это самая частая поломка переноса.

---

## 7. Слои, формы, состояния

### 7.1 z-index — одна шкала

| Слой | Значение |
|---|---|
| Декор, зерно | `-1`, `0` |
| Сетка, контент | `0` |
| Тулбар, шапка | `10` |
| Липкая панель | `20` |
| Меню, выпадающий список | `40` |
| Модалка | `50` |
| Оверлей | `60` |

Зерно **не выше 50** — иначе оно ляжет поверх модалки.

Слой уведомлений принадлежит хосту. Свой не заводите: чужой хост уже
использует своё значение, и ваш слой перебьёт или будет перебит.

### 7.2 Стекло и тени по слоям

| Что | Фон | Тень |
|---|---|---|
| Карточка | `--ds-surface` | `sm` в покое, `md` в hover |
| Тулбар, кнопки | `--ds-surface-2` / `-3` | без тени — фон и так отделён |
| Липкая панель | `--ds-glass-bg` + blur 18px | `lg` |
| Модалка | `--ds-glass-bg` + blur 36px | `xl` |
| Hero-карточка | `--ds-surface` | `xl` — единственная на экран |

### 7.3 Формы

```css
.ds-input {
  background: color-mix(in srgb, var(--ds-text) 6%, transparent);
  border: 1px solid var(--ds-border-light);
  border-radius: min(var(--ds-radius-sm), 50%);
  color: var(--ds-text);
  padding: 9px 12px;
  font: 400 15px/1.5 var(--ds-font);
}
.ds-input::placeholder { color: var(--ds-text-2); }
.ds-input:focus-visible {
  outline: 2px solid var(--ds-focus);
  outline-offset: 2px;
}
```

**Фон поля — производный от текста**, не отдельное значение. Прозрачный
слой поверх токальной поверхности иначе даёт разный результат на разных
фонах.

**Правила полей, которые нельзя забыть:**

| Правило | Почему |
|---|---|
| `autocomplete` на каждом поле | Браузер и менеджер паролей подставляют значение сами. Без него пользователь вводит пароль руками каждый раз |
| `autofocus` только на одном поле страницы | Два автофокуса — браузер выберет первый, второй потеряет смысл |
| `inputmode="numeric"` на коде и PIN | Мобильная клавиатура открывает цифры, а не буквы |
| `autocomplete="one-time-code"` на коде 2FA | iOS/Android подставят код из SMS. Плейсхолдер `•×6` (короткий код) или `•×16` (длинный) |
| `spellcheck="false"` на коде и PIN | Иначе почта-клик мешает вводу цифр |
| Глаз-показ пароля | Поле пароля без toggle — самая частая жалоба. Иконка 17px, в hover — акцент |

**Загрузка в кнопке, а не только скелетоны.** `loading` из таблицы
состояний — это про списки. У кнопки отправки своё состояние:

```css
.ds-btn[aria-busy="true"] { pointer-events: none; color: transparent; }
.ds-btn[aria-busy="true"]::after {
  content: ''; position: absolute; inset: 0; margin: auto;
  width: 16px; height: 16px; border-radius: 50%;
  border: 2px solid rgb(255 255 255 / .35);
  border-top-color: #fff;
  animation: ds-spin .7s linear infinite;
}
.ds-btn { position: relative; }
@keyframes ds-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ds-btn[aria-busy="true"]::after { animation: none; } }
```

Подпись прячется через `color: transparent`, а не удалением из DOM:
иначе ширина кнопки скачет. `aria-busy` обязателен — экранный ридер
скажет «занято».

### 7.4 Состояния

| Состояние | Правило |
|---|---|
| `hover` | `transform` или рост тени, `0.2s` |
| `focus-visible` | `outline: 2px solid var(--ds-focus)`, `offset 2px`, `outline: none` на `:focus` |
| `active` / press | `scale(.96)` |
| `disabled` | `opacity: .45`, `pointer-events: none` |
| `loading` | скелетон поверх сетки, не вместо неё |
| `empty` | иконка 28, заголовок, пояснение, одно основное действие |
| `error` | текст + действие повтора, `aria-live="polite"` |
| `выбрано` | заливка акцентом + потемнение icon-box; иконка переходит в `fill` (§8.13) |
| `закрыто правами` | `aria-disabled="true"` **+ видимая причина** (замок), не только приглушение |

**Кольцо фокуса — сплошной токен, не разбавленный.** `color-mix` акцента
с прозрачностью даёт 1.77 в тёмной теме: кольцо не видно. Если визуально
нужен ореол, добавляйте его **поверх** сплошного:

```css
.ds-input:focus-visible {
  outline: 2px solid var(--ds-focus);
  outline-offset: 2px;
  box-shadow: 0 0 0 5px color-mix(in srgb, var(--ds-focus) 30%, transparent);
}
```

**Градиентный текст — только на вордмарке.** На функциональных подписях
10–13px он даёт неисчислимый контраст: в градиенте есть стоп, темнее
контрастного порога. Вордмарк — исключение, он крупный.

### 7.5 Успех — зелёный, не «просто зелёный»

Зелёный `#66bb6a` в светлой теме даёт 2.17 и не читается, поэтому
`--ds-success` переопределяется (§2.5). Плашка успеха повторяет приём баннера:

```css
.ds-notice {
  display: flex; align-items: center; gap: var(--ds-space-2);
  padding: 9px 14px;
  border-radius: min(var(--ds-radius-md), 50%);
  font: 500 13px/1.4 var(--ds-font);
}
.ds-notice--success {
  background: color-mix(in srgb, var(--ds-success) 14%, var(--ds-surface-2));
  /* Граница — чистый токен, НЕ tint 45%. tint по tint даёт 1.5–1.9:1
     и граница исчезает: тот же класс, что --border в §2.3. */
  border: 1px solid var(--ds-success);
  color: var(--ds-text);
}
.ds-notice--success .ds-notice__dot {
  width: 8px; height: 8px; border-radius: min(var(--ds-radius-pill), 50%);
  background: var(--ds-success);
}
```

Подпись плашки — обычный `--ds-text`, а не белый и не сам `--ds-success`.
На тонированном фоне это даёт 9.50 в тёмной и 12.84 в светлой, тогда как
белый на сплошном `--ds-success` в тёмной теме даёт 2.36 и не проходит.
Цвет плашки несут точка и граница, а не подпись.

Не делайте успех зелёным текстом по умолчанию: в тёмной теме он
проходит (7.92), в светлой — нет. Плашка с токеном безопаснее.

### 7.5 Стеклянная панель на фоне декора

Рецепт — `.ds-panel--glass` из §5.3, плюс тень и радиус:

```css
.ds-panel.ds-panel--glass {
  border-radius: min(var(--ds-radius-lg), 50%);
  box-shadow: var(--ds-shadow-lg);
}
```

---

## 8. Компоненты

### 8.1 Плитка раздела

```
┌─────────────────────────────┐
│  ▢ 56×56 icon-box           │  фон = акцент 12%, иконка = акцент
│                             │  radius 12px, hover: rotate -8deg scale 1.07
│  Название            17px │  гротеск 600
│  Описание            12.5px │  текст-2
│  ● 128                    11px │  чип: accent-on-container на контейнере
└─────────────────────────────┘
  padding 26px 24px
  фон surface, тень sm → md
  radius — ПО ПОЛКЕ §2.4: плитка 300px → xl (20px), 165px → lg (16px).
  Фиксированный xl на плотной сетке — клякса
```

**Размер выбирается по §2.4, а не по вкусу.** Плитка 165px получает 16px,
плитка 300px — 20px. Плитка 165px с радиусом 20px читается как клякса.

Состояния:

```css
.ds-tile { position: relative; transition: transform var(--ds-transition), box-shadow var(--ds-transition); }
.ds-tile:hover  { transform: scale(1.03) translateY(-5px); box-shadow: var(--ds-shadow-md); }
.ds-tile:active { transform: scale(.96); }
/* приглушение и замок — в блоке «Закрыто правами» ниже */
```

Угловые блики:

```css
.ds-tile::before {
  content: ''; position: absolute; inset: 0; border-radius: inherit;
  pointer-events: none; opacity: 0; transition: opacity .35s;
  background:
    radial-gradient(120px 80px at 12% 8%,  color-mix(in srgb, var(--ds-accent) 16%, transparent), transparent 70%),
    radial-gradient(90px  70px at 88% 92%, color-mix(in srgb, var(--ds-accent) 10%, transparent), transparent 70%);
}
.ds-tile:hover::before { opacity: 1; }
```


**Выбрано.** Заливка акцентом, вход CRT-эффектом, иконка темнеет:

```css
.ds-tile[aria-selected="true"] { background: var(--ds-surface-3); border-color: var(--ds-accent); }
.ds-tile[aria-selected="true"] .ds-tile__icon { background: color-mix(in srgb, #000 55%, transparent); }
.ds-tile[aria-selected="true"] .ds-tile__icon svg { fill: currentColor; }   /* §8.13: fill только здесь */
.ds-tile[aria-selected="true"]::after {
  content: ''; position: absolute; inset: 0; border-radius: inherit;
  pointer-events: none; mix-blend-mode: soft-light; opacity: .5;
  background: linear-gradient(115deg,
    var(--ds-accent), #a855f7 20%, #40e0d0 40%, var(--ds-accent) 60%, #ff0080 80%, var(--ds-accent));
  background-size: 300% 300%;
  animation: ds-crt .6s cubic-bezier(.16, 1, .3, 1), ds-drift 4s ease-in-out infinite alternate;
}
@keyframes ds-crt  { from { transform: scaleY(0) scaleX(1.4); } }
@keyframes ds-drift { to { background-position: 100% 100%; } }
@media (prefers-reduced-motion: reduce) { .ds-tile[aria-selected="true"]::after { animation: none; } }
```

**Закрыто правами.** Приглушения мало — нужна видимая причина:

```css
.ds-tile[aria-disabled="true"] { opacity: .45; filter: saturate(.5); pointer-events: none; }
.ds-tile[aria-disabled="true"]::before {
  content: ''; position: absolute; inset: 0; border-radius: inherit;
  pointer-events: none;
  background: color-mix(in srgb, var(--ds-danger) 18%, transparent);
  filter: blur(9px);
}
.ds-tile__lock {
  position: absolute; inset: 0; display: grid; place-content: center; gap: 4px;
  justify-items: center;
  background: color-mix(in srgb, var(--ds-bg) 65%, transparent);
  border-radius: inherit;
  font: 600 12px/1 var(--ds-font); color: var(--ds-text);
}
.ds-tile__lock svg { width: 18px; height: 18px; }
```

Подпись «нет доступа» обязательна: замок без текста читается как «сломалось».
На узких экранах (§4.4, ≤560px) скрывайте подпись, оставляя иконку.

**Prism-рамка.** Рамка-градиент по контуру элемента — через дырку
в маске. Работает в Chrome и Firefox, в Safari требует `-webkit-`:

```css
.ds-prism { position: relative; }
.ds-prism::before {
  content: ''; position: absolute; inset: -1.75px;
  padding: 3.5px; border-radius: inherit; pointer-events: none;
  opacity: 0; transition: opacity var(--ds-transition);
  background: linear-gradient(115deg, #ff0080, #ff8c00, #40e0d0, var(--ds-accent), #a855f7, #ff0080);
  background-size: 300% 300%;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;          /* обязательная пара для Safari */
          mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
          mask-composite: exclude;
  animation: ds-drift 10s linear infinite;
}
.ds-prism:hover::before, .ds-prism:focus-within::before { opacity: 1; }
@media (prefers-reduced-motion: reduce) { .ds-prism::before { animation: none; } }
```

`focus-within`, а не `focus-visible`: рамка должна гореть, пока фокус
внутри карточки, — иначе при переходе Tab по полям карточки рамка мигает.

### 8.2 Панель и чипы

```css
.ds-panel {
  background: var(--ds-surface);
  border-radius: min(var(--ds-radius-xl), 50%);
  padding: var(--ds-space-6);
  box-shadow: var(--ds-shadow-sm);
}
.ds-panel__head {
  display: flex; align-items: center; gap: var(--ds-space-2);
  font: 700 11px/1 var(--ds-font);
  letter-spacing: .18em; text-transform: uppercase;
  color: var(--ds-accent);
}
.ds-panel__dot {
  width: 9px; height: 9px; border-radius: 50%;
  background: var(--ds-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--ds-accent) 20%, transparent);
}
```

Чип-ссылка:

```css
.ds-chip {
  display: inline-flex; align-items: center; gap: 9px;
  padding: 9px 14px; border-radius: min(var(--ds-radius-pill), 50%);
  background: var(--ds-surface-2);
  border: 1px solid var(--ds-border-light);   /* <a> — интерактив, §2.3 */
  color: var(--ds-text-2); font: 500 13px/1 var(--ds-font);
  text-decoration: none;
  transition: background var(--ds-transition), color var(--ds-transition), border-color var(--ds-transition);
}
.ds-chip:hover {
  background: var(--ds-surface-3);
  border-color: var(--ds-accent-hover);
  color: var(--ds-text);
}
.ds-chip:hover .ds-chip__arrow { opacity: 1; transform: translateX(0); }
.ds-chip__arrow { opacity: 0; transform: translateX(-5px); transition: var(--ds-transition); }

/* Подпись на собственном контейнере тона — отдельный токен,
   потому что у неё другой контраст, чем у просто акцента. */
.ds-tag {
  padding: 4px 12px; border-radius: min(var(--ds-radius-md), 50%);
  background: color-mix(in srgb, var(--ds-accent) 12%, transparent);
  color: var(--ds-accent-on-container);
  font: 600 11px/1 var(--ds-font); letter-spacing: .04em;
}
```

**Анатомия чипа.** Четыре части, порядок не менять: точка группы,
иконка, подпись, стрелка. Стрелка появляется только на наведении.

```css
.ds-chip__dot {
  width: 7px; height: 7px; border-radius: min(var(--ds-radius-pill), 50%);
  background: var(--ds-accent);          /* цвет группы, не обязательно акцент */
}
.ds-chip__icon { width: 16px; height: 16px; flex: none; }   /* §8.13: duotone */
.ds-chip__arrow { width: 14px; height: 14px; flex: none; }   /* без веса */
```

```html
<a class="ds-chip" href="…">
  <span class="ds-chip__dot" aria-hidden="true"></span>
  <svg class="ds-chip__icon" aria-hidden="true">…</svg>
  <span>Подпись</span>
  <svg class="ds-chip__arrow" aria-hidden="true">…</svg>
</a>
```

Всё, кроме подписи, — `aria-hidden`. Смысл несёт текст.

**Подпись группы** — отдельная роль, не путать с заголовком панели:
10px/700, трекинг `.2em`, uppercase, цвет акцента группы.

```css
.ds-group {
  font: 700 10px/1 var(--ds-font);
  letter-spacing: .2em; text-transform: uppercase;
  color: var(--ds-accent);
  opacity: .85;                  /* 0.85 на 10px безопасно: 5.02 на --ds-surface */
  margin-bottom: 9px;
}
```

**Бейдж** — короткая метка рядом с названием. Отличается от чипа
(`--ds-tag`) тем, что стоит **на своём** акцентном контейнере, а не
на поверхности, и всегда uppercase.

```css
.ds-badge {
  padding: 3px 10px;
  border-radius: min(var(--ds-radius-pill), 50%);
  background: color-mix(in srgb, var(--ds-accent) 12%, transparent);
  color: var(--ds-accent-on-container);
  font: 600 10px/1 var(--ds-font);
  letter-spacing: .1em; text-transform: uppercase;
}
```

На ≤560px (§4.4) бейдж **прячется**: он не критичен, а на узком экране
налезает на кнопки шапки — см. §13.

**Ссылка в тексте:**
Ссылка в тексте:

```css
.ds-link { color: var(--ds-accent); text-decoration: underline;
           text-underline-offset: 2px; transition: color var(--ds-transition); }
.ds-link:hover { color: var(--ds-accent-hover); }
```

### 8.3 Баннер

```css
.ds-banner {
  display: flex; align-items: center; gap: var(--ds-space-3);
  padding: 11px 16px;
  border-radius: min(var(--ds-radius-lg), 50%);
  background: color-mix(in srgb, var(--ds-warning) 14%, var(--ds-surface-2));
  border: 1px solid var(--ds-warning);
  backdrop-filter: blur(8px);   /* 8px — стекло, §5.3; 12px в шкале нет */
  box-shadow: 0 8px 24px -8px rgb(0 0 0 / .3);
  font: 500 13px/1.4 var(--ds-font);
}
.ds-banner__dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--ds-warning);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--ds-warning) 22%, transparent);
  animation: ds-pulse 1.8s ease-in-out infinite;
}
@keyframes ds-pulse { 50% { opacity: .45; transform: scale(.8); } }
```

Ошибка — баннер с `role="alert"` и `--ds-danger` вместо warning.

### 8.4 Кнопка

```css
.ds-btn {
  display: inline-flex; align-items: center; justify-content: center;
  gap: var(--ds-space-2);
  padding: 10px 18px;
  border: 1px solid transparent; border-radius: min(var(--ds-radius-sm), 50%);
  font: 600 15px/1 var(--ds-font);
  cursor: pointer;
  transition: background var(--ds-transition), transform .12s, box-shadow var(--ds-transition);
}
.ds-btn--primary { background: var(--ds-accent-fill); color: #fff; }
.ds-btn--primary:hover  { background: var(--ds-accent-fill-hover); transform: translateY(-1px); }
.ds-btn--primary:active { transform: translateY(0) scale(.96); }
.ds-btn--primary:disabled { opacity: .45; cursor: not-allowed; transform: none; }

.ds-btn--ghost { background: var(--ds-surface-2); color: var(--ds-text); border-color: var(--ds-border-light); }
.ds-btn--ghost:hover { background: var(--ds-surface-3); }

.ds-btn--danger { background: var(--ds-danger); color: #fff; }
.ds-btn--danger:hover { background: var(--ds-danger-hover); }
```

Градиентной кнопки в системе нет. Заливка сплошная из
`--ds-accent-fill`: градиент из двух токенов гарантированно проходит
через стоп, где контраст белого ниже порога.

### 8.5 Segmented control

```css
.ds-seg { display: inline-flex; gap: 2px; padding: 2px; background: var(--ds-surface-2);
          border-radius: min(var(--ds-radius-sm), 50%); }
.ds-seg__item { padding: 6px 12px; border: 0; border-radius: min(var(--ds-radius-sm), 50%);
               background: transparent; color: var(--ds-text-2); font: 500 13px/1 var(--ds-font);
               cursor: pointer; transition: background var(--ds-transition), color var(--ds-transition); }
.ds-seg__item[aria-selected="true"] { background: var(--ds-accent-fill); color: #fff; }
```

### 8.6 Модалка и оверлей

```css
.ds-overlay { position: fixed; inset: 0; z-index: 60; background: rgb(0 0 0 / .6);
              display: grid; place-items: center; padding: var(--ds-space-4); }
.ds-modal {
  z-index: 50;
  width: min(380px, 100%);
  background: var(--ds-glass-bg);
  backdrop-filter: blur(36px) saturate(1.4);
  border-radius: min(var(--ds-radius-lg), 50%);
  box-shadow: var(--ds-shadow-xl);
  padding: 38px 32px 30px;
}
```

### 8.7 Прогресс по шагам

```css
.ds-steps { display: flex; gap: var(--ds-space-half); }
.ds-steps__seg { flex: 1; height: 4px; border-radius: min(var(--ds-radius-pill), 50%);
                 background: var(--ds-surface-3); }
.ds-steps__seg[data-state="done"]   { background: color-mix(in srgb, var(--ds-accent) 55%, transparent); }
.ds-steps__seg[data-state="active"] { background: var(--ds-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ds-accent) 25%, transparent); }
```

Сегмент 4px высотой с радиусом — это всегда пилюля. Не ставьте на него
радиус 6px: геометрически бессмысленно.

### 8.8 Скелетоны

```css
.ds-skeleton {
  background: var(--ds-surface-2);
  border-radius: min(var(--ds-radius-lg), 50%);
  min-height: 200px;
  /* Только прозрачность. ds-pulse масштабирует — скелетон не должен дышать. */
  animation: ds-skeleton 1.2s ease-in-out infinite;
}
@keyframes ds-skeleton { 50% { opacity: .55; } }
```

Показываются **только** при пустом наборе данных. Поверх непустой сетки
мигают и выглядят как ошибка загрузки.

### 8.9 Шапка

```css
.ds-header {
  position: sticky; top: 0; z-index: 10;
  height: 56px; padding: 0 var(--ds-space-3);
  display: flex; align-items: center; gap: var(--ds-space-3);
  background: var(--ds-surface);
  border-bottom: 1px solid var(--ds-surface-2);
}
.ds-header__actions { margin-inline-start: auto; display: flex; gap: var(--ds-space-2); }
/* Минимум 44×44 по §11. Если визуально нужен компактный квадрат —
   44×44 с рамкой, а не 32×32: 32 не попадает в тач-таргет. */
.ds-icon-btn {
  display: grid; place-items: center;
  width: 44px; height: 44px;
  /* Иконочная кнопка обязана иметь доступное имя: aria-label */
  border: 1px solid var(--ds-border-light);
  border-radius: min(var(--ds-radius-sm), 50%);
  background: var(--ds-surface-2); color: var(--ds-text-2);
  cursor: pointer; transition: background var(--ds-transition), color var(--ds-transition);
}
.ds-icon-btn:hover { background: var(--ds-surface-3); color: var(--ds-text); }
```

### 8.10 Вордмарк

Градиентный текст — единственное допустимое место. Дрейф фона — только
для вордмарка, ни для какого функционального текста.

```css
.ds-wordmark {
  font: 700 20px/1 var(--ds-font-display);
  background: linear-gradient(135deg, #ff0080, #ff8c00, #40e0d0, #6366f1, #a855f7, #ff0080);
  background-size: 300% 300%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: ds-prism 10s linear infinite;
}
@keyframes ds-prism { to { background-position: 100% 100%; } }
```

---

### 8.11 Выпадающее меню

Аккаунт-меню и выпадающий список — один и тот же паттерн.

```css
.ds-menu {
  /* ТРИГГЕР или его обёртка обязаны получить position: relative,
     иначе меню уйдёт к ближайшему позиционированному предку. */
  position: absolute; top: calc(100% + 10px); inset-inline-start: 0; z-index: 40;
  min-width: 200px; padding: var(--ds-space-2);
  background: var(--ds-glass-bg);
  backdrop-filter: blur(18px) saturate(1.4);   /* 18px — стекло, §5.3 */
  border-radius: min(var(--ds-radius-md), 50%);
  box-shadow: var(--ds-shadow-lg);
}
.ds-menu__item {
  display: flex; align-items: center; gap: var(--ds-space-3);
  width: 100%; padding: 9px 12px;
  border: 0; border-radius: min(var(--ds-radius-sm), 50%);
  background: transparent; color: var(--ds-text-2);
  font: 500 13.5px/1 var(--ds-font); text-align: start; cursor: pointer;
  transition: background var(--ds-transition), color var(--ds-transition);
}
.ds-menu__item:hover { background: var(--ds-surface-3); color: var(--ds-text); }
.ds-menu__item[aria-disabled="true"] { opacity: .45; pointer-events: none; }
.ds-menu__item--danger { color: var(--ds-danger); }
.ds-menu__item--danger:hover { background: color-mix(in srgb, var(--ds-danger) 10%, transparent); color: var(--ds-danger-hover); }
.ds-menu__sep { height: 1px; margin: var(--ds-space-2) 0; background: var(--ds-border); }
```

Кнопка-триггер несёт `aria-haspopup="menu"` и `aria-expanded`. Меню —
`role="menu"`, пункты — `role="menuitem"`. Закрытие: клик мимо, `Esc`,
потеря фокуса. При открытии фокус на первый пункт.

**Опасный пункт — в самом низу, под разделителем**, красный: так его
не нажимают случайно.

### 8.12 Изображения и превью

```css
.ds-thumb {
  aspect-ratio: attr(data-ratio type(<number>), 3 / 4);
  object-fit: cover;
  width: 100%;
  min-width: 0;              /* иначе длинное имя распирает колонку */
  border-radius: min(var(--ds-radius-lg), 50%);
  box-shadow: var(--ds-shadow-sm);
  background: var(--ds-surface-2);   /* видно, пока грузится */
}
```

```html
<!-- три правила, без которых сетка прыгает -->
<img class="ds-thumb" src="…" alt="…" loading="lazy" decoding="async"
     width="600" height="800">
```

- `loading="lazy"` на всех превью, кроме первых экрана.
- `width`/`height` обязательны — иначе страница прыгает при загрузке.
  `aspect-ratio` в CSS дублирует их для оверлеев и скелетонов.
- Битая картинка: вешайте `onerror` и подменяйте на `.ds-skeleton`.
- Видео-превью не запускается, если `matchMedia('(prefers-reduced-motion: reduce)').matches`.
- Сетка: `min-width: 0` на grid-элементе, иначе длинное имя распирает колонку.

### 8.13 Иконки

Система не поставляет иконки — она задаёт правила.

| Роль | Размер | Вес |
|---|---|---|
| Плитка, empty-состояние | 28 | duotone |
| Тулбар, кнопка | 20 | duotone |
| Чип, меню | 16 | duotone |
| Стрелка, маркер | 14 | без веса |
| Logo-бейдж | 22 | duotone |

- `fill` — **только** для выбранного состояния, не как украшение.
- **Никаких эмодзи.** Это не иконки, у них нет единого цвета и размера.
- Иконка всегда `aria-hidden`, если рядом текст. Без текста — кнопка
  обязана иметь `aria-label`.
- Иконка не является единственным носителем смысла: состояние
  подтверждайте текстом или `aria-*`, а не только формой иконки.

### 8.14 Тултип

```css
.ds-tip { position: relative; }
.ds-tip::after {
  content: attr(data-tip);
  position: absolute; bottom: calc(100% + 8px); inset-inline-start: 50%;
  transform: translateX(-50%);
  padding: 5px 9px; white-space: nowrap;
  background: var(--ds-surface-3); color: var(--ds-text);
  border-radius: min(var(--ds-radius-sm), 50%);
  box-shadow: var(--ds-shadow-md);
  font: 500 12px/1 var(--ds-font);
  opacity: 0; pointer-events: none;
  transition: opacity var(--ds-transition);
}
.ds-tip:hover::after, .ds-tip:focus-visible::after { opacity: 1; }
```

Тултип — **не единственный** способ показать подсказку: он недоступен
с клавиатуры на тач-устройствах и нечитаем на 200% зуме. Критичные
подсказки давайте текстом рядом с полем.
### 8.15 Пагинация и состояние списка

```css
.ds-status { font: 400 13px/1 var(--ds-font); color: var(--ds-text-2); }
.ds-status b { color: var(--ds-text); font-weight: 600; }
.ds-pager { display: flex; gap: var(--ds-space-2); align-items: center; }
.ds-end {
  padding: var(--ds-space-7) 0; text-align: center;
  color: var(--ds-text-2); font: 400 13px/1 var(--ds-font);
}
```

Строка состояния обязательна: `Показано **1–48** из **128**`. Без неё
пользователь не знает, грузится ещё или список кончился. Счётчик
объявляйте через `aria-live="polite"`, при смене сортировки — тоже.

---

## 9. Клавиатура

Сетка обязана быть проходима с клавиатуры целиком.

```css
.ds-grid { display: grid; gap: var(--ds-space-3); }
.ds-tile:focus-visible { outline: 2px solid var(--ds-focus); outline-offset: 2px; }
```

- Стрелки — перемещение по сетке, `Home`/`End` — края.
- `Enter`/`Space` — открыть плитку.
- `J`/`K` — следующая/предыдущая плитка линейно, **без зацикливания**:
  на первой и последней не делают ничего.
- Пока открыт оверлей, клавиши сетки не срабатывают.
- Закрытый по правам элемент — не действие: `aria-disabled="true"`
  и отсутствие обработчика, а не только визуальное приглушение.

### Формы

- `Tab` по полям в порядке чтения; `Enter` отправляет форму из любого поля.
- `Esc` отменяет несохранённое в модалке; в подтверждении — только явно.
- Ошибка поля: `aria-invalid="true"` + `aria-describedby` на текст ошибки.
  Сообщение — текстом рядом, **не** только цветом и не только иконкой.
- Обязательное поле: `required` + маркер, который не только цвет.

### Модалка

```html
<div class="ds-overlay" role="presentation">
  <div class="ds-modal" role="dialog" aria-modal="true" aria-labelledby="t">
    <h2 id="t">Заголовок</h2>
    …
  </div>
</div>
```

Обязательно: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`
на видимый заголовок. Фон получает `inert`, чтобы `Tab` не уходил за
пределы модалки. При открытии фокус — на первый интерактив или на
заголовок с `tabindex="-1"`; при закрытии **возврат фокуса на триггер**.
Длинный контент — `overflow-y: auto` и `max-height`, иначе модалка
не помещается в экран.

### Меню

`Esc` — закрыть и вернуть фокус на триггер. Стрелки — по пунктам.
`Tab` закрывает меню: это список действий, а не список фокуса.
Первый и последний пункт — **без зацикливания**.

---

## 10. Движение

### 10.1 Кривые и длительности

```css
:root {
  --ds-ease-out: cubic-bezier(.22, 1, .36, 1);      /* въезд, смещение */
  --ds-ease-pop: cubic-bezier(.34, 1.56, .64, 1);   /* появление чипа */
  --ds-transition: .2s ease;                         /* смена цвета, фон */
  --ds-theme-transition: .3s ease;                 /* смена темы */
}
```

### 10.2 Пружины

Пружины удобнее CSS для прерываемых анимаций, но требуют JS-библиотеки.
В чистом CSS берите кривые выше.

| Имя | Жёсткость/демпфирование | Где |
|---|---|---|
| `--ds-spring-sm` | `210/21` | плитка сетки, `delay: .08 + i × .09` |
| `--ds-spring-md` | `240/24` | панель, карточка |
| `--ds-spring-lg` | `320/22` | плотные списки |
| `--ds-spring-menu` | `360/26` | выпадающее меню |
| `--ds-spring-sheet` | `420/30` | шторка, модалка |

Значения `число/число` — жёсткость/демпфирование: меньше жёсткости =
медленнее и мягче.

### 10.3 Таблица движения

| Элемент | Появление | Наведение / нажатие | Выход |
|---|---|---|---|
| Шапка, тулбар | `spring-sm`, `y −14`, без задержек | — | — |
| Плитка | `spring-sm`, `y 34 scale .9`, `delay .08 + i × .09` | `scale 1.03 y −5`; press `.96`; icon-box `rotate(−8deg) scale 1.07` | `scale .9, y 12` |
| Icon-box | — | `rotate(−8deg) scale 1.07`, `0.5s` | `rotate(0) scale 1` |
| Чип-счётчик | `pop 0.35s` | — | — |
| Панель | `spring-md`, `y 20` | — | `y −12` |
| Пилюля | `spring-lg`, `scale .82 y 12`, `delay .05` на штуку | стрелка `−5px → 0`; иконка светлеет | `scale .86, y 6` |
| Баннер | `spring-md`, `y −48` | — | `y −48` вверх |
| Меню | `spring-menu`, `scale .92 y −8` | — | `scale .94, y −6` |
| Секция / карточка | `spring-md` `y 20` / `spring-sm` `y 14`, `delay .05` | карточка: тень `md` | — |
| Кнопка | — | `translateY(−1px)`; press `scale(.96)` | — |
| Оверлей модалки | `opacity 0→1`, `0.2s` | — | `opacity 1→0`, `0.15s` |
| Фокус | — | `outline 2px` + ореол, `0.2s` | `opacity 0` за `.1s` |

Выход короче входа: элемент, который уже уехал, не должен задерживать
следующий. Исключение — панель: при смене содержимого ждите окончания
выхода (`mode: "wait"`), иначе два состояния наложатся.

**Одна длительность на смысл.** Не назначайте разные длительности
одному смыслу: если стрелка едет `.2s`, то и подчёркивание едет `.2s`.

### 10.4 Гейты обязательны

**CSS-гейт:**

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
  .decor::before, .decor::after { animation: none; }
  .ds-wordmark { animation: none; background-position: 0% 50%; }
  .ds-banner__dot { animation: none; }
}
```

**JS-гейт обязателен отдельно.** Медиазапрос гасит CSS-анимации и
переходы, но не гасит то, что запускается из JS: пружины, requestAnimationFrame,
view transitions. Проверяйте в JS:

```js
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
if (reduce.matches) skipSpring();          // не запускать пружину
document.startViewTransition = reduce.matches ? undefined : orig;
```

Один гейт покрывает только CSS. Пружины требуют второго.

### 10.5 Переход между страницами

View Transitions API, одна строка, работает для любой same-origin навигации:

```css
@view-transition { navigation: auto; }
```

Круговая волна смены темы от точки клика:

```js
function wave(theme) {
  if (reduce.matches) return applyTheme(theme);
  const { x, y } = lastClick;
  const root = document.documentElement;
  root.style.setProperty('--wx', `${x}px`);
  root.style.setProperty('--wy', `${y}px`);
  const t = document.startViewTransition(() => applyTheme(theme));
  t.finished.finally(() => { root.style.removeProperty('--wx'); root.style.removeProperty('--wy'); });
}
```

```css
::view-transition-old(root), ::view-transition-new(root) {
  animation: none; mix-blend-mode: normal;
}
::view-transition-new(root) {
  clip-path: circle(0 at var(--wx) var(--wy));
  animation: ds-wave .6s ease-out forwards;
}
@keyframes ds-wave { to { clip-path: circle(150% at var(--wx) var(--wy)); } }
```

Координаты — вьюпортные, ставятся **до** `startViewTransition`, чистятся
после `finished`. Браузеры без поддертки применяют тему мгновенно, без волны.

#### Два механизма не должны делить один `::view-transition`

Кросс-документный переход и волна темы работают через **один и тот же**
псевдоэлемент `::view-transition-new(root)`. Если оба включены
одновременно, анимации складываются и переход ломается. Разводить
селектором:

```css
/* кросс-документный переход — только навигация */
@view-transition { navigation: auto; }
::view-transition-old(root) { animation: ds-fade-out .3s ease-out both; }
::view-transition-new(root) { animation: ds-fade-in .45s ease-out .14s both; }
@keyframes ds-fade-out { to { opacity: 0; } }
@keyframes ds-fade-in { from { opacity: 0; transform: scale(1.015); } }

/* волна темы — только пока на :root висят координаты */
html:not([style*="--wx"])::view-transition-new(root) { animation: ds-fade-in .45s ease-out .14s both; }
html[style*="--wx"]::view-transition-new(root) { animation: ds-wave .6s ease-out forwards; }
```

Селектор волны — именно `[style*="--wx:"]`, потому что координаты
ставятся на `<html>` только на время волны. Проверяйте обе ветки: без
разведения на медленных машинах переход залипает.

#### Не перехватывайте то, что браузер делает сам

Редирект после действия — обычный `location.href`, а не
`startViewTransition` и не ручная анимация: кросс-документный переход
браузер анимирует сам, и вмешательство только ломает его. Пружины
нужны для переходов **внутри** страницы, cross-document — зона браузера.

---

## 11. Темы, локализация

**Переключение темы** — атрибут на `<html>`, сохранение в `localStorage`,
самовосстановление рассинхрона при монтировании. Светлая тема
объявляется в правиле `html[data-theme="light"]`. Её специфичность (0,1,1)
перебивает `:root` (0,1,0), поэтому **порядок подключения не важен** —
в отличие от каскада между двумя правилами одинаковой специфичности.

**Язык** — атрибут `lang` на `<html>`, ключи в обеих локалях синхронно,
переключение без перезагрузки. Для строк, которые читает устаревший код
вне фреймворка, шлите событие смены языка.

**Ширина тач-таргетов** — минимум 44×44px. Расстояние между соседними
интерактивными элементами на узких экранах — не менее 8px.

---

## 12. Доступность

| Что | Требование |
|---|---|
| Фокус | `:focus-visible`, сплошной токен §7.4, ни одного интерактива без кольца |
| Контраст текста | ≥4.5 мелкий, ≥3.0 крупный; таблица §2.3 |
| Границы интерактивов | ≥3.0 к фону; `--ds-border` не годится |
| Декор, иконки | `aria-hidden` |
| Иконка + текст | иконка `aria-hidden`, текст рядом, не только иконка |
| Ошибка, баннер | `role="alert"` |
| Меню | `aria-haspopup`, `aria-expanded` |
| Появление/исчезновение | `aria-live="polite"` для некритичного |
| Закрытое по правам | `aria-disabled`, не действие |
| Градиентный текст | только вордмарк, не подписи |
| Воспроизведение видео | превью не запускается при `reduce` |
| Модалка | `role="dialog"`, `aria-modal`, `aria-labelledby`, `inert` на фоне, возврат фокуса на триггер, `overflow-y: auto` (§9) |
| Меню | `role="menu"` / `role="menuitem"`, `aria-haspopup`, `aria-expanded` на триггере (§8.10) |
| Сегменты | контейнер `role="tablist"`, пункт `role="tab"` + `aria-selected`; сейчас в §8.5 только `aria-selected` без контейнера |
| Счётчик результатов | строка состояния через `aria-live="polite"`, объявлять и при смене сортировки (§8.14) |
| Иконочная кнопка | `aria-label`, если рядом нет текста; §8.9 требует минимум 44×44 |

---

## 13. Что здесь ломается на практике

Не копировать, а чинить — эти грабли собраны в исходных документах.

1. **Радиус не по полке** — 20px на карточке 165px даёт кляксу. Считайте
   §2.4, а не на глаз.
2. **Кольцо фокуса из `color-mix`** — 1.77 в тёмной. Только сплошной токен.
3. **`--border` на кнопке** — 1.34, границы нет. Нужен `--border-light`.
4. **Зелёный success в светлой теме** — 2.17. Нужен отдельный светлый шаг.
5. **`auto-fit minmax` против заявленного числа колонок** — 240px в 1060px
   даёт 4 колонки, а не 2. Число колонок задавайте явно.
6. **Два брейкпоинта рядом** — `min-width: 900` и `max-width: 920`
   пересекаются, правила противоречат друг другу.
7. **Зерно над контентом** — `mix-blend-mode` заставляет пересчитывать
   блендинг против всей прокручиваемой сетки. Только ниже контента.
8. **Зерно в системе вообще** — это рецепт, а не слой. Уровень `0`
   обязан его выключать.
9. **Объявление токена, которого нет** — компонент падает молча: `var()`
   без фолбэка даёт пустое значение, а для `color` guaranteed-invalid
   даёт `inherit`, а не `transparent`, поэтому дефект невидим. Фолбэк
   делает объявление валидным и прячет проблему ещё надёжнее.
   **Проверка:** `getComputedStyle(el).getPropertyValue('--x')` должен
   вернуть непустую строку. Если возвращает `''` — токен не объявлен.
   Дублировать блок `:root` ради самодостаточности страницы можно,
   **переопределять значения — нельзя**: одно имя — одно значение.
10. **Голая декларация без селектора** — `border-radius: 16px` на
   верхнем уровне CSS невалидна. Парсер берёт текст до `{` за селектор и
   **проглатывает следующее правило целиком**: симптом — блок объявлений
   «не работает» плюс молча пропавший соседний стиль. Проверяйте каждый
   блок в документе на первую строку: селектор или `@rule`, иначе он
   съест соседа. Ловится только рендером, не чтением.
11. **Лестница без обёртки `:root {}`** — объявления токенов сами по себе
   не действуют. Без обёртки `getComputedStyle` вернёт пустую строку, а
   потребитель получит `0` вместо значения.
12. **`prefers-reduced-motion` только в CSS** — пружины и view transitions
    он не гасит. Нужен JS-гейт §10.4.
13. **`position: fixed` в трансформированном предке** — декор отлипает от
    вьюпорта. Проверять на целевой странице.
14. **Смещение теней складывают** — не складывайте `sm` и `md`.
15. **Граница-tint по tint-плашке** — `color-mix(success 45%, transparent)`
16. **Компонент красит себя напрямую, без светлой ветки** — компонент
   с собственным фоном или тенью, объявленными литералом, а не токеном,
   не светлеет вместе с темой: в тёмной он выглядит правильно, в светлой
   остаётся тёмным пятном. Симптом ловится только переключением темы.
   Поэтому **любой** цвет и любая тень внутри компонента — только через
   токен (§5.1). Это же касается `rgb(0 0 0 / .6)` у оверлея и
   `0 8px 24px -8px` у баннера: литерал допустим, только если он
   одинаков в обеих темах, и тогда он должен быть токеном.
17. **Налезание фиксированных элементов на узком экране** — бейдж
   рядом с вордмарком при 390px заезжает на кнопки тулбара, а баннер
   с однострочным `ellipsis` обрезается без переноса. Фиксированные
   элементы (§8.3, §8.9) обязаны иметь `max-width` с `100vw` минус
   отступы, а на ≤560px бейдж скрывается целиком. Проверяйте на 390px
   в обеих темах — на 1440px это не воспроизводится.
    на плашке `color-mix(success 14%, surface)` даёт 1.5–1.9:1 и граница
    не видна. Либо граница чистым токеном, либо её нет.

---

## 14. Приёмка

- [ ] Тёмная и светлая темы переключаются без перезагрузки; все
      интерактивные состояния читаемы в обеих.
- [ ] Контраст каждой пары «текст / фон» и «подпись / плашка» проверен
      расчётом, а не на глаз. В фокусе — ≥3.0 у границ.
- [ ] Кольцо фокуса видно на каждом интерактивном элементе, при
      `Tab` и при программной установке фокуса.
- [ ] `prefers-reduced-motion` гасит и CSS, и JS-анимацию; декор
      останавливается; зерно выключено.
- [ ] Тач-профиль: `backdrop-filter` отсутствует, анимации фона выключены.
- [ ] Радиусы соответствуют §2.4, у всех круглых элементов стоит `min(…, 50%)`.
- [ ] Сетка проходима с клавиатуры целиком, закрытые элементы не действия.
- [ ] Декор включён явно, `data-effects-level="0"` даёт плоский фон без
      размывов и теней.
- [ ] Ландшафт 1280 и портрет 390: нет горизонтального скролла, шапка и
      баннер не налезают друг на друга, панель фильтров не перекрывает
      контент.
- [ ] Стекло только на плавающих слоях, ни одного `backdrop-filter` на
      повторяющемся элементе сетки.
- [ ] Нет ни одной ссылки на файлы, роуты, роли или эндпоинты этого
      документа — всё, что специфично для хоста, вынесено в §1.
