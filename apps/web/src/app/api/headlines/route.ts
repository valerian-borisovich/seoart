/**
 * GET  /api/headlines?project=<id|all>&status=<planned|used|skipped|all>
 *      — список headlines только **своих** проектов (через projects.account_id).
 *
 *      `project` — id конкретного проекта или `all` (умолчание); мусор → 400.
 *      `status` — planned | used | skipped | all (умолчание); мусор → 400.
 *
 * POST /api/headlines — создать ручной headline (source='manual').
 *
 *      Тело: `{ projectId: string, title: string, angle?: string,
 *               scheduledFor?: string }`.
 *      projectId обязан быть **своим**: чужой → 404 (как у webhook'ов).
 *
 * Ответы:
 *   200 { headlines: [...] }    — GET
 *   201 { headline }            — POST
 *   400 { error }               — битое тело
 *   401 { error }               — нет сессии
 *   404 { error }               — проект чужой
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  isUuid,
  parseCreateHeadline,
  parseProjectFilter,
  parseStatusFilter,
} from '@/lib/headlines';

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

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const project = parseProjectFilter(url.searchParams.get('project'));
  if (project.ok === false) {
    return Response.json({ error: 'project' }, { status: 400 });
  }
  const status = parseStatusFilter(url.searchParams.get('status'));
  if (status.ok === false) {
    return Response.json({ error: 'status' }, { status: 400 });
  }

  const db = getDb();
  // Фильтры только из закрытого набора (status — enum, project — id, который
  // проверяем через параметры postgres.js), поэтому безопасные варианты запроса
  // перебираем явно, без вставки строк в SQL.
  let rows: HeadlineRow[];
  if (project.all === false && status.status !== 'all') {
    rows = await db.$client`
      SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
             h.source, h.scheduled_for, h.status, h.created_at
      FROM headlines h
      JOIN projects p ON p.id = h.project_id
      WHERE p.account_id = ${actor.account.id} AND h.project_id = ${project.projectId} AND h.status = ${status.status}
      ORDER BY h.scheduled_for ASC NULLS LAST, h.created_at DESC
    `;
  } else if (project.all === false) {
    rows = await db.$client`
      SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
             h.source, h.scheduled_for, h.status, h.created_at
      FROM headlines h
      JOIN projects p ON p.id = h.project_id
      WHERE p.account_id = ${actor.account.id} AND h.project_id = ${project.projectId}
      ORDER BY h.scheduled_for ASC NULLS LAST, h.created_at DESC
    `;
  } else if (status.status !== 'all') {
    rows = await db.$client`
      SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
             h.source, h.scheduled_for, h.status, h.created_at
      FROM headlines h
      JOIN projects p ON p.id = h.project_id
      WHERE p.account_id = ${actor.account.id} AND h.status = ${status.status}
      ORDER BY h.scheduled_for ASC NULLS LAST, h.created_at DESC
    `;
  } else {
    rows = await db.$client`
      SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
             h.source, h.scheduled_for, h.status, h.created_at
      FROM headlines h
      JOIN projects p ON p.id = h.project_id
      WHERE p.account_id = ${actor.account.id}
      ORDER BY h.scheduled_for ASC NULLS LAST, h.created_at DESC
    `;
  }

  return Response.json({ headlines: rows.map(toDto) }, { status: 200 });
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

  const db = getDb();
  const projectRows: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects WHERE id = ${projectId} AND account_id = ${actor.account.id}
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
    VALUES (${projectId}, ${parsed.value.title}, ${parsed.value.angle}, 'manual', ${parsed.value.scheduledFor}, 'planned')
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
  return Response.json({ headline: toDto(created[0]!) }, { status: 201 });
}
