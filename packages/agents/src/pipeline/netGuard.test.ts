import { describe, expect, it } from 'vitest';

import { AppError } from '@seoart/shared';
import {
  CRAWL_MAX_BYTES,
  assertPublicTarget,
  defaultPublicFetch,
  fetchPublicPage,
  resolvePublicTarget,
} from './netGuard';
import { stubDns, stubFetch } from './testSupport';
import type { CrawlFetchInit, CrawlFetchResponse, DnsResolver } from './types';

/**
 * SSRF-защита краулера. Тестируется без сети: HTTP и DNS подставлены, а
 * проверяется ровно то, что должно проверяться перед каждым запросом, —
 * в том числе на каждом редиректе.
 */

async function captureError(call: () => Promise<unknown>): Promise<AppError> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('Ожидали AppError, но вызов завершился успешно');
}

function reasonOf(error: AppError): string {
  return String((error.details as { readonly reason?: unknown } | undefined)?.reason ?? '');
}

interface StreamingStub {
  readonly response: CrawlFetchResponse;
  readonly textCalled: { value: boolean };
  readonly cancelCalled: { value: boolean };
  readonly readerCancellations: { value: number };
}

/** Ответ с потоковым `body`: отдаёт переданные чанки по одному. */
function streamingResponse(chunks: readonly Uint8Array[], status = 200): StreamingStub {
  const textCalled = { value: false };
  const cancelCalled = { value: false };
  const readerCancellations = { value: 0 };
  let cursor = 0;
  const response: CrawlFetchResponse = {
    status,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => {
          const value = chunks[cursor];
          cursor += 1;
          return value === undefined ? { done: true } : { done: false, value };
        },
        cancel: async () => {
          readerCancellations.value += 1;
        },
      }),
    },
    cancel: () => {
      cancelCalled.value = true;
    },
    text: async () => {
      textCalled.value = true;
      return '';
    },
  };
  return { response, textCalled, cancelCalled, readerCancellations };
}

describe('assertPublicTarget', () => {
  it('отклоняет приватный адрес, не обращаясь к DNS', async () => {
    const dns = stubDns({});
    const error = await captureError(() => assertPublicTarget('http://127.0.0.1/admin', dns));

    expect(error.code).toBe('validation_error');
    expect(reasonOf(error)).toBe('private_address');
    expect(dns.lookups).toEqual([]);
  });

  it('отклоняет служебные имена и чужие схемы', async () => {
    expect((await captureError(() => assertPublicTarget('http://localhost:9200/', stubDns({})))).code).toBe(
      'validation_error',
    );
    const scheme = await captureError(() => assertPublicTarget('file:///etc/passwd', stubDns({})));
    expect(reasonOf(scheme)).toBe('unsupported_scheme');
  });

  it('ловит имя, которое резолвится в адрес метаданных облака', async () => {
    const dns = stubDns({ 'evil.example': ['93.184.216.34', '169.254.169.254'] });
    const error = await captureError(() => assertPublicTarget('https://evil.example/', dns));

    expect(error.code).toBe('validation_error');
    expect(reasonOf(error)).toBe('private_address');
    expect(dns.lookups).toEqual(['evil.example']);
  });

  it('публичный адрес проходит и возвращается разобранным', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const url = await assertPublicTarget('https://mola.example/about', dns);

    expect(url.pathname).toBe('/about');
    expect(dns.lookups).toEqual(['mola.example']);
  });

  it('имя, которое не разрешилось, — ошибка провайдера, а не отказ', async () => {
    const error = await captureError(() => assertPublicTarget('https://gone.example/', stubDns({})));
    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('no_addresses');
  });
});

describe('resolvePublicTarget', () => {
  it('закрепляет первый проверенный адрес и определяет family', async () => {
    const dns = stubDns({
      'mola.example': ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    });

    const resolved = await resolvePublicTarget('https://mola.example/about', dns);

    expect(resolved.address).toBe('93.184.216.34');
    expect(resolved.family).toBe(4);
    expect(resolved.url.pathname).toBe('/about');
    expect(dns.lookups).toEqual(['mola.example']);
  });

  it('IPv6-адрес закрепляется с family 6', async () => {
    const dns = stubDns({ 'mola.example': ['2606:2800:220:1:248:1893:25c8:1946'] });

    const resolved = await resolvePublicTarget('https://mola.example/', dns);

    expect(resolved).toMatchObject({
      address: '2606:2800:220:1:248:1893:25c8:1946',
      family: 6,
    });
  });

  it('DNS-ответ, который не IP, — ошибка провайдера', async () => {
    const error = await captureError(() =>
      resolvePublicTarget('https://mola.example/', stubDns({ 'mola.example': ['не-адрес'] })),
    );

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('invalid_address');
  });

  it('пустой список адресов от DNS — ошибка провайдера, а не отказ', async () => {
    const dns = stubDns({});

    const error = await captureError(() => resolvePublicTarget('https://mola.example/', dns));

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('no_addresses');
    expect(dns.lookups).toEqual(['mola.example']);
  });

  it('исключение из DNS — dns_lookup_failed, а не приватный адрес', async () => {
    const dns = {
      async lookup(): Promise<string[]> {
        throw new Error('DNS down');
      },
    } satisfies DnsResolver;

    const error = await captureError(() => resolvePublicTarget('https://mola.example/', dns));

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('dns_lookup_failed');
  });
});

