/**
 * Карточка готовой статьи для списков `/blog` и `/news`.
 *
 * Компонент общий у двух разделов (список `/news` импортирует его отсюда),
 * чтобы карточка не разъехалась вёрсткой. Единственное различие разделов —
 * `href`: ссылка ведёт внутрь своего раздела (`/blog/<slug>` или `/news/<slug>`),
 * и текст подписи под датой.
 */

import Link from 'next/link';

import {
  formatPublicDate,
  formatReadingTime,
  type DateFormatCopy,
  type PublicArticleCard,
} from '@/lib/public-articles';

export function ArticleCard({
  card,
  href,
  copy,
}: {
  readonly card: PublicArticleCard;
  readonly href: string;
  readonly copy: DateFormatCopy;
}) {
  const date = formatPublicDate(card.publishedAt, copy);
  const readingTime = formatReadingTime(card.readingTime, copy);

  return (
    <article className="rounded-card border border-subtle bg-surface p-6 transition-colors hover:border-strong">
      <h2 className="text-item-title">
        <Link href={href} className="text-primary decoration-accent underline-offset-4 hover:underline">
          {card.headline}
        </Link>
      </h2>

      {card.metaDescription !== null && card.metaDescription !== '' ? (
        <p className="mt-2 text-item-body text-secondary">{card.metaDescription}</p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2 font-mono text-meta text-secondary">
        <span>{date}</span>
        {readingTime !== null ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{readingTime}</span>
          </>
        ) : null}
      </div>

      {card.image !== null && card.image !== '' ? (
        // cover_path — ссылка на обложку из хранилища; в dev-прогоне шаг
        // cover-image пропускается, поэтому картинка факультативна.
        // next/image не берём: разрешённые хосты картинок настраивает следующий
        // этап, а чужой домен в next.config сегодня сломал бы сборку.
        <img
          src={card.image}
          alt=""
          width={640}
          height={360}
          loading="lazy"
          className="mt-4 aspect-[16/9] w-full rounded-card border border-subtle object-cover"
        />
      ) : null}
    </article>
  );
}

export function ArticleCardList({
  cards,
  basePath,
  copy,
}: {
  readonly cards: readonly PublicArticleCard[];
  readonly basePath: string;
  readonly copy: DateFormatCopy;
}) {
  return (
    <div className="grid gap-6">
      {cards.map((card) => (
        <ArticleCard key={card.slug} card={card} href={`${basePath}/${card.slug}`} copy={copy} />
      ))}
    </div>
  );
}
