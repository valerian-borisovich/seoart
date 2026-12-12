/**
 * /api/admin/transactions — очередь ручных заявок на движение денег.
 *
 * `GET` отдаёт список (админский экран), `POST` создаёт заявку в статусе
 * `pending`. Права одинаковые: роль `admin`, иначе 401/403.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  ACCOUNTS_LIMIT,
  createPendingTransaction,
  errorBodyOf,
  parseTransactionCommand,
  toBillingTxView,
  type BillingTxRow,
  type BillingTxView,
} from '@/lib/admin-data';
import { sqlOf, type SqlExecutor } from '@/lib/billing';

/**
 * Сколько строк отдаём: потолок тот же, что у списка аккаунтов
 * (`ACCOUNTS_LIMIT`). Это журнал админки, а не постраничный просмотр: что
 * не влезло, ищут запросом в базе, а не кнопкой «ещё».
 */
const TRANSACTIONS_LIMIT = ACCOUNTS_LIMIT;

/**
 * Транзакции для админки: невыведенные заявки сверху, далее по дате создания.
 *
 * Имя аккаунта в ответе не дублируем — интерфейс берёт его из сводки
 * (`/api/admin/overview`), как и в списке лицензий.
 *
 * Запрос живёт в этом роуте, а не в `lib/admin-data`: этап интерфейса не меняет
 * слой данных, а список — один `SELECT` без правил, поэтому ошибиться в нём
 * негде. Порядок «сначала pending» держит очередь наверху, даже когда её
 * перекрывает история за тот же день.
 */
async function loadTransactionsForAdmin(sql: SqlExecutor): Promise<BillingTxView[]> {
  const rows = await sql<BillingTxRow>`
    SELECT id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
           provider_ref, status, source, reason, created_at, completed_at
      FROM billing_transactions
     ORDER BY (status = 'pending') DESC, created_at DESC, id DESC
     LIMIT ${TRANSACTIONS_LIMIT}
  `;
  return rows.map(toBillingTxView);
}

/**
 * GET — 200 `{ transactions: BillingTxView[] }`: и очередь (`pending` первыми),
 * и решённые строки, чтобы было видно, кто и когда выдал кредиты и чем
 * кончились вебхуки.
 */
export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  const transactions = await loadTransactionsForAdmin(sqlOf(getDb()));
  return Response.json({ transactions }, { status: 200 });
}

/**
 * POST — создать вручную транзакцию в статусе `pending`.
 *
 * Так заводят «зависший» платёж (деньги взяли, webhook не пришёл) и тестовые
 * начисления: заявка появляется сразу, а деньги выдаёт подтверждение
 * (`POST /api/admin/transactions/:id/confirm`) — с отдельной записью в аудите.
 *
 * Тело: `{accountId, kind: 'credits' | 'plan', credits?, planId?, amountUsd?,
 * periodEnd?, reason?}`.
 *   `kind = 'credits'` — движение кредита: `credits` обязано быть целым,
 *   ненулевым и по модулю не больше `CREDIT_DELTA_LIMIT`; минус разрешён.
 *   `kind = 'plan'` — выдача лицензии: обязателен `planId`, а `credits`
 *   необязателен (`null` — столько, сколько в тарифе на периоде).
 *
 * Ответы:
 *   200 { transaction } — заявка создана, статус `pending`
 *   400 { error: 'body' | 'accountId' | 'delta', field? }
 *   401 { error: 'unauthorized' } · 403 { error: 'forbidden' }
 *   404 { error: 'notFound', field: 'accountId' | 'planId' }
 */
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

  const parsed = parseTransactionCommand(body);
  if (!parsed.ok) {
    return Response.json(errorBodyOf(parsed), { status: 400 });
  }

  const result = await createPendingTransaction(sqlOf(getDb()), parsed.value, actor.user.id);

  if (result.kind === 'noAccount') {
    return Response.json({ error: 'notFound', field: 'accountId' }, { status: 404 });
  }
  if (result.kind === 'planNotFound') {
    return Response.json({ error: 'notFound', field: 'planId' }, { status: 404 });
  }

  return Response.json({ transaction: result.transaction }, { status: 200 });
}
