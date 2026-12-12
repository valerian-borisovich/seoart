/**
 * GET /api/custom-tools/public?slug=<slug>
 *
 * Публичная выдача инструмента по slug. Найдена запись и is_public=false
 * — 404 (для посторонних она не существует). Авторизация не нужна:
 * страница /tools/<slug> открыта всем.
 *
 *   200 { tool } · 404 { error: 'not_found' }
 */

import { customTools, eq, getDb } from '@seoart/db';

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const slug = url.searchParams.get('slug');
  if (slug === null || slug.trim() === '') {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  const rows = await getDb()
    .select()
    .from(customTools)
    .where(eq(customTools.slug, slug))
    .limit(1);

  const row = rows[0];
  if (row === undefined || row.isPublic === false) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  return Response.json(
    {
      tool: {
        id: row.id,
        slug: row.slug,
        title: row.title,
        description: row.description,
        kind: row.kind,
        config: row.config as Record<string, unknown>,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      },
    },
    { status: 200 },
  );
}
