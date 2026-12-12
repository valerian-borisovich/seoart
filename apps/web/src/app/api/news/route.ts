/**
 * POST /api/news/prepare — найти новость по теме и поставить в очередь headline.
 *
 * Тело: `{ projectId: string, query?: string }`.
 *
 * 1. projectId — только свой проект, иначе 404.
 * 2. query — строка; пусто → берём `blog_theme` или `name` проекта.
 * 3. `fetchNewsStories(query)` → первая история; нет → 502.
 * 4. INSERT headline: source='generated', angle='News story: <url>',
 *    scheduled_for=NOW, status='planned'.
 *
 * Ответ 201: `{ id, title, storyUrl }`.
 * Ошибки: 400 (битое тело), 404 (проект чужой), 502 (лента недоступна / нет историй).
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { fetchNewsStories, isHttpUrl, sanitizeQuery } from '@/lib/news-feed';
import { isUuid } from '@/lib/headlines';

interface ProjectRow {
  id: string;
  name: string;
  blog_theme: string | null;
}

function error(code: string, status: number): Response {
  return Response.json({ error: code }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return error('unauthorized', 401);
  }

  let fields: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (typeof body !== 'object' || body === null) {
      return error('invalid_body', 400);
    }
    fields = body as Record<string, unknown>;
  } catch {
    return error('invalid_body', 400);
  }

  const rawProjectId = typeof fields.projectId === 'string' ? fields.projectId.trim() : '';
  if (!isUuid(rawProjectId)) {
    return error('project', 400);
  }

  const db = getDb();
  const projectRows: ProjectRow[] = await db.$client`
    SELECT id, name, blog_theme FROM projects
    WHERE id = ${rawProjectId} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  const project = projectRows[0];
  if (project === undefined) {
    return error('notFound', 404);
  }

  const rawQuery = typeof fields.query === 'string' ? fields.query : null;
  const query = sanitizeQuery(rawQuery) ?? sanitizeQuery(project.blog_theme ?? project.name);
  if (query === null) {
    return error('invalid_body', 400);
  }

  let stories: Awaited<ReturnType<typeof fetchNewsStories>>;
  try {
    stories = await fetchNewsStories(query);
  } catch {
    return error('news_feed_unavailable', 502);
  }

  const story = stories[0];
  if (story === undefined || !isHttpUrl(story.url)) {
    return error('news_feed_unavailable', 502);
  }

  const now = new Date().toISOString();
  const angle = `News story: ${story.url}`;
  const rows: Array<{ id: string }> = await db.$client`
    INSERT INTO headlines (project_id, title, angle, source, scheduled_for, status)
    VALUES (${rawProjectId}, ${story.title}, ${angle}, 'generated', ${now}, 'planned')
    RETURNING id
  `;
  const id = rows[0]?.id;
  if (id === undefined) {
    return error('invalid_body', 500);
  }

  return Response.json({ id, title: story.title, storyUrl: story.url }, { status: 201 });
}
