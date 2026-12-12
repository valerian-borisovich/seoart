/**
 * POST /api/projects — добавить сайт (проект) в аккаунт текущего пользователя.
 *
 * Кредиты здесь не тратятся: генерация статей — отдельный шаг, который их и
 * спишет. На этой стадии только валидация ввода, проверка дубликата URL в
 * рамках аккаунта и INSERT со статусом `new`.
 *
 * Ответы:
 *   201 { id }          — проект создан
 *   400 { error }       — битые поля формы (код из dictionary.projects.errors)
 *   401 { error }       — нет сессии
 *   409 { error }       — такой URL уже есть у этого аккаунта
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { parseProjectInput } from '@/lib/project-input';

/** Строка из тела, если она строка; иначе `undefined`. */
function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

/** 400 с машинным кодом ошибки: текст подставит клиент по локали. */
function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

export async function POST(request: Request): Promise<Response> {
  // requireActor не подходит: его redirect() в route handler'е превратится в
  // ошибку вместо ответа. Здесь нужно именно 401.
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('name');
  }
  if (typeof body !== 'object' || body === null) {
    return badRequest('name');
  }

  const fields = body as Record<string, unknown>;
  const parsed = parseProjectInput({
    name: stringField(fields, 'name'),
    url: stringField(fields, 'url'),
    language: stringField(fields, 'language'),
  });
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }
  const { name, url, language } = parsed.value;

  const db = getDb();
  // Дубликат — по строке URL в рамках аккаунта: форма уже обрезала пробелы,
  // а «https://example.com» и «https://example.com/» считаем разными, потому
  // что парсер URL их и различает (пустой путь ≠ корень).
  const duplicate: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects
    WHERE account_id = ${actor.account.id} AND url = ${url}
    LIMIT 1
  `;
  if (duplicate.length > 0) {
    return Response.json({ error: 'duplicate' }, { status: 409 });
  }

  const rows: Array<{ id: string }> = await db.$client`
    INSERT INTO projects (account_id, name, url, language, mode, posts_per_week, timezone, status)
    VALUES (${actor.account.id}, ${name}, ${url}, ${language}, 'review', 1, 'UTC', 'new')
    RETURNING id
  `;
  const id = rows[0]?.id;
  if (id === undefined) {
    // Сюда не должно попасть: INSERT ... RETURNING всегда отдаёт строку.
    return Response.json({ error: 'name' }, { status: 500 });
  }

  return Response.json({ id }, { status: 201 });
}
