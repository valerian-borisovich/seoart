/**
 * GET  /api/webhooks — список webhook'ов всех проектов аккаунта.
 *
 * Отдаёт: id, projectId, projectName, url, events, isActive, createdAt.
 * `secret` никогда — он только в ответе POST при создании (однажды).
 *
 * Колонки в SELECT квалифицированы (`w.` / `p.`): без префикса `id` есть и в
 * `webhooks`, и в `projects`, и postgres отвечает `column reference "id" is
 * ambiguous` (500). Имя проекта отдаём как `project_name` — клиент рисует его
 * рядом со списком событий.
 *
 * POST /api/webhooks — создать webhook.
 *
 * Тело: `{ url: string, events: string[] }`.
 * Секрет генерируется здесь и возвращается один раз: `secret` в ответе.
 * В БД он уходит зашифрованным (`sealWebhookSecret`, формат `v1:…`), колонка
 * та же текстовая — схема не менялась.
 *
 * Ответы:
 *   200 { webhooks: [...] }    — GET
 *   201 { id, url, secret, events } — POST
 *   400 { error }              — битый url / events
 *   401 { error }              — нет сессии
 *   500 { error }              — нет ключа шифрования, вебхук не создан
 */

import { getDb } from '@seoart/db';
// Импорты из `src/lib` — относительные, а не через алиас `@/`: в `vitest.config.mts`
// этого пакета нет `resolve.alias`, а `route.test.ts` импортирует роут напрямую
// (так же, как в `api/v1/articles/route.ts`). В остальном `app/**` живёт на `@/`.
import { getCurrentActor } from '../../../lib/session';
import { generateWebhookSecret, sealWebhookSecret } from '../../../lib/webhook-secret';
import { parseWebhookCreateBody } from '../../../lib/webhook-copy';

interface WebhookRow {
  id: string;
  project_id: string;
  project_name: string;
  url: string;
  events: unknown;
  is_active: boolean;
  created_at: string;
}

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const db = getDb();
  const rows: WebhookRow[] = await db.$client`
    SELECT w.id,
           w.project_id,
           p.name AS project_name,
           w.url,
           w.events,
           w.is_active,
           w.created_at
    FROM webhooks w
    JOIN projects p ON p.id = w.project_id
    WHERE p.account_id = ${actor.account.id}
    ORDER BY w.created_at DESC
  `;

  return Response.json(
    {
      webhooks: rows.map((row) => ({
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        url: row.url,
        events: Array.isArray(row.events) ? row.events : [],
        isActive: row.is_active,
        createdAt: row.created_at,
      })),
    },
    { status: 200 },
  );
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
    return Response.json({ error: 'url' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'url' }, { status: 400 });
  }
  const fields = body as Record<string, unknown>;

  // Проект: первый по created_at — webhook привязан к конкретному проекту.
  // Тело может содержать `projectId`; если нет — берём первый проект аккаунта.
  let projectId: string | null =
    typeof fields.projectId === 'string' ? fields.projectId : null;
  const db = getDb();
  if (projectId === null) {
    const rows: Array<{ id: string }> = await db.$client`
      SELECT id FROM projects WHERE account_id = ${actor.account.id} ORDER BY created_at ASC LIMIT 1
    `;
    projectId = rows[0]?.id ?? null;
  } else {
    const rows: Array<{ id: string }> = await db.$client`
      SELECT id FROM projects
      WHERE id = ${projectId} AND account_id = ${actor.account.id}
      LIMIT 1
    `;
    if (rows[0] === undefined) {
      return Response.json({ error: 'notFound' }, { status: 404 });
    }
    projectId = rows[0].id;
  }
  if (projectId === null) {
    return Response.json({ error: 'url' }, { status: 400 });
  }

  const parsed = parseWebhookCreateBody(fields);
  if (parsed.ok === false) {
    const code = parsed.code.startsWith('url_') ? 'url' : 'events';
    return Response.json({ error: code }, { status: 400 });
  }

  const secret = generateWebhookSecret();

  // В колонку — только шифротекст vault'а (`v1:<iv>:<tag>:<ciphertext>`),
  // open-текст уходит один раз в ответе ниже. Без ключа шифрования вебхук не
  // создаём: подписывать доставки было бы нечем, а 500 виден сразу, тогда как
  // plain-запись молча легла бы в базу и всплыла бы только при доставке.
  let storedSecret: string;
  try {
    storedSecret = sealWebhookSecret(secret);
  } catch (err) {
    console.error(
      'webhook-secret-seal-failed',
      err instanceof Error ? err.message : 'unknown',
    );
    return Response.json({ error: 'url' }, { status: 500 });
  }

  const rows: Array<{ id: string }> = await db.$client`
    INSERT INTO webhooks (project_id, url, secret, events)
    VALUES (${projectId}, ${parsed.url}, ${storedSecret}, ${JSON.stringify(parsed.events)}::jsonb)
    RETURNING id
  `;
  const id = rows[0]?.id;
  if (id === undefined) {
    return Response.json({ error: 'url' }, { status: 500 });
  }

  // Секрет — только здесь. В списке будет без `secret`.
  return Response.json(
    { id, url: parsed.url, events: parsed.events, secret },
    { status: 201 },
  );
}
