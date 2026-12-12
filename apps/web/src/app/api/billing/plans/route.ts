/**
 * GET /api/billing/plans — активная тарифная сетка из БД.
 *
 * Ответ: `{ plans: [{ id, name, priceUsd, creditsPerPeriod, maxProjects }] }`.
 *
 * Доступ — только по живой сессии: роут обслуживает приватную страницу
 * `/app/billing`, а публичный список тарифов есть на витрине (`/pricing`) и
 * в её словаре, отдельно от базы.
 */

import { getDb } from '@seoart/db';

import { listBillingPlans, sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const plans = await listBillingPlans(sqlOf(getDb()));
  return Response.json({ plans }, { status: 200 });
}
