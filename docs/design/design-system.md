# Дизайн-система SEOArt — вариант A «Светлый инженерный»

Нормативный документ. Источник — `docs/design/mockups/landing-a.html` (токены взяты
из его комментария, из блока `<style>` и из разметки); выбор варианта зафиксирован
в `docs/design/mockups/README.md`. Это вход для переноса дизайна в код:
`apps/web/src/app/globals.css`, `apps/web/src/app/layout.tsx`, общие компоненты
и страницы витрины и кабинета. Админка `apps/web/src/app/admin/**` в этой волне
не меняется.

Числа в документе — договор. Отступать от них можно только записав отступление
в «Приложение» (там лежат семь обоснованных отступлений, каждое со своей ценой).
Контрасты посчитаны по формуле WCAG 2.x: `L = 0.2126 R + 0.7152 G + 0.0722 B`
по линейным каналам (`c/12.92` при `c ≤ 0.04045`, иначе `((c + 0.055)/1.055)^2.4`,
где `c = канал/255`), `ratio = (L_светлое + 0.05) / (L_тёмное + 0.05)`.

## 1. Принципы

1. **Инженерный = измеримый.** Каждый отступ, кегль и радиус берётся из шкалы
   этого документа. В JSX не появляется число, которого нет в таблице.
2. **Один акцент на экран.** `accent #1D4ED8` — единственный насыщенный цвет.
   `danger` / `success` / `warning` существуют только как статус (баннер, плашка,
   бейдж, граница поля) и никогда как украшение. Акцентный фон под большим блоком
   текста запрещён: акцент — это кнопка, ссылка, номер секции, штрих 2 px.
3. **Разделители — линии, а не тени.** Граница между блоками — hairline 1 px.
   Теней ровно две: `shadow-lift` (одна на страницу — панель статистики) и
   `shadow-overlay` (только всплывающий слой). Всё остальное плоское.
4. **Контраст размеров, а не цвета.** Дисплей 108 px против текста 16 px — разрыв
   в 6,75 раза. Пустое место и номер секции делают ту работу, которую в других
   стилях делает цветное пятно.
5. **Две гарнитуры.** Sans — дисплей, заголовки, наборный текст. Mono — всё, что
   читается как инженерная мета: номера 01…08, метки, даты, спецификации, цифры.
   Третья гарнитура не появляется.
6. **Ритм неравномерный, но табличный.** Между секциями 5 / 6 / 12 / 13 / 16 rem
   — разница намеренная, но берётся она из списка §4, а не «на глаз».
7. **Запрещено:** градиентные пятна и размытые блобы; тени на всём подряд; серый
   текст `text-tertiary` и `text-disabled` как основной текст; второй акцент
   (вторая насыщенная линия в палитре); центрированные цитаты и текст по ширине;
   пилл-радиусы `rounded-full` на кнопках и карточках; скролл-джастинг; любые
   анимации, кроме `transform` / `opacity` (+ смена цвета в hover, см. §7).

## 2. Цвет

### 2.1 Роли

Все значения — hex. Роль — нормативное имя; имя CSS-переменной и класс Tailwind
в §8 (переменная короче роли: Tailwind сам добавляет префикс `bg-` / `text-` /
`border-`).

| Роль | Hex | Где применяется |
|---|---|---|
| `canvas` | `#FAFAF9` | фон страницы, фон `<header>`, фон `<footer>`, ячейки списка языков |
| `surface` | `#FFFFFF` | карточки, панели, поля ввода, кнопки-призраки, строка «поверх» canvas |
| `surface-raised` | `#FFFFFF` | единственная приподнятая панель (статистика). От `surface` отличается **не цветом**, а `border-subtle` + `shadow-lift` + `z-index: 1` |
| `surface-hover` | `#FCFCFB` | подсветка строки/ячейки в hover (`.lrow`, `.ig`) |
| `surface-sunken` | `#F5F5F4` | фон шапки таблицы, disabled-поле, фон «колодца» под кодом |
| `surface-key` | `#F7F8FE` | подложка выделенного элемента (`.ig-key`), только вместе с `accent` |
| `border-subtle` | `#E7E5E4` | все hairline-рамки и разделители, швы плотных сеток (gap 1 px) |
| `border-strong` | `#D6D3D1` | разделители плотных сеток, рамка кнопки-призрака, пунктир пустого состояния |
| `border-field` | `#8B857E` | **только** граница поля ввода/селекта/текстареа (см. §2.4) |
| `text-primary` | `#0A0A0A` | дисплей, все заголовки, наборный текст, значения в метриках |
| `text-secondary` | `#57534E` | подводки, описания пунктов, `dd`, вторичные подписи, ссылки в навигации |
| `text-tertiary` | `#78716C` | моно-мета: номера секций, даты, слаг, подсказки 12 px, `::placeholder` |
| `text-disabled` | `#A8A29E` | только неактивный контрол (§6.1). Как текст в работающем интерфейсе — запрещено |
| `accent` | `#1D4ED8` | единственная акцентная кнопка, ссылки, номер ведущей строки, штрих 2 px, фокус-кольцо |
| `accent-hover` | `#1E40AF` | hover акцентной кнопки и акцентной ссылки |
| `accent-active` | `#1E3A8A` | active (нажатие) акцентной кнопки |
| `accent-contrast` | `#FFFFFF` | текст и иконки на `accent`, `accent-hover`, `accent-active` |
| `accent-tint` | `#F7F8FE` | фон акцентного бейджа / выделенной ячейки |
| `accent-tint-border` | `#C7D2FE` | рамка акцентного бейджа |
| `danger` | `#B42318` | текст и иконка ошибки, граница поля в состоянии error, solid-кнопка удаления |
| `danger-hover` | `#9A1F14` | hover solid-кнопки удаления |
| `danger-bg` | `#FEF2F2` | фон баннера ошибки и error-бейджа |
| `danger-border` | `#FECACA` | рамка баннера ошибки |
| `success` | `#166534` | текст и иконка успеха (генерация завершена, ключ активен) |
| `success-bg` | `#F0FDF4` | фон плашки успеха |
| `success-border` | `#BBF7D0` | рамка плашки успеха |
| `warning` | `#92400E` | текст и иконка предупреждения (кредиты кончаются, адаптер не подтверждён) |
| `warning-bg` | `#FFFBEB` | фон плашки предупреждения |
| `warning-border` | `#FDE68A` | рамка плашки предупреждения |
| `band` | `#0A0A0A` | инверсная полоса финального CTA |
| `band-hairline` | `#2E2C2A` | hairline внутри инверсной полосы, рамка кнопки на полосе |
| `band-foreground` | `#FAFAF9` | текст на полосе, `focus-visible` на полосе |
| `band-muted` | `#A8A29E` | вторичный текст и номера секций на полосе |

### 2.2 Проверенные пары: текст на фоне (норма WCAG AA — 4,5:1)

Рассчитано по формуле из шапки документа. «Крупный» текст — 24 px и больше либо
18,66 px и больше при весе 700; для него норма 3:1.

