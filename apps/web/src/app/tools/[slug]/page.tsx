import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CustomToolClient } from '@/components/tools/CustomToolClient';
import { ToolClient } from '@/components/tools/ToolClient';
import { customTools, eq, getDb } from '@seoart/db';
import { TOOL_SLUGS, toolsCopy, localeFromParam, type ToolSlug } from '@/lib/tools-copy';
import { getToolStudioCopy } from '@/lib/tool-copy';
import { type ToolConfig } from '@/lib/tool-builder';
import { type SearchParams } from '@/lib/search-params';

// Страница читает БД и cookie-локаль — заготавливать её на сборке нельзя.
export const instant = false;

export default async function ToolPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: SearchParams;
}) {
  const { slug } = await params;
  const locale = localeFromParam(await searchParams);
  const copy = toolsCopy[locale];

  if (!TOOL_SLUGS.includes(slug as ToolSlug)) {
    // Публичный кастомный инструмент по slug (is_public).
    const rows = await getDb()
      .select()
      .from(customTools)
      .where(eq(customTools.slug, slug))
      .limit(1);
    const row = rows[0];
    if (row === undefined || row.isPublic === false) {
      notFound();
    }
    const studioCopy = getToolStudioCopy(locale);
    const config = row.config as ToolConfig;
    return (
      <div className="space-y-8">
        <header className="space-y-3">
          <p className="text-item-body text-tertiary">
            <Link href="/tools" className="underline hover:text-primary">
              {copy.heading}
            </Link>
          </p>
          <h1 className="text-title font-semibold tracking-tight">{row.title}</h1>
          <p className="max-w-2xl text-secondary">{row.description}</p>
          <p className="text-meta text-tertiary">{studioCopy.publicToolLead}</p>
        </header>
        <section className="max-w-2xl">
          <CustomToolClient
            title={row.title}
            description={row.description}
            config={config}
            runLabel={studioCopy.runLabel}
            resultLabel={studioCopy.resultLabel}
          />
        </section>
      </div>
    );
  }

  const tool = copy.tools[slug as ToolSlug];

  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <p className="text-item-body text-tertiary">
          <Link href="/tools" className="underline hover:text-primary">
            {copy.heading}
          </Link>
        </p>
        <h1 className="text-title font-semibold tracking-tight">{tool.title}</h1>
        <p className="max-w-2xl text-secondary">{tool.description}</p>
      </header>

      <section className="max-w-2xl">
        <h2 className="mb-4 text-lede font-medium">{tool.formTitle}</h2>
        <ToolClient
          slug={slug}
          fields={tool.fields}
          runLabel={tool.runLabel}
          resultLabel={tool.resultLabel}
          disclaimer={tool.disclaimer}
        />
      </section>
    </div>
  );
}
