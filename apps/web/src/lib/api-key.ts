/**
 * Проверка ключа публичного API (заголовок `x-api-key`).
 *
 * Ключ в базе лежит только хэшем SHA-256, поэтому сравниваем хэш присланного
 * ключа — сам ключ нигде не записываем и в ответах не показываем.
 */

import { createHash } from 'node:crypto';
import { type Db } from '@seoart/db';

/** Минимальная длина ключа: короче — сразу 401, не тратим запрос в БД. */
export const MIN_API_KEY_LENGTH = 8;

/**
 * Чистая проверка формата ключа: только буквы, цифры, `-` и `_`.
 * Отдельная функция, чтобы покрыть юнит-тестами без БД.
 */
export function isValidApiKeyFormat(key: string): boolean {
  if (key.length < MIN_API_KEY_LENGTH) {
    return false;
  }
  return /^[A-Za-z0-9_-]+$/.test(key);
}

/** SHA-256 ключа в hex — то, что ищем в колонке `api_keys.hash`. */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/**
 * Отзыв ключа в рамках аккаунта: `true` — ключ отозван сейчас.
 *
 * `false` — ключа нет, он чужой или уже отозван: WHERE с `account_id` делает
 * чужой ключ неотличимым от несуществующего, а `revoked_at IS NULL` — повторный
 * отзыв идемпотентным. Вынесено из роута: этим же путём идёт POST-прокси
 * HTML-формы, и JSON-ответ `DELETE` — это та же операция.
 */
export async function revokeKey(db: Db, accountId: string, id: string): Promise<boolean> {
  const updated: Array<{ id: string }> = await db.$client`
    UPDATE api_keys
    SET revoked_at = NOW()
    WHERE id = ${id} AND account_id = ${accountId} AND revoked_at IS NULL
    RETURNING id
  `;
  return updated.length > 0;
}

/**
 * Ищет по хэшу активный (не отозванный) ключ, обновляет `lastUsedAt`
 * и возвращает `accountId`. `null` — ключ неизвестен или отозван;
 * дальше роут отвечает 401, причину различать не нужно.
 */
export async function resolveApiKey(
  db: Db,
  key: string,
): Promise<string | null> {
  if (!isValidApiKeyFormat(key)) {
    return null;
  }

  // Сырой SQL через postgres.js: `db.$client` — тот же sql-функция postgres.js,
  // а `@seoart/web` не зависит от `drizzle-orm` напрямую.
  const rows: Array<{ id: string; account_id: string }> = await db.$client`
    SELECT id, account_id FROM api_keys
    WHERE hash = ${hashApiKey(key)} AND revoked_at IS NULL
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) {
    return null;
  }

  await db.$client`
    UPDATE api_keys SET last_used_at = ${new Date().toISOString()} WHERE id = ${row.id}
  `;

  return row.account_id;
}
