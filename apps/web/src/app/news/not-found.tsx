/**
 * 404 раздела `/news`: сюда приводит `notFound()` из `/news/<slug>` —
 * неизвестный адрес, битый slug или черновик.
 *
 * Отдельный файл нужен, чтобы гость остался в разделе: текст из словаря `news`
 * и ссылка на список новостей, а не дефолтная страница Next.js.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.news.notFoundHeading} · ${dictionary.product.name}` };
}

export default async function NewsNotFound() {
  const dictionary = await getDictionary();
  const copy = dictionary.news;

  return (
    <div className="space-y-6">
      <h1 className="text-title font-semibold tracking-tight">{copy.notFoundHeading}</h1>
      <p className="max-w-2xl text-lede text-secondary">{copy.notFoundText}</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href="/news"
          className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
        >
          {`← ${copy.backToList}`}
        </Link>
        <Link
          href="/"
          className="inline-block px-3 py-1.5 text-control text-tertiary underline hover:text-primary"
        >
          {copy.backHome}
        </Link>
      </div>
    </div>
  );
}
