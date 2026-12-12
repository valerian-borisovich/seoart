/**
 * GET /api/usage/estimate — сколько токенов и долларов стоят будущие статьи.
 *
 * Query:
 *   `project`  — uuid проекта или `all`/пусто (все проекты аккаунта);
 *   `articles` — сколько статей планируем, целое 1..20, по умолчанию 1.
 *
 * Ответ 200:
 *   {
 *     basis: 'history' | 'fallback',   // есть успешные статьи — или справочные константы
 *     sampleSize: <число статей в выборке>,
 *     perArticle: { promptTokens, completionTokens, totalTokens, costUsd, model },
 *     total:      { promptTokens, completionTokens, totalTokens, costUsd },
 *     oneTimeOnboarding: { promptTokens, completionTokens, costUsd }, // генерация идей, разово
 *     priceSource: 'openrouter' | 'history',
 *     note: '<одна строка человеку>'
 *   }
 *   400 { error: 'project' | 'articles' } — битый параметр;
 *   401 { error: 'unauthorized' }          — нет сессии.
 *
 * База прогноза — медиана по последним ≤20 успешным (`ready`/`published`)
 * статьям аккаунта; вызовы провальных статей в выборку не попадают. Доллары
 * считаются по публичной цене модели из OpenRouter (запрос без ключа).
 *
 * Порядок, в котором ищется цена, — он же ответ на вопрос «почему $0»:
 *   1. цена из прайса OpenRouter, в том числе честный ноль бесплатной модели;
 *   2. если прайс не загрузился, но id модели заканчивается на `:free`, модель
 *      всё равно бесплатна → 0 (суффикс `:free` и есть цена OpenRouter);
 *   3. медиана `cost_usd` из истории — крайний довод и только для платной
 *      модели без цены. Для бесплатных моделей историю не берём никогда: в
 *      старых строках `llm_calls` лежат суммы, посчитанные ценой-запасом до
 *      того, как воркер начал писать реальные 0.
 *
 * Источник цены виден в `priceSource` (`history` — только когда платной модели
 * не хватило прайса), подробности — в `note`. `oneTimeOnboarding` в `total` не
 * входит: идеи платят один раз на проект, а не за каждую статью.
 */

import { getDb } from '@seoart/db';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import { fetchUsageEstimate, parseArticlesParam, parseProjectParam } from '@/lib/usage';

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const query = new URL(request.url).searchParams;
  const project = parseProjectParam(query.get('project'));
  if (!project.ok) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const articles = parseArticlesParam(query.get('articles'));
  if (articles === null) {
    return Response.json({ error: 'articles' }, { status: 400 });
  }

  const estimate = await fetchUsageEstimate(sqlOf(getDb()), {
    accountId: actor.account.id,
    projectId: project.projectId,
    articles,
  });

  return Response.json(estimate);
}
