/**
 * DELETE /api/pseo/templates/[id] — удалить свой шаблон.
 *
 *   200 { deleted: true } · 401 · 404 · 500
 */

import { getDb } from '@seoart/db';
import { isUuid } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import { deleteTemplate } from '@/lib/pseo';

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  const deleted = await deleteTemplate(sqlOf(getDb()), actor.account.id, id);
  if (!deleted) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  return Response.json({ deleted: true }, { status: 200 });
}
