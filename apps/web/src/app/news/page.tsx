/**
 * `/news` — самые свежие готовые статьи аккаунта витрины (нашего SEOArt).
 *
 * Отдельного признака новости в схеме нет: у `articles` нет ни `is_news`, ни
 * типа статьи, и миграцию мы не делаем. Поэтому раздел честно берёт тот же
 * источник, что и `/blog` — статьи аккаунта из `SHOWCASE_ACCOUNT_ID`, — и
 * показывает `NEWS_LIMIT` (10) самых свежих по `published_at`. Появится
 * news-генератор (этап P4 docs/design/seobot-parity-plan.md) — поменяется
 * только запрос в `fetchLatestPublicArticleCards`, URL раздела останется.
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
import { showcaseAccountId } from '@/lib/showcase';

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
  // slug уникален только внутри проекта, а в аккаунте витрины проектов может
  // быть несколько: дубль-карточка вела бы на ту же статью `/news/[slug]` (там
  // первая по свежести) — убираем её, иначе React получает два одинаковых ключа
  // `card.slug`.
  const cards = dedupeCardsBySlug(
    await fetchLatestPublicArticleCards(showcaseAccountId(), NEWS_LIMIT),
  );

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <h1 className="text-headline font-semibold tracking-tight">{copy.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{copy.subheading}</p>
        <p className="max-w-2xl text-item-body text-tertiary">{copy.note}</p>
      </section>

      {cards.length === 0 ? (
        <section className="rounded-card border border-dashed border-strong p-8">
          <p className="text-secondary">{copy.empty}</p>
          <Link
            href="/"
            className="mt-4 inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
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
