/**
 * GET /api/taxonomy?project=<id> — категории блога одного проекта аккаунта.
 *
 * POST /api/taxonomy — новая категория блога проекта.
 *
 * Проект всегда проверяется по account_id: чужой проект неотличим от
 * несуществующего — оба дают 404, детали не раскрываем.
 *
 * GET ответы:
 *   200 { categories }  — список, отсортированный: включённые первыми,
 *                         затем по приоритету (больше — раньше), по названию
 *   400 { error }       — нет query-параметра project
 *   401 { error }       — нет сессии
 *   404 { error }       — проекта нет или он чужой
 *
 * POST ответы:
 *   201 { id }          — создана
 *   400 { error }       — битое поле: title | slug | description | priority | project
 *   401 { error }       — нет сессии
 *   404 { error }       — проекта нет или он чужой
 *   409 { error }       — slug уже занят в этом проекте
 *
 * Поля POST: project (uuid), title (2..80), slug (необязательный, если есть —
 * проверяется как готовый slug), description (необязательный, ≤500),
 * priority (целое, -100..100, по умолчанию 0). source всегда 'manual'.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { parseCreateCategory, sortCategories, type TaxonomyCategory } from '@/lib/taxonomy';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  enabled: boolean;
  priority: number;
}

/** Строка из тела, если она строка; иначе `undefined`. */
function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const projectId = url.searchParams.get('project');
  if (projectId === null || projectId === '') {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const db = getDb();
  const rows: Row[] = await db.$client`
    SELECT tc.id, tc.title, tc.slug, tc.description, tc.enabled, tc.priority
    FROM taxonomy_categories tc
    JOIN projects p ON p.id = tc.project_id
    WHERE tc.project_id = ${projectId} AND p.account_id = ${actor.account.id}
  `;

  const categories: TaxonomyCategory[] = sortCategories(
    rows.map((r) => ({
      id: r.id,
      title: r.title,
      slug: r.slug,
      description: r.description,
      enabled: r.enabled,
      priority: r.priority,
    })),
  );
  return Response.json({ categories });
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
    return badRequest('title');
  }
  if (typeof body !== 'object' || body === null) {
    return badRequest('title');
  }

  const fields = body as Record<string, unknown>;
  const projectId = stringField(fields, 'project');
  if (projectId === undefined || !UUID_RE.test(projectId)) {
    return badRequest('project');
  }

  const parsed = parseCreateCategory({
    title: fields.title,
    slug: fields.slug,
    description: fields.description,
    priority: fields.priority,
  });
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const { title, slug, description, priority } = parsed.value;

  const db = getDb();
  const project: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects
    WHERE id = ${projectId} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  if (project.length === 0) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  try {
    const rows: Array<{ id: string }> = await db.$client`
      INSERT INTO taxonomy_categories (project_id, title, slug, description, enabled, source, priority)
      VALUES (${projectId}, ${title}, ${slug}, ${description}, TRUE, 'manual', ${priority})
      RETURNING id
    `;
    return Response.json({ id: rows[0]?.id }, { status: 201 });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === '23505') {
      return Response.json({ error: 'duplicate' }, { status: 409 });
    }
    throw err;
  }
}
