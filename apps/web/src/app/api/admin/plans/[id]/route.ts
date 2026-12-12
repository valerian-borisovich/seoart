/**
 * PATCH /api/admin/plans/[id] — правка тарифной сетки.
 *
 * Тело: любой набор полей `{priceUsd, budgetUsd, creditsPerPeriod, maxProjects,
 * isActive}` — меняются только присланные, остальные остаются как были. Права и
 * коды — как у `POST /api/admin/credits`: роль `admin`, иначе 401/403.
 *
 * Правка влияет на будущие выдачи (webhook, лицензия, подтверждение
 * транзакции берут тариф в момент выдачи). Уже оплаченные периоды не
 * меняются: их числа зафиксированы в снимках `subscriptions.credits_snapshot`
 * и `budget_snapshot`.
 *
 * Ответы:
 *   200 { plan } — применено, тариф целиком
 *   400 { error: 'body', field? } — не объект, пусто или битое значение поля
 *   401 { error: 'unauthorized' } · 403 { error: 'forbidden' }
 *   404 { error: 'notFound' } — такого тарифа нет
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { errorBodyOf, parsePlanPatch, updatePlan } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body' }, { status: 400 });
  }

  const parsed = parsePlanPatch(body);
  if (!parsed.ok) {
    return Response.json(errorBodyOf(parsed), { status: 400 });
  }

  const result = await updatePlan(sqlOf(getDb()), id, parsed.value, actor.user.id);
  if (result.kind === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  return Response.json({ plan: result.plan }, { status: 200 });
}