| Пара | Отношение | Норма | Итог |
|---|---|---|---|
| `text-primary` на `canvas` | 18.96 | 4.5 | ok |
| `text-primary` на `surface` | 19.80 | 4.5 | ok |
| `text-primary` на `surface-hover` | 19.29 | 4.5 | ok |
| `text-primary` на `surface-sunken` | 18.15 | 4.5 | ok |
| `text-primary` на `surface-key` | 18.68 | 4.5 | ok |
| `text-secondary` на `canvas` | 7.30 | 4.5 | ok |
| `text-secondary` на `surface` | 7.63 | 4.5 | ok |
| `text-secondary` на `surface-hover` | 7.43 | 4.5 | ok |
| `text-secondary` на `surface-sunken` | 6.99 | 4.5 | ok |
| `text-secondary` на `surface-key` | 7.20 | 4.5 | ok |
| `text-tertiary` на `canvas` | 4.59 | 4.5 | ok |
| `text-tertiary` на `surface` | 4.80 | 4.5 | ok |
| `text-tertiary` на `surface-hover` | 4.67 | 4.5 | ok |
| `text-tertiary` на `surface-key` | 4.53 | 4.5 | ok |
| `text-tertiary` на `surface-sunken` | 4.40 | 4.5 | **плохо — пара запрещена** |
| `accent` на `canvas` | 6.42 | 4.5 | ok |
| `accent` на `surface` | 6.70 | 4.5 | ok |
| `accent` на `surface-hover` | 6.53 | 4.5 | ok |
| `accent` на `surface-sunken` | 6.14 | 4.5 | ok |
| `accent` на `surface-key` | 6.32 | 4.5 | ok |
| `accent-hover` на `canvas` | 8.35 | 4.5 | ok |
| `accent-hover` на `surface` | 8.72 | 4.5 | ok |
| `accent-contrast` на `accent` | 6.70 | 4.5 | ok |
| `accent-contrast` на `accent-hover` | 8.72 | 4.5 | ok |
| `accent-contrast` на `accent-active` | 10.36 | 4.5 | ok |
| `danger` на `danger-bg` | 6.01 | 4.5 | ok |
| `danger` на `canvas` | 6.29 | 4.5 | ok |
| `danger` на `surface` | 6.57 | 4.5 | ok |
| `accent-contrast` на `danger` (solid-кнопка) | 6.57 | 4.5 | ok |
| `accent-contrast` на `danger-hover` | 8.14 | 4.5 | ok |
| `success` на `success-bg` | 6.81 | 4.5 | ok |
| `success` на `canvas` | 6.83 | 4.5 | ok |
| `success` на `surface` | 7.13 | 4.5 | ok |
| `accent-contrast` на `success` | 7.13 | 4.5 | ok |
| `warning` на `warning-bg` | 6.84 | 4.5 | ok |
| `warning` на `canvas` | 6.79 | 4.5 | ok |
| `warning` на `surface` | 7.09 | 4.5 | ok |
| `accent-contrast` на `warning` | 7.09 | 4.5 | ok |
| `band-foreground` на `band` | 18.96 | 4.5 | ok |
| `band-muted` на `band` | 7.85 | 4.5 | ok |
| `text-tertiary` на `band` | 4.13 | 4.5 | **плохо — заменено на `band-muted`** |
| `text-disabled` на `surface` | 2.52 | — | вне требований: неактивный контрол (крит. 1.4.3) |
| `text-disabled` на `canvas` | 2.41 | — | то же |

### 2.3 Проверенные пары: нетекстовый контраст (WCAG 1.4.11 и 2.4.11 — 3:1)

| Элемент | Отношение | Итог |
|---|---|---|
| граница поля `border-field` на `surface` | 3.65 | ok |
| граница поля `border-field` на `canvas` | 3.49 | ok |
| `border-strong` на `surface` | 1.49 | плохо — hairline не годится как граница поля (§2.4) |
| `border-strong` на `canvas` | 1.43 | плохо — то же |
| `border-subtle` на `canvas` | 1.20 | вне требований: декоративный разделитель |
| кольцо `accent` на `canvas` (offset 3 px) | 6.42 | ok |
| кольцо `accent` на `surface` | 6.70 | ok |
| кольцо `accent` на `surface-sunken` | 6.14 | ok |
| кольцо `band-foreground` на `band` | 18.96 | ok |
| фон статуса `danger-bg` на `surface` | 1.09 | вне требований: статус дублируют текст и иконка |
| рамка `danger-border` на `surface` | 1.45 | вне требований: то же |
| рамка `success-border` на `surface` | 1.21 | вне требований: то же |
| рамка `warning-border` на `surface` | 1.25 | вне требований: то же |
| `surface-hover` против `surface` | 1.03 | вне требований: подсветка не единственный признак |

### 2.4 Правила применения цвета

1. **Граница поля — не hairline.** `border-field #8B857E` обязателен для полей
   ввода, селектов и текстареа: на `border-strong #D6D3D1` граница набирает
   только 1.49:1 и поле визуально сливается с пустым местом. В макете A полей
   нет, поэтому новых правил для витрины это не вводит — только для кабинета.
2. **`text-tertiary` не кладётся на `surface-sunken`** (4.40). В утопленной
   шапке таблицы — только `text-secondary`.
3. **`text-disabled` — только неактивный контрол.** В тексте, цифрах и подсказках
   его не бывает: 2.41:1 допустимо лишь потому, что неактивные элементы исключены
   из критерия 1.4.3.
4. **Статусные цвета не бывают фоном карточки, кнопкой «Продолжить» и украшением
   заголовка.** Разрешённые носители: баннер (bg + border + text), инлайн-бейдж,
   иконка, левый штрих 2 px, граница поля в состоянии error.
5. **Один акцентный блок на экран.** Если в секции уже есть `surface-key` с
   акцентной границей (как `.ig-key`), акцентных кнопок в этой секции не больше
   одной.
6. **Цифры табличные.** `font-variant-numeric: tabular-nums` на `<body>`; в
   колонках с числами mono обязателен, иначе колонка «пляшет» при смене данных.
7. **Перенос текущей палитры.** Измерено по коду (витрина + кабинет + общие
   компоненты, без админки): `emerald` — 82 вхождения, `rose` — 68, `red` — 41,
   `amber` — 39, `sky` — 6, `indigo` — 4, `green` — 3, `blue` — 1; всего 244
   вхождения не-нейтральных цветов. Правило: `rose|red → danger`,
   `emerald|green → success`, `amber → warning`, `sky|indigo|blue → accent`
   (второй акцент исчезает), `neutral → canvas / surface / text-*`.


## 3. Типографика

### 3.1 Стеки

```
--font-sans: ui-sans-serif, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
--font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
```

Правила:

1. Гарнитуры подключаются локально (`next/font/local`, woff2 в репозитории) —
   внешних запросов в сборке не появляется. Значения выше — fallback-стек на
   случай, если локальный файл не загрузился.
2. Дисплейные веса 620 и 650 существуют только на variable-гарнитуре
   (оси `wght`). На статичном fallback браузер округлит 620 до 700 у Arial, и
   дисплей станет тяжелее макета. Правило: либо variable-файл, либо в
   `--font-weight-*` значения 600 и 700 без промежуточных.
3. Mono — единственная гарнитура для меток, номеров, дат, слогов, спецификаций,
   API-ключей и колонок цифр. Заголовки и наборный текст mono не набираются.
4. `-webkit-text-size-adjust: 100%` на `<html>`, `antialiased` на `<body>`.

### 3.2 Шкала кеглей

`rem` при базовом `16 px`. «Десктоп» — 1440 px, «мобильный» — 360 px.
`ls` = letter-spacing.

