/**
 * Секрет вебхука: генерация, хранение в колонке `webhooks.secret` и чтение
 * перед подписанием.
 *
 * Колонка осталась `text` (схему и миграции не трогаем), формат значения
 * выбираем здесь:
 *
 *     v1:<iv>:<authTag>:<ciphertext>
 *
 * Все три части — base64 от AES-256-GCM из `./credential-vault`, тот же vault
 * и тот же ключ, что у токенов интеграций. Разделитель `:` безопасен: в
 * base64-алфавите его нет, поэтому значение всегда разбирается в 4 части.
 *
 * Значение БЕЗ префикса `v1:` — старый секрет открытым текстом. Оно читается
 * как есть, ключ для этого не вычисляется: старые записи продолжают
 * подписываться, а конвертация в шифротекст не нужна (её и нечем делать —
 * пересоздать секрет означало бы сломать подпись на стороне клиента).
 *
 * Ключ — `resolveKey` из vault'а: `CREDENTIAL_ENCRYPTION_KEY` (hex, 32 байта),
 * иначе `sha256(SESSION_SECRET)`. Он берётся лениво и только для `v1:`-значений.
 *
 * Сбой чтения (битый формат, подмена байтов, чужой ключ, ключ не настроен) —
 * `WebhookSecretError` с коротким кодом. Ни секрет, ни шифротекст в сообщение
 * не попадают.
 *
 * Модуль серверный: тянет `node:crypto` через vault. В клиентские компоненты и
 * в `./webhook-copy` его не импортировать — иначе падает `next build`.
 */

import { randomBytes } from 'node:crypto';

import {
  type EncryptedSecret,
  decryptSecret,
  encryptSecret,
  resolveKey,
} from './credential-vault';

/** Префикс значения, внутри которого шифротекст. */
export const WEBHOOK_SECRET_PREFIX = 'v1:';
/** Разделитель полей: base64 его не содержит. */
const SEPARATOR = ':';
/** Полей шифротекста после префикса: iv, authTag, ciphertext. */
const SEALED_PART_COUNT = 3;
/** Форма base64-поля. Строгость не важна: GCM сам проверит подлинные ли байты. */
const BASE64_FIELD = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Секрет нельзя прочитать. `code` — короткая метка для журнала доставок,
 * `message` — текст для лога, без секрета и без шифротекста.
 *
 * - `secret_unreadable` — шифротекст битый или расшифрован другим ключом;
 * - `secret_key_unavailable` — ключ шифрования вообще не настроен.
 */
export class WebhookSecretError extends Error {
  readonly code: 'secret_unreadable' | 'secret_key_unavailable';

  constructor(code: 'secret_unreadable' | 'secret_key_unavailable', message: string) {
    super(message);
    this.name = 'WebhookSecretError';
    this.code = code;
  }
}

/**
 * Новый секрет: 32 случайных байта в hex (64 символа).
 *
 * Клиенту его показывают один раз — в ответе POST /api/webhooks; в БД уходит
 * только `sealWebhookSecret(…)` от него.
 */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString('hex');
}

/** true, если в значении лежит шифротекст (префикс `v1:`), а не старый plain. */
export function isSealedWebhookSecret(stored: string): boolean {
  return stored.startsWith(WEBHOOK_SECRET_PREFIX);
}

/**
 * Зашифровать секрет для колонки `webhooks.secret`.
 *
 * На одном и том же секрете два вызова дают разные строки: IV случайный.
 */
export function sealWebhookSecret(plainSecret: string, key: Buffer = resolveKey()): string {
  const enc = encryptSecret(plainSecret, key);
  return [
    `${WEBHOOK_SECRET_PREFIX}${enc.iv}`,
    enc.authTag,
    enc.encryptedSecret,
  ].join(SEPARATOR);
}

/**
 * Прочитать значение из `webhooks.secret` — то, чем надо подписывать тело.
 *
 * Plain (без `v1:`) возвращается как есть, ключ не нужен и не вычисляется.
 * `v1:`-значение расшифровывается; любой сбой — `WebhookSecretError`.
 */
export function openWebhookSecret(stored: string, key?: Buffer): string {
  if (!isSealedWebhookSecret(stored)) {
    return stored;
  }
  const payload = parseSealed(stored);
  if (payload === null) {
    throw new WebhookSecretError('secret_unreadable', 'sealed webhook secret is malformed');
  }
  return decryptPayload(payload, requireKey(key));
}

/** Ключ: переданный, иначе из окружения. Отсутствие — отдельный код ошибки. */
function requireKey(key: Buffer | undefined): Buffer {
  if (key !== undefined) {
    return key;
  }
  try {
    return resolveKey();
  } catch {
    throw new WebhookSecretError(
      'secret_key_unavailable',
      'webhook encryption key is not configured',
    );
  }
}

/** Разобрать `v1:<iv>:<tag>:<ct>`; не подошло по форме — null. */
function parseSealed(stored: string): EncryptedSecret | null {
  const parts = stored.slice(WEBHOOK_SECRET_PREFIX.length).split(SEPARATOR);
  if (parts.length !== SEALED_PART_COUNT) {
    return null;
  }
  const [iv, authTag, encryptedSecret] = parts;
  if (iv === undefined || authTag === undefined || encryptedSecret === undefined) {
    return null;
  }
  if (!BASE64_FIELD.test(iv) || !BASE64_FIELD.test(authTag) || !BASE64_FIELD.test(encryptedSecret)) {
    return null;
  }
  return { iv, authTag, encryptedSecret };
}

/** Расшифровка: сбой GCM (чужой ключ, подмена байтов) сворачиваем в свой код. */
function decryptPayload(payload: EncryptedSecret, key: Buffer): string {
  try {
    return decryptSecret(payload, key);
  } catch {
    throw new WebhookSecretError(
      'secret_unreadable',
      'webhook secret could not be decrypted with the current key',
    );
  }
}
