/**
 * GET  /api/pseo/templates — шаблоны pSEO аккаунта, новые первыми.
 * POST /api/pseo/templates — создать шаблон.
 *
 * Тело POST: `{ projectId, name, template, rows }`.
 *   200 { templates } · 201 { id } · 400 { error: name|template|rows|rows_bytes|project } · 401 · 500
 *
 * Коды валидации уходят из `validateTemplateBody` как есть: `rows_bytes` —
 * суммарный объём значений строк больше `SEO_LIMITS.rowsBytesMax`, то же 400,
 * отдельной ветки не требует.
 */

import { getDb } from '@seoart/db';
import { isUuid } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import {
  addTemplate,
  listTemplates,
  projectOwned,
  validateTemplateBody,
} from '@/lib/pseo';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const templates = await listTemplates(sqlOf(getDb()), actor.account.id);
  return Response.json({ templates }, { status: 200 });
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'name' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'name' }, { status: 400 });
  }
  const b = body as Record<string, unknown>;

  const validation = validateTemplateBody(b);
  if (!validation.ok) {
    return Response.json({ error: validation.code }, { status: 400 });
  }

  if (!isUuid(b.projectId)) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  if (!(await projectOwned(sqlOf(getDb()), actor.account.id, b.projectId as string))) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const id = await addTemplate(sqlOf(getDb()), {
    accountId: actor.account.id,
    projectId: b.projectId,
    name: (b.name as string).trim(),
    template: b.template as string,
    rows: b.rows as Record<string, string>[],
  });
  return Response.json({ id }, { status: 201 });
}
