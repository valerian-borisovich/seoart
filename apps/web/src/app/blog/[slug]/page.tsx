/**
 * `/blog/<slug>` — одна готовая статья целиком.
 *
 * Неизвестный slug, битый slug, чужой аккаунт и черновик
 * (`planned`/`generating`/`review`/`failed`) дают 404 через `notFound()`: гостю
 * незачем узнавать, что статья существует в черновиках. Аккаунт витрины не
 * задан — 404 тоже, и запрос в базу не уходит. Тот же порядок, что у публичного
 * REST API (`/api/v1/articles/:slug`). Оформление 404 — в `../not-found.tsx`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { getDictionary } from '@/lib/i18n';
import { fetchPublicArticleBySlug, normalizeSlug } from '@/lib/public-articles';
import type { SearchParams } from '@/lib/search-params';
import { showcaseAccountId } from '@/lib/showcase';

import { ArticleView } from '@/app/blog/article-view';

// Статья зависит от базы и от cookie локали.
export const instant = false;

/** Slug из сегмента URL или null — если это не адрес статьи вовсе. */
async function slugOf(params: Promise<{ slug: string }>): Promise<string | null> {
  return normalizeSlug((await params).slug);
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  const suffix = ` · ${dictionary.product.name}`;
  const slug = await slugOf(params);
  const article = slug === null ? null : await fetchPublicArticleBySlug(slug, showcaseAccountId());

  if (article === null) {
    return { title: `${dictionary.blog.notFoundHeading}${suffix}` };
  }

  return {
    title: `${article.headline}${suffix}`,
    description: article.metaDescription ?? article.title,
  };
}

export default async function BlogArticlePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: SearchParams;
}) {
  const dictionary = await getDictionary(await searchParams);
  const copy = dictionary.blog;

  const slug = await slugOf(params);
  const article = slug === null ? null : await fetchPublicArticleBySlug(slug, showcaseAccountId());
  if (article === null) {
    notFound();
  }

  return (
    <div className="space-y-10">
      <ArticleView
        article={article}
        copy={dictionary.common}
        backHref="/blog"
        backLabel={copy.backToList}
        noTextLabel={copy.noText}
      />

      <Link
        href="/blog"
        className="inline-block text-item-body text-tertiary underline hover:text-primary"
      >
        {`← ${copy.backToList}`}
      </Link>
    </div>
  );
}
