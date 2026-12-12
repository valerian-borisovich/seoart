import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';

import { getDb } from '@seoart/db';
import { getLocale } from '@/lib/i18n';
import { getAdminCopy } from '@/lib/admin-copy';
import { loadAdminOverview } from '@/lib/admin-data';
import { requireActor } from '@/lib/session';

import { AdminPanel } from '@/components/admin/admin-panel';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getAdminCopy(locale).heading };
}

// Роль и сессия видны только на конкретном запросе, да и сводка читается из
// базы — страница не заготавливается на сборке (см. `instant` в /app).
export const instant = false;

/**
 * Операторская зона: доступна только роли `admin`.
 *
 * Разделение такое: `requireActor` решает, вошёл ли человек (нет — на /login),
 * `forbidden` — что роль не та. Статус 403 рисует `src/app/forbidden.tsx`.
 * Тот же порядок проверяет и `/api/admin/*`, иначе страница была бы защитой
 * только для честного браузера.
 *
 * Шапка, вкладки и ссылка в приложение — в `layout.tsx` раздела; страница
 * отдаёт только сводку и панель.
 */
export default async function AdminPage() {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getAdminCopy(locale);
  if (actor.user.role !== 'admin') {
    forbidden();
  }

  const overview = await loadAdminOverview(getDb());

  return <AdminPanel initial={overview} copy={copy} generatedAt={new Date().toISOString()} />;
}
