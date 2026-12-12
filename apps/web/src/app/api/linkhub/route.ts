/**
 * GET /api/linkhub?project=<id> — страницы Link Hub одного проекта аккаунта.
 *
 * POST /api/linkhub — добавить страницу вручную.
 *
 * Проект всегда проверяется по account_id: чужой проект неотличим от
 * несуществующего — оба дают 404, детали не раскрываем.
 *
 * GET ответы:
 *   200 { pages, crawlPages } — список (ключевые первыми) и число страниц,
 *                               которые нашёл краулер (подсказка для кнопки
 *                               «Import from crawl»)
 *   400 { error }             — нет query-параметра project (код `project`)
 *   401 { error }             — нет сессии
 *   404 { error }             — проекта нет или он чужой
 *
 * POST ответы:
 *   201 { id }              — создана
 *   400 { error }             — битое поле: project | url_empty | url_invalid |
 *                               url_private | title | description | is_key |
 *                               dofollow
 *   401 { error }             — нет сессии
 *   404 { error }             — проекта нет или он чужой
 *   409 { error }             — такой path уже есть в проекте (`duplicate`)
 *
 * Поля POST: project (uuid), url (обязательный, http/https, без приватных
 * хостов), title/description (необязательные), isKey (по умолчанию false),
 * dofollow (по умолчанию true). source всегда 'manual'.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  normalizeSource,
  parseCreatePage,
  sortPages,
  type LinkHubPage,
} from '@/lib/linkhub';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Строка таблицы link_hub_pages глазами роута. */
interface Row {
  id: string;
  url: string;
  path: string;
  title: string | null;
  description: string | null;
  enabled: boolean;
  is_key: boolean;
  dofollow: boolean;
  source: string;
}

function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

function notFound(): Response {
  return Response.json({ error: 'not_found' }, { status: 404 });
}

/** Строка из тела, если она строка; иначе `undefined`. */
function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

/** Проект принадлежит аккаунту? Один запрос закрывает «есть?» и «наш?». */
async function ownsProject(actorId: string, projectId: string): Promise<boolean> {
  const db = getDb();
  const rows: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects
    WHERE id = ${projectId} AND account_id = ${actorId}
    LIMIT 1
  `;
  return rows.length > 0;
}

/** Строка БД → объект API: `is_key` → `isKey`, источник — по известным значениям. */
function toPage(row: Row): LinkHubPage {
  return {
    id: row.id,
    url: row.url,
    path: row.path,
    title: row.title,
    description: row.description,
    enabled: row.enabled,
    isKey: row.is_key,
    dofollow: row.dofollow,
    source: normalizeSource(row.source),
  };
}

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }

  const url = new URL(request.url);
  const projectId = url.searchParams.get('project');
  if (projectId === null || projectId === '' || !UUID_RE.test(projectId)) {
    return badRequest('project');
  }

  const db = getDb();
  if (!(await ownsProject(actor.account.id, projectId))) {
    return notFound();
  }

  const rows: Row[] = await db.$client`
    SELECT lhp.id, lhp.url, lhp.path, lhp.title, lhp.description,
           lhp.enabled, lhp.is_key, lhp.dofollow, lhp.source
    FROM link_hub_pages lhp
    WHERE lhp.project_id = ${projectId}
  `;

  const crawl: Array<{ count: number }> = await db.$client`
    SELECT count(*)::int AS count
    FROM project_pages
    WHERE project_id = ${projectId}
  `;

  return Response.json({
    pages: sortPages(rows.map(toPage)),
    crawlPages: crawl[0]?.count ?? 0,
  });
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
    return badRequest('url_empty');
  }
  if (typeof body !== 'object' || body === null) {
    return badRequest('url_empty');
  }

  const fields = body as Record<string, unknown>;
  const projectId = stringField(fields, 'project');
  if (projectId === undefined || !UUID_RE.test(projectId)) {
    return badRequest('project');
  }

  const parsed = parseCreatePage({
    url: fields.url,
    title: fields.title,
    description: fields.description,
    isKey: fields.isKey,
    dofollow: fields.dofollow,
  });
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const draft = parsed.value;

  const db = getDb();
  if (!(await ownsProject(actor.account.id, projectId))) {
    return notFound();
  }

  try {
    const rows: Array<{ id: string }> = await db.$client`
      INSERT INTO link_hub_pages
        (project_id, url, path, title, description, enabled, is_key, dofollow, source)
      VALUES
        (${projectId}, ${draft.url}, ${draft.path}, ${draft.title}, ${draft.description},
         ${draft.enabled}, ${draft.isKey}, ${draft.dofollow}, ${draft.source})
      RETURNING id
    `;
    const id = rows[0]?.id;
    if (id === undefined) {
      return notFound();
    }
    return Response.json({ id }, { status: 201 });
  } catch (err) {
    if ((err as { code?: string } | null)?.code === '23505') {
      return Response.json({ error: 'duplicate' }, { status: 409 });
    }
    throw err;
  }
}
