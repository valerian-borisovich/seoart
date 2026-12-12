/**
 * POST /api/articles/[id]/edit - redaktor sohranyaet novuyu versiyu markdown.
 *
 * Telo: { markdown: string }.
 *
 * Povedenie:
 *   - article_versions poluchaet novuyu stroku s version = max(version)+1;
 *   - articles.current_version_id ukazyvaet na novuyu versiyu;
 *   - slug ne menyayetsya - invariant shtemy;
 *   - html / meta / outline / reading_time - perenos iz tekushchei versii:
 *     pereschat html iz markdown - otdelnaya pipeline-taska. Ruchnaya pravka
 *     ne dolzhna molcha menyaet publikovanniy output (html).
 *
 * Otveti:
 *   200 { id, version, currentVersionId }
 *   401 net sessii
 *   404 statyi net / chuzhaya
 *   422 { error: markdown_must_be_string | markdown_empty | markdown_too_long }
 */

import { getDb } from '@seoart/db';
import { validateMarkdown } from '@/lib/editor-copy';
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
  const markdown =
    typeof body === 'object' && body !== null
      ? (body as { markdown?: unknown }).markdown
      : undefined;
  const markdownError = validateMarkdown(markdown);
  if (markdownError !== null) {
    return Response.json({ error: markdownError }, { status: 422 });
  }
  // После проверки markdown гарантированно string (иначе validateMarkdown вернул бы error).
  const safeMarkdown = markdown as string;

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
      next_version AS (
        SELECT COALESCE(MAX(version), 0) + 1 AS version
        FROM article_versions
        WHERE article_id = ${id}
      ),
      inserted AS (
        INSERT INTO article_versions (
          article_id, version, markdown,
          html, outline, meta_title, meta_description, meta_keywords, reading_time
        )
        SELECT
          o.article_id,
          nv.version,
          ${safeMarkdown},
          (SELECT html             FROM article_versions av WHERE av.id = a.current_version_id),
          (SELECT outline          FROM article_versions av WHERE av.id = a.current_version_id),
          (SELECT meta_title       FROM article_versions av WHERE av.id = a.current_version_id),
          (SELECT meta_description FROM article_versions av WHERE av.id = a.current_version_id),
          (SELECT meta_keywords    FROM article_versions av WHERE av.id = a.current_version_id),
          (SELECT reading_time     FROM article_versions av WHERE av.id = a.current_version_id)
        FROM owner o
        CROSS JOIN next_version nv
        CROSS JOIN articles a
        WHERE a.id = o.article_id
        RETURNING id, version
      )
      UPDATE articles a
      SET current_version_id = (SELECT id FROM inserted)
      WHERE a.id = ${id}
      RETURNING (SELECT version FROM inserted) AS version,
                (SELECT id FROM inserted) AS current_version_id
    `) as unknown as Array<{ version: number; current_version_id: string }>;

  if (rows.length === 0) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  const row = rows[0]!;
  return Response.json(
    { id, version: row.version, currentVersionId: row.current_version_id },
    { status: 200 },
  );
}
