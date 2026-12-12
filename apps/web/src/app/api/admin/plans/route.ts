/**
 * GET /api/admin/plans — список тарифных сеток.
 *
 * Права и коды — как у `PATCH /api/admin/plans/[id]`: роль `admin`, иначе 401/403.
 * Ответ: 200 `{ plans: PlanAdminView[] }`.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { loadPlansForAdmin } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  const plans = await loadPlansForAdmin(sqlOf(getDb()));
  return Response.json({ plans }, { status: 200 });
}
