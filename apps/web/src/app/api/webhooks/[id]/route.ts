/**
 * DELETE /api/webhooks/[id] — удалить webhook аккаунта.
 *
 * Ответы:
 *   200 { id }     — удалён
 *   401 { error }  — нет сессии
 *   404 { error }  — webhook не найден или чужой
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
  const db = getDb();
  const rows: Array<{ id: string }> = await db.$client`
    DELETE FROM webhooks w
    USING projects p
    WHERE w.project_id = p.id
      AND p.account_id = ${actor.account.id}
      AND w.id = ${id}
    RETURNING w.id
  `;
  if (rows.length === 0) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  return Response.json({ id }, { status: 200 });
}
