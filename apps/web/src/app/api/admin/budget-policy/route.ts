/**
 * POST /api/admin/budget-policy — смена политики бюджета аккаунта.
 *
 * Тело: `{ accountId: uuid, policy: 'free' | 'pause' }`. Политика отвечает,
 * что делать, когда денежный бюджет периода (`plans.budget_usd` или снимок
 * подписки) исчерпан: `free` — продолжать на бесплатных моделях, `pause` —
 * останавливать прогоны.
 *
 * Права и ответы — как у `POST /api/admin/credits`: роль `admin`, иначе
 * 401/403; кривое тело (не объект, битый uuid, политика вне enum) — 400.
 *
 * Ответы:
 *   200 { accountId, policy } — применено
 *   400 { error: 'body' | 'accountId' }
 *   401 { error: 'unauthorized' }
 *   403 { error: 'forbidden' }
 *   404 { error: 'notFound' }
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { parseBudgetPolicyCommand, setAccountBudgetPolicy } from '@/lib/admin-data';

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

  const parsed = parseBudgetPolicyCommand(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const result = await setAccountBudgetPolicy(getDb(), parsed.value);
  if (result === 'notFound') {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  return Response.json(
    { accountId: parsed.value.accountId, policy: parsed.value.policy },
    { status: 200 },
  );
}
