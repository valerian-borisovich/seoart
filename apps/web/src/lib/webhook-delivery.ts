/**
 * Доставка webhook'ов при публикации статьи.
 *
 * Чистые функции отдельно от HTTP, чтобы покрыть юнит-тестами без сети:
 *   - `signatureHeader`  — заголовок `x-seoart-signature: sha256=<HMAC>`
 *   - `buildPayload`     — JSON тела (событие + статья + sentAt)
 *   - `isPrivateHost`    — SSRF-защита: только http(s), не приватные хосты
 *   - `sleep`            — пауза между ретраями
 *
 * `deliverWebhook` делает один POST через SSRF-безопасный `safeFetch` с
 * таймаутом 5 с, до 3 попыток с паузами 1 с / 2 с. IP закрепляется перед
 * запросом (DNS-резолв проверяется до соединения), редиректы не следуются:
 * `maxRedirects: 0`, чтобы подпись и полезная нагрузка не утекали на
 * чужой хост. Ошибки сети не пробрасывают наружу: одобрение статьи не должно
 * падать из-за чужого endpoint. Результат — одна строка в `webhook_deliveries`.
 *
 * `deliverArticlePublished` — точка входа: ищет активные webhooks проекта,
 * подписанные на `article.published`, и шлёт каждому.
 */

import { createHmac, randomBytes } from 'node:crypto';
import { type Db } from '@seoart/db';

import { isPrivateHost } from './public-url';
import { safeFetch, SafeFetchError, type SafeFetch } from './safe-fetch';

export { isPrivateHost } from './public-url';

/** Таймаут одной попытки доставки, мс. */
export const DELIVERY_TIMEOUT_MS = 5000;
/** Сколько раз пробуем. */
export const MAX_ATTEMPTS = 3;
/** Паузы между попытками, мс: после 1-й неудачи 1 с, после 2-й — 2 с. */
export const RETRY_DELAYS_MS = [1000, 2000] as const;

/** Событие, которое публикует статья при одобрении. */
export const ARTICLE_PUBLISHED_EVENT = 'article.published';

/**
 * HMAC-SHA256 подписи над сырым телом. Секрет — строка из `webhooks.secret`.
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
 * Полная валидация webhook URL: scheme http/https, hostname не приватный,
 * длина в пределах разумного. Возвращает `null` — ок, иначе текстовую причину
 * (её кладём в `error` записи доставки).
 */
export function validateWebhookUrl(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    return 'url_length';
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'url_parse';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'url_scheme';
  }
  if (isPrivateHost(parsed.hostname)) {
    return 'url_private_host';
  }
  return null;
}

/** Пауза, мс. Вынесена в функцию, чтобы в тестах можно было подменить. */
export async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Одна доставка: один POST + до 3 попыток. Записывает строку в
 * `webhook_deliveries`. `sleep` подменяется в тестах.
 *
 * `fetchImpl` подменяем в тестах: по умолчанию — SSRF-безопасный
 * `safeFetch` (DNS-проверка всех адресов, закреплённый IP, редиректы не
 * следуются). В записи `error` только короткие коды — сырой текст сетевой
 * ошибки нигде не сохраняется.
 */
export async function deliverWebhook(
  db: Db,
  input: {
    readonly webhookId: string;
    readonly articleId: string;
    readonly url: string;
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
  const sentAt = new Date().toISOString();
  const rawBody = buildPayload({
    slug: input.slug,
    title: input.title,
    publishedAt: input.publishedAt,
    sentAt,
  });
  const signature = signatureHeader(input.secret, rawBody);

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

/**
 * Секрет webhook'а: 32 случайных байта в hex (64 символа).
 * Возвращается клиенту один раз — в ответе POST /api/webhooks.
 */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString('hex');
}