| Шаг | Значение | 360 px | 1440 px | lh | ls | вес | Назначение |
|---|---|---|---|---|---|---|---|
| `display` | `clamp(2.375rem, 8.5vw, 6.75rem)` | 38 px | 108 px | 0.95 | −0.04em | 620 | единственный `h1` лендинга |
| `display-alt` | `clamp(2.25rem, 5.5vw, 4rem)` | 36 px | 64 px | 1.00 | −0.035em | 620 | `h2` финального CTA |
| `metric` | `clamp(2.5rem, 5vw, 3.75rem)` mono | 40 px | 60 px | 1.00 | −0.04em | 500 | цифры панели статистики |
| `headline` | `clamp(1.75rem, 3.4vw, 2.5rem)` | 28 px | 40 px | 1.10 | −0.025em | 600 | `h2` секций витрины |
| `title` | `1.75rem` (ровно) | 28 px | 28 px | 1.15 | −0.025em | 600 | `h1` страниц кабинета |
| `item-lead-title` | `1.75rem` | 28 px | 28 px | 1.20 | −0.03em | 600 | ведущая строка «журнала прогона» |
| `subhead` | `1.5rem` | 24 px | 24 px | 1.25 | −0.02em | 600 | первый заголовок в списке примеров, `h2` карточек тарифов |
| `lede` | `1.1875rem` | 19 px | 19 px | 1.60 | −0.01em | 400 | подводка hero, вступление секции; цвет `text-secondary` |
| `item-lead-body` | `1.0625rem` | 17 px | 17 px | 1.60 | −0.005em | 400 | текст ведущей строки журнала |
| `body` | `1rem` | 16 px | 16 px | 1.65 | −0.005em | 400 | основной наборный текст |
| `item-title` | `1.125rem` | 18 px | 18 px | 1.35 | −0.015em | 600 | заголовок пункта ЛЮБОГО списка |
| `control` | `0.9375rem` | 15 px | 15 px | 1.00 | 0 | 500 | подписи кнопок, тихие ссылки |
| `item-body` | `0.9375rem` | 15 px | 15 px | 1.60 | −0.005em | 400 | текст пункта списка; `text-secondary` |
| `caption` | `0.875rem` | 14 px | 14 px | 1.55 | 0 | 400 | ссылки навигации и подвала, подписи под полями, cells-текст таблицы |
| `meta` | `0.75rem` mono | 12 px | 12 px | 1.50 | 0.08em | 400 | даты, «9 мин чтения», спецификация, топики FAQ |
| `meta-tight` | `0.75rem` mono | 12 px | 12 px | 1.50 | 0.12em | 400 | номера секций 01…08 |
| `meta-xs` | `0.6875rem` mono | 11 px | 11 px | 1.40 | 0.08em | 500 | переключатель RU/EN, бейджи |

Ниже 11 px текст не опускается нигде, включая mono-мету; наборный текст —
ниже 14 px.

**Ровная иерархия пунктов.** Замечание к варианту A: в макете три вида пунктов с
разными кеглями — `.step` (18 + 15), `.lrow` (18 + 15) и `.ig` (16 + 14).
Норматив: пункт любого списка (шаги, журнал, интеграции, языки, примеры, пункты
тарифа, строки кабинета) получает ровно пару токенов `item-title` + `item-body`.
Единственное допустимое выделение — ведущий пункт (`item-lead-title` +
`item-lead-body` плюс `text-accent` у номера и `border-accent` 2 px сверху).
Правило лестницы: соседние уровни иерархии заголовков различаются минимум в 1,15
раза (18 → 24 → 28 → 40 → 64 → 108); уровни `control` 15 и `body` 16 соседями не
считаются, но в одном визуальном блоке не смешиваются.

### 3.3 Дисплей на 360 px

Дисплей 38 px на 360 px — фиксированное требование, а не пожелание. Проверено по
метрическим таблицам шрифтов (fontTools, реальные advance-ширины): строка
«Ваш SEO-блог» с `ls = −0.04em` занимает

| Гарнитура | 36 px | 38 px | 40 px | 52 px |
|---|---|---|---|---|
| DejaVu Sans (самый широкий из системных fallback) | 246.9 px | 260.7 px | 274.4 px | 356.7 px |
| Liberation Sans (метрики Arial/Helvetica) | 228.4 px | 241.1 px | 253.8 px | 330.0 px |

Доступная ширина строки на 360 px: `360 − 2 × 18 px` (горизонтальный отступ
контейнера) = **324 px**. Минимум макета A (`3.25rem = 52 px`) в 324 px не
влезает — заголовок ломается после дефиса уже на Liberation Sans (330 px).
При 38 px запас 63 px на DejaVu Sans и 83 px на Liberation Sans. Поэтому
`--text-display: clamp(2.375rem, 8.5vw, 6.75rem)`: нижняя граница поднята с
`3.25rem` до `2.375rem`, всё, что выше 612 px, остаётся ровно как в макете.
Дополнительно на `h1`: `text-wrap: balance`, `hyphens: none`,
`overflow-wrap: normal` — перенос по дефису запрещён.

### 3.4 Ширина строки

Наборный текст всегда ограничен в `ch`, а не в px: `max-width: 62ch`
(`--measure`). При среднем advance кириллической строчной 0.5 em это
66–69 знаков кириллицей — середина нормы 60–75 знаков. Так как `ch` масштабируется
вместе с кеглем, 68 знаков сохраняются и на `body` 16 px, и на `lede` 19 px.
Исключения (и они не наборный текст): плотные ячейки справочника CMS и интеграций,
колонки таблицы кабинета, выноски `caption`. Там ширина задаётся сеткой, но строка
не должна превышать 90 знаков — если превышает, колонку сужают.

## 4. Сетка и ритм

### 4.1 Контейнер и поля

| Параметр | Значение | Класс |
|---|---|---|
| ширина контейнера | `1240px` (`77.5rem`) | `mx-auto w-full max-w-wrap` |
| горизонтальный отступ | `clamp(1.125rem, 4vw, 3.5rem)` = 18 px … 56 px | `px-(--wrap-pad)` |
| содержимое на 1440 px | `1240 − 2 × 56 = 1128 px` | — |
| содержимое на 1024 px | `1024 − 2 × 40.96 = 942.08 px` | — |

### 4.2 Колонки

Десктоп (`lg` и шире): 12 колонок, `gap: 2.5rem` (40 px).
Ширина колонки на 1440 px: `(1128 − 11 × 40) / 12 = 57.33 px`.
На `md` и уже — 40 px гуттер не тянем: `gap` 1.5rem (24 px), колонок 6.

Занятые колонки из макета A (переносить один в один):

| Блок | Спан |
|---|---|
| `h1` hero | 1 / span 10 |
| `.lede` | 1 / span 8 (и `max-width: 62ch`) |
| CTA hero | 1 / span 7 |
| спецификация `1 URL · 8 шагов · 1 кредит` | 1 / −1 |
| `h2` финального CTA | 1 / span 7 |
| текст финального CTA | 1 / span 9 |
| кнопки финального CTA | 1 / −1 |

**Рельс номера секции — не колонка.** Шапка секции и строки журнала устроены как
`grid-template-columns: 4.5rem minmax(0,1fr)` c gap 40 px: номер занимает 72 px,
текст начинается с 112 px. Это висячий отступ (hanging indent), он сознательно не
привязан к 12-колоночной сетке (112 px = 1.15 колонки). На `lg` и шире рельс
72 px, на `md` 52 px (`3.25rem`), на мобильном рельс схлопывается в строку над
заголовком.

### 4.3 Точки перелома

| Брейкпоинт | Ширина | Что меняется |
|---|---|---|
| `base` | 360–767 px | всё в одну колонку; поля 18 px; дисплей 38 px; рельс номера — строкой над заголовком; кнопки и поля на всю ширину |
| `md` | 768–1023 px | панель статистики и сетка интеграций 2 колонки; поля 30.72 px; панель тарифов 2 колонки |
| `lg` | 1024–1439 px | полная 12-колоночная сетка; интеграции 3 колонки; панель статистики 4 колонки; рельс 72 px |
| `2xl` | 1440 px и шире | контейнер упирается в 1240 px, поля 56 px; ничего не «растягивается» |

Макет A написан с `max-width: 1000px` и `max-width: 640px`. Соответствие:
`1000 → lg (1024)`, `640 → base…md`. Разница 641–767 px сознательная: там
статистика остаётся двухколоночной (как в `md`), а не одноколоночной. `sm:`
(640 px) в этом проекте не используется — четвёртая точка перелома не нужна.


### 4.4 Вертикальный ритм секций (значения из макета A)

Ритм намеренно неравномерный: 5 / 6 / 12 / 13 / 16 rem. Первый блок (hero) —
`margin-top: 0`, остальные берут значение из таблицы. Мобильные значения
действуют до `md` (767 px).

