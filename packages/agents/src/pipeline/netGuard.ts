/**
 * Сетевая обвязка краулера: проверка адреса перед каждым запросом.
 *
 * `checkPublicHttpUrl` из `../serp` смотрит только на строку. Для пользователя
 * этого достаточно, но краулер ходит по чужим сайтам и по редиректам, а значит
 * нужно то, что записано в разделе 12 дизайна:
 *
 * 1. разобрать URL и проверить схему/длину/учётные данные;
 * 2. разрешить имя хоста через DNS и проверить **каждый** полученный адрес —
 *    имя `evil.example.com` может резолвиться в `127.0.0.1` или `169.254.169.254`;
 * 3. идти по редиректам вручную (`redirect: 'manual'`) и повторять проверку
 *    на каждом переходе, иначе `https://сайт → http://169.254.169.254`
 *    обойдёт проверку первой строки;
 * 4. ограничить таймаут и размер ответа: страница клиента не должна
 *    съесть всю память воркера.
 *
 * Вся сеть — за типами `CrawlFetch` и `DnsResolver`, поэтому тесты краулера
 * не выходят в интернет и не требуют ключей.
 */

import { promises as nodeDns } from 'node:dns';
import { AppError } from '@seoart/shared';
import { checkPublicHttpUrl, isPrivateHost } from '../serp';
import type { CrawlFetch, CrawlFetchInit, CrawlFetchResponse, DnsResolver } from './types';

/** Сколько ждать одну страницу: дольше — шаг уйдёт в ретрай целиком. */
export const CRAWL_TIMEOUT_MS = 10_000;

/** Потолок размера ответа: 2 МБ на страницу. */
export const CRAWL_MAX_BYTES = 2 * 1024 * 1024;

/** Разумный максимум цепочки редиректов: больше — это цикл или ловушка. */
export const CRAWL_MAX_REDIRECTS = 5;

/** Мы бот: сайт клиента должен понимать, кто к нему пришёл, и не блокировать. */
export const CRAWL_USER_AGENT =
  'Mozilla/5.0 (compatible; SEOArtBot/0.1; +https://seoart.local/bot)';

/** Типы контента, которые краулер готов разбирать как страницу. */
const TEXT_CONTENT_RE = /^text\/(html|plain)|^application\/xhtml\+xml/i;

/** Резолв по умолчанию — системный DNS через `node:dns/promises`. */
export const systemDnsResolver: DnsResolver = {
  async lookup(host: string): Promise<string[]> {
    const records = await nodeDns.lookup(host, { all: true });
    return records.map((record) => record.address);
  },
};

function abortAppError(): AppError {
  return new AppError('internal_error', 'Задача отменена во время запроса', {
    details: { reason: 'aborted' },
  });
}

function fail(reason: string, message: string, details: Record<string, unknown> = {}): never {
  throw new AppError('external_service_error', message, { details: { reason, ...details } });
}

/** Статус ответа → наш код ошибки: 404 — это «нет страницы», а не сбой сети. */
function mapHttpStatus(status: number): never {
  if (status === 404 || status === 410) {
    throw new AppError('not_found', 'Страница не найдена', { details: { status } });
  }
  if (status === 401 || status === 403) {
    throw new AppError('forbidden', 'Сайт запретил доступ', { details: { status } });
  }
  if (status === 429) {
    throw new AppError('rate_limited', 'Сайт ограничил частоту запросов', {
      details: { status },
    });
  }
  fail('http_status', 'Сайт ответил ошибкой', { status });
}

/**
 * Проверить адрес целиком: строку и все IP, в которые она разрешается.
 *
 * @throws AppError `validation_error` — приватный или запрещённый адрес,
 * `external_service_error` — имя не разрешилось.
 */
