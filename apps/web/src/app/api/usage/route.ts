/**
 * GET /api/usage — статистика прошлых прогонов аккаунта: токены и деньги.
 *
 * Query:
 *   `days`    — 7 | 30 | 90, по умолчанию 30;
 *   `project` — uuid проекта или `all`/пусто (все проекты аккаунта).
 *
 * Ответ 200:
 *   {
 *     period:  { days, from, to },                     // to — момент запроса, from — полночь UTC
 *     totals:  { promptTokens, completionTokens, totalTokens, costUsd, calls, articles },
 *     byStep:  [{ step, promptTokens, completionTokens, costUsd, calls }],
 *     byModel: [{ model, promptTokens, completionTokens, costUsd, calls }],
 *     byDay:   [{ date, promptTokens, completionTokens, costUsd, articles }], // все дни окна, пустые тоже
 *     articles:[{ id, projectId, slug, title, projectName, promptTokens,
 *                 completionTokens, costUsd, publishedAt }]  // лидеры по токенам, ≤50
 *   }
 *   400 { error: 'days' | 'project' } — битый параметр;
 *   401 { error: 'unauthorized' }      — нет сессии.
 *
 * Чужих данных здесь нет по построению: во всех запросах `WHERE
 * l.account_id = <актор>` (см. `fetchUsageReport`), а не проверка после
 * выборки. Чужой `project` даёт пустой ответ, а не 404 — иначе API подтверждал
 * бы существование чужого проекта.
 *
 * Деньги — из `llm_calls.cost_usd` как есть: вызов бесплатной модели стоит
 * 0 USD, и на экране должен быть 0, а не «≈» и не средняя по аккаунту.
 */

import { getDb } from '@seoart/db';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import { fetchUsageReport, parseDaysParam, parseProjectParam } from '@/lib/usage';

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const query = new URL(request.url).searchParams;
  const days = parseDaysParam(query.get('days'));
  if (days === null) {
    return Response.json({ error: 'days' }, { status: 400 });
  }

  const project = parseProjectParam(query.get('project'));
  if (!project.ok) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const report = await fetchUsageReport(sqlOf(getDb()), {
    accountId: actor.account.id,
    projectId: project.projectId,
    days,
  });

  return Response.json(report);
}
