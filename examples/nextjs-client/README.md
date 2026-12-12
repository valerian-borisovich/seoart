# SEOArt — Next.js клиент (App Router)

Минимальный пример: Next.js 16, App Router, server components, `revalidate`-кэш.
Без установки сторонних пакетов — только Next.js API и REST.

## Структура

```
examples/nextjs-client/
├── README.md
├── lib/seoart.ts          # типизированный клиент: listArticles, getArticle
├── app/blog/page.tsx      # список статей
├── app/blog/[slug]/page.tsx # одна статья
└── app/sitemap.ts         # sitemap из списка статей
```

## Переменные окружения

```env
# URL вашего SEOArt (без завершающего слэша)
SEOART_URL=http://localhost:3000

# Ключ из ЛК: Settings → API keys → Create key
SEOART_API_KEY=sk_live_...
```

## Как пользоваться

1. Скопируйте `lib/seoart.ts`, `app/blog/**`, `app/sitemap.ts` в ваш Next.js проект.
2. Задайте `SEOART_URL` и `SEOART_API_KEY` в окружении.
3. Откройте `/blog` — список статей; `/blog/<slug>` — одна статья.

## Что это делает

- `lib/seoart.ts` — типизированный клиент:
  - `listArticles(limit, page)` — `GET /api/v1/articles?limit=...&page=...`;
  - `getArticle(slug)` — `GET /api/v1/articles/:slug`.
  - Оба делают `fetch` с заголовком `x-api-key` и `next: { revalidate: 300 }`
    (кэш 5 минут).
- `app/blog/page.tsx` — server component: рендерит список статей.
- `app/blog/[slug]/page.tsx` — server component: рендерит HTML статьи.
- `app/sitemap.ts` — генерирует `sitemap.xml` из списка статей.

## Обработка ошибок

- `401 invalid_api_key` — ключ неверен. В example бросаем `Error('invalid_api_key')`.
- `404 article_not_found` — статьи нет. В example вызываем `notFound()`.
- `5xx` / network — бросаем `Error`.

## Контракт

См. `docs/integration.md` в корне репозитория.
