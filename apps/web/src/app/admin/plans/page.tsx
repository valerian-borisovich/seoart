import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';

import { getDb } from '@seoart/db';
import { getAdminCopy } from '@/lib/admin-copy';
import { loadPlansForAdmin } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';
import { getLocale } from '@/lib/i18n';
import { requireActor } from '@/lib/session';

import { AdminPlansPanel } from '@/components/admin/admin-plans-panel';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const copy = getAdminCopy(locale);
  return { title: `${copy.plansTitle} · ${copy.heading}` };
}

// Роль и сессия видны только на конкретном запросе, сетка читается из базы —
// страница не заготавливается на сборке (см. `instant` в /app).
export const instant = false;

/**
 * Тарифная сетка на своей странице: она глобальная и не привязана к аккаунту.
 *
 * Права те же, что у `/admin`: роль `admin`, иначе `forbidden` (403).
 * `loadPlansForAdmin` и `PATCH /api/admin/plans/:id` работают с одними и теми же
 * строками `plans`; правка не трогает снимки выданных подписок.
 */
export default async function AdminPlansPage() {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getAdminCopy(locale);
  if (actor.user.role !== 'admin') {
    forbidden();
  }

  const plans = await loadPlansForAdmin(sqlOf(getDb()));

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-neutral-800">{copy.plansTitle}</h2>
        <p className="max-w-2xl text-sm text-neutral-600">{copy.plansHint}</p>
      </div>
      <AdminPlansPanel initial={plans} copy={copy} />
    </section>
  );
}
