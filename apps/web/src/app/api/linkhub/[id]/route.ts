/**
 * PATCH /api/linkhub/[id] — изменить страницу: enabled / dofollow / is_key /
 * title. Все поля необязательные; присланные обязаны быть валидными, иначе
 * 400 с кодом поля.
 *
 * DELETE /api/linkhub/[id] — убрать страницу из Link Hub.
 *
 * Страница должна принадлежать аккаунту: проверяем через projects.
 * Чужая страница неотличима от несуществующей — 404 оба.
 *
 * Ответы:
 *   200 { page }   — обновлено (PATCH)
 *   204            — удалено (DELETE)
 *   400 { error }  — битое поле: enabled | dofollow | is_key | title
 *   401 { error }  — нет сессии
 *   404 { error }  — страницы нет или она чужая
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { normalizeSource, parseUpdatePage, type LinkHubPage } from '@/lib/linkhub';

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

/** Строка БД → объект API. */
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

/**
 * Страница для данного id в аккаунте актора, или `undefined`.
 *
 * Условие по account_id делает чужую страницу неотличимой от несуществующей.
 */
async function loadOwnPage(actorId: string, id: string): Promise<Row | undefined> {
  const db = getDb();
  const rows: Row[] = await db.$client`
    SELECT lhp.id, lhp.url, lhp.path, lhp.title, lhp.description,
           lhp.enabled, lhp.is_key, lhp.dofollow, lhp.source
    FROM link_hub_pages lhp
    JOIN projects p ON p.id = lhp.project_id
    WHERE lhp.id = ${id} AND p.account_id = ${actorId}
    LIMIT 1
  `;
  return rows[0];
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }
  const { id } = await context.params;

  const existing = await loadOwnPage(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('body');
  }
  if (typeof body !== 'object' || body === null) {
    return badRequest('body');
  }

  const fields = body as Record<string, unknown>;
  const parsed = parseUpdatePage({
    enabled: fields.enabled,
    dofollow: fields.dofollow,
    isKey: fields.isKey,
    title: fields.title,
  });
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const { enabled, dofollow, isKey, title } = parsed.value;

  // Полей может быть прислано любое число, поэтому обновляем каждое отдельно:
  // $client строит параметры по порядку `${...}`, собрать один динамический
  // SET из строк нельзя.
  if (enabled === null && dofollow === null && isKey === null && title === 'unset') {
    return Response.json({ page: toPage(existing) });
  }

  const db = getDb();
  if (enabled !== null) {
    await db.$client`
      UPDATE link_hub_pages SET enabled = ${enabled}, updated_at = now() WHERE id = ${id}
    `;
  }
  if (dofollow !== null) {
    await db.$client`
      UPDATE link_hub_pages SET dofollow = ${dofollow}, updated_at = now() WHERE id = ${id}
    `;
  }
  if (isKey !== null) {
    await db.$client`
      UPDATE link_hub_pages SET is_key = ${isKey}, updated_at = now() WHERE id = ${id}
    `;
  }
  if (title !== 'unset') {
    await db.$client`
      UPDATE link_hub_pages SET title = ${title}, updated_at = now() WHERE id = ${id}
    `;
  }

  const rows: Row[] = await db.$client`
    SELECT id, url, path, title, description, enabled, is_key, dofollow, source
    FROM link_hub_pages
    WHERE id = ${id}
  `;
  const fresh = rows[0];
  if (fresh === undefined) {
    return notFound();
  }
  return Response.json({ page: toPage(fresh) });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }
  const { id } = await context.params;

  const existing = await loadOwnPage(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
  }

  const db = getDb();
  await db.$client`
    DELETE FROM link_hub_pages WHERE id = ${id}
  `;
  return new Response(null, { status: 204 });
}
