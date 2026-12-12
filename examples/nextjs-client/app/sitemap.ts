import { listArticles } from '../lib/seoart';

const BASE_URL = () => (process.env.SEOART_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

/**
 * Sitemap из списка статей SEOArt.
 *
 * Next.js генерирует `sitemap.xml` на build/revalidate. Мы ходим в API
 * на сервере (ключ не уходит наружу) и отдаём только `loc`/`lastModified`.
 */
export default async function sitemap() {
  const { articles } = await listArticles(100, 0);
  const base = BASE_URL();

  return [
    { url: base, lastModified: new Date() },
    { url: `${base}/blog`, lastModified: new Date() },
    ...articles.map((article) => ({
      url: `${base}/blog/${article.slug}`,
      lastModified: article.publishedAt !== null ? new Date(article.publishedAt) : new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    })),
  ];
}
