import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary, getLocale } from '@/lib/i18n';
import { TOOL_SLUGS, toolsCopy } from '@/lib/tools-copy';
import { type SearchParams } from '@/lib/search-params';

// Копия инструментов зависит от локали (cookie + ?lang), заготовки на сборке нет.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const locale = await getLocale(await searchParams);
  const copy = toolsCopy[locale];
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${copy.heading} · ${dictionary.product.name}`,
    description: copy.subheading,
  };
}

export default async function ToolsPage({ searchParams }: { searchParams: SearchParams }) {
  const locale = await getLocale(await searchParams);
  const copy = toolsCopy[locale];

  return (
    <div className="space-y-10">
      <header className="space-y-4">
        <h1 className="max-w-2xl text-headline font-semibold tracking-tight">{copy.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{copy.subheading}</p>
      </header>

      <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {TOOL_SLUGS.map((slug) => {
          const tool = copy.tools[slug];
          return (
            <li key={slug}>
              <Link
                href={`/tools/${slug}`}
                className="block h-full rounded-card border border-subtle p-6 transition hover:bg-surface-hover hover:border-strong"
              >
                <h2 className="font-medium text-primary">{tool.title}</h2>
                <p className="mt-2 text-item-body leading-relaxed text-secondary">{tool.short}</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
