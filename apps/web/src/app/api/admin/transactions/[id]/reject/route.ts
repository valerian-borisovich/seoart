/**
 * POST /api/admin/transactions/[id]/reject — отклонить заявку.
 *
 * Переход только `pending → rejected`, причина обязательна: без «почему» запись
 * бесполезна при разборе. Выданное отказом не откатывается — для возврата
 * кредитов служит `POST /api/admin/credits` со своей записью в журнале.
 *
 * Тело: `{reason: string}` (до 250 символов).
 *
 * Ответы:
 *   200 { transaction, result: 'rejected' } — отклонено
 *   200 { transaction, result: 'duplicate' } — исход уже решён, ничего не делали
 *   400 { error: 'body' } — тело не JSON
 *   400 { error: 'reason' } — причины нет или она пустая
 *   401 { error: 'unauthorized' } · 403 { error: 'forbidden' }
 *   404 { error: 'notFound' } — нет транзакции или id не uuid
 *   409 { error: 'notPending', status } — транзакцию уже применили, откатывать
 *     отказом нельзя
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { errorBodyOf, isUuid, parseRejectCommand, rejectTransaction } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';

export async function POST(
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

  const parsed = parseRejectCommand(body);
  if (!parsed.ok) {
    return Response.json(errorBodyOf(parsed), { status: 400 });
  }

  const outcome = await rejectTransaction(sqlOf(getDb()), id, parsed.value.reason, actor.user.id);

  if (outcome.kind === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  if (outcome.kind === 'refused') {
    return Response.json(
      { error: 'notPending', status: outcome.transaction.status },
      { status: 409 },
    );
  }
  if (outcome.kind === 'settled') {
    return Response.json({ transaction: outcome.transaction, result: 'duplicate' }, { status: 200 });
  }

  return Response.json({ transaction: outcome.transaction, result: 'rejected' }, { status: 200 });
}
