/**
 * Хранилище секретов интеграций (CMS, GSC и т.п.) в AES-256-GCM.
 *
 * Схема:
 *   - `encryptSecret` / `decryptSecret` — чистые функции node:crypto,
 *     iv 12 байт, tag 16 байт, всё base64.
 *   - `resolveKey` — ключ: `CREDENTIAL_ENCRYPTION_KEY` (hex, 32 байта)
 *     либо sha256(SESSION_SECRET). В продакшене ключ обязан быть явным:
 *     sha256-derivation работает, но привязан к SESSION_SECRET, а его
 *     смена ломает все сохранённые секреты.
 *   - `listCredentials` / `addCredential` / `revokeCredential` —
 *     доменные операции поверх `db.$client`, с проверкой аккаунта и
 *     записью в `credential_audit`.
 *
 * `secret` наружу не выходит никогда: `listCredentials` возвращает
 * только метаданные (provider, name, scopes, revokedAt). Расшифровка
 * — `decryptSecret`, по явной необходимости вызывающего.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { type Db } from '@seoart/db';

/** ГCM IV: 12 байт — стандартная длина для GCM (NIST SP 800-38D). */
const GCM_IV_BYTES = 12;
/** Алгоритм шифрования. */
const ALGO = 'aes-256-gcm';

/** Результат шифрования: три base64-строки. */
export interface EncryptedSecret {
  readonly encryptedSecret: string;
  readonly iv: string;
  readonly authTag: string;
}

/**
 * Зашифровать строку. Чистая функция, node:crypto.
 *
 * `plainText` не логгируется и не сохраняется: наружу — только base64.
 */
