/**
 * POST /api/admin/transactions/[id]/confirm — выдать то, что заявлено.
 *
 * Переход только `pending → completed`: для `kind = 'credits'` это
 * `UPDATE accounts.credits` и движение кредита (`grant` при плюсе, `adjust` при
 * минусе), для `kind = 'plan'` — полная выдача лицензии: подписка
 * `provider = 'manual'` с `provider_ref = manual_tx_<id транзакции>`, снимки
 * тарифа и зачисление кредитов. Всё в одной транзакции со строкой аудита.
 *
 * Идемпотентность: строка блокируется на время работы, а повторный вызов
 * у уже выданной транзакции получает 200 и ничего не начисляет. Отказанную
 * (`rejected`) подтвердить нельзя — только новой заявкой, чтобы в аудите
 * остались оба решения.
 *
 * `result` — что сделала эта операция; `transaction.status` — статус строки
 * после неё.
 *
 * Ответы:
 *   200 { transaction, balance, result: 'applied' } — выдано
 *   200 { transaction, result: 'duplicate' } — уже было выдано, без начислений
 *   400 { error: 'accountId' } — у заявки нет аккаунта (непривязанный webhook)
 *   400 { error: 'delta', field: 'credits' } — в заявке нет суммы
 *   400 { error: 'insufficient' } — списание уводит баланс в минус
 *   401 { error: 'unauthorized' } · 403 { error: 'forbidden' }
 *   404 { error: 'notFound' } — нет транзакции или id не uuid
 *   404 { error: 'notFound', field: 'planId' } — тариф пропал из сетки
 *   409 { error: 'notPending', status } — транзакция отклонена
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { confirmTransaction, isUuid } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';

export async function POST(
  _request: Request,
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

  const outcome = await confirmTransaction(sqlOf(getDb()), id, actor.user.id);

  if (outcome.kind === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  if (outcome.kind === 'noPlan') {
    return Response.json({ error: 'notFound', field: 'planId' }, { status: 404 });
  }
  if (outcome.kind === 'noAccount') {
    return Response.json({ error: 'accountId' }, { status: 400 });
  }
  if (outcome.kind === 'noCredits') {
    return Response.json({ error: 'delta', field: 'credits' }, { status: 400 });
  }
  if (outcome.kind === 'insufficient') {
    return Response.json({ error: 'insufficient', balance: outcome.balance }, { status: 400 });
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

  return Response.json(
    { transaction: outcome.transaction, balance: outcome.balance, result: 'applied' },
    { status: 200 },
  );
}
