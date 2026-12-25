/**
 * Публикация статьи в WordPress через REST API v2 (wp-json/wp/v2/posts).
 *
 * Чистые функции отдельно от HTTP, чтобы покрыть юнит-тестами без сети:
 *   - `authorizationHeader` — Bearer или Basic (application password)
 *   - `buildPayload`        — JSON тела: slug/title/content/excerpt/status
 *   - `validateSiteUrl`     — SSRF: только http(s), не приватные хосты
 *
 * `publishToWordPress` — один POST через SSRF-безопасный `safeFetch` с
 * таймаутом 10 с. Редиректы не следуются (`maxRedirects: 0`): Authorization
 * никуда не утекает, а 3xx вернётся как `wp_http_<status>`. Возвращает
 * типизированный результат: успех — remote id + link, ошибка — код.
 * Токен в ошибке не появляется.
 */

import { isPrivateHost } from './public-url';
import { safeFetch, SafeFetchError, type SafeFetch } from './safe-fetch';

/** Таймаут запроса, мс. */
export const PUBLISH_TIMEOUT_MS = 10_000;

/** Тело запроса к WordPress REST API. */
export interface WordPressPostPayload {
  readonly slug: string;
  readonly title: string;
  readonly content: string;
  readonly excerpt: string;
  readonly status: 'publish';
}

/** Типизированный результат: успех или ошибка с кодом. */
export type PublishResult =
  | { readonly ok: true; readonly remoteId: number; readonly link: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Данные статьи, необходимые для публикации. */
export interface ArticleData {
  readonly slug: string;
  readonly title: string;
  readonly html: string;
  readonly metaDescription: string;
}

/**
 * Заголовок Authorization:
 *   - `token` начинается с `Basic ` — прокидываем как есть (application password);
 *   - иначе — `Bearer <token>` (API key / access token).
 */
export function authorizationHeader(token: string): string {
  const trimmed = token.trim();
  if (trimmed.startsWith('Basic ')) {
    return trimmed;
  }
  return `Bearer ${trimmed}`;
}

/**
 * Тело POST /wp-json/wp/v2/posts. Фиксированный набор полей:
 * slug, title, content (html), excerpt (meta_description), status='publish'.
 */
export function buildPayload(article: ArticleData): WordPressPostPayload {
  return {
    slug: article.slug,
    title: article.title,
    content: article.html,
    excerpt: article.metaDescription,
    status: 'publish',
  };
}

/**
 * Валидация siteUrl: scheme http/https, hostname не приватный
 * (`isPrivateHost` — единый список из `./public-url`), длина разумная.
 * Возвращает `null` — ок, иначе код ошибки.
 */
export function validateSiteUrl(raw: string): string | null {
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

/**
 * Опубликовать статью в WordPress.
 *
 * `fetchImpl` подменяется в тестах: по умолчанию — SSRF-безопасный
 * `safeFetch`. Таймаут — `PUBLISH_TIMEOUT_MS` (10 с), тело ограничено
 * 256 КБ. Токен в ответе и в ошибке не появляется.
 */
export async function publishToWordPress(
  input: {
    readonly siteUrl: string;
    readonly token: string;
    readonly article: ArticleData;
  },
  options: { readonly fetchImpl?: SafeFetch } = {},
): Promise<PublishResult> {
  const urlError = validateSiteUrl(input.siteUrl);
  if (urlError !== null) {
    return { ok: false, code: urlError, message: `invalid siteUrl: ${urlError}` };
  }

  const endpoint = `${input.siteUrl.replace(/\/+$/, '')}/wp-json/wp/v2/posts`;
  const payload = buildPayload(input.article);
  const rawBody = JSON.stringify(payload);
  const auth = authorizationHeader(input.token);

  try {
    const res = await (options.fetchImpl ?? safeFetch)(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: auth,
      },
      body: rawBody,
      timeoutMs: PUBLISH_TIMEOUT_MS,
      maxRedirects: 0,
      maxBytes: 256 * 1024,
    });

    if (!res.ok) {
      const status = res.status;
      const code =
        status === 401 || status === 403 ? 'wp_auth' : `wp_http_${status}`;
      return { ok: false, code, message: `WordPress returned ${status}` };
    }

    const parsed: unknown = await res.json().catch(() => ({}));
    const data: { id?: unknown; link?: unknown } =
      parsed !== null && typeof parsed === 'object' ? (parsed as { id?: unknown; link?: unknown }) : {};
    const remoteId = typeof data.id === 'number' ? data.id : 0;
    const link = typeof data.link === 'string' ? data.link : '';
    return { ok: true, remoteId, link };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      // Фиксированные сообщения — без сырого текста и без токена.
      const message =
        err.code === 'blocked' ? 'blocked: non-public address'
        : err.code === 'invalid_url' ? 'invalid siteUrl'
        : err.code === 'timeout' ? 'request timed out'
        : 'network error';
      return { ok: false, code: err.code, message };
    }
    const name = err instanceof Error ? err.name : 'network_error';
    const code = name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
    return { ok: false, code, message: name };
  }
}