export function encryptSecret(plainText: string, key: Buffer): EncryptedSecret {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    encryptedSecret: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

/**
 * Расшифровать строку. Бросает `Error` при неверном ключе или подмене
 * данных (auth_tag не сошёлся) — GCM это детектит.
 */
export function decryptSecret(payload: EncryptedSecret, key: Buffer): string {
  const decipher = createDecipheriv(ALGO, key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(payload.encryptedSecret, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

/**
 * Ключ из окружения:
 *   1. `CREDENTIAL_ENCRYPTION_KEY` — hex, ровно 64 символа (32 байта).
 *      Пустая строка / не задано — переходим к варианту 2.
 *   2. `sha256(SESSION_SECRET)` — fallback; работает, но смена
 *      SESSION_SECRET ломает все секреты. В продакшене обязателен вариант 1.
 *
 * `env` передаётся аргументом, чтобы юнит-тесты могли проверять ветки
 * без подмены process.env.
 */
export function resolveKey(env: Record<string, string | undefined> = process.env): Buffer {
  const explicit = env.CREDENTIAL_ENCRYPTION_KEY;
  if (explicit !== undefined && explicit.trim() !== '') {
    const trimmed = explicit.trim();
    if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      throw new Error('CREDENTIAL_ENCRYPTION_KEY: expected 64 hex chars (32 bytes)');
    }
    return Buffer.from(trimmed, 'hex');
  }
  const sessionSecret = env.SESSION_SECRET;
  if (sessionSecret === undefined || sessionSecret.trim() === '') {
    throw new Error('SESSION_SECRET: required when CREDENTIAL_ENCRYPTION_KEY is not set');
  }
  return createHash('sha256').update(sessionSecret).digest();
}

/**
 * Ошибка домена: `code` — короткая машина-читаемая метка, `message` —
 * человек-читаемый текст для лога. Route handler'ы переводят `code`
 * в HTTP-статус, а `message` не показывают клиенту (в нём есть детали).
 */
export class CredentialError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CredentialError';
    this.code = code;
  }
}

/** Валидация полей на входе `addCredential`. */
export type CredentialInputError =
  | { readonly ok: false; readonly field: 'provider' | 'name' | 'secret' }
  | { readonly ok: true; readonly provider: string; readonly name: string; readonly secret: string; readonly scopes: string[] };

/**
 * Валидация тела POST /api/credentials: `{ provider, name, secret, scopes? }`.
 *
 * - `provider`, `name`, `secret` — непустые после trim;
 * - `scopes` — опциональный массив строк, без дублей, порядок сохраняется.
 *
 * Чистая функция, не трогает БД и не знает HTTP.
 */
export function parseCredentialCreateBody(input: Record<string, unknown>): CredentialInputError {
  const providerRaw = input.provider;
  if (typeof providerRaw !== 'string' || providerRaw.trim() === '') {
    return { ok: false, field: 'provider' };
  }
  const nameRaw = input.name;
  if (typeof nameRaw !== 'string' || nameRaw.trim() === '') {
    return { ok: false, field: 'name' };
  }
  const secretRaw = input.secret;
  if (typeof secretRaw !== 'string' || secretRaw.length === 0) {
    return { ok: false, field: 'secret' };
  }
  const scopesRaw = input.scopes;
  const scopes: string[] = [];
  if (scopesRaw !== undefined) {
    if (!Array.isArray(scopesRaw)) {
      return { ok: false, field: 'provider' };
    }
    const seen = new Set<string>();
    for (const item of scopesRaw) {
      if (typeof item !== 'string' || item.trim() === '') {
        return { ok: false, field: 'provider' };
      }
      const trimmed = item.trim();
      if (seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      scopes.push(trimmed);
    }
  }
  return {
    ok: true,
    provider: providerRaw.trim(),
    name: nameRaw.trim(),
    secret: secretRaw,
    scopes,
  };
}

/** Метаданные credential'а в списке. `secret` здесь нет — только в БД. */
export interface CredentialListItem {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly scopes: string[];
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

/**
 * Список credential'ов аккаунта, только метаданные.
 *
 * `SELECT` не берёт `encrypted_secret` / `iv` / `auth_tag` — полей не будет
 * в ответе по определению, а не по обещанию.
 */
export async function listCredentials(db: Db, accountId: string): Promise<CredentialListItem[]> {
  const rows: Array<{
    id: string;
    provider: string;
    name: string;
    scopes: unknown;
    revoked_at: Date | string | null;
    created_at: Date | string;
  }> = await db.$client`
    SELECT id, provider, name, scopes, revoked_at, created_at
    FROM credential_vault
    WHERE account_id = ${accountId}
    ORDER BY created_at DESC, id DESC
  `;
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    name: row.name,
    scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/**
 * Создать credential: зашифровать, INSERT, запись в аудит `created`.
 *
 * Возвращает только `id`: секрет не повторяется в ответе (в отличие от
 * webhook-секрета — тот генерируется здесь, а этот приходит от клиента и
 * показывается ему один раз, в форме).
 *
 * Бросает `CredentialError('validation', ...)` на входе, иначе — ошибки БД
 * пробрасываются вызывающему (route вернёт 500).
 */
export async function addCredential(
  db: Db,
  accountId: string,
  body: Record<string, unknown>,
): Promise<{ id: string }> {
  const parsed = parseCredentialCreateBody(body);
  if (!parsed.ok) {
    throw new CredentialError('validation', `credential field missing or empty: ${parsed.field}`);
  }
  const key = resolveKey();
  const enc = encryptSecret(parsed.secret, key);

  const inserted: Array<{ id: string }> = await db.$client`
    INSERT INTO credential_vault (account_id, provider, name, encrypted_secret, iv, auth_tag, scopes)
    VALUES (${accountId}, ${parsed.provider}, ${parsed.name}, ${enc.encryptedSecret}, ${enc.iv}, ${enc.authTag}, ${JSON.stringify(parsed.scopes)})
    RETURNING id
  `;
  const id = inserted[0]?.id;
  if (id === undefined) {
    throw new CredentialError('insert', 'credential_vault INSERT returned no id');
  }

  await db.$client`
    INSERT INTO credential_audit (credential_id, account_id, action)
    VALUES (${id}, ${accountId}, 'created')
  `;
  return { id };
}

/**
 * Отозвать credential: `revoked_at = NOW()` (мягкий отзыв) + аудит `revoked`.
 *
 * Повторный отзыв — `CredentialError('already_revoked')`: строка уже
 * имеет `revoked_at`, UPDATE не коснулся ни одной.
 *
 * Чужой credential / несуществующий — `CredentialError('not_found')`.
 */
export async function revokeCredential(db: Db, accountId: string, credentialId: string): Promise<void> {
  const existing: Array<{ revoked_at: Date | null }> = await db.$client`
    SELECT revoked_at FROM credential_vault
    WHERE id = ${credentialId} AND account_id = ${accountId}
    LIMIT 1
  `;
  const row = existing[0];
  if (row === undefined) {
    throw new CredentialError('not_found', `credential ${credentialId} not in account ${accountId}`);
  }
  if (row.revoked_at !== null) {
    throw new CredentialError('already_revoked', `credential ${credentialId} already revoked`);
  }

  const updated: Array<{ id: string }> = await db.$client`
    UPDATE credential_vault
    SET revoked_at = NOW(), updated_at = NOW()
    WHERE id = ${credentialId} AND account_id = ${accountId} AND revoked_at IS NULL
    RETURNING id
  `;
  if (updated.length === 0) {
    // TOCTOU: кто-то успел отозвать параллельно.
    throw new CredentialError('already_revoked', `credential ${credentialId} already revoked`);
  }

  await db.$client`
    INSERT INTO credential_audit (credential_id, account_id, action)
    VALUES (${credentialId}, ${accountId}, 'revoked')
  `;
}

/**
 * Расшифровать секрет по id. Используется там, где интеграции реально
 * нужен токен (пока таких мест нет). `secret` не логгируется.
 *
 * Чужой / отозванный credential — `CredentialError('not_found' | 'revoked')`.
 */
export async function decryptCredential(db: Db, accountId: string, credentialId: string): Promise<string> {
  const rows: Array<{
    encrypted_secret: string;
    iv: string;
    auth_tag: string;
    revoked_at: Date | null;
  }> = await db.$client`
    SELECT encrypted_secret, iv, auth_tag, revoked_at
    FROM credential_vault
    WHERE id = ${credentialId} AND account_id = ${accountId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    throw new CredentialError('not_found', `credential ${credentialId} not in account ${accountId}`);
  }
  if (row.revoked_at !== null) {
    throw new CredentialError('revoked', `credential ${credentialId} revoked at ${row.revoked_at.toISOString()}`);
  }
  const key = resolveKey();
  return decryptSecret(
    {
      encryptedSecret: row.encrypted_secret,
      iv: row.iv,
      authTag: row.auth_tag,
    },
    key,
  );
}