describe('fetchPublicPage', () => {
  const html = '<html><head><title>Главная</title></head><body>Текст</body></html>';

  it('скачивает страницу и проверяет DNS каждого хоста', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const fetchImpl = stubFetch([{ url: 'https://mola.example/', body: html }]);

    const resource = await fetchPublicPage('https://mola.example/', { fetchImpl, dns });

    expect(resource.status).toBe(200);
    expect(resource.body).toContain('Текст');
    expect(resource.hops).toBe(0);
    expect(resource.bytes).toBe(Buffer.byteLength(html, 'utf8'));
  });

  it('идёт по редиректу вручную и проверяет каждый переход', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'], 'www.mola.example': ['93.184.216.34'] });
    const fetchImpl = stubFetch([
      { url: 'https://mola.example/', redirectTo: 'https://www.mola.example/' },
      { url: 'https://www.mola.example/', body: html },
    ]);

    const resource = await fetchPublicPage('https://mola.example/', { fetchImpl, dns });

    expect(resource.hops).toBe(1);
    expect(resource.url.toString()).toBe('https://www.mola.example/');
    expect(fetchImpl.requested).toEqual(['https://mola.example/', 'https://www.mola.example/']);
    expect(dns.lookups).toEqual(['mola.example', 'www.mola.example']);
  });

  it('обрывает редирект во внутреннюю сеть, не сделав второго запроса', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const fetchImpl = stubFetch([
      { url: 'https://mola.example/', redirectTo: 'http://169.254.169.254/latest/meta-data/' },
    ]);

    const error = await captureError(() => fetchPublicPage('https://mola.example/', { fetchImpl, dns }));

    expect(error.code).toBe('validation_error');
    expect(reasonOf(error)).toBe('private_address');
    expect(fetchImpl.requested).toEqual(['https://mola.example/']);
  });

  it('замкнутую цепочку редиректов прекращает по лимиту', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const fetchImpl = stubFetch([{ url: 'https://mola.example/', redirectTo: 'https://mola.example/' }]);

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl, dns, maxRedirects: 2 }),
    );

    expect(reasonOf(error)).toBe('too_many_redirects');
    expect(fetchImpl.requested).toHaveLength(3);
  });

  it('не читает ответ больше лимита: сначала заголовок, потом тело', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const byHeader = stubFetch([
      {
        url: 'https://mola.example/',
        body: 'мало',
        headers: { 'content-length': String(CRAWL_MAX_BYTES + 1) },
      },
    ]);
    const headerError = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl: byHeader, dns }),
    );
    expect(reasonOf(headerError)).toBe('too_large');

    const byBody = stubFetch([{ url: 'https://mola.example/', body: 'a'.repeat(5000) }]);
    const bodyError = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl: byBody, dns, maxBytes: 1024 }),
    );
    expect(reasonOf(bodyError)).toBe('too_large');
  });

  it('закрепляет проверенный IP в init.pin, чтобы транспорт не резолвил имя заново', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const fetchImpl = stubFetch([{ url: 'https://mola.example/', body: html }]);

    await fetchPublicPage('https://mola.example/', { fetchImpl, dns });

    expect(fetchImpl.inits).toHaveLength(1);
    expect(fetchImpl.inits[0]?.pin).toEqual({ address: '93.184.216.34', family: 4 });
    expect(fetchImpl.inits[0]?.maxBytes).toBe(CRAWL_MAX_BYTES);
  });

  it('на каждом редиректе закрепляет свой проверенный адрес', async () => {
    const dns = stubDns({
      'mola.example': ['93.184.216.34'],
      'www.mola.example': ['2606:2800:220:1:248:1893:25c8:1946'],
    });
    const fetchImpl = stubFetch([
      { url: 'https://mola.example/', redirectTo: 'https://www.mola.example/' },
      { url: 'https://www.mola.example/', body: html },
    ]);

    await fetchPublicPage('https://mola.example/', { fetchImpl, dns });

    expect(fetchImpl.inits).toHaveLength(2);
    expect(fetchImpl.inits[0]?.pin).toEqual({ address: '93.184.216.34', family: 4 });
    expect(fetchImpl.inits[1]?.pin).toEqual({
      address: '2606:2800:220:1:248:1893:25c8:1946',
      family: 6,
    });
  });

  it('редирект на хост, разрешающийся во внутреннюю сеть, блокируется без второго запроса', async () => {
    const dns = stubDns({
      'mola.example': ['93.184.216.34'],
      'internal.example': ['10.0.0.5'],
    });
    const fetchImpl = stubFetch([
      { url: 'https://mola.example/', redirectTo: 'https://internal.example/admin' },
    ]);

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl, dns }),
    );

    expect(error.code).toBe('validation_error');
    expect(reasonOf(error)).toBe('private_address');
    expect(fetchImpl.requested).toEqual(['https://mola.example/']);
  });

  it('обрывает потоковое чтение при превышении лимита, не вызывая text()', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const chunk = new Uint8Array(600);
    const stub = streamingResponse([chunk, chunk, chunk]);

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', {
        fetchImpl: async () => stub.response,
        dns,
        maxBytes: 1024,
      }),
    );

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('too_large');
    expect(stub.textCalled.value).toBe(false);
    expect(stub.cancelCalled.value).toBe(true);
    expect(stub.readerCancellations.value).toBeGreaterThan(0);
  });

  it('читает поток внутри лимита и склеивает чанки', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const encoder = new TextEncoder();
    const stub = streamingResponse([
      encoder.encode('Привет, '),
      encoder.encode('мир'),
    ]);

    const resource = await fetchPublicPage('https://mola.example/', {
      fetchImpl: async () => stub.response,
      dns,
      maxBytes: 1024,
    });

    expect(resource.body).toBe('Привет, мир');
    expect(resource.bytes).toBe(Buffer.byteLength('Привет, мир', 'utf8'));
    expect(stub.textCalled.value).toBe(false);
  });

  it('отменённая задача обрывает запрос: internal_error с aborted', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const controller = new AbortController();
    controller.abort();
    const inits: CrawlFetchInit[] = [];
    const fetchImpl = async (_url: string, init: CrawlFetchInit): Promise<CrawlFetchResponse> => {
      inits.push(init);
      throw new Error('aborted');
    };

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl, dns, signal: controller.signal }),
    );

    expect(error.code).toBe('internal_error');
    expect(reasonOf(error)).toBe('aborted');
    expect(inits).toHaveLength(1);
    expect(inits[0]?.signal?.aborted).toBe(true);
  });

  it('сорванный поток тела — network, без попытки прочитать через text()', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const textCalled = { value: false };
    const response: CrawlFetchResponse = {
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            throw new Error('socket hang up');
          },
          cancel: async () => {},
        }),
      },
      text: async () => {
        textCalled.value = true;
        return '';
      },
    };

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', {
        fetchImpl: async () => response,
        dns,
        maxBytes: 1024,
      }),
    );

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('network');
    expect(textCalled.value).toBe(false);
  });

  it('отмена прямо во время чтения тела — aborted, а не network', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const controller = new AbortController();
    const response: CrawlFetchResponse = {
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            controller.abort();
            throw new Error('socket hang up');
          },
          cancel: async () => {},
        }),
      },
      text: async () => '',
    };

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', {
        fetchImpl: async () => response,
        dns,
        signal: controller.signal,
      }),
    );

    expect(error.code).toBe('internal_error');
    expect(reasonOf(error)).toBe('aborted');
  });

  it('без потока тела читает text(), и её ошибка — тоже network', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const response: CrawlFetchResponse = {
      status: 200,
      headers: { get: () => null },
      text: async () => {
        throw new Error('socket reset');
      },
    };

    const error = await captureError(() =>
      fetchPublicPage('https://mola.example/', { fetchImpl: async () => response, dns }),
    );

    expect(error.code).toBe('external_service_error');
    expect(reasonOf(error)).toBe('network');
  });

  it('404 — это not_found, чужой content-type — отказ разбирать', async () => {
    const dns = stubDns({ 'mola.example': ['93.184.216.34'] });
    const notFound = await captureError(() =>
      fetchPublicPage('https://mola.example/nope', { fetchImpl: stubFetch([]), dns }),
    );
    expect(notFound.code).toBe('not_found');

    const pdf = stubFetch([
      { url: 'https://mola.example/manual', body: '%PDF-1.7', headers: { 'content-type': 'application/pdf' } },
    ]);
    const typeError = await captureError(() => fetchPublicPage('https://mola.example/manual', { fetchImpl: pdf, dns }));
    expect(reasonOf(typeError)).toBe('unsupported_content_type');
  });
});

describe('defaultPublicFetch', () => {
  it('без закреплённого адреса отказывается: ему нечего закреплять', async () => {
    await expect(
      defaultPublicFetch('https://mola.example/', { method: 'GET', headers: {}, redirect: 'manual' }),
    ).rejects.toThrow(/init\.pin/);
  });
});
