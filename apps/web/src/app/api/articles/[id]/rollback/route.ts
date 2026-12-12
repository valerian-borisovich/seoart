/**
 * POST /api/articles/[id]/rollback — откатить article к прошлой версии.
 *
 * Тело: { version: integer ≥ 1 }.
 *
 * Поведение:
 *   - articles.current_version_id = id версии (article_id, version);
 *   - slug не меняется (инвариант схемы);
 *   - status, decline_reason, error не меняются.
 *
 * Ответы:
 *   200 { id, currentVersionId }
 *   401 нет сессии
 *   404 статьи нет / чужая / версии нет
 *   422 { error: version_must_be_integer | version_must_be_positive }
 */

import { getDb } from '@seoart/db';
import { validateVersion } from '@/lib/editor-copy';
import { getCurrentActor } from '@/lib/session';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  const version =
    typeof body === 'object' && body !== null
      ? (body as { version?: unknown }).version
      : undefined;
  const versionError = validateVersion(version);
  if (versionError !== null) {
    return Response.json({ error: versionError }, { status: 422 });
  }
  const safeVersion = version as number;

  const { id } = await context.params;
  const db = getDb();

  const rows = (await db.$client`
    WITH owner AS (
      SELECT a.id AS article_id
      FROM articles a
      JOIN projects p ON p.id = a.project_id
      WHERE a.id = ${id} AND p.account_id = ${actor.account.id}
      LIMIT 1
    ),
    target AS (
      SELECT av.id
      FROM article_versions av
      WHERE av.article_id = ${id} AND av.version = ${safeVersion}
      LIMIT 1
    )
    UPDATE articles a
    SET current_version_id = (SELECT id FROM target)
    WHERE a.id = ${id} AND (SELECT count(*) FROM owner) = 1
    RETURNING a.current_version_id
  `) as unknown as Array<{ current_version_id: string }>;

  if (rows.length === 0) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  return Response.json(
    { id, currentVersionId: rows[0]!.current_version_id },
    { status: 200 },
  );
}