| Секция | `--section-…` | 1440 px | 360 px | Класс |
|---|---|---|---|---|
| статистика (наезд на hero) | `stats` | −6rem (−96 px) | −2rem (−32 px) | `mt-(--section-stats) max-md:mt-(--section-stats-sm)` |
| как это работает | `how` | 12rem (192 px) | 4.5rem (72 px) | `mt-(--section-how) max-md:mt-(--section-how-sm)` |
| прогон (журнал) | `run` | 6rem (96 px) | 3rem (48 px) | `mt-(--section-run) max-md:mt-(--section-run-sm)` |
| интеграции | `integrations` | 13rem (208 px) | 5rem (80 px) | `mt-(--section-integrations) max-md:mt-(--section-integrations-sm)` |
| языки | `languages` | 6rem (96 px) | 3rem (48 px) | `mt-(--section-languages) max-md:mt-(--section-languages-sm)` |
| примеры статей | `examples` | 12rem (192 px) | 4.5rem (72 px) | `mt-(--section-examples) max-md:mt-(--section-examples-sm)` |
| подводка к FAQ | `faq` | 5rem (80 px) | 2.5rem (40 px) | `mt-(--section-faq) max-md:mt-(--section-faq-sm)` |
| финальный CTA | `final` | 16rem (256 px) | 6rem (96 px) | `mt-(--section-final) max-md:mt-(--section-final-sm)` |

Внутренние отступы самих секций: hero `padding-top: clamp(3.5rem, 9vw, 8rem)`
(56…128 px), `padding-bottom: 9rem` (144 px) → на мобильном 4.5rem (72 px);
инверсная полоса `padding-block: clamp(3.5rem, 7vw, 6.5rem)` (56…104 px).

Кабинет живёт по своей, плотной шкале: между блоками страницы `2rem` (32 px),
между заголовком страницы и первым блоком `2rem`, внутри секции между пунктами
`1rem` (16 px). Секционных 12rem в кабинете нет — экран инструмента не должен
растягиваться.

### 4.5 Отступы внутри блоков

| Блок | Padding | Примечание |
|---|---|---|
| ячейка панели статистики | `clamp(1.5rem, 2.5vw, 2.25rem)` = 24…36 px | + `gap: 0.9rem` (14.4 px) между цифрой и подписью |
| панель статистики целиком | 0 ( padding у ячеек) | шов 1 px делает `gap: 1px` + фон `border-subtle` |
| ячейка сетки интеграций | `1.5rem 1.6rem` = 24 px × 25.6 px | + `gap: 0.6rem` (9.6 px) |
| панель FAQ | `clamp(1.75rem, 4vw, 3.5rem)` = 28…56 px | grid `4.5rem minmax(0,1fr)`, `column-gap: 2.5rem` |
| шаг «как это работает» | `2rem 0 2.25rem` = 32 px / 36 px | `border-top: 1px solid border-strong`, `gap: 0.85rem` (13.6 px) |
| строка журнала | `2rem 0` = 32 px (в макете 2.1rem = 33.6 px, см. Приложение №5) | ведущая строка `2.75rem` (44 px) |
| строка примера статьи | `1.75rem 0` = 28 px | `gap: 0.6rem` |
| карточка кабинета | `1.5rem` = 24 px | между полями внутри — `1rem` |
| ячейка таблицы кабинета | `16px × 12px` (`px-4 py-3`) | высота строки 44 px |
| поле ввода | `padding-inline: 12px`, высота 40 px | |
| баннер статуса | `16px` | |
| пустое состояние | `32px` | |
| шапка сайта | `padding-block: 1.1rem` = 17.6 px | `gap: 0.85rem 2rem` = 13.6 px / 32 px |
| подвал сайта | `padding-block: 2.25rem` = 36 px | `gap: 1rem 2rem` |
| секционная шапка | `padding-top: 1.25rem` (20 px, в макете 1.15rem = 18.4 px, см. Приложение №5), `margin-bottom: 3rem` (48 px) | `border-top: 1px solid text-primary` |
| подводка под шапкой секции | `margin: -1.25rem 0 3rem 7rem` = −20 px / 48 px / 112 px | на мобильном отступ слева 0 |


## 5. Радиусы, границы, тени

### 5.1 Радиусы

| Токен | Значение | Класс | Где |
|---|---|---|---|
| `--radius-card` | `3px` | `rounded-card` | карточки, панели, кнопки, баннеры, поля, ячейки, бейджи |
| `--radius-field` | `3px` | `rounded-field` | input, select, textarea |
| `--radius-marker` | `2px` | `rounded-marker` | вложенный контрол внутри группы (кнопка RU/EN внутри рамки 3 px) |
| `--radius-none` | `0` | `rounded-none` | инверсная полоса, таблица на всю ширину, hairline-шов |

Один радиус на всё — это и есть «почти прямоугольник» варианта A. Вложенный
контрол получает 2 px, иначе скругление 3 px внутри рамки 3 px выглядит срезанным.
`rounded-full` на кнопках, карточках и бейджах запрещён (сейчас 11 вхождений
`rounded-full`, все — статусные бейджи: переводят на 3 px).

### 5.2 Границы

1. Толщина всегда `1px`. Других толщин нет: ни 2 px рамок, ни 4 px акцентных
   полос.
2. Рядовая граница — `border-subtle`. Там, где сетка плотная и рядовая линия
   теряется между такими же линиями, — `border-strong` (разделители шага, рамка
   кнопки-призрака, пунктир пустого состояния).
3. Граница поля ввода — `border-field` (§2.4).
4. Акцент у границы — это штрих, а не рамка: `box-shadow: inset 0 2px 0
   var(--color-accent)` у выделенной ячейки, `border-top: 2px solid
   var(--color-accent)` у ведущего пункта. Полностью акцентная рамка запрещена.
5. Пустое состояние — `border: 1px dashed var(--color-border-strong)`.
6. Технический приём «шов» для плотных сеток (статистика, интеграции, список
   языков): `display: grid; gap: 1px; background: var(--color-border-subtle);`
   плюс `border: 1px solid var(--color-border-subtle)` и `overflow: hidden`.
   Линии получаются ровно 1 px и не складываются в 2 px на соседних ячейках.

### 5.3 Тени

| Токен | Значение | Где |
|---|---|---|
| `--shadow-lift` | `0 1px 0 rgb(10 10 10 / 0.03), 0 24px 48px -36px rgb(10 10 10 / 0.30)` | одна на страницу: белая панель, наезжающая на предыдущий блок (статистика на hero). `position: relative; z-index: 1` |
| `--shadow-overlay` | `0 24px 48px -12px rgb(10 10 10 / 0.18), 0 8px 16px -12px rgb(10 10 10 / 0.10)` | только всплывающий слой: дропдаун, модалка, тост, выпадающий список подсказок |

Правила:

1. Тень — признак того, что объект физически лежит над другим. Карточка,
   прижатая к фону hairline, тени не имеет.
2. `--shadow-lift` — не больше одной на страницу.
3. `--shadow-overlay` не применяется к карточкам, секциям, инпутам и кнопкам.
   Появляется только у слоя, который открывается по действию.
4. Внутренняя тень (`inset`) — только как акцентный штрих 2 px (§5.2) и как
   `box-shadow: none` вместо дефолтной тени браузера.
5. Поднятие на hover — через `transform: translateY(-1px)`, а не через тень.

Измерено в коде: 15 вхождений теней в 7 файлах — `app/app/referral/referral-client.tsx`
(2 `shadow-sm`), `app/app/settings/keys-form.tsx` (1 `shadow-xl`),
`app/pricing/plans.tsx` (2 `shadow-lg`), `app/referral/invite-panel.tsx`
(5 `shadow-sm`), `components/auth-form.tsx` (1 `shadow-sm`),
`components/project-form.tsx` (3 `shadow-sm`), `components/tools/ToolClient.tsx`
(1 `shadow-sm`). Все `shadow-sm` удаляются (их роль выполняет hairline);
`shadow-lg` у тарифов удаляется (карточка тарифа — плоская, выделение
`border-accent` + `surface-key`); `shadow-xl` у `keys-form.tsx` превращается в
`shadow-overlay`, если это всплывающий слой, и удаляется, если это статичный блок.