export async function assertPublicTarget(rawUrl: string, dns: DnsResolver): Promise<URL> {
  const checked = checkPublicHttpUrl(rawUrl);
  if (!checked.ok) {
    throw new AppError('validation_error', 'Нельзя краулить этот адрес', {
      details: { reason: checked.reason },
    });
  }
  const url = checked.url;
  const host = url.hostname.replace(/^\[|\]$/g, '');

  let addresses: string[];
  try {
    addresses = await dns.lookup(host);
  } catch (cause) {
    const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    throw new AppError('external_service_error', 'Имя хоста не разрешилось', {
      details: { reason: 'dns_lookup_failed' },
      cause: reason,
    });
  }
  if (addresses.length === 0) {
    throw new AppError('external_service_error', 'Имя хоста не разрешилось', {
      details: { reason: 'no_addresses' },
    });
  }
  for (const address of addresses) {
    if (isPrivateHost(address)) {
      throw new AppError('validation_error', 'Нельзя краулить этот адрес', {
        details: { reason: 'private_address', resolved: address },
      });
    }
  }
  return url;
}

/** Объединяем отмену задачи и таймаут запроса. */
function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

function contentLength(headers: CrawlFetchResponse['headers']): number | undefined {
  const raw = headers.get('content-length');
  if (raw === null) {
    return undefined;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : undefined;
}

export interface FetchPublicPageOptions {
  readonly fetchImpl: CrawlFetch;
  readonly dns: DnsResolver;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly signal?: AbortSignal;
  readonly userAgent?: string;
}

export interface FetchedResource {
  /** Адрес после всех редиректов — по нему и строим `path` страницы. */
  readonly url: URL;
  readonly status: number;
  readonly body: string;
  /** Сколько редиректов пришлось пройти. */
  readonly hops: number;
  readonly bytes: number;
}

/**
 * Скачать страницу со всеми проверками безопасности.
 *
 * @throws AppError `validation_error` — приватный адрес на любом переходе;
 * `not_found` (404/410), `forbidden`, `rate_limited`, `external_service_error`.
 */
export async function fetchPublicPage(
  rawUrl: string,
  options: FetchPublicPageOptions,
): Promise<FetchedResource> {
  const timeoutMs = options.timeoutMs ?? CRAWL_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CRAWL_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? CRAWL_MAX_REDIRECTS;
  const headers: Record<string, string> = {
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    'user-agent': options.userAgent ?? CRAWL_USER_AGENT,
  };

  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await assertPublicTarget(current, options.dns);
    const init: CrawlFetchInit = {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: requestSignal(options.signal, timeoutMs),
    };

    let response: CrawlFetchResponse;
    try {
      response = await options.fetchImpl(target.toString(), init);
    } catch (cause) {
      if (options.signal?.aborted === true) {
        throw abortAppError();
      }
      const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
      throw new AppError('external_service_error', 'Сайт недоступен', {
        details: { reason: 'network' },
        cause: reason,
      });
    }

    const status = response.status;
    if (status >= 300 && status < 400) {
      const location = response.headers.get('location');
      if (location === null || location.trim() === '') {
        fail('redirect_without_location', 'Редирект без адреса', { status });
      }
      let next: URL;
      try {
        next = new URL(location.trim(), target);
      } catch {
        fail('redirect_malformed', 'Редирект на неразбираемый адрес', { status });
      }
      current = next.toString();
      continue;
    }

    if (status < 200 || status >= 300) {
      mapHttpStatus(status);
    }

    const contentType = response.headers.get('content-type');
    if (contentType !== null && contentType.trim() !== '' && !TEXT_CONTENT_RE.test(contentType)) {
      fail('unsupported_content_type', 'Это не HTML-страница', { contentType });
    }

    const declared = contentLength(response.headers);
    if (declared !== undefined && declared > maxBytes) {
      fail('too_large', 'Ответ больше допустимого размера', { bytes: declared, maxBytes });
    }

    const body = await response.text();
    const bytes = Buffer.byteLength(body, 'utf8');
    if (bytes > maxBytes) {
      fail('too_large', 'Ответ больше допустимого размера', { bytes, maxBytes });
    }

    return { url: target, status, body, hops: hop, bytes };
  }

  fail('too_many_redirects', 'Слишком длинная цепочка редиректов', { maxRedirects });
}
