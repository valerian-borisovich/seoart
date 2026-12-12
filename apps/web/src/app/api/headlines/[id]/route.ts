/**
 * GET    /api/headlines/[id] — один headline (только свой).
 * PATCH  /api/headlines/[id] — изменить title / angle / scheduledFor / status.
 * DELETE /api/headlines/[id] — удалить.
 *
 * Чужой/несуществующий — 404 (см. /api/keys/[id]: идемпотентность и
 * неразличимость чужого и несуществующего).
 *
 * HTML-формы не умеют PATCH/DELETE — кнопка «Save»/«Delete» отправляет
 * POST с `_method=PATCH` / `_method=DELETE` в теле; здесь читаем этот флаг.
 *
 * Ответы:
 *   200 { headline } — GET / PATCH
 *   204             — DELETE
 *   400 { error }    — битое тело
 *   401 { error }    — нет сессии
 *   404 { error }    — не найден / чужой
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { isUuid, parseUpdateHeadline, patchIsEmpty } from '@/lib/headlines';

interface HeadlineRow {
  id: string;
  project_id: string;
  article_id: string | null;
  title: string;
  angle: string | null;
  source: string;
  scheduled_for: string | null;
  status: string;
  created_at: string;
}

function toDto(row: HeadlineRow) {
  return {
    id: row.id,
    projectId: row.project_id,
    articleId: row.article_id,
    title: row.title,
    angle: row.angle,
    source: row.source,
    scheduledFor: row.scheduled_for,
    status: row.status,
    createdAt: row.created_at,
  };
}

interface Ctx {
  params: Promise<{ id: string }>;
}

async function fetchOwnHeadline(id: string, accountId: string): Promise<HeadlineRow | null> {
  const db = getDb();
  const rows: HeadlineRow[] = await db.$client`
    SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
           h.source, h.scheduled_for, h.status, h.created_at
    FROM headlines h
    JOIN projects p ON p.id = h.project_id
    WHERE h.id = ${id} AND p.account_id = ${accountId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  const row = await fetchOwnHeadline(id, actor.account.id);
  if (row === null) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  return Response.json({ headline: toDto(row) }, { status: 200 });
}

export async function PATCH(request: Request, context: Ctx): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!isUuid(id)) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  const existing = await fetchOwnHeadline(id, actor.account.id);
  if (existing === null) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'title_empty' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'title_empty' }, { status: 400 });
  }
  const fields = body as Record<string, unknown>;

  const parsed = parseUpdateHeadline(fields, new Date());
  if (parsed.ok === false) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  if (patchIsEmpty(parsed.value)) {
    return Response.json({ headline: toDto(existing) }, { status: 200 });
  }

  const title = parsed.value.title === 'unset' ? existing.title : parsed.value.title;
  const angle = parsed.value.angle === 'unset' ? existing.angle : parsed.value.angle;
  const scheduledFor =
    parsed.value.scheduledFor === 'unset' ? existing.scheduled_for : parsed.value.scheduledFor;
  const status = parsed.value.status === 'unset' ? existing.status : parsed.value.status;

  const db = getDb();
  const updated: HeadlineRow[] = await db.$client`
    UPDATE headlines
    SET title = ${title}, angle = ${angle}, scheduled_for = ${scheduledFor}, status = ${status}
    WHERE id = ${id}
    RETURNING id, project_id, article_id, title, angle, source, scheduled_for, status, created_at
  `;

  return Response.json({ headline: toDto(updated[0]!) }, { status: 200 });
}

export async function DELETE(_request: Request, context: Ctx): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  const existing = await fetchOwnHeadline(id, actor.account.id);
  if (existing === null) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }
  const db = getDb();
  await db.$client`DELETE FROM headlines WHERE id = ${id}`;
  return new Response(null, { status: 204 });
}

/**
 * POST — прокси на PATCH/DELETE через `_method`. HTML-формы умеют только
 * GET/POST, поэтому «Save»/«Delete» в UI отправляют POST с `_method` в теле.
 */
export async function POST(request: Request, context: Ctx): Promise<Response> {
  let methodOverride: string | undefined;
  try {
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(await request.text());
      methodOverride = params.get('_method') ?? undefined;
    }
  } catch {
    // Не urlencoded — может быть JSON с _method.
  }
  if (methodOverride === undefined) {
    try {
      const body = await request.json();
      if (typeof body === 'object' && body !== null) {
        const m = (body as Record<string, unknown>)._method;
        if (typeof m === 'string') {
          methodOverride = m;
        }
      }
    } catch {
      // Не JSON — дальше 405.
    }
  }
  if (methodOverride === 'DELETE') {
    return DELETE(new Request(request.url, { method: 'DELETE' }), context);
  }
  if (methodOverride === 'PATCH') {
    return PATCH(request, context);
  }
  return Response.json({ error: 'notFound' }, { status: 405 });
}
