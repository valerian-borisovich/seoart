/**
 * Проверка битых ссылок для инструмента `broken-link-checker`.
 *
 * HEAD с таймаутом 5 с через SSRF-безопасный `safeFetch`; 405/403 — GET.
 * Редиректы разрешены (`maxRedirects: 3`), но каждый переход заново
 * проходит DNS-проверку и закрепление IP, поэтому цепочка не ведёт в
 * приватную сеть. В `error` только короткие коды `SafeFetchError` —
 * сырой текст сетевой ошибки наружу не уходит.
 */

import { safeFetch, SafeFetchError, type SafeFetch } from './safe-fetch';

/** Результат проверки одной ссылки. */
export interface LinkCheckResult {
  readonly url: string;
  /** HTTP-статус или -1, если не дошли (таймаут/сбой сети/блокировка). */
  readonly status: number;
  readonly ok: boolean;
  readonly error?: 'timeout' | 'network' | 'blocked';
}

/** Сколько ждать ответа от удалённого сервера, мс. */
const TIMEOUT_MS = 5000;
/** Сколько редиректов следовать. */
const MAX_REDIRECTS = 3;
/** Лимит тела ответа (HEAD/GET — только статус нужен, тело обрезаем рано). */
const MAX_BYTES = 64 * 1024;

async function checkOne(doFetch: SafeFetch, url: string): Promise<LinkCheckResult> {
  try {
    let res = await doFetch(url, { method: 'HEAD', timeoutMs: TIMEOUT_MS, maxRedirects: MAX_REDIRECTS, maxBytes: MAX_BYTES });
    // HEAD может быть запрещён (405/403): тогда GET, один раз.
    if (res.status === 405 || res.status === 403) {
      res = await doFetch(url, { method: 'GET', timeoutMs: TIMEOUT_MS, maxRedirects: MAX_REDIRECTS, maxBytes: MAX_BYTES });
    }
    return { url, status: res.status, ok: res.status >= 200 && res.status < 400 };
  } catch (err) {
    if (err instanceof SafeFetchError) {
      return { url, status: -1, ok: false, error: err.code === 'invalid_url' ? 'blocked' : err.code };
    }
    return { url, status: -1, ok: false, error: 'network' };
  }
}

/** Проверить список URL параллельно. */
export async function checkBrokenLinks(
  urls: readonly string[],
  options: { readonly fetchImpl?: SafeFetch } = {},
): Promise<LinkCheckResult[]> {
  const doFetch = options.fetchImpl ?? safeFetch;
  return Promise.all(urls.map((url) => checkOne(doFetch, url)));
}