## 6. Состояния

### 6.1 Матрица состояний контрола

| Состояние | Значение |
|---|---|
| default | `bg-accent`, `text-accent-contrast`, `border: 1px solid transparent`, `border-radius: 3px`, высота 44 px (`padding: 0.9em 1.35em`, кегль `control` 15 px, `line-height: 1`) |
| hover | `bg-accent-hover`, `transform: translateY(-1px)`, 180 ms |
| active | `bg-accent-active`, `transform: translateY(0)`, 120 ms |
| focus-visible | `outline: 2px solid var(--color-accent); outline-offset: 3px;` фон не меняется |
| disabled | `bg-surface-sunken`, `text-disabled`, `border: 1px solid var(--color-border-subtle)`, `cursor: not-allowed`, трансформаций и hover нет, `aria-disabled="true"` сохраняется на элементе |
| loading | фон и размеры не меняются, текст метки получает `opacity: 0.6`, рядом спиннер 14 × 14 px с `border: 2px solid currentColor; border-inline-end-color: transparent;`, вращение 900 ms linear infinite; `aria-busy="true"`, кнопка неактивна; ширина кнопки фиксируется (`min-width` по метке), чтобы текст не прыгал |

Кнопка-призрак (`.btn-ghost`): default — `bg-surface`, `border-strong`,
`text-primary`; hover — `border-primary` + `translateY(-1px)`; active —
`bg-surface-sunken`; focus-visible — кольцо `accent`; disabled — как в таблице.

Крупная кнопка (`btn-lg`, hero и финальный CTA): `padding: 1.1em 1.7em`, кегль
`body` 16 px → высота 53.2 px. Больше двух размеров кнопок нет: 44 px и 53.2 px.

Кнопка на инверсной полосе (`.btn-onband`): default — прозрачный фон,
`border-band-hairline`, `text-band-foreground`; hover — `border-band-foreground`;
focus-visible — `outline: 2px solid var(--color-band-foreground)`.

Кнопка удаления (solid danger): default — `bg-danger`, `text-accent-contrast`;
hover — `bg-danger-hover`; active — `bg-danger-hover` + `translateY(0)`;
focus-visible — кольцо `accent`. Обязательна линия подтверждения действия —
цвет не единственный признак (крит. 1.4.1).

### 6.2 Ссылки

| Тип | Default | Hover | Active / current | Focus-visible |
|---|---|---|---|---|
| навигация (`caption` 14 px) | `text-secondary`, подчёркивания нет | `text-primary` + полоса `accent` 1 px снизу, `scaleX(0) → scaleX(1)`, 200 ms | у текущей страницы — `text-primary` и полоса постоянно | кольцо `accent` offset 3 px на всю ссылку |
| тихая ссылка (`control` 15 px) | `text-secondary` | `text-primary` + `underline`, `text-underline-offset: 4px`, толщина 1 px | `text-accent-hover` | кольцо offset 3 px |
| заголовок статьи/строки (`item-title`, `subhead`) | `text-primary`, без подчёркивания | `underline`, `text-underline-offset: 5px`, `text-decoration-color: var(--color-accent)` | `text-accent-hover` | кольцо offset 3 px |
| акцентная ссылка (API, документация) | `text-accent`, подчёркивание есть | `text-accent-hover` | — | кольцо offset 3 px |

Минимальная область клика — 44 × 44 px: у текстовых ссылок в навигации её даёт
`padding-block: 0.3rem` плюс строка `caption`; в строках таблицы — вся строка
(44 px) с ссылкой, растянутой на ячейку.

### 6.3 Поле ввода

| Состояние | Значение |
|---|---|
| default | `bg-surface`, `border: 1px solid var(--color-border-field)`, `radius 3px`, высота 40 px, `padding-inline: 12px`, кегль `control`, текст `text-primary`, `placeholder` — `text-tertiary` |
| hover | `border-color: var(--color-text-secondary)`, 180 ms |
| focus | `border-color: var(--color-accent)` + `outline: 2px solid var(--color-accent); outline-offset: 2px` (offset меньше, чем у кнопок: поля стоят плотно и кольца в 3 px сливаются), `box-shadow: none` |
| error | `border-color: var(--color-danger)`; подпись под полем — `caption`, `text-danger`, `role="alert"` на сообщении, `aria-describedby` на input; иконка или слово в тексте ошибки обязательно (цвет не единственный признак) |
| disabled | `bg-surface-sunken`, `text-disabled`, `border-subtle`, `cursor: not-allowed`, `tabindex="-1"` |
| readonly | `bg-surface-sunken`, `text-primary`, `border-subtle`, выделение текста разрешено |

Подпись поля — `item-title` 18 px `text-primary` над полем; подсказка —
`caption` `text-secondary` под полем; сообщение об ошибке приходит на её место.

### 6.4 Карточка, строка таблицы, панель

| Объект | Default | Hover | Selected | Focus-visible |
|---|---|---|---|---|
| карточка (некликабельная) | `bg-surface`, `border-subtle`, `radius 3px`, без тени | никаких изменений | — | — |
| карточка/ячейка (кликабельная) | то же | `bg-surface-hover`, `border-strong`, 180 ms | `bg-surface-key` + `box-shadow: inset 0 2px 0 var(--color-accent)` | кольцо `accent` на всю карточку |
| строка журнала / списка | `bg-canvas`, `border-top: 1px solid border-subtle` | `bg-surface` | `bg-surface-key`, номер строки `text-accent` | кольцо на ссылке внутри строки |
| строка таблицы кабинета | `bg-surface`, `border-bottom: 1px solid border-subtle`, высота 44 px, ячейки `16px × 12px` | `bg-surface-hover` | `bg-surface-key` + `box-shadow: inset 2px 0 0 var(--color-accent)` | кольцо на главной ссылке строки; вся строка — одна область фокуса, если это ссылка |
| шапка таблицы | `bg-surface-sunken`, `caption` `text-secondary`, `text-align: left`, `position: sticky`, `z-index: 10`, `border-bottom: 1px solid border-strong`, `box-shadow: 0 1px 0 var(--color-border-strong)` (тень-шов, не объём) | — | — | — |
| панель статистики | `bg-surface` + `border-subtle` + `shadow-lift` + `z-index: 1` | — | — | — |

### 6.5 Пустое, загрузка и ошибка

| Случай | Значение |
|---|---|
| empty (список, таблица) | `border: 1px dashed var(--color-border-strong)`, `radius 3px`, `padding: 32px`, заголовок `body` `text-primary`, пояснение `item-body` `text-secondary`, кнопка-призрак `control`. Иллюстраций нет |
| empty на лендинге (нет статей) | тот же пунктирный блок, без кнопки, `padding: 32px` |
| loading списка | 3–5 скелетон-строк: `bg-surface-sunken`, высота 44 px, `border-bottom: 1px solid border-subtle`, `aria-busy="true"`, пульс `opacity 0.6 → 1` на 1200 ms только при `prefers-reduced-motion: no-preference` |
| loading страницы | `role="status"` + `meta` mono 12 px `text-secondary` с текстом загрузки; скелетон выше |
| error (баннер) | `bg-danger-bg`, `border: 1px solid var(--color-danger-border)`, `radius 3px`, `padding: 16px`, текст `item-body` `text-danger`, `role="alert"` |
| warning (баннер) | `bg-warning-bg`, `border-warning-border`, `text-warning`, `role="status"` |
| success (баннер) | `bg-success-bg`, `border-success-border`, `text-success`, `role="status"` |
| disabled-блок (недоступная фича) | `bg-surface-sunken` + `border-subtle`, текст `text-secondary` (не `text-disabled`), поясняющая строка обязательна |


