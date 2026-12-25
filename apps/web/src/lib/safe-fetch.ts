/**
 * Единый SSRF-безопасный HTTP-клиент для серверного кода.
 *
 * Зачем не `fetch`: глобальный fetch резолвит DNS сам (двойной резолв — в
 * промежутке адрес может смениться), следует редиректам без повторной
 * проверки и не умеет закреплять IP. Здесь каждый запрос идёт по
 * проверенному пути:
 *
 *   1. `checkPublicHttpUrl` — синтаксическая проверка строки URL.
 *   2. `resolvePublicTarget` — DNS-резолв всех адресов, каждый проверяется
 *      через `isPrivateAddress`, один приватный среди прочих → отказ.
 *   3. Транспорт `node:http`/`node:https` с custom `lookup`, возвращающим
 *      только закреплённый IP (`pin`): второго DNS-резолва не будет.
 *   4. Редиректы обрабатываются вручную: каждый переход заново проходит
 *      шаги 1–2, `Location` с не-http схемой — отказ. Таймаут задаётся на
 *      всю цепочку (`AbortSignal.timeout`, создаётся до первого DNS-резолва
 *      и накрывает все резолвы), тело читается потоково с лимитом
 *      `maxBytes`: при превышении возвращаем префикс и `truncated: true`.
 *
 * Ошибки — только `SafeFetchError` с фиксированным `code` и коротким
 * сообщением: сырой `err.message` ни в лог, ни в ответ не попадает (в нём
 * могут быть детали DNS/IP и URL с credentials).
 */

import type { LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

import { checkPublicHttpUrl, isPrivateAddress } from './public-url';
import {
  DEFAULT_TIMEOUT_MS,
  SafeFetchError,
  type DnsAddress,
  type DnsResolve,
  type RawResponse,
  type SafeFetch,
  type SafeFetchDeps,
  type SafeFetchInit,
  type SafeResponse,
} from './safe-fetch-types';

export { DEFAULT_TIMEOUT_MS, SafeFetchError } from './safe-fetch-types';
export type {
  DnsAddress,
  DnsResolve,
  RawResponse,
  SafeFetch,
  SafeFetchDeps,
  SafeFetchErrorCode,
  SafeFetchInit,
  SafeResponse,
} from './safe-fetch-types';

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
  );
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * Резолвить хост и проверить ВСЕ адреса через `isPrivateAddress`.
 *
 * Для литерального IP тоже зовём `resolve` (если передан) — проверяем и
 * возвращаем его как pin; если `resolve` не задан, вернём сам IP без
 * обращения к сети. Пустой список адресов → `blocked` (fail-closed).
 */
export async function resolvePublicTarget(
  rawUrl: string,
  resolve: DnsResolve = defaultResolve,
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  const check = checkPublicHttpUrl(rawUrl);
  if (!check.ok) {
    // Приватный литерал — заблокирован, а не «невалиден»: DNS-проверка
    // потом ловит те же адреса у доменов, единый код упрощает потребителей.
    throw new SafeFetchError(check.reason === 'private_address' ? 'blocked' : 'invalid_url');
  }
  const { url } = check;
  const host = url.hostname;
  if (isIP(host) !== 0) {
    if (isPrivateAddress(host)) {
      throw new SafeFetchError('blocked');
    }
    return { url, address: host, family: isIP(host) === 6 ? 6 : 4 };
  }
  let addresses: readonly LookupAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new SafeFetchError('network');
  }
  if (addresses.length === 0) {
    throw new SafeFetchError('blocked');
  }
  for (const entry of addresses) {
    if (isPrivateAddress(entry.address)) {
      throw new SafeFetchError('blocked');
    }
  }
  const first = addresses[0] as LookupAddress;
  return { url, address: first.address, family: first.family === 6 ? 6 : 4 };
}

async function defaultResolve(hostname: string): Promise<readonly LookupAddress[]> {
  return dnsLookup(hostname, { all: true });
}

