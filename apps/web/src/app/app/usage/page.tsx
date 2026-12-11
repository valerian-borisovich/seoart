import type { Metadata } from 'next';

import { getDb } from '@seobot/db';

import { UsageDashboard } from '@/components/usage/usage-dashboard';
import { getDictionary } from '@/lib/i18n';
import { requireActor } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.usage.heading} · ${dictionary.product.name}` };
}

// Статистика меняется с каждым новым прогоном: страницу не кэшируем.
export const instant = false;

/**
 * `/app/usage` — статистика прошлых прогонов: переключатели периода и
 * проекта, KPI, столбики по дням, таблицы по шагам и моделям, статьи.
 * Страница только собирает контекст (сессию и список проектов); данные
 * дашборд тянет из /api/usage сам, чтобы переключатели работали без
 * перезагрузки.
 */
export default async function UsagePage() {
  const actor = await requireActor();
  const dictionary = await getDictionary();

  const projects: Array<{ id: string; name: string }> = await getDb().$client`
    SELECT id, name
    FROM projects
    WHERE account_id = ${actor.account.id}
    ORDER BY created_at DESC
  `;

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{dictionary.usage.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{dictionary.usage.lead}</p>
      </header>

      <UsageDashboard copy={dictionary.usage} projects={projects} />
    </>
  );
}
