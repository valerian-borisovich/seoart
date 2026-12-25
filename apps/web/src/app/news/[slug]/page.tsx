/**
 * `/news/<slug>` — та же статья, что и `/blog/<slug>`, но в news-контексте:
 * ссылка назад ведёт в `/news`, тексты и метаданные — из словаря `news`.
 *
 * Источник один и тот же (см. `/news`): признака новости в базе нет, поэтому
 * страница показывает ту же готовую статью аккаунта витрины, а различие только
 * в навигации. Вёрстку берём из `../blog/article-view`, чтобы две копии не
 * разъезжались.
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
    return { title: `${dictionary.news.notFoundHeading}${suffix}` };
  }

  return {
    title: `${article.headline}${suffix}`,
    description: article.metaDescription ?? article.title,
  };
}

export default async function NewsArticlePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: SearchParams;
}) {
  const dictionary = await getDictionary(await searchParams);
  const copy = dictionary.news;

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
        backHref="/news"
        backLabel={copy.backToList}
        noTextLabel={copy.noText}
      />

      <Link
        href="/news"
        className="inline-block text-item-body text-tertiary underline hover:text-primary"
      >
        {`← ${copy.backToList}`}
      </Link>
    </div>
  );
}