## 7. Движение

### 7.1 Длительности и кривые

| Токен | Значение | Для чего |
|---|---|---|
| `--duration-press` | `120ms` | active, нажатие, снятие поднятия |
| `--duration-hover` | `180ms` | hover кнопок, смена цвета и границы, подсветка строки |
| `--duration-underline` | `200ms` | полоса под ссылкой навигации (`scaleX`) |
| `--duration-panel` | `240ms` | открытие дропдауна/модалки (`opacity` + `translateY(8px) → 0`) |
| `--duration-spin` | `900ms` | спиннер загрузки, `linear`, infinite |
| `--ease-standard` | `cubic-bezier(0.22, 1, 0.36, 1)` | появления и подъёмы |
| `--ease-hover` | `ease` | смена цвета/границы — как в макете A |

### 7.2 Что анимируем

1. Только `transform` и `opacity` — единственные свойства, не вызывающие
   перерасчёт раскладки.
2. Исключение, внесённое по образцу макета A: `background-color`, `border-color`
   и `color` в hover-переходе контрола. Переход ≤ 180 ms и не трогает геометрию.
   Любая другая анимация цвета запрещена.
3. `translateY(-1px)` на hover, `translateX(3px)` у стрелки `→` в ссылке,
   `scaleX(0) → scaleX(1)` у полосы навигации.
4. Появление секций — scroll-driven, ровно как в макете:
   `animation: rise linear both; animation-timeline: view();
   animation-range: entry 0% entry 32%;` c `@supports (animation-timeline: view())`.
   Всплывают только строки журнала, ячейки интеграций, шаги и примеры; заголовки,
   hero и панели — нет.
5. `scroll-behavior: smooth` — только внутри `prefers-reduced-motion: no-preference`.

### 7.3 `prefers-reduced-motion`

Всё движение живёт внутри `@media (prefers-reduced-motion: no-preference)`
(в макете A — ровно так). При `reduce`:

- `rise` и `scroll-behavior` отсутствуют целиком, контент виден сразу;
- `translateY` / `translateX` убраны, hover-смена цвета остаётся (она не движение);
- спиннер не вращается: вместо него метка кнопки становится обычной и добавляется
  текст состояния (`Загрузка…`);
- пульс скелетонов выключен: скелетон статичен (`bg-surface-sunken`);
- переходы цвета можно оставить, они не нарушают критерий 2.3.3.

## 8. Соответствие Tailwind v4

Тема — в CSS, `tailwind.config` нет. Блок ниже готов к вставке в
`apps/web/src/app/globals.css` (сейчас в файле 11 строк). Имена переменных
короче ролей: Tailwind сам добавляет префикс утилиты, поэтому роль
`text-primary` даёт переменную `--color-primary` и класс `text-primary`,
а роль `border-subtle` — переменную `--color-subtle` и класс `border-subtle`.

### 8.1 Блок `@theme` для `globals.css`

```css
@import "tailwindcss";

@theme {
  /* цвет: поверхности */
  --color-canvas: #FAFAF9;
  --color-surface: #FFFFFF;
  --color-surface-raised: #FFFFFF;
  --color-surface-hover: #FCFCFB;
  --color-surface-sunken: #F5F5F4;
  --color-surface-key: #F7F8FE;
  /* цвет: границы */
  --color-subtle: #E7E5E4;          /* border-subtle */
  --color-strong: #D6D3D1;          /* border-strong */
  --color-field: #8B857E;           /* border-field */
  /* цвет: текст */
  --color-primary: #0A0A0A;         /* text-primary */
  --color-secondary: #57534E;       /* text-secondary */
  --color-tertiary: #78716C;        /* text-tertiary */
  --color-disabled: #A8A29E;        /* text-disabled */
  /* цвет: акцент */
  --color-accent: #1D4ED8;
  --color-accent-hover: #1E40AF;
  --color-accent-active: #1E3A8A;
  --color-accent-contrast: #FFFFFF;
  --color-accent-tint: #F7F8FE;
  --color-accent-tint-border: #C7D2FE;
  /* цвет: статусы */
  --color-danger: #B42318;
  --color-danger-hover: #9A1F14;
  --color-danger-bg: #FEF2F2;
  --color-danger-border: #FECACA;
  --color-success: #166534;
  --color-success-bg: #F0FDF4;
  --color-success-border: #BBF7D0;
  --color-warning: #92400E;
  --color-warning-bg: #FFFBEB;
  --color-warning-border: #FDE68A;
  /* цвет: инверсная полоса */
  --color-band: #0A0A0A;
  --color-band-hairline: #2E2C2A;
  --color-band-foreground: #FAFAF9;
  --color-band-muted: #A8A29E;

  /* гарнитуры */
  --font-sans: ui-sans-serif, system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;

  /* кегли: базовый шаг и всё, что через clamp */
  --text-display: clamp(2.375rem, 8.5vw, 6.75rem);
  --text-display--line-height: 0.95;
  --text-display--letter-spacing: -0.04em;
  --text-display--font-weight: 620;
  --text-display-alt: clamp(2.25rem, 5.5vw, 4rem);
  --text-display-alt--line-height: 1;
  --text-display-alt--letter-spacing: -0.035em;
  --text-display-alt--font-weight: 620;
  --text-metric: clamp(2.5rem, 5vw, 3.75rem);
  --text-metric--line-height: 1;
  --text-metric--letter-spacing: -0.04em;
  --text-metric--font-weight: 500;
  --text-headline: clamp(1.75rem, 3.4vw, 2.5rem);
  --text-headline--line-height: 1.1;
  --text-headline--letter-spacing: -0.025em;
  --text-headline--font-weight: 600;

  /* кегли: фиксированные шаги */
  --text-title: 1.75rem;
  --text-title--line-height: 1.15;
  --text-title--letter-spacing: -0.025em;
  --text-title--font-weight: 600;
  --text-lead-title: 1.75rem;
  --text-lead-title--line-height: 1.2;
  --text-lead-title--letter-spacing: -0.03em;
  --text-lead-title--font-weight: 600;
  --text-subhead: 1.5rem;
  --text-subhead--line-height: 1.25;
  --text-subhead--letter-spacing: -0.02em;
  --text-subhead--font-weight: 600;
  --text-lede: 1.1875rem;
  --text-lede--line-height: 1.6;
  --text-lede--letter-spacing: -0.01em;
  --text-item-lead: 1.0625rem;
  --text-item-lead--line-height: 1.6;
  --text-body: 1rem;
  --text-body--line-height: 1.65;
  --text-body--letter-spacing: -0.005em;
  --text-item-title: 1.125rem;
  --text-item-title--line-height: 1.35;
  --text-item-title--letter-spacing: -0.015em;
  --text-item-title--font-weight: 600;
  --text-item-body: 0.9375rem;
  --text-item-body--line-height: 1.6;
  --text-item-body--letter-spacing: -0.005em;
  --text-control: 0.9375rem;
  --text-control--line-height: 1;
  --text-control--font-weight: 500;
  --text-caption: 0.875rem;
  --text-caption--line-height: 1.55;
  --text-meta: 0.75rem;
  --text-meta--line-height: 1.5;
  --text-meta--letter-spacing: 0.08em;
  --text-meta-tight: 0.75rem;
  --text-meta-tight--line-height: 1.5;
  --text-meta-tight--letter-spacing: 0.12em;
  --text-meta-xs: 0.6875rem;
  --text-meta-xs--line-height: 1.4;
  --text-meta-xs--letter-spacing: 0.08em;
  --text-meta-xs--font-weight: 500;

  /* радиусы */
  --radius-card: 3px;
  --radius-field: 3px;
  --radius-marker: 2px;

  /* тени */
  --shadow-lift: 0 1px 0 rgb(10 10 10 / 0.03), 0 24px 48px -36px rgb(10 10 10 / 0.3);
  --shadow-overlay: 0 24px 48px -12px rgb(10 10 10 / 0.18), 0 8px 16px -12px rgb(10 10 10 / 0.1);

  /* контейнер и гуттер */
  --container-wrap: 1240px;
  --spacing-gutter: 2.5rem;

  /* точки перелома: используем md / lg / 2xl, sm не трогаем */
  --breakpoint-md: 48rem;
  --breakpoint-lg: 64rem;
  --breakpoint-2xl: 90rem;
}

/* Вертикальный ритм секций: desktop / mobile. Применяется через
   mt-(--section-…), потому что clamp() и отрицательные величины
   удобнее держать как переменные. */
:root {
  --wrap-pad: clamp(1.125rem, 4vw, 3.5rem);      /* 18px … 56px */
  --measure: 62ch;
  --rail: 4.5rem;                                  /* 72px, на md — 3.25rem */
  --section-stats: -6rem;   --section-stats-sm: -2rem;
  --section-how: 12rem;     --section-how-sm: 4.5rem;
  --section-run: 6rem;      --section-run-sm: 3rem;
  --section-integrations: 13rem; --section-integrations-sm: 5rem;
  --section-languages: 6rem; --section-languages-sm: 3rem;
  --section-examples: 12rem;  --section-examples-sm: 4.5rem;
  --section-faq: 5rem;      --section-faq-sm: 2.5rem;
  --section-final: 16rem;   --section-final-sm: 6rem;
}

@layer base {
  html {
    -webkit-text-size-adjust: 100%;
    color-scheme: light;
  }
  body {
    background-color: var(--color-canvas);
    color: var(--color-primary);
    font-variant-numeric: tabular-nums;
  }
  :focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 3px;
    border-radius: 1px;
  }
}
```