/**
 * Дефолтный транспорт: `node:http`/`node:https` с `lookup`, возвращающим
 * только закреплённый `pin`. SNI и проверка сертификата идут по
 * `hostname` (`servername`), а не по IP.
 *
 * Экспортируется (`nodeHttpRequest`) только для тестов реального транспорта
 * против локального сервера — приватность адресов проверяет
 * `resolvePublicTarget`, транспорт лишь подключается к переданному `pin`.
 */
export async function nodeHttpRequest(
  url: URL,
  opts: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly pin: DnsAddress;
    readonly signal: AbortSignal;
    readonly maxBytes: number;
  },
): Promise<RawResponse> {
  const transport = url.protocol === 'https:' ? https : http;
  // `options` приходит как `number` или `{ all: true }`, колбэк — в двух
  // формах: `(err, address, family)` и `(err, [{ address, family }])`.
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (
      options !== null &&
      typeof options === 'object' &&
      (options as { all?: unknown }).all === true
    ) {
      callback(null, [{ address: opts.pin.address, family: opts.pin.family }]);
      return;
    }
    callback(null, opts.pin.address, opts.pin.family);
  };

  const options: http.RequestOptions & { servername?: string } = {
    protocol: url.protocol,
    hostname: url.hostname,
    path: `${url.pathname}${url.search}`,
    method: opts.method,
    headers: opts.headers,
    lookup,
  };
  if (url.port !== '') {
    options.port = Number(url.port);
  }
  if (url.protocol === 'https:') {
    options.servername = url.hostname;
  }

  return new Promise<RawResponse>((resolvePromise, reject) => {
    // Однократное решение: после усечения мы резолвим сразу, а `destroy()`
    // гарантированно породит ещё `error`/закрытия — их игнорируем.
    let settled = false;
    const rejectOnce = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    };
    const req = transport.request(options,
      (response) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          resolvePromise({
            status: response.statusCode ?? 0,
            headers: Object.fromEntries(
              Object.entries(response.headers).map(([k, v]) => [
                k,
                Array.isArray(v) ? v.join(', ') : (v ?? ''),
              ]),
            ),
            body: Buffer.concat(chunks).toString('utf8'),
            truncated,
            destroy: () => response.destroy(),
          });
        };
        response.on('data', (chunk: Buffer) => {
          if (settled) {
            return;
          }
          const room = opts.maxBytes - total;
          if (chunk.length > room) {
            truncated = true;
            if (room > 0) {
              chunks.push(chunk.subarray(0, room));
            }
            // Превышение лимита — префикс ровно до `maxBytes`, режем
            // соединение и резолвим сразу: нормального `end` не будет.
            response.destroy();
            finish();
            return;
          }
          total += chunk.length;
          chunks.push(chunk);
        });
        response.on('error', rejectOnce);
        response.on('end', finish);
      },
    );
    req.on('error', rejectOnce);
    // Таймаут через сигнал: прерываем запрос целиком.
    const onAbort = () => req.destroy(new DOMException('The operation timed out', 'TimeoutError'));
    if (opts.signal.aborted) {
      req.destroy(new DOMException('The operation timed out', 'TimeoutError'));
    } else {
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('close', () => opts.signal.removeEventListener('abort', onAbort));
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

function toSafeResponse(raw: RawResponse): SafeResponse {
  return {
    status: raw.status,
    ok: raw.status >= 200 && raw.status < 300,
    headers: {
      get: (name: string) => {
        const key = Object.keys(raw.headers).find((k) => k.toLowerCase() === name.toLowerCase());
        return key === undefined ? null : (raw.headers[key] ?? null);
      },
    },
    text: () => Promise.resolve(raw.body),
    json: () => {
      try {
        return Promise.resolve(JSON.parse(raw.body) as unknown);
      } catch {
        return Promise.reject(new SyntaxError('response body is not JSON'));
      }
    },
  };
}

function redirectAllowsChange(status: number, method: string): boolean {
  if (status === 303) {
    return method !== 'GET' && method !== 'HEAD';
  }
  if (status === 301 || status === 302) {
    return method === 'POST';
  }
  return false;
}

/**
 * Ожидание `promise` внутри общего бюджета цепочки: истечение сигнала →
 * `SafeFetchError('timeout')`, исход промиса (resolve/reject) проходит как
 * есть. Слушатель снимается в `finally`; позднее отклонение `promise`
 * «гасится» участием в `Promise.race` и не становится unhandled rejection.
 */
function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new SafeFetchError('timeout'));
  }
  let removeListener: () => void = () => undefined;
  const abortPromise = new Promise<never>((_resolve, rejectAbort) => {
    const onAbort = () => rejectAbort(new SafeFetchError('timeout'));
    signal.addEventListener('abort', onAbort, { once: true });
    removeListener = () => signal.removeEventListener('abort', onAbort);
  });
  return Promise.race([promise, abortPromise]).finally(removeListener);
}

