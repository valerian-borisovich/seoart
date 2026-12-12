/**
 * GET /api/admin/overview — сводка для оператора.
 *
 * Отдаёт аккаунты с кредитами и счётчиками (сайты, статьи, вызовы LLM,
 * себестоимость), итоги по таблице и последние строки двух журналов:
 * `llm_calls` и `credit_transactions`.
 *
 * Права: роль `admin`. Нет сессии — 401, сессия есть, но роль не та — 403.
 * Чужих данных тут нет по построению: администратор видит все аккаунты.
 *
 * Ответы:
 *   200 { accounts, totals, llmCalls, creditTransactions }
 *   401 { error: 'unauthorized' }
 *   403 { error: 'forbidden' }
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { loadAdminOverview } from '@/lib/admin-data';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  return Response.json(await loadAdminOverview(getDb()), { status: 200 });
}
