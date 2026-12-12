import { listArticles } from '../../lib/seoart';

// Период кэша страницы (ISR): 5 минут.
export const revalidate = 300;

/**
 * Список статей SEOArt.
 *
 * Server component: ходит в SEOArt на сервере (ключ не уходит в браузер),
 * рендерит HTML. Кэш 300 секунд — статьи появляются раз в несколько часов,
 * повторный запрос тратит лимит без пользы.
 */
export default async function BlogPage() {
  const { articles, total } = await listArticles(10, 0);

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-8">
      <h1 className="text-3xl font-semibold tracking-tight">Blog</h1>
      <p className="text-sm text-neutral-500">{total} articles</p>
      {articles.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 p-6 text-sm text-neutral-500">
          No articles yet. Approve the first one in SEOArt and it will appear here.
        </p>
      ) : (
        <ul className="divide-y divide-neutral-200 rounded-xl border border-neutral-200">
          {articles.map((article) => (
            <li key={article.id} className="p-4">
              <a
                href={`/blog/${article.slug}`}
                className="font-medium text-neutral-900 hover:underline"
              >
                {article.headline}
              </a>
              {article.metaDescription !== null ? (
                <p className="mt-1 text-sm text-neutral-600">{article.metaDescription}</p>
              ) : null}
              <p className="mt-2 text-xs text-neutral-400">
                {article.category !== null ? article.category.title : 'Uncategorized'}
                {article.readingTime !== null ? ` · ${article.readingTime} min read` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
