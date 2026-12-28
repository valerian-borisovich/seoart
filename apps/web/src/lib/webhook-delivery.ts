/**
 * Доставка webhook'ов при публикации статьи.
 *
 * Чистые функции отдельно от HTTP, чтобы покрыть юнит-тестами без сети:
 *   - `signatureHeader`  — заголовок `x-seoart-signature: sha256=<HMAC>`
 *   - `buildPayload`     — JSON тела (событие + статья + sentAt)
 *   - `sleep`            — пауза между ретраями
 * Проверка адреса (`validateWebhookUrl`) и `isPrivateHost` живут в
 * `./webhook-url` и `./public-url` — здесь только реэкспорт: их берёт и
 * клиентская форма, которой нельзя тянуть `safe-fetch` с `node:dns/promises`.
 *
 * `deliverWebhook` делает один POST через SSRF-безопасный `safeFetch` с
 * таймаутом 5 с, до 3 попыток с паузами 1 с / 2 с. IP закрепляется перед
 * запросом (DNS-резолв проверяется до соединения), редиректы не следуются:
 * `maxRedirects: 0`, чтобы подпись и полезная нагрузка не утекали на
 * чужой хост. Секрет приходит из колонки `webhooks.secret` и перед подписанием
 * читается `openWebhookSecret`: шифротекст `v1:` расшифровывается, старое
 * значение берётся как есть. Нечитаемый секрет — ошибка доставки без единого
 * запроса (см. `deliverWebhook`). Ошибки сети не пробрасывают наружу:
 * одобрение статьи не должно падать из-за чужого endpoint. Результат — одна
 * строка в `webhook_deliveries`.
 *
 * `deliverArticlePublished` — точка входа: ищет активные webhooks проекта,
 * подписанные на `article.published`, и шлёт каждому.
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
/** Сколько раз пробуем. */
export const MAX_ATTEMPTS = 3;
/** Паузы между попытками, мс: после 1-й неудачи 1 с, после 2-й — 2 с. */
export const RETRY_DELAYS_MS = [1000, 2000] as const;

/** Событие, которое публикует статья при одобрении. */
export const ARTICLE_PUBLISHED_EVENT = 'article.published';

/**
 * HMAC-SHA256 подписи над сырым телом. Секрет — уже прочитанная строка:
 * значение из `webhooks.secret` сначала проходит `openWebhookSecret`
 * (см. `./webhook-secret`), сюда шифротекст попадать не должен.
 * Возвращает заголовок целиком: `sha256=<hex>`.
 */
