/**
 * Минимальный типизированный клиент публичного API SEOArt.
 *
 * Только Next.js API и fetch: без сторонних пакетов. Ключ живёт в переменных
 * окружения (никогда не клиенту) и передаётся заголовком `x-api-key`.
 *
 * Тип `Article` повторяет реальный контракт `ArticleDto` из
 * `apps/web/src/lib/article-dto.ts`: `metaDescription`, `metaKeywords`,
 * `html`, `markdown`, `readingTime` — nullable, `category` — nullable,
 * `tags` — массив (в MVP пуст).
 */

export type ArticleTag = { title: string; slug: string };
export type ArticleCategory = { title: string; slug: string };
export type RelatedPost = { slug: string; headline: string };

export type Article = {
  id: string;
  slug: string;
  title: string;
  headline: string;
  metaDescription: string | null;
  metaKeywords: string | null;
  outline: unknown;
  html: string | null;
  markdown: string | null;
  readingTime: number | null;
  image: string | null;
  tags: ArticleTag[];
  category: ArticleCategory | null;
  relatedPosts: RelatedPost[];
  published: boolean;
  publishedAt: string | null;
};

export type ArticlesPage = {
  articles: Article[];
  total: number;
  page: number;
  limit: number;
};

const BASE_URL = () => (process.env.SEOART_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const API_KEY = () => process.env.SEOART_API_KEY ?? '';

/** Сколько секунд Next.js кэширует ответ (ISR-реvalidate). */
const REVALIDATE_SECONDS = 300;

async function handleErrors(response: Response): Promise<void> {
  if (response.ok) return;
  let body: { error?: string } = {};
  try {
    body = await response.json();
  } catch {
    // тело не JSON: не важнее статуса
  }
  if (response.status === 401) {
    throw new Error(body.error ?? 'invalid_api_key');
  }
  throw new Error(`SEOArt API error: ${response.status} ${body.error ?? ''}`.trim());
}

/**
 * Список статей.
 *
 * @param limit 1..50
 * @param page  0-based
 */
export async function listArticles(limit = 10, page = 0): Promise<ArticlesPage> {
  const url = `${BASE_URL()}/api/v1/articles?limit=${limit}&page=${page}`;
  const response = await fetch(url, {
    headers: { 'x-api-key': API_KEY() },
    next: { revalidate: REVALIDATE_SECONDS },
  });
  await handleErrors(response);
  return (await response.json()) as ArticlesPage;
}

/**
 * Одна статья по slug. Бросает `Error('article_not_found')` при 404,
 * чтобы вызывающий код мог обработать через `notFound()`.
 */
export async function getArticle(slug: string): Promise<Article> {
  const url = `${BASE_URL()}/api/v1/articles/${encodeURIComponent(slug)}`;
  const response = await fetch(url, {
    headers: { 'x-api-key': API_KEY() },
    next: { revalidate: REVALIDATE_SECONDS },
  });
  if (response.status === 404) {
    throw new Error('article_not_found');
  }
  await handleErrors(response);
  return (await response.json()) as Article;
}
