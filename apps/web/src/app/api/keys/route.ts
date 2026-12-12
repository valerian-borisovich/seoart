/**
 * GET  /api/keys — список ключей публичного API аккаунта.
 *
 * Отдаёт id, name, prefix, lastUsedAt, revokedAt — никогда `hash`.
 * `prefix` — это первые 12 символов ключа, которых достаточно, чтобы
 * отличить ключи в списке.
 *
 * POST /api/keys — создать ключ.
 *
 * Тело: `{ name: string }` (3..60 символов).
 * Ответ 201: `{ id, key, prefix }` — полный ключ `key` возвращается
 * только здесь; дальше из БД читается только `prefix`.
 *
 * Ответы:
 *   200 { keys: [...] }    — GET
 *   201 { id, key, prefix } — POST успешен
 *   400 { error }          — битое имя
 *   401 { error }          — нет сессии
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { generateApiKey, isValidKeyName } from '@/lib/api-key-issue';

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const db = getDb();
  const rows: KeyRow[] = await db.$client`
    SELECT id, name, prefix, last_used_at, revoked_at
    FROM api_keys
    WHERE account_id = ${actor.account.id}
    ORDER BY created_at DESC
  `;

  return Response.json(
    {
      keys: rows.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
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
    return Response.json({ error: 'name' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'name' }, { status: 400 });
  }

  const fields = body as Record<string, unknown>;
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  if (!isValidKeyName(name)) {
    return Response.json({ error: 'name' }, { status: 400 });
  }

  const issued = generateApiKey();
  const db = getDb();

  const rows: Array<{ id: string }> = await db.$client`
    INSERT INTO api_keys (account_id, name, prefix, hash)
    VALUES (${actor.account.id}, ${name}, ${issued.prefix}, ${issued.hash})
    RETURNING id
  `;
  const id = rows[0]?.id;
  if (id === undefined) {
    return Response.json({ error: 'name' }, { status: 500 });
  }

  // Полный ключ — только здесь. Дальше в списке будет `prefix`.
  return Response.json({ id, key: issued.key, prefix: issued.prefix }, { status: 201 });
}