export function signatureHeader(secret: string, rawBody: string): string {
  const digest = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

/**
 * Тело POST'а. Фиксированный порядок полей — клиенту проще читать;
 * `JSON.stringify` детерминирован при одних и тех же аргументах,
 * поэтому подпись всегда пересчитывается по тому же байту.
 */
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

/**
 * Пауза, мс. Вынесена в функцию, чтобы в тестах можно было подменить. */
export async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Одна доставка: один POST + до 3 попыток. Записывает строку в
 * `webhook_deliveries`. `sleep` подменяется в тестах.
 *
 * `input.secret` — значение колонки `webhooks.secret` как оно лежит в БД:
 * шифротекст `v1:…` или старый секрет открытым текстом. Перед подписанием оно
 * читается `openWebhookSecret`, то есть подпись всегда считается по настоящему
 * секрету, а не по шифротексту. Если прочитать не удалось (битый шифротекст,
 * другой ключ, ключ не настроен), запрос не уходит вообще: иначе клиент
 * получил бы тело с заведомо мусорной подписью вместо честной ошибки. В журнал
 * идёт короткий код `secret_unreadable` / `secret_key_unavailable` и
 * `attempts: 0` — HTTP-попыток не было.
 *
 * `fetchImpl` подменяем в тестах: по умолчанию — SSRF-безопасный
 * `safeFetch` (DNS-проверка всех адресов, закреплённый IP, редиректы не
 * следуются). В записи `error` только короткие коды — сырой текст сетевой
 * ошибки и секрет нигде не сохраняются.
 */
export async function deliverWebhook(
  db: Db,
  input: {
    readonly webhookId: string;
    readonly articleId: string;
    readonly url: string;
    /** Значение `webhooks.secret`: `v1:`-шифротекст или старое plain-значение. */
    readonly secret: string;
    readonly slug: string;
    readonly title: string;
    readonly publishedAt: string;
  },
  options: {
    readonly fetchImpl?: SafeFetch;
    readonly sleepImpl?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ ok: boolean; attempts: number; error: string | null }> {
  const fetchImpl = options.fetchImpl ?? safeFetch;
  const sleepImpl = options.sleepImpl ?? sleep;

  let secret: string;
  try {
    secret = openWebhookSecret(input.secret);
  } catch (err) {
    const code = err instanceof WebhookSecretError ? err.code : 'secret_unreadable';
    await upsertDelivery(db, input, { ok: false, status: null, error: code, attempts: 0 });
    return { ok: false, attempts: 0, error: code };
  }

  const sentAt = new Date().toISOString();
  const rawBody = buildPayload({
    slug: input.slug,
    title: input.title,
    publishedAt: input.publishedAt,
    sentAt,
  });
  const signature = signatureHeader(secret, rawBody);

  let lastStatus: number | null = null;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      const delay = RETRY_DELAYS_MS[attempt - 2] ?? 1000;
      await sleepImpl(delay);
    }
    try {
      const res = await fetchImpl(input.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-seoart-signature': signature,
        },
        body: rawBody,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        maxRedirects: 0,
        maxBytes: 64 * 1024,
      });
      lastStatus = res.status;
      if (res.status >= 200 && res.status < 300) {
        await upsertDelivery(db, input, { ok: true, status: res.status, error: null, attempts: attempt });
        return { ok: true, attempts: attempt, error: null };
      }
      lastError = `http_${res.status}`;
    } catch (err) {
      // Только коды: ни `err.message`, ни имя ошибки не попадают в журнал.
      lastError = err instanceof SafeFetchError ? err.code : 'network_error';
      lastStatus = null;
    }
  }

  await upsertDelivery(db, input, {
    ok: false,
    status: lastStatus,
    error: lastError,
    attempts: MAX_ATTEMPTS,
  });
  return { ok: false, attempts: MAX_ATTEMPTS, error: lastError };
}

/**
 * Одна строка журнала на (webhook, article, event) — перезаписываем при
 * повторной публикации (article уже `ready` — повторный approve 409, но
 * если поменяли `url` и перезапустили доставку вручную — история одна).
 */
async function upsertDelivery(
  db: Db,
  input: {
    readonly webhookId: string;
    readonly articleId: string;
    readonly url: string;
  },
  result: {
    readonly ok: boolean;
    readonly status: number | null;
    readonly error: string | null;
    readonly attempts: number;
  },
): Promise<void> {
  await db.$client`
    INSERT INTO webhook_deliveries
      (webhook_id, article_id, event, request_url, response_status, ok, error, attempts)
    VALUES
      (${input.webhookId}, ${input.articleId}, ${ARTICLE_PUBLISHED_EVENT},
       ${input.url}, ${result.status}, ${result.ok}, ${result.error}, ${result.attempts})
  `;
}

/**
 * Точка входа из approve-роута: все активные webhooks проекта с событием
 * `article.published`. Каждый — параллельно через `Promise.allSettled`:
 * один упавший endpoint не должен тянуть остальные за собой.
 *
 * Сетевые ошибки не пробрасываются: вызывающий код (approve) обязан ответить
 * 200 на успех одобрения, независимо от того, что случилось с webhook'ами.
 * `w.secret` передаётся как есть — расшифровка внутри `deliverWebhook`, чтобы
 * у сбоя чтения секрета была одна точка записи в журнал доставок.
 */
export async function deliverArticlePublished(
  db: Db,
  articleId: string,
): Promise<void> {
  const rows: Array<{
    id: string;
    url: string;
    secret: string;
    slug: string;
    title: string;
    published_at: string | null;
  }> = await db.$client`
    SELECT w.id, w.url, w.secret, a.slug, a.title, a.published_at
    FROM webhooks w
    JOIN articles a ON a.id = ${articleId}
    WHERE a.project_id = w.project_id
      AND w.is_active
      AND w.events @> '["article.published"]'::jsonb
  `;
  if (rows.length === 0) {
    return;
  }

  await Promise.allSettled(
    rows.map((row) =>
      deliverWebhook(db, {
        webhookId: row.id,
        articleId,
        url: row.url,
        secret: row.secret,
        slug: row.slug,
        title: row.title,
        publishedAt: row.published_at ?? sentAtNow(),
      }),
    ),
  );
}

function sentAtNow(): string {
  return new Date().toISOString();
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
