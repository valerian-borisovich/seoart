/**
 * PATCH /api/taxonomy/[id] — изменить категорию: title / description /
 * enabled / priority. Все поля необязательные; присланные обязаны быть
 * валидными, иначе 400 с кодом поля.
 *
 * DELETE /api/taxonomy/[id] — удалить категорию.
 *
 * Категория должна принадлежать аккаунту: JOIN через projects.
 * Чужая категория неотличима от несуществующей — 404 оба.
 *
 * Ответы:
 *   200 { category }    — обновлено (PATCH)
 *   204                — удалено (DELETE)
 *   400 { error }       — битое поле: title | description | enabled | priority
 *   401 { error }       — нет сессии
 *   404 { error }       — категории нет или она чужая
 *   409 { error }       — (PATCH) новый slug/title конфликтует: title
 *                         уникальность не нужна, только slug — он
 *                         изменяется только через создание, здесь slug
 *                         не правится, так что 409 не ожидается.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { parseUpdateCategory } from '@/lib/taxonomy';

interface Row {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  enabled: boolean;
  priority: number;
}

function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

function notFound(): Response {
  return Response.json({ error: 'not_found' }, { status: 404 });
}

/**
 * Категория для данного id в аккаунте актора, или `undefined`.
 *
 * Один запрос закрывает и «существует?», и «она наша?»: условие account_id
 * делает чужую категорию неотличимой от несуществующей.
 */
async function loadOwnCategory(actorId: string, id: string): Promise<Row | undefined> {
  const db = getDb();
  const rows: Row[] = await db.$client`
    SELECT tc.id, tc.title, tc.slug, tc.description, tc.enabled, tc.priority
    FROM taxonomy_categories tc
    JOIN projects p ON p.id = tc.project_id
    WHERE tc.id = ${id} AND p.account_id = ${actorId}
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
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;

  const existing = await loadOwnCategory(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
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

  const parsed = parseUpdateCategory({
    title: (body as Record<string, unknown>).title,
    description: (body as Record<string, unknown>).description,
    enabled: (body as Record<string, unknown>).enabled,
    priority: (body as Record<string, unknown>).priority,
  });
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const { title, description, enabled, priority } = parsed.value;
  const sets =
    (title !== null ? 1 : 0) +
    (description !== 'unset' ? 1 : 0) +
    (enabled !== null ? 1 : 0) +
    (priority !== null ? 1 : 0);
  // sets — число присланных полей: если 0, PATCH не меняет ничего.

  const db = getDb();
  // Поля необязательные: отдельно обновляем каждое, кто прислан.
  // (Не делаем один динамический SET: drizzle $client строит параметры
  // по порядку `${...}` — собрать его на лету из строк нельзя.)
  if (sets === 0) {
    // PATCH без полей — ничего не меняем, отдаём текущее.
    return Response.json({ category: existing });
  }
  if (title !== null) {
    await db.$client`UPDATE taxonomy_categories SET title = ${title} WHERE id = ${id}`;
  }
  if (description !== 'unset') {
    await db.$client`UPDATE taxonomy_categories SET description = ${description} WHERE id = ${id}`;
  }
  if (enabled !== null) {
    await db.$client`UPDATE taxonomy_categories SET enabled = ${enabled} WHERE id = ${id}`;
  }
  if (priority !== null) {
    await db.$client`UPDATE taxonomy_categories SET priority = ${priority} WHERE id = ${id}`;
  }

  const rows: Row[] = await db.$client`
    SELECT id, title, slug, description, enabled, priority
    FROM taxonomy_categories
    WHERE id = ${id}
  `;
  return Response.json({ category: rows[0] });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;

  const existing = await loadOwnCategory(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
  }

  const db = getDb();
  await db.$client`
    DELETE FROM taxonomy_categories WHERE id = ${id}
  `;
  return new Response(null, { status: 204 });
}
