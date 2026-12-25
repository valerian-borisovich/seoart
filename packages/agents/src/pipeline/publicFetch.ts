/**
 * Реальный HTTP-транспорт краулера на `node:http`/`node:https`.
 *
 * Подключается только к закреплённому `init.pin` через кастомный `lookup`:
 * имя хоста не резолвится повторно, поэтому адрес, к которому мы реально
 * ходим, — тот самый, что проверен `resolvePublicTarget` (`netGuard.ts`).
 * SNI и проверка сертификата при этом идут по исходному hostname из URL,
 * а не по IP. Тело отдаётся потоком (`Readable.toWeb`); `maxBytes` страхует
 * чтение на стороне вызывающего.
 *
 * Отдельный модуль: в `netGuard.ts` остаются проверки и цикл редиректов,
 * а транспортная часть живёт здесь.
 */

import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import type { CrawlFetch, CrawlFetchBody, CrawlFetchResponse } from './types';

export const defaultPublicFetch: CrawlFetch = (url, init) => {
  const pin = init.pin;
  if (pin === undefined) {
    return Promise.reject(
      new Error('defaultPublicFetch требует init.pin: адрес должен быть проверен до запроса'),
    );
  }

  return new Promise<CrawlFetchResponse>((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (cause) {
      reject(cause);
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;

    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === 'object' && options.all === true) {
        callback(null, [{ address: pin.address, family: pin.family }]);
        return;
      }
      callback(null, pin.address, pin.family);
    };

    const request = transport.request(
      parsed,
      { method: init.method, headers: init.headers, signal: init.signal, lookup },
      (res) => {
        resolve(toFetchResponse(res));
      },
    );
    request.on('error', reject);
    request.end();
  });
};

/** Node-поток ответа → структурный `CrawlFetchBody` (тот же reader, что у web ReadableStream). */
function toFetchBody(res: IncomingMessage): CrawlFetchBody {
  const webStream = Readable.toWeb(res);
  return {
    getReader() {
      const reader = webStream.getReader();
      return {
        async read(): Promise<{ done: boolean; value?: Uint8Array }> {
          const result = await reader.read();
          if (result.done) {
            return { done: true };
          }
          return { done: false, value: result.value as Uint8Array };
        },
        cancel(reason?: unknown): Promise<void> {
          return reader.cancel(reason);
        },
      };
    },
  };
}

function toFetchResponse(res: IncomingMessage): CrawlFetchResponse {
  const body = toFetchBody(res);
  return {
    status: res.statusCode ?? 0,
    headers: {
      get(name: string): string | null {
        const value = res.headers[name.toLowerCase()];
        if (value === undefined) {
          return null;
        }
        return Array.isArray(value) ? value.join(', ') : value;
      },
    },
    body,
    cancel: () => {
      res.destroy();
    },
    async text(): Promise<string> {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const result = await reader.read();
        if (result.done) {
          break;
        }
        if (result.value !== undefined) {
          chunks.push(result.value);
        }
      }
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}
