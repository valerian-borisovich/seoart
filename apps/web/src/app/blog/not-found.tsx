/**
 * 404 раздела `/blog`: сюда App Router приводит `notFound()` из
 * `/blog/<slug>` — неизвестный адрес, битый slug или черновик.
 *
 * Файл лежит внутри сегмента, поэтому текст берём из словаря `blog`, а не из
 * корневой страницы 404: человек остаётся в разделе и видит ссылку на список.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.blog.notFoundHeading} · ${dictionary.product.name}` };
}

export default async function BlogNotFound() {
  const dictionary = await getDictionary();
  const copy = dictionary.blog;

  return (
    <div className="space-y-6">
      <h1 className="text-title font-semibold tracking-tight">{copy.notFoundHeading}</h1>
      <p className="max-w-2xl text-lede text-secondary">{copy.notFoundText}</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href="/blog"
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
