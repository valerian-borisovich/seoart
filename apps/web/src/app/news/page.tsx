/**
 * `/news` — самые свежие готовые статьи.
 *
 * Отдельного признака новости в схеме нет: у `articles` нет ни `is_news`, ни
 * типа статьи, и миграцию мы не делаем. Поэтому раздел честно берёт тот же
 * источник, что и `/blog`, и показывает `NEWS_LIMIT` (10) самых свежих по
 * `published_at`. Появится news-генератор (этап P4
 * docs/design/seobot-parity-plan.md) — поменяется только запрос в
 * `fetchLatestPublicArticleCards`, URL раздела останется.
 *
 * Карточки импортируем из `../blog/article-card`: вёрстка списка одна, иначе
 * два раздела разъедутся на первой же правке.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';
import {
  NEWS_LIMIT,
  dedupeCardsBySlug,
  fetchLatestPublicArticleCards,
} from '@/lib/public-articles';
import type { SearchParams } from '@/lib/search-params';

import { ArticleCardList } from '@/app/blog/article-card';

// Список зависит от состояния базы: заготавливать на сборке нечего.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.news.heading} · ${dictionary.product.name}`,
    description: dictionary.news.subheading,
  };
}

export default async function NewsPage({ searchParams }: { readonly searchParams: SearchParams }) {
  const dictionary = await getDictionary(await searchParams);
  const copy = dictionary.news;
  // slug уникален только внутри проекта, а витрина показывает все проекты:
  // дубль-карточка вела бы на ту же статью `/news/[slug]` (там первая по
  // свежести) — убираем её, иначе React получает два одинаковых ключа `card.slug`.
  const cards = dedupeCardsBySlug(await fetchLatestPublicArticleCards(NEWS_LIMIT));

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <h1 className="text-4xl font-semibold tracking-tight">{copy.heading}</h1>
        <p className="max-w-2xl text-lg text-neutral-600">{copy.subheading}</p>
        <p className="max-w-2xl text-sm text-neutral-500">{copy.note}</p>
      </section>

      {cards.length === 0 ? (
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
        <ArticleCardList cards={cards} basePath="/news" copy={dictionary.common} />
      )}
    </div>
  );
}