/**
 * Запрос с повторной проверкой на каждом редиректе. При исчерпании
 * бюджета редиректов возвращается последний 3xx как есть.
 */
async function fetchWithRedirects(
  rawUrl: string,
  init: SafeFetchInit,
  deps: Required<Pick<SafeFetchDeps, 'resolve' | 'request'>>,
): Promise<SafeResponse> {
  const maxRedirects = init.maxRedirects ?? 0;
  const maxBytes = init.maxBytes ?? 1024 * 1024;
  // Сигнал создаётся ДО первого резолва и накрывает всю цепочку, включая
  // DNS: зависший резолвер обязан дать `timeout`, а не вечно висящий запрос.
  const signal = AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let current: { url: URL; address: string; family: 4 | 6 };
  try {
    current = await raceWithAbort(resolvePublicTarget(rawUrl, deps.resolve), signal);
  } catch (err) {
    if (err instanceof SafeFetchError) {
      throw err;
    }
    throw new SafeFetchError('network');
  }

  let method = (init.method ?? 'GET').toUpperCase();
  let body = init.body;
  let redirects = 0;
  for (;;) {
    const headers: Record<string, string> = { ...init.headers };
    if (body !== undefined) {
      headers['content-length'] = String(Buffer.byteLength(body, 'utf8'));
    }
    let raw: RawResponse;
    try {
      raw = await deps.request(current.url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        pin: { address: current.address, family: current.family },
        signal,
        maxBytes,
      });
    } catch (err) {
      // Если бюджет уже истёк, любая ошибка транспорта — это `timeout`:
      // обрыв сокета «по таймауту» не должен выглядеть как `network`.
      if (isAbortError(err) || signal.aborted) {
        throw new SafeFetchError('timeout');
      }
      throw new SafeFetchError('network');
    }

    const location = REDIRECT_STATUSES.has(raw.status)
      ? (Object.entries(raw.headers).find(([k]) => k.toLowerCase() === 'location')?.[1] ?? null)
      : null;
    if (location === null || redirects >= maxRedirects) {
      return toSafeResponse(raw);
    }
    let nextUrl: URL;
    try {
      nextUrl = new URL(location, current.url);
    } catch {
      throw new SafeFetchError('invalid_url');
    }
    const check = checkPublicHttpUrl(nextUrl.toString());
    if (!check.ok) {
      throw new SafeFetchError(check.reason === 'unsupported_scheme' ? 'invalid_url' : 'blocked');
    }
    if (redirectAllowsChange(raw.status, method)) {
      method = 'GET';
      body = undefined;
    }
    current = await raceWithAbort(resolvePublicTarget(nextUrl.toString(), deps.resolve), signal);
    redirects += 1;
  }
}

/** Создать `safeFetch` с подменяемыми DNS и транспортом (для тестов). */
export function createSafeFetch(deps: SafeFetchDeps = {}): SafeFetch {
  const resolve = deps.resolve ?? defaultResolve;
  const request = deps.request ?? nodeHttpRequest;
  return (rawUrl, init = {}) => fetchWithRedirects(rawUrl, init, { resolve, request });
}

/** Готовый клиент с реальным DNS и транспортом. */
export const safeFetch: SafeFetch = createSafeFetch();