### 8.2 Таблица «токен → класс»

| Роль | CSS-переменная | Класс в JSX | Комментарий |
|---|---|---|---|
| canvas | `--color-canvas` | `bg-canvas` | фон `<body>`, `<header>`, `<footer>` |
| surface | `--color-surface` | `bg-surface` | вместо `bg-white` |
| surface-raised | `--color-surface-raised` | `bg-surface-raised border-subtle shadow-lift relative z-1` | цвет тот же, что у `surface` |
| surface-hover | `--color-surface-hover` | `hover:bg-surface-hover` | |
| surface-sunken | `--color-surface-sunken` | `bg-surface-sunken` | шапка таблицы, disabled |
| surface-key | `--color-surface-key` | `bg-surface-key` | выделенная ячейка |
| border-subtle | `--color-subtle` | `border-subtle` `divide-subtle` | |
| border-strong | `--color-strong` | `border-strong` | |
| border-field | `--color-field` | `border-field` | только поля |
| text-primary | `--color-primary` | `text-primary` `hover:text-primary` | |
| text-secondary | `--color-secondary` | `text-secondary` | вместо `text-neutral-600` |
| text-tertiary | `--color-tertiary` | `text-tertiary` `placeholder:text-tertiary` | |
| text-disabled | `--color-disabled` | `disabled:text-disabled` | |
| accent | `--color-accent` | `text-accent` `bg-accent` `border-accent` `decoration-accent` `outline-accent` | |
| accent-hover | `--color-accent-hover` | `hover:bg-accent-hover` `hover:text-accent-hover` | |
| accent-active | `--color-accent-active` | `active:bg-accent-active` | |
| accent-contrast | `--color-accent-contrast` | `text-accent-contrast` | текст на акценте |
| accent-tint | `--color-accent-tint` | `bg-accent-tint` | бейдж |
| accent-tint-border | `--color-accent-tint-border` | `border-accent-tint-border` | бейдж |
| danger | `--color-danger` | `text-danger` `bg-danger` `border-danger` | |
| danger-bg / border | `--color-danger-bg` / `--color-danger-border` | `bg-danger-bg` `border-danger-border` | баннер |
| success (+ bg/border) | `--color-success` … | `text-success` `bg-success-bg` `border-success-border` | |
| warning (+ bg/border) | `--color-warning` … | `text-warning` `bg-warning-bg` `border-warning-border` | |
| band (+ foreground) | `--color-band` `--color-band-hairline` `--color-band-foreground` `--color-band-muted` | `bg-band` `border-band-hairline` `text-band-foreground` `text-band-muted` `focus-visible:outline-band-foreground` | инверсная полоса |
| sans / mono | `--font-sans` `--font-mono` | `font-sans` `font-mono` | mono overrides дефолтный |
| display | `--text-display` | `text-display` | уже содержит lh/ls/вес |
| display-alt | `--text-display-alt` | `text-display-alt` | |
| metric | `--text-metric` | `font-mono text-metric` | гарнитуру добавляет JSX |
| headline | `--text-headline` | `text-headline` | |
| title | `--text-title` | `text-title` | h1 кабинета |
| item-lead-title | `--text-lead-title` | `text-lead-title` | |
| subhead | `--text-subhead` | `text-subhead` | |
| lede | `--text-lede` | `text-lede` | |
| body | `--text-body` | `text-body` | |
| item-title | `--text-item-title` | `text-item-title` | заголовок пункта |
| item-body | `--text-item-body` | `text-item-body` | текст пункта |
| control | `--text-control` | `text-control` | кнопки, тихие ссылки |
| caption | `--text-caption` | `text-caption` | навигация, подписи |
| meta / meta-tight / meta-xs | `--text-meta` `--text-meta-tight` `--text-meta-xs` | `font-mono text-meta` и т. д. | |
| radius 3 px / 2 px | `--radius-card` `--radius-field` `--radius-marker` | `rounded-card` `rounded-field` `rounded-marker` | вместо `rounded-md` / `rounded-xl` |
| shadow-lift | `--shadow-lift` | `shadow-lift` | одна на страницу |
| shadow-overlay | `--shadow-overlay` | `shadow-overlay` | только оверлеи |
| контейнер | `--container-wrap` | `mx-auto w-full max-w-wrap` | |
| гуттер колонок | `--spacing-gutter` | `gap-gutter` `col-gap-gutter` | 40 px; на `md` — `gap-6` |
| отступ контейнера | `--wrap-pad` | `px-(--wrap-pad)` | clamp не выносится в утилитарный класс |
| ритм секций | `--section-how` … | `mt-(--section-how)` + `max-md:mt-(--section-how-sm)` | |
| рельс номера | `--rail` | `[grid-template-columns:var(--rail)_minmax(0,1fr)]` или класс `.rail` из `@utility` | |
| мера текста | `--measure` | `max-w-(--measure)` | 62ch |

Ограничение осознанное: `--color-*: initial` (полная очистка дефолтной палитры)
**не применяется**, потому что админка `apps/web/src/app/admin/**` остаётся на
`neutral-*` и `rose/emerald-*` и без дефолтной палитры потеряет оформление.
Контроль «новых hex в JSX» — линтом и grep из §10, а не namespace.

## 9. Что меняется централизованно, а что постранично

### 9.1 Централизованно (один проход, эффект на всё)

