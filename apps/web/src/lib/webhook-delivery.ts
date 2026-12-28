/**
 * Доставка webhook'ов при публикации статьи: ОДНА попытка и журнал доставок;
 * паузами командует очередь `./webhook-queue`.
 *
 * Попытка несёт `x-seoart-delivery-id` (он же `Idempotency-Key`) — id строки
 * журнала, а не попытки: по нему приёмная сторона схлопывает дубли. В HMAC id
 * не входит, тело и подпись одинаковы для всех попыток.
 *
 * Нечитаемый секрет — `secretFailed: true` и ни одного запроса. В журнал и
 * исключения идут только короткие коды: сырой `err.message` содержит хост,
 * порт и credentials из URL.
 */

import { createHmac } from 'node:crypto';
import { type Db } from '@seoart/db';

import { safeFetch, SafeFetchError, type SafeFetch } from './safe-fetch';
import { WebhookSecretError, openWebhookSecret } from './webhook-secret';

export { isPrivateHost } from './public-url';
// Проверка адреса живёт в `./webhook-url` (её берёт и клиентская форма), а
// отсюда реэкспортируется, чтобы не менять существующие импорты.
export { validateWebhookUrl } from './webhook-url';

/** Таймаут одной попытки доставки, мс. */
export const DELIVERY_TIMEOUT_MS = 5000;

/** Событие, которое публикует статья при одобрении. */
export const ARTICLE_PUBLISHED_EVENT = 'article.published';

/**
 * HMAC-SHA256 подписи над сырым телом: `sha256=<hex>`. Секрет — уже
 * прочитанная строка (`openWebhookSecret`), шифротекст сюда не попадает.
 */
export function signatureHeader(secret: string, rawBody: string): string {
  const digest = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

/** Тело POST'а: фиксированный порядок полей, `JSON.stringify` детерминирован. */
export function buildPayload(input: {
  readonly slug: string;
  readonly title: string;
  readonly publishedAt: string;
  readonly sentAt: string;
}): string {
  return JSON.stringify({
    event: ARTICLE_PUBLISHED_EVENT,
    article: {
      slug: input.slug,
      title: input.title,
      publishedAt: input.publishedAt,
    },
    sentAt: input.sentAt,
  });
}

/** Что нужно одной попытке: адрес, секрет «как лежит в БД» и данные статьи. */
export interface DeliveryAttemptInput {
  /** id строки `webhook_deliveries`: он же `x-seoart-delivery-id`. */
  readonly deliveryId: string;
  readonly url: string;
  /** Значение `webhooks.secret`: `v1:`-шифротекст или старое plain-значение. */
  readonly secret: string;
  readonly slug: string;
  readonly title: string;
  readonly publishedAt: string;
  /** `sentAt` тела: из `created_at` строки журнала, чтобы повтор был тем же телом. */
  readonly sentAt?: string;
}

/** Итог попытки. `secretFailed` отделяет «повторять бессмысленно» от «позже». */
export interface DeliveryAttemptResult {
  readonly ok: boolean;
  readonly status: number | null;
  readonly error: string | null;
  readonly secretFailed: boolean;
}

/** Одна попытка: один POST через `safeFetch` (`maxRedirects: 0`, закреплённый IP). */
export async function deliverOnce(
  input: DeliveryAttemptInput,
  fetchImpl: SafeFetch = safeFetch,
): Promise<DeliveryAttemptResult> {
  let secret: string;
  try {
    secret = openWebhookSecret(input.secret);
  } catch (err) {
    // Ни запроса, ни подписи: иначе клиент проверил бы HMAC от шифротекста.
    const code = err instanceof WebhookSecretError ? err.code : 'secret_unreadable';
    return { ok: false, status: null, error: code, secretFailed: true };
  }

  const rawBody = buildPayload({
    slug: input.slug,
    title: input.title,
    publishedAt: input.publishedAt,
    sentAt: input.sentAt ?? new Date().toISOString(),
  });

  try {
    const res = await fetchImpl(input.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-seoart-signature': signatureHeader(secret, rawBody),
        'x-seoart-delivery-id': input.deliveryId,
        'Idempotency-Key': input.deliveryId,
      },
      body: rawBody,
      timeoutMs: DELIVERY_TIMEOUT_MS,
      maxRedirects: 0,
      maxBytes: 64 * 1024,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status, error: null, secretFailed: false };
    }
    return { ok: false, status: res.status, error: `http_${res.status}`, secretFailed: false };
  } catch (err) {
    // Только коды: ни `err.message`, ни имя ошибки не попадают ни в журнал,
    // ни в текст исключения, которое увидит BullMQ.
    const code = err instanceof SafeFetchError ? err.code : 'network_error';
    return { ok: false, status: null, error: code, secretFailed: false };
  }
}

