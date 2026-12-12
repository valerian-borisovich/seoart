/**
 * POST /api/headlines/api — создание headline **извне** через API-ключ.
 *
 *      `x-api-key: <ключ>` — обязателен; ключ принадлежит аккаунту, и его
 *      проекты доступны. Ответ 201 с headline.
 *
 *      Тело: `{ projectId: string, title: string, angle?: string,
 *               scheduledFor?: string }` — projectId обязан быть проектом
 *      **этого аккаунта**; иначе 404.
 *
 * Ответы:
 *   201 { headline }   — создан
 *   400 { error }      — битое тело
 *   401 { error }      — нет/неправильный ключ
 *   404 { error }      — проект чужой
 */

import { getDb } from '@seoart/db';
import { resolveApiKey } from '@/lib/api-key';
import { isUuid, parseCreateHeadline } from '@/lib/headlines';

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

export async function POST(request: Request): Promise<Response> {
  const key = request.headers.get('x-api-key');
  if (key === null || key === '') {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const db = getDb();
  const accountId = await resolveApiKey(db, key);
  if (accountId === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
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

  const projectId = typeof fields.projectId === 'string' ? fields.projectId.trim() : '';
  if (!isUuid(projectId)) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const projectRows: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects WHERE id = ${projectId} AND account_id = ${accountId}
    LIMIT 1
  `;
  if (projectRows[0] === undefined) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  const parsed = parseCreateHeadline(fields, new Date());
  if (parsed.ok === false) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const rows: Array<{ id: string }> = await db.$client`
    INSERT INTO headlines (project_id, title, angle, source, scheduled_for, status)
    VALUES (${projectId}, ${parsed.value.title}, ${parsed.value.angle}, 'api', ${parsed.value.scheduledFor}, 'planned')
    RETURNING id
  `;
  const id = rows[0]?.id;
  if (id === undefined) {
    return Response.json({ error: 'title_empty' }, { status: 500 });
  }

  const created: HeadlineRow[] = await db.$client`
    SELECT id, project_id, article_id, title, angle, source, scheduled_for, status, created_at
    FROM headlines WHERE id = ${id}
  `;
  return Response.json(
    {
      headline: {
        id: created[0]!.id,
        projectId: created[0]!.project_id,
        articleId: created[0]!.article_id,
        title: created[0]!.title,
        angle: created[0]!.angle,
        source: created[0]!.source,
        scheduledFor: created[0]!.scheduled_for,
        status: created[0]!.status,
        createdAt: created[0]!.created_at,
      },
    },
    { status: 201 },
  );
}