| Файл | Что делается |
|---|---|
| `apps/web/src/app/globals.css` | + блок `@theme` из §8.1, + переменные ритма, + `@layer base` (фон, текст, `tabular-nums`, `:focus-visible`). Сейчас 11 строк; после переноса — один источник токенов |
| `apps/web/src/app/layout.tsx` | 3 контейнера `max-w-4xl px-6` → `max-w-wrap px-(--wrap-pad)` (строки 38, 93, 96); с `<body>` снять `bg-white text-neutral-900` (цвета приходят из base); шапка и подвал на `border-subtle` + `text-secondary` + `text-caption`; кнопки регистрации/логаута на `text-control rounded-card bg-accent text-accent-contrast hover:bg-accent-hover`; логотип `font-weight 650` + акцентный `Art` |
| `apps/web/src/components/auth-form.tsx` | `Field` → `border-field`, высота 40 px, `focus-visible`-кольцо, error-состояние (§6.3); `SubmitButton` → акцентная кнопка 44 px; `Alert` → `danger/success/warning` из §2 |
| `apps/web/src/components/locale-switcher.tsx` | `text-meta-xs font-mono rounded-marker`, активная кнопка `bg-primary text-surface` |
| остальные общие компоненты (`legal-page.tsx`, `project-form.tsx`, `components/billing/*`, `components/usage/*`, `components/project/*`, `components/pseo/*`, `components/tools/*` — всего 20 файлов в `apps/web/src/components`) | один проход по тем же классам: радиусы, hairline, текстовые роли, состояния кнопок и полей. Тени `shadow-sm` удалить |
| `apps/web/src/app/app/layout.tsx` (если появится) | общий каркас кабинета с контейнером и зазором секций — сейчас каждая страница кабинета сама задаёт `space-y-8` |

### 9.2 Постранично

| Группа | Файлов | Основная правка |
|---|---|---|
| витрина: `page.tsx` лендинга | 1 | секции на 12-колоночную сетку, ритм `mt-(--section-…)`, статистика с `shadow-lift`, журнал прогона вместо карточек, инверсная полоса финала |
| публичные страницы | 16 `page.tsx` (13 верхнего уровня + 3 динамических `[slug]`: `blog`, `news`, `tools`) | контейнер, заголовки `text-title` / `text-headline`, hairline вместо `border-neutral-200`, статусные цвета |
| кабинет | 20 `page.tsx` + клиентские компоненты рядом | `h1` → `text-title`, карточки → `rounded-card border-subtle`, поля и кнопки → §6, таблицы → §6.4, бейджи `rounded-full` → `rounded-card` |
| админка | 2 `page.tsx` + `layout.tsx` | **не меняется** в этой волне |

Измеренный объём ручной работы по коду витрины и кабинета. Всего в `apps/web/src`
84 файла `.tsx`, из них 12 — админка (её в этой волне не трогаем), то есть 72 файла:
`rounded-xl` — 106 вхождений, `rounded-md` — 137, `rounded-full` — 9, `bg-white` — 85,
`text-neutral-600` — 145, `neutral-*` встречается в 68 файлах, не-нейтральные цвета
(`emerald`/`rose`/`red`/`amber`/`sky`/`indigo`/`green`/`blue`) — 189 вхождений,
тени — 15 вхождений в 7 файлах. Числа вместе с админкой, для сверки с
`design-audit.md`: 131 / 162 / 11 / 117 / 158 и 244.
Hex-литералов в JSX сейчас 0 — линт из §10 должен сохранить это значение.

Что в этом документе сознательно не посчитано и переносится в `design-audit.md`:
сколько строк JSX затрагивает замена (grep считает вхождения, а не строки),
распределение `rounded-*` по файлам, список страниц, где hairline-рамка не
переносится без изменения разметки, и смета правок по каждому из 20 компонентов.

## 10. Приёмка

Чек-лист замыкается по каждой странице после переноса. Пункты 1–5 и 9–10
проверяются машинно, пункты 6–8 — в браузере (`browse`: snapshot + screenshot
на 1440 px и 360 px).

1. Ни одного hex-литерала в JSX (`apps/web/src/**/*.tsx`, кроме `admin`):
   `grep -REn "#[0-9A-Fa-f]{3,8}" apps/web/src --include="*.tsx" | grep -v "/admin/"`
   → 0 строк.
2. Ни одного класса из старой палитры: `grep -REn "neutral-[0-9]|rose-|emerald-|amber-|red-|sky-|indigo-" apps/web/src/app apps/web/src/components --include="*.tsx" | grep -v "/admin/"` → 0 строк.
3. Ни одного `rounded-md`, `rounded-xl`, `rounded-full` вне `admin` → 0 строк;
   все скругления — `rounded-card`, `rounded-field`, `rounded-marker`.
4. `shadow-lift` встречается не больше одного раза на страницу; `shadow-overlay`
   — только у слоёв, открываемых действием; `shadow-sm` → 0.
5. Все цвета берутся из `@theme`: список `bg-*`/`text-*`/`border-*` из JSX
   совпадает с таблицей §8.2 (проверка по п. 1–2 и code-review).
6. Контраст: пары из §2.2 не ниже 4.5:1, запрещённые пары (`text-tertiary` на
   `surface-sunken`, `text-tertiary` на `band`) не встречаются; граница поля
   `border-field` набирает 3:1 (пары из §2.3).
7. Клавиатура: Tab проходит по шапке, всем кнопкам, ссылкам, полям и строкам
   таблицы; у каждого — видимое кольцо 2 px со смещением 3 px (`accent`,
   на инверсной полосе — `band-foreground`); у полей offset 2 px; порядок
   обхода совпадает с порядком в DOM.
8. Ширина строки наборного текста 60–75 знаков (замер на 1440 px и на 360 px):
   `h1` лендинга на 360 px — 38 px и без переноса после дефиса; подводки и
   описания ограничены `--measure`.
9. Работа на 360 px: горизонтального скролла нет ни на одной из 16 публичных и
   20 кабинетных страниц; кнопки и поля на всю ширину, зона нажатия от 44 px.
10. Обе локали (RU и EN): заголовки и пункты не ломают раскладку (переполнения,
    наезда на соседнюю колонку, обрезанного текста нет); переключатель RU/EN
    сохраняет состояние; тексты EN не длиннее 75 знаков в наборных блоках.

## Приложение. Отступления от макета A

Каждое отступление — осознанное, с ценой. Всё остальное переносится из макета
цифра в цифру.

| № | В макете A | Здесь | Зачем | Цена |
|---|---|---|---|---|
| 1 | `--text-display: clamp(3.25rem, 8.5vw, 6.75rem)` | `clamp(2.375rem, 8.5vw, 6.75rem)` | на 360 px нижняя граница 52 px не влезает в 324 px: «Ваш SEO-блог» = 356.7 px (DejaVu Sans) / 330.0 px (Liberation Sans) | на ширине 448–612 px дисплей мельче макета (38 px вместо 52 px) |
| 2 | номер секции на полосе `.idx-onband #78716C` | `band-muted #A8A29E` | 4.13:1 не проходит AA, нужно 4.5:1 | номер стал светлее, различимость с `band-hairline` выросла |
| 3 | полей ввода в макете нет | `border-field #8B857E` | граница `border-strong` даёт 1.49:1 — поле не проходит 1.4.11 | в макете A появляется оттенок, которого нет в его палитре |
| 4 | одна тень | `shadow-lift` + `shadow-overlay` | у дропдаунов, модалок и тостов нет другого способа отделиться от фона: hairline на оверлее не читается | «одна тень» перестаёт быть абсолютным правилом: теней две, но их роли не пересекаются |
| 5 | `.lrow { padding: 2.1rem 0 }`, `.sec-head { padding-top: 1.15rem }` | `2rem` (32 px) и `1.25rem` (20 px) | 33.6 px и 18.4 px вне 4-px сетки; на мобильных шагах они дают дробные отступы | плотность строк журнала меняется на 1.6 px, ведущая строка (`2.75rem`) сохраняет контраст |
| 6 | брейкпоинты `max-width: 1000px` и `640px` | `lg 1024` и `base…md 767` | Tailwind v4 mobile-first; 12-колоночная сетка начинается на 1024 | в диапазоне 641–767 px статистика двухколоночная, а не одноколоночная, как в макете |
| 7 | пункты интеграций `.ig` — 16 px заголовок + 14 px текст | единая пара `item-title` 18 px + `item-body` 15 px | замечание про ровную иерархию: три вида пунктов с тремя разными кеглями | ячейки интеграций стали выше; на 1024 px при 9 ячейках проверять, не нужен ли переход на 2 колонки |
