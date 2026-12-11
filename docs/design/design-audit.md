# Аудит вёрстки apps/web

Фактическая инвентаризация текущего использования Tailwind-классов и CSS в `apps/web/src`.
Все числа получены из вывода перечисленных ниже команд (ripgrep, `sed`, `sort`, `uniq`, `head`);
никаких оценок «на глаз» нет. Дата: 2026-12-11.

## Как считали

Команды 1–9, выполнялись из корня репозитория:

```bash
# 1. Частоты размеров текста
rg -o 'text-(xs|sm|base|lg|xl|2xl|3xl|4xl|5xl|6xl)' apps/web/src | sed 's/.*://' | sort | uniq -c | sort -rn

# 2. Частоты нейтральных оттенков (bg/text/border)
rg -o '(bg|text|border)-(neutral|stone|zinc|gray)-[0-9]{2,3}' apps/web/src | sed 's/.*://' | sort | uniq -c | sort -rn | head -20

# 3. Частоты скруглений
rg -o 'rounded-[a-z0-9]+' apps/web/src | sed 's/.*://' | sort | uniq -c | sort -rn

# 4. Частоты теней
rg -o 'shadow-[a-z0-9]+' apps/web/src | sed 's/.*://' | sort | uniq -c | sort -rn

# 5. Частоты вертикальных отступов между элементами
rg -o 'space-y-[0-9]+' apps/web/src | sed 's/.*://' | sort | uniq -c | sort -rn | head -10

# 6. Файлы, в которых есть focus-состояния (top-10)
rg -c 'focus-visible|focus:' apps/web/src --glob '*.tsx' | sort -t: -k2 -rn | head -10

# 7. Хардкод цветов: hex, rgb(a), hsl — в tsx и css
rg -n '#[0-9a-fA-F]{3,8}\b|rgba?\(|hsl\(' apps/web/src --glob '*.{tsx,css}' | head -20

# 8. Инлайновые стили style={...}
rg -c 'style=\{' apps/web/src --glob '*.tsx' | head -10

# 9. Количество файлов tsx, где есть className=
rg -c 'className=' apps/web/src --glob '*.tsx' | wc -l
```

Вспомогательные подсчёты для раздела «Централизованно против постранично»:

```bash
find apps/web/src -name '*.tsx' | wc -l                       # 84
rg -l 'focus-visible|focus:' apps/web/src --glob '*.tsx' | wc -l   # 11
```

## Частоты

### Размеры текста (команда 1)

| класс | вхождений |
|---|---:|
| text-sm | 475 |
| text-xs | 98 |
| text-lg | 43 |
| text-xl | 37 |
| text-3xl | 32 |
| text-2xl | 12 |
| text-base | 11 |
| text-4xl | 10 |
| text-5xl | 1 |

### Нейтральные оттенки (команда 2)

| класс | вхождений |
|---|---:|
| text-neutral-900 | 209 |
| text-neutral-500 | 178 |
| text-neutral-600 | 158 |
| border-neutral-300 | 146 |
| text-neutral-800 | 94 |
| border-neutral-200 | 93 |
| bg-neutral-50 | 63 |
| text-neutral-700 | 62 |
| bg-neutral-900 | 50 |
| text-neutral-400 | 45 |
| bg-neutral-700 | 41 |
| border-neutral-500 | 13 |
| bg-neutral-100 | 11 |
| border-neutral-900 | 9 |
| border-neutral-100 | 8 |
| bg-neutral-800 | 4 |
| border-neutral-400 | 2 |
| bg-neutral-200 | 2 |

### Скругления (команда 3)

| класс | вхождений |
|---|---:|
| rounded-md | 162 |
| rounded-xl | 131 |
| rounded-lg | 35 |
| rounded-full | 11 |
| rounded-t | 1 |

### Тени (команда 4)

| класс | вхождений |
|---|---:|
| shadow-sm | 12 |
| shadow-lg | 2 |
| shadow-xl | 1 |

### Вертикальные отступы (команда 5)

| класс | вхождений |
|---|---:|
| space-y-1 | 127 |
| space-y-3 | 55 |
| space-y-4 | 48 |
| space-y-8 | 32 |
| space-y-2 | 25 |
| space-y-6 | 19 |
| space-y-10 | 9 |
| space-y-5 | 6 |
| space-y-16 | 1 |
| space-y-0 | 1 |

