# SEOArt — подключение сайта к публичному API

SEOArt пишет SEO-статьи, которые вы публикуете на своём сайте. Эта инструкция —
как за 10 минут:

1. создать ключ в личном кабинете;
2. проверить, что подключение работает;
3. написать клиент (Next.js / Astro), который берёт статьи и показывает их на сайте.

База публичного API — `APP_URL` вашего SEOArt (в dev это `http://localhost:3000`).
Все запросы авторизуются заголовком `x-api-key`.

> **Статья НЕ публикуется на вашем сайте автоматически.** SEOArt — это
> «генератор»: он хранит готовые статьи в базе, а ваш сайт сам забирает их
> через этот API (pull-модель) и рендерит. Push-адаптеры CMS (автоматическая
> отправка в WordPress и т.п.) — в roadmap (этап M4), пока их нет.

## 1. Где взять ключ

1. Войдите в личный кабинет: `/app`.
2. Откройте **Settings → API keys** (`/app/settings`).
3. Задайте имя ключа (3–60 символов, например `production-site`) и нажмите
   **Create key** (или «Создать ключ»).
4. Полный ключ покажется **один раз** — скопируйте его. После перезагрузки
   страницы вы увидите только префикс (первые 12 символов).

Ключ хранится на сервере только как SHA-256 хэш. В ответах API и в логах ключ
никогда не возвращается.

## 2. Как проверить, что подключение работает

В личном кабинете, на странице `Settings → API keys`, после создания ключа
есть кнопка **Check connection** (или «Проверить соединение»):

- она отправляет `POST /api/keys/check` с заголовком `x-api-key: <ключ>`
  (ключ **не** попадает в тело запроса и не виден в URL);
- сервер ходит на `GET {APP_URL}/api/v1/articles?limit=1` с тем же заголовком
  `x-api-key: <ключ>`;
- ответ:
  - `200 { "ok": true, "articles": <число> }` — ключ рабочий, и вот сколько
    видимых статей в вашем аккаунте;
  - `401 { "ok": false, "error": "invalid_api_key" }` — ключ неверен или
    отозван;
  - `400 { "ok": false, "error": "..." }` — ошибка запроса (например, неверный
    формат);
  - `503 { "ok": false, "error": "service_unavailable" }` — SEOArt недоступен.

Ключ не попадает в URL, логи, ответ — только в один заголовок одного запроса.

Можно проверить и вручную через curl:

```bash
curl -sS -H 'x-api-key: sk_live_...' \
  'http://localhost:3000/api/v1/articles?limit=1'
```

Ожидаемый ответ `200`:

```json
{
  "articles": [
    {
      "id": "…",
      "slug": "how-to-x",
      "title": "How to X",
      "headline": "…",
      "metaDescription": "…",
      "metaKeywords": "x, y",
      "outline": [ /* … */ ],
      "html": "<p>…</p>",
      "markdown": "…",
      "readingTime": 6,
      "image": null,
      "tags": [{ "title": "Guide", "slug": "guide" }],
      "category": { "title": "Tutorials", "slug": "tutorials" },
      "relatedPosts": [{ "slug": "other-post", "headline": "…" }],
      "published": true,
      "publishedAt": "2026-11-23T00:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 0,
  "limit": 1
}
```

## 3. Контракт API

### Список статей

`GET /api/v1/articles`

| Параметр | Обязательный | Диапазон | По умолчанию | Описание |
|---|---|---|---|---|
| `page` | нет | 0..∞ | `0` | 0-based номер страницы |
| `limit` | нет | 1..50 | `10` | Сколько статей в странице |

Заголовки: `x-api-key: <ключ>`.

Ответ `200`:

```json
{
  "articles": [/* массив статей */],
  "total": 42,
  "page": 0,
  "limit": 10
}
```

Ошибки:

| Статус | Тело | Причина |
|---|---|---|
| `401` | `{ "error": "invalid_api_key" }` | Нет ключа, ключ неверен или отозван |
| `400` | `{ "error": "<текст>" }` | `page`/`limit` вне диапазона |

### Одна статья

`GET /api/v1/articles/:slug`

Ответ `200`: одна статья (та же структура, что в `articles[]`).

Ошибки:

| Статус | Тело | Причина |
|---|---|---|
| `401` | `{ "error": "invalid_api_key" }` | Ключ неверен |
| `404` | `{ "error": "article_not_found" }` | Slug не найден или статья в черновике |

Черновики (статусы `planned`, `generating`, `review`, `failed`) **не видны**
во внешнем API. Клиенту нельзя раскрывать, что черновик существует.

### Формат статьи

