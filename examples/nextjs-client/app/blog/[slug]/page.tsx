import Link from 'next/link';
import { notFound } from 'next/navigation';

import { getArticle } from '../../../lib/seoart';

// Кэш статьи: 5 минут.
export const revalidate = 300;

/**
 * Одна статья SEOArt по slug.
 *
 * `404 article_not_found` → `notFound()` (Next.js покажет страницу 404).
 * `401 invalid_api_key` → падает с ошибкой (попросите пользователя проверить ключ).
 */
export default async function ArticlePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  let article;
  try {
    article = await getArticle(slug);
  } catch (error) {
    if (error instanceof Error && error.message === 'article_not_found') {
      notFound();
    }
    throw error;
  }

  return (
    <article className="mx-auto max-w-2xl space-y-6 p-8">
      <Link href="/blog" className="text-sm text-neutral-500 underline">
        ← Back to blog
      </Link>

      <header className="space-y-2">
        {article.category !== null ? (
          <p className="text-xs uppercase tracking-wide text-neutral-400">
            {article.category.title}
          </p>
        ) : null}
        <h1 className="text-4xl font-semibold tracking-tight">{article.headline}</h1>
        {article.readingTime !== null ? (
          <p className="text-sm text-neutral-500">{article.readingTime} min read</p>
        ) : null}
      </header>

      {article.image !== null ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={article.image}
          alt={article.title}
          className="aspect-video w-full rounded-xl object-cover"
        />
      ) : null}

      {/* HTML приходит от SEOArt как готовый, проверенный контент;
          если вы не доверяете источнику — прогоните через санитизатор. */}
      {article.html !== null ? (
        <div
          className="prose prose-neutral max-w-none"
          dangerouslySetInnerHTML={{ __html: article.html }}
        />
      ) : (
        <p className="text-sm text-neutral-500">No content yet.</p>
      )}

      {article.tags.length > 0 ? (
        <footer className="flex flex-wrap gap-2 pt-4">
          {article.tags.map((tag) => (
            <span
              key={tag.slug}
              className="rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600"
            >
              {tag.title}
            </span>
          ))}
        </footer>
      ) : null}
    </article>
  );
}