/**
 * Завести по строке журнала на каждый активный webhook проекта статьи; HTTP
 * здесь нет. `attempts = 0`, `ok = false`, `error = NULL` — намерение. Строка
 * заводится до постановки в очередь, поэтому видна и при упавшем Redis.
 */
export async function createPendingDeliveries(db: Db, articleId: string): Promise<string[]> {
  const targets: Array<{ id: string; url: string }> = await db.$client`
    SELECT w.id, w.url
    FROM webhooks w
    JOIN articles a ON a.id = ${articleId}
    WHERE a.project_id = w.project_id
      AND w.is_active
      AND w.events @> '["article.published"]'::jsonb
  `;

  const deliveryIds: string[] = [];
  for (const target of targets) {
    const inserted: Array<{ id: string }> = await db.$client`
      INSERT INTO webhook_deliveries
        (webhook_id, article_id, event, request_url, ok, error, attempts)
      VALUES
        (${target.id}, ${articleId}, ${ARTICLE_PUBLISHED_EVENT}, ${target.url}, false, NULL, 0)
      RETURNING id
    `;
    const deliveryId = inserted[0]?.id;
    if (deliveryId === undefined) {
      continue;
    }
    deliveryIds.push(deliveryId);
  }
  return deliveryIds;
}


/**
 * Ошибка попытки доставки: в тексте — короткий код, `retryable` решает, стоит
 * ли повторять. Очередь превращает неретраимую ошибку в `UnrecoverableError`
 * BullMQ (`./webhook-queue`), а сам модуль от BullMQ не зависит.
 */
export class WebhookDeliveryError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(code);
    this.name = 'WebhookDeliveryError';
  }
}

/** Что нужно задаче очереди: только id доставки, остальное — в базе. */
export interface WebhookDeliveryJobInput {
  readonly deliveryId: string;
}

/**
 * Одна попытка по строке журнала: прочитать доставку с секретом и статьёй,
 * сделать запрос, записать итог, решить, повторять ли. Строки нет (вебхук
 * удалён) — тихий выход. Неудача бросает `WebhookDeliveryError`: `retryable`
 * говорит очереди, повторять ли (`false` — нечитаемый секрет).
 */
export async function processWebhookDelivery(
  db: Db,
  input: WebhookDeliveryJobInput,
  options: { readonly fetchImpl?: SafeFetch } = {},
): Promise<{ readonly ok: boolean; readonly attempts: number }> {
  const rows: Array<{
    id: string;
    request_url: string;
    attempts: number;
    created_at: Date | string | null;
    secret: string;
    slug: string;
    title: string;
    published_at: Date | string | null;
  }> = await db.$client`
    SELECT d.id, d.webhook_id, d.article_id, d.request_url, d.attempts, d.created_at,
           w.secret, a.slug, a.title, a.published_at
    FROM webhook_deliveries d
    JOIN webhooks w ON w.id = d.webhook_id
    JOIN articles a ON a.id = d.article_id
    WHERE d.id = ${input.deliveryId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return { ok: false, attempts: 0 };
  }

  // Числом, а не как пришло: драйвер может отдать int как строку, и «1» + 1
  // дало бы «11» в журнале попыток.
  const attempts = Number(row.attempts) + 1;
  const result = await deliverOnce(
    {
      deliveryId: row.id,
      url: row.request_url,
      secret: row.secret,
      slug: row.slug,
      title: row.title,
      publishedAt: toIso(row.published_at),
      sentAt: toIso(row.created_at),
    },
    options.fetchImpl,
  );

  await db.$client`
    UPDATE webhook_deliveries
    SET response_status = ${result.status},
        ok = ${result.ok},
        error = ${result.error},
        attempts = ${attempts},
        updated_at = NOW()
    WHERE id = ${row.id}
  `;

  if (result.ok) {
    return { ok: true, attempts };
  }
  if (result.secretFailed) {
    throw new WebhookDeliveryError(result.error ?? 'secret_unreadable', false);
  }
  throw new WebhookDeliveryError(result.error ?? 'network_error', true);
}

/** `Date` из postgres.js или строка → ISO; пустое/битое → «сейчас». */
function toIso(value: Date | string | null): string {
  const parsed = value instanceof Date ? value : new Date(value ?? Number.NaN);
  if (Number.isNaN(parsed.getTime())) {
    // published_at обязана стоять у одобренной статьи; если её всё же нет,
    // тело отправляем с текущим временем, а не с `null` в JSON.
    return new Date().toISOString();
  }
  return parsed.toISOString();
}
