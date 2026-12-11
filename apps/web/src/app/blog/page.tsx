/**
 * `/blog` — список готовых статей всех проектов.
 *
 * Витрина светлая и общая: фильтра по аккаунту нет, наружуходят только статусы
 * `ready`/`published` (фильтр — в `lib/public-articles.ts`). Пагинация через
 * `?page=`: мусор в параметре читается как первая страница, а не как ошибка.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';
import {
  countPublicArticles,
  dedupeCardsBySlug,
  fetchPublicArticleCards,
  parsePublicListQuery,
  publicPageCount,
} from '@/lib/public-articles';
import type { SearchParams } from '@/lib/search-params';

import { ArticleCardList } from './article-card';

// Список зависит от состояния базы: заготавливать на сборке нечего.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.blog.heading} · ${dictionary.product.name}`,
    description: dictionary.blog.subheading,
  };
}

export default async function BlogPage({ searchParams }: { readonly searchParams: SearchParams }) {
  const params = await searchParams;
  const dictionary = await getDictionary(params);
  const copy = dictionary.blog;
  const common = dictionary.common;
  const query = parsePublicListQuery(params);

  const [cards, total] = await Promise.all([
    fetchPublicArticleCards(query),
    countPublicArticles(),
  ]);
  // slug уникален только внутри проекта, а витрина показывает все проекты:
  // дубль-карточка вела бы на `/blog/[slug]` (там первая по свежести) —
  // убираем её, иначе React получает два одинаковых ключа `card.slug`.
  const uniqueCards = dedupeCardsBySlug(cards);
  const pages = publicPageCount(total, query.limit);
  const isPaged = pages > 1;

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <h1 className="text-4xl font-semibold tracking-tight">{copy.heading}</h1>
        <p className="max-w-2xl text-lg text-neutral-600">{copy.subheading}</p>
      </section>

      {uniqueCards.length === 0 ? (
        <section className="rounded-xl border border-dashed border-neutral-300 p-8">
          <p className="text-neutral-600">{copy.empty}</p>
          <Link
            href="/"
            className="mt-4 inline-block rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 hover:text-neutral-900"
          >
            {copy.emptyCta}
          </Link>
        </section>
      ) : (
        <>
          <ArticleCardList cards={uniqueCards} basePath="/blog" copy={common} />

          {isPaged ? (
            <nav className="flex flex-wrap items-center justify-between gap-4 text-sm text-neutral-500">
              {query.page > 0 ? (
                <Link href={`/blog?page=${query.page - 1}`} className="underline hover:text-neutral-900">
                  {`← ${common.pagePrevious}`}
                </Link>
              ) : (
                <span aria-hidden="true" />
              )}

              <span>
                {`${common.pageLabel} ${query.page + 1} / ${pages}`}
              </span>

              {query.page + 1 < pages ? (
                <Link href={`/blog?page=${query.page + 1}`} className="underline hover:text-neutral-900">
                  {`${common.pageNext} →`}
                </Link>
              ) : (
                <span aria-hidden="true" />
              )}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