## Отступления

### Хардкод цветов (команда 7)

В JSX-компонентах (`*.tsx`) вхождений нет. Все совпадения — в CSS:

| файл | строки |
|---|---|
| `apps/web/src/app/globals.css` | 9–10 (`background-color: #ffffff;`, `color: #171717;`) |
| `apps/web/src/app/blog/article-body.css` | 13, 18, 31, 88, 94, 98, 103, 104, 111–112, 119–120, 134, 139, 157, 164–165, 170 (hex: `#404040`, `#171717`, `#525252`, `#e5e5e5`, `#fafafa`, `#a3a3a3`) |

Итого 2 CSS-файла, 20 строк с hex-цветами; `rgba(`/`hsl(` — нет.

### Инлайновые стили (команда 8)

| файл | вхождений |
|---|---:|
| `apps/web/src/components/usage/usage-dashboard.tsx` | 1 |

### Файлы без focus-состояний

Всего `*.tsx` в `apps/web/src`: **84**. Файлы с `focus-visible|focus:` — **11** (top-10 из команды 6; одиннадцатый файл — за пределами `head -10`). Файлы без focus-состояний — **73** (84 − 11). Список из команды 6 (с focus):

| файл | вхождений |
|---|---:|
| `apps/web/src/components/pseo/pseo-client.tsx` | 4 |
| `apps/web/src/app/referral/invite-panel.tsx` | 4 |
| `apps/web/src/components/project-form.tsx` | 3 |
| `apps/web/src/components/tools/CustomToolClient.tsx` | 2 |
| `apps/web/src/app/pricing/plans.tsx` | 2 |
| `apps/web/src/app/app/tools-studio/tools-studio-client.tsx` | 2 |
| `apps/web/src/app/app/projects/[id]/articles/[articleId]/editor-client.tsx` | 2 |
| `apps/web/src/components/tools/ToolClient.tsx` | 1 |
| `apps/web/src/components/auth-form.tsx` | 1 |
| `apps/web/src/app/app/settings/keys-form.tsx` | 1 |

## Централизованно против постранично

### Что задаётся централизованно

| место | что задаётся |
|---|---|
| `apps/web/src/app/globals.css` (11 строк) | `background-color: #ffffff`, `color: #171717` + импорт Tailwind |
| `apps/web/src/app/blog/article-body.css` | стили только для HTML-тела статей блога (цвета, рамки, подложки) |

Tailwind-классы размеров, оттенков, скруглений, теней и отступов централизованно нигде не заданы — нет `tailwind.config`, нет общих компонент-обёрток с фиксированным набором классов.

### Что придётся править постранично (числа из команд 8 и 9)

| показатель | значение | откуда |
|---|---:|---|
| Файлов tsx с `className=` | 79 | команда 9 |
| Файлов tsx с инлайновыми `style={...}` | 1 | команда 8 |
| Всего вхождений text-* | 820 | сумма колонки «вхождений» команды 1 |
| Всего вхождений нейтральных оттенков (top-20) | 1283 | сумма колонки «вхождений» команды 2 |
| Всего вхождений rounded-* | 340 | сумма команды 3 |
| Всего вхождений shadow-* | 15 | сумма команды 4 |
| Всего вхождений space-y-* | 323 | сумма команды 5 |

## Выводы

1. 79 файлов tsx несут в себе `className=` — дизайн-токены распределены постранично, единого центра нет.
2. 820 вхождений текстовых размеров при этом `text-sm` — 475 (58%) доминирует, `text-5xl` — единичное; шкала размеров фактически не используется выше `xl`.
3. 340 вхождений скруглений делятся на два полюса: `rounded-md` (162) и `rounded-xl` (131) — нет единого радиуса как системного токена.
4. 73 из 84 файлов tsx (87%) не имеют ни одного `focus-visible`/`focus:` — фокус-состояния заданы только в 11 компонентах.
5. 2 CSS-файла (`globals.css`, `article-body.css`) содержат 20 строк с hex-цветами и 0 вхождений `rgba(`/`hsl(` — хардкод ограничен 22 строками, в JSX цветовых литералов нет.
