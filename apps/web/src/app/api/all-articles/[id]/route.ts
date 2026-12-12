/**
 * DELETE /api/all-articles/[id] — удалить статью, созданную вручную.
 *
 * Удаляем только `is_manual = true`: сгенерированную статью человек не должен
 * терять из общего списка одной кнопкой — для неё есть свои сценарии
 * (decline, перевыпуск). Чужая статья неотличима от несуществующей — 404.
 *
 * Версии (`article_versions`) и записи шагов снимает `ON DELETE CASCADE`;
 * `llm_calls.article_id` и `credit_transactions.article_id` обнуляются —
 * история кредитов и затрат остаётся в журналах.
 *
 * Ответы:
 *   204            — удалено;
 *   401 { error }  — нет сессии;
 *   403 { error: 'notManual' } — статья сгенерирована, не вручную;
 *   404 { error }  — статьи нет или она чужого аккаунта.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  const db = getDb();
  const rows: Array<{ id: string; is_manual: boolean }> = await db.$client`
    SELECT a.id, a.is_manual
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE a.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  const article = rows[0];
  if (article === undefined) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  if (!article.is_manual) {
    return Response.json({ error: 'notManual' }, { status: 403 });
  }

  // Условие с is_manual повторяем в DELETE: между SELECT и удалением статья
  // вручную уже не станет, но защита от гонки здесь бесплатна.
  await db.$client`
    DELETE FROM articles
    WHERE id = ${id} AND is_manual = true
  `;
  return new Response(null, { status: 204 });
}
