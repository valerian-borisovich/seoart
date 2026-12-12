/**
 * POST /api/admin/credits — ручная выдача или списание кредитов.
 *
 * Тело: `{ accountId: uuid, delta: number, reason: 'grant'|'spend'|'refund'|'adjust' }`.
 * `delta` — целое, не ноль, по модулю не больше `CREDIT_DELTA_LIMIT`; плюс
 * выдаёт кредиты, минус списывает.
 *
 * Один вызов делает два шага в одной транзакции: `UPDATE accounts.credits` и
 * запись в `credit_transactions`. Отказ (нет аккаунта, баланс уходит в минус)
 * не оставляет ни строки журнала.
 *
 * Ответы:
 *   200 { transaction, balance } — применено, баланс после операции
 *   400 { error: 'body' | 'accountId' | 'delta' | 'reason' | 'insufficient' }
 *   401 { error: 'unauthorized' }
 *   403 { error: 'forbidden' }
 *   404 { error: 'notFound' }
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { applyCreditAdjustment, parseCreditsCommand } from '@/lib/admin-data';

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body' }, { status: 400 });
  }

  const parsed = parseCreditsCommand(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const result = await applyCreditAdjustment(getDb(), parsed.value);
  if (result.kind === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  if (result.kind === 'insufficient') {
    return Response.json({ error: 'insufficient' }, { status: 400 });
  }

  return Response.json(
    { transaction: result.transaction, balance: result.balance },
    { status: 200 },
  );
}
