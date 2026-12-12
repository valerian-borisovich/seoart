/**
 * PATCH /api/admin/licenses/[id] — перенести конец периода лицензии.
 *
 * Тело: `{periodEnd: ISO}` (принимаем и `currentPeriodEnd` — имя из таблицы).
 * Меняется только `subscriptions.current_period_end`: кредиты и бюджет не
 * начисляются повторно, выданное остаётся выданным — перенос даты не является
 * оплатой. Старая дата уходит в `admin_actions`, чтобы было видно, кому и
 * насколько сдвинули период.
 *
 * Ответы:
 *   200 { license } — применено, лицензия целиком
 *   400 { error: 'body', field: 'periodEnd' } — даты нет или она битая
 *   401 { error: 'unauthorized' } · 403 { error: 'forbidden' }
 *   404 { error: 'notFound' } — лицензии нет или id не uuid
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { errorBodyOf, isUuid, moveLicensePeriod, parseLicensePeriodPatch } from '@/lib/admin-data';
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
  if (!isUuid(id)) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body' }, { status: 400 });
  }

  const parsed = parseLicensePeriodPatch(body);
  if (!parsed.ok) {
    return Response.json(errorBodyOf(parsed), { status: 400 });
  }

  const result = await moveLicensePeriod(sqlOf(getDb()), id, parsed.value.periodEnd, actor.user.id);
  if (result.kind === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  return Response.json({ license: result.subscription }, { status: 200 });
}
