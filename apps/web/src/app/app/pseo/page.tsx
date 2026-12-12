import { getDb } from '@seoart/db';
import { PseoClient } from '@/components/pseo/pseo-client';
import { localeFromParam } from '@/lib/pseo-copy';
import { requireActor } from '@/lib/session';
import { type SearchParams } from '@/lib/search-params';

// Список проектов и локаль читаются из запроса — instant-оболочку не строим.
export const instant = false;

export default async function PseoPage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireActor();
  const locale = localeFromParam(await searchParams);

  // Проекты аккаунта для выбора в форме.
  const db = getDb();
  const rows = await db.$client`SELECT id, name FROM projects WHERE account_id = ${actor.account.id} ORDER BY created_at DESC`;
  const projects: Array<{ id: string; name: string }> = rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
  }));

  return <PseoClient locale={locale} projects={projects} />;
}