```ts
type Article = {
  id: string;
  slug: string;                              // url-friendly идентификатор
  title: string;                             // внутренний заголовок
  headline: string;                          // SEO-заголовок (H1), fallback — title
  metaDescription: string | null;            // null, если версия ещё без мета
  metaKeywords: string | null;
  outline: unknown;                          // структура (зависит от модели) или null
  html: string | null;                       // готовый HTML или null
  markdown: string | null;                   // тот же текст в Markdown или null
  readingTime: number | null;                // минуты чтения или null
  image: string | null;                      // URL обложки или null
  tags: { title: string; slug: string }[];   // в MVP всегда []
  category: { title: string; slug: string } | null; // в MVP всегда null
  relatedPosts: { slug: string; headline: string }[];
  published: boolean;                        // true только для статуса published
  publishedAt: string | null;                // ISO-дата
};
```

`image` — адрес обложки вида `${APP_URL}/media/<ключ>`: он отдаётся без
`x-api-key`, и файл по этому ключу никогда не перезаписывается.

## 4. Обработка ошибок

Поведение клиента должно быть таким:

- `401` — ключ неверен. Покажите пользователю «ключ не работает» и попросите
  проверить. Не повторяйте запрос в цикле.
- `400` — ошибка в параметрах. Уберите `page`/`limit` или поправьте значения.
- `404` — статьи нет. Это не ошибка подключения; это нормальное состояние
  «статья ещё не опубликована».
- `5xx` / network error — SEOArt недоступен. Повторите с бэкоффом (например,
  1s, 2s, 4s) и покажите «SEOArt временно недоступен».

**Кэшируйте список статей** на 60–600 секунд: статьи появляются раз в несколько
часов, а повторный запрос только тратит лимит.

## 5. Пример: Next.js (App Router)

Полный пример — в `examples/nextjs-client/`. Кратко:

```ts
// lib/seoart.ts
const BASE_URL = process.env.SEOART_URL ?? 'http://localhost:3000';
const API_KEY = process.env.SEOART_API_KEY!;

export async function listArticles(limit = 10, page = 0) {
  const res = await fetch(`${BASE_URL}/api/v1/articles?limit=${limit}&page=${page}`, {
    headers: { 'x-api-key': API_KEY },
    next: { revalidate: 300 }, // кэш 5 минут
  });
  if (res.status === 401) throw new Error('invalid_api_key');
  if (!res.ok) throw new Error(`SEOArt error: ${res.status}`);
  return res.json();
}
```

```tsx
// app/blog/page.tsx
export const revalidate = 300;
export default async function BlogPage() {
  const { articles } = await listArticles(10, 0);
  return (
    <ul>
      {articles.map((a) => (
        <li key={a.id}><a href={`/blog/${a.slug}`}>{a.headline}</a></li>
      ))}
    </ul>
  );
}
```

```tsx
// app/blog/[slug]/page.tsx
export const revalidate = 300;
export default async function ArticlePage({ params }: { params: { slug: string } }) {
  const res = await fetch(`${process.env.SEOART_URL}/api/v1/articles/${params.slug}`, {
    headers: { 'x-api-key': process.env.SEOART_API_KEY },
    next: { revalidate: 300 },
  });
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(`SEOArt error: ${res.status}`);
  const article = await res.json();
  return (
    <article>
      <h1>{article.headline}</h1>
      <div dangerouslySetInnerHTML={{ __html: article.html }} />
    </article>
  );
}
```

## 6. Пример: Astro

```ts
// src/content/config.ts (или ваш preferred pattern)
import { getCollection } from 'astro:content';

// В Astro удобнее ходить через SSR-роут:
// src/pages/blog/[slug].astro
export async function getStaticPaths() {
  const res = await fetch(`${import.meta.env.SEOART_URL}/api/v1/articles?limit=50`, {
    headers: { 'x-api-key': import.meta.env.SEOART_API_KEY },
  });
  const { articles } = await res.json();
  return articles.map((a: any) => ({ params: { slug: a.slug } }));
}
```

## 7. Webhook (upcoming)

Плановый контракт (ещё не реализован):

- `POST` на ваш URL, заголовок `x-seoart-signature: sha256=<HMAC(secret, rawBody)>`;
- тело: `{ "event": "article.published", "articleId": "…", "slug": "…" }`;
- три попытки доставки с экспоненциальным бэкоффом;
- ответ `2xx` — доставлено, иначе повтор.

Пока webhook не включён — опрашивайте API (поллинг) с кэшем.

## 8. Чеклист готовности

- [ ] Ключ создан и скопирован.
- [ ] `Check connection` в личном кабинете зелёная.
- [ ] `curl` на `/api/v1/articles?limit=1` отвечает `200`.
- [ ] На вашем сайте список статей рендерится.
- [ ] Страница статьи рендерится.
- [ ] Ошибки `401`/`404` обработаны (не падают, не утекают ключ).
