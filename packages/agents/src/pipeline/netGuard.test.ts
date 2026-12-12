import { describe, expect, it } from 'vitest';

import { AppError } from '@seoart/shared';
import { CRAWL_MAX_BYTES, assertPublicTarget, fetchPublicPage } from './netGuard';
import { stubDns, stubFetch } from './testSupport';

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
