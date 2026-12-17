import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { PseoClient } from '@/components/pseo/pseo-client';
import { pseoCopy } from '@/lib/pseo-copy';
import { getDictionary, getLocale } from '@/lib/i18n';
import { requireActor } from '@/lib/session';
import { type SearchParams } from '@/lib/search-params';

// Список проектов и локаль читаются из запроса — instant-оболочку не строим.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const locale = await getLocale(await searchParams);
  const copy = pseoCopy[locale];
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${copy.heading} · ${dictionary.product.name}`,
  };
}

export default async function PseoPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireActor();
  const locale = await getLocale(await searchParams);

  // Проекты аккаунта для выбора в форме.
  const db = getDb();
  const rows = await db.$client`SELECT id, name FROM projects WHERE account_id = ${actor.account.id} ORDER BY created_at DESC`;
  const projects: Array<{ id: string; name: string }> = rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
  }));

  return <PseoClient locale={locale} projects={projects} />;
}
