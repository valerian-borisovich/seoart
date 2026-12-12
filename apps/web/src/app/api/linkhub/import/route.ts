/**
 * POST /api/linkhub/import — страницы Link Hub из краула проекта.
 *
 * Берёт `project_pages` того же проекта (их наполняет шаг crawl) и вставляет
 * в `link_hub_pages` с `ON CONFLICT (project_id, path) DO NOTHING`: повторный
 * импорт не затирает то, что пользователь уже настроил, и не плодит дублей.
 *
 * Ответы:
 *   200 { found, imported }  — found — сколько страниц у краула, imported —
 *                              сколько из них добавилась впервые
 *   400 { error }            — `project`
 *   401 { error }            — нет сессии
 *   404 { error }            — проекта нет или он чужой
 *
 * Импорт идёт построчно, а не одним `INSERT … SELECT`: каждая строка проходит
 * через `fromCrawlPage`, где путь нормализуется так же, как при ручном
 * добавлении (иначе `/about/` из краула и `/about` вручную стали бы двумя
 * записями). Краул держит ~40 страниц, `IMPORT_MAX_PAGES` — потолок запроса.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { IMPORT_MAX_PAGES, fromCrawlPage, type CrawlPageRow } from '@/lib/linkhub';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

function notFound(): Response {
  return Response.json({ error: 'not_found' }, { status: 404 });
}

/** Ключевые страницы первыми: если потолок срезает список, они важнее. */
async function crawlRows(projectId: string): Promise<CrawlPageRow[]> {
  const db = getDb();
  return await db.$client`
    SELECT pp.url, pp.path, pp.title, pp.description, pp.is_key AS "isKey"
    FROM project_pages pp
    WHERE pp.project_id = ${projectId}
    ORDER BY pp.is_key DESC, pp.path ASC
    LIMIT ${IMPORT_MAX_PAGES}
  `;
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('project');
  }
  if (typeof body !== 'object' || body === null) {
    return badRequest('project');
  }

  const projectId = (body as Record<string, unknown>).project;
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) {
    return badRequest('project');
  }

  const db = getDb();
  const project: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects
    WHERE id = ${projectId} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  if (project.length === 0) {
    return notFound();
  }

  const rows = await crawlRows(projectId);
  let imported = 0;
  for (const row of rows) {
    const draft = fromCrawlPage(row);
    if (draft === null) {
      continue;
    }
    const inserted: Array<{ id: string }> = await db.$client`
      INSERT INTO link_hub_pages
        (project_id, url, path, title, description, enabled, is_key, dofollow, source)
      VALUES
        (${projectId}, ${draft.url}, ${draft.path}, ${draft.title}, ${draft.description},
         ${draft.enabled}, ${draft.isKey}, ${draft.dofollow}, ${draft.source})
      ON CONFLICT (project_id, path) DO NOTHING
      RETURNING id
    `;
    imported += inserted.length;
  }

  return Response.json({ found: rows.length, imported });
}
