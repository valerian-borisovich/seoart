/**
 * Тесты `safe-fetch.ts` без внешней сети: DNS и транспорт подменяются
 * через `createSafeFetch(deps)`. Тесты реального транспорта
 * (`nodeHttpRequest` против локального `node:http`-сервера на 127.0.0.1) —
 * в `safe-fetch-transport.test.ts`.
 */

import type { LookupAddress } from 'node:dns';

import { describe, expect, it, vi } from 'vitest';

import {
  createSafeFetch,
  resolvePublicTarget,
  safeFetch,
  SafeFetchError,
  type DnsAddress,
  type RawResponse,
  type SafeFetchDeps,
} from './safe-fetch';

function raw(status: number, headers: Record<string, string> = {}, body = ''): RawResponse {
  return { status, headers, body, truncated: false, destroy: () => undefined };
}

type Call = {
  url: string;
  method: string;
  body: string | undefined;
  pin: DnsAddress;
};

function makeDeps(
  addressesByHost: Record<string, Array<{ address: string; family: 4 | 6 }>>,
  responses: RawResponse[],
  extra?: Partial<SafeFetchDeps>,
): { deps: SafeFetchDeps; calls: Call[] } {
  const calls: Call[] = [];
  const resolve: SafeFetchDeps['resolve'] = async (hostname) => {
    const list = addressesByHost[hostname];
    if (list === undefined) {
      return [];
    }
    return list.map((a) => ({ address: a.address, family: a.family, ttl: 60 }));
  };
  const request: NonNullable<SafeFetchDeps['request']> = async (url, opts) => {
    calls.push({ url: url.toString(), method: opts.method, body: opts.body, pin: opts.pin });
    return responses.shift() ?? raw(200);
  };
  return { deps: { resolve, request, ...extra }, calls };
}

const PUBLIC_V4 = [{ address: '93.184.216.34', family: 4 as const }];

describe('resolvePublicTarget', () => {
  it('выбирает первый адрес', async () => {
    const target = await resolvePublicTarget('https://example.com/', async () => [
      { address: '93.184.216.34', family: 4, ttl: 60 },
      { address: '93.184.216.35', family: 4, ttl: 60 },
    ]);
    expect(target.address).toBe('93.184.216.34');
    expect(target.family).toBe(4);
  });

  it('приватный адрес в смешанном ответе → blocked', async () => {
    const attempt = resolvePublicTarget('https://example.com/', async () => [
      { address: '93.184.216.34', family: 4, ttl: 60 },
      { address: '192.168.1.5', family: 4, ttl: 60 },
    ]);
    await expect(attempt).rejects.toMatchObject({ name: 'SafeFetchError', code: 'blocked' });
  });

  it('пустой ответ DNS → blocked', async () => {
    const attempt = resolvePublicTarget('https://example.com/', async () => []);
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
  });

  it('ошибка DNS → network', async () => {
    const attempt = resolvePublicTarget('https://example.com/', async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    await expect(attempt).rejects.toMatchObject({ code: 'network' });
  });
});

describe('safeFetch (через подменённые deps)', () => {
  it('pin из резолва передаётся в транспорт', async () => {
    const { deps, calls } = makeDeps({ 'example.com': PUBLIC_V4 }, [raw(200)]);
    const res = await createSafeFetch(deps)('https://example.com/');
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.pin).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('хост, резолвящийся в 127.0.0.1 → blocked, транспорт не вызван', async () => {
    const { deps, calls } = makeDeps({ evil: [{ address: '127.0.0.1', family: 4 }] }, [raw(200)]);
    const attempt = createSafeFetch(deps)('http://evil/');
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
    expect(calls).toHaveLength(0);
  });

  it('хост, резолвящийся в 192.168.1.5 → blocked', async () => {
    const { deps, calls } = makeDeps({ evil: [{ address: '192.168.1.5', family: 4 }] }, [raw(200)]);
    const attempt = createSafeFetch(deps)('http://evil/');
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
    expect(calls).toHaveLength(0);
  });

  it('хост, резолвящийся в ::ffff:10.0.0.1 → blocked', async () => {
    const { deps, calls } = makeDeps({ evil: [{ address: '::ffff:10.0.0.1', family: 6 }] }, [raw(200)]);
    const attempt = createSafeFetch(deps)('http://evil/');
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
    expect(calls).toHaveLength(0);
  });

  it('maxRedirects: 0 — 302 возвращается как есть', async () => {
    const { deps, calls } = makeDeps({ 'example.com': PUBLIC_V4 }, [
      raw(302, { location: 'http://example.com/landing' }),
    ]);
    const res = await createSafeFetch(deps)('http://example.com/');
    expect(res.status).toBe(302);
    expect(calls).toHaveLength(1);
  });

  it('maxRedirects: 2 — каждый переход резолвится заново и pin свой', async () => {
    const resolve = vi.fn(async (hostname: string) => {
      if (hostname === 'a.example') {
        return [{ address: '93.184.216.34', family: 4, ttl: 60 }];
      }
      return [{ address: '93.184.216.35', family: 4, ttl: 60 }];
    });
    const { deps, calls } = makeDeps({}, [
      raw(302, { location: 'http://b.example/next' }),
      raw(200),
    ], { resolve });
    const res = await createSafeFetch(deps)('http://a.example/', { maxRedirects: 2 });
    expect(res.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.pin.address).toBe('93.184.216.34');
    expect(calls[1]?.pin.address).toBe('93.184.216.35');
  });

  it('редирект на приватный адрес → blocked', async () => {
    const { deps } = makeDeps(
      { 'example.com': PUBLIC_V4, evil: [{ address: '127.0.0.1', family: 4 }] },
      [raw(302, { location: 'http://evil/' }), raw(200)],
    );
    const attempt = createSafeFetch(deps)('http://example.com/', { maxRedirects: 3 });
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
  });

  it('Location javascript:... → invalid_url', async () => {
    const { deps } = makeDeps({ 'example.com': PUBLIC_V4 }, [
      raw(302, { location: 'javascript:alert(1)' }),
    ]);
    const attempt = createSafeFetch(deps)('http://example.com/', { maxRedirects: 2 });
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_url' });
  });

  it('303: POST превращается в GET без body', async () => {
    const { deps, calls } = makeDeps({ 'example.com': PUBLIC_V4 }, [
      raw(303, { location: '/done' }),
      raw(200),
    ]);
    const res = await createSafeFetch(deps)('http://example.com/post', {
      method: 'POST',
      body: 'payload',
      maxRedirects: 2,
    });
    expect(res.status).toBe(200);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[1]?.method).toBe('GET');
    expect(calls[1]?.body).toBeUndefined();
  });

  it('ftp:// → invalid_url', async () => {
    const { deps, calls } = makeDeps({}, []);
    const attempt = createSafeFetch(deps)('ftp://example.com/file');
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_url' });
    expect(calls).toHaveLength(0);
  });

  it('URL с логином → invalid_url', async () => {
    const { deps, calls } = makeDeps({}, []);
    const attempt = createSafeFetch(deps)('http://user:pass@example.com/');
    await expect(attempt).rejects.toMatchObject({ code: 'invalid_url' });
    expect(calls).toHaveLength(0);
  });

  it('TimeoutError транспорта → SafeFetchError timeout', async () => {
    const request: NonNullable<SafeFetchDeps['request']> = async () => {
      throw new DOMException('timed out', 'TimeoutError');
    };
    const { deps } = makeDeps({ 'example.com': PUBLIC_V4 }, [], { request });
    const attempt = createSafeFetch(deps)('https://example.com/');
    await expect(attempt).rejects.toBeInstanceOf(SafeFetchError);
    await expect(createSafeFetch(deps)('https://example.com/')).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('сетевая ошибка транспорта → network без сырого текста', async () => {
    const request: NonNullable<SafeFetchDeps['request']> = async () => {
      throw new TypeError('fetch failed — ECONNREFUSED 127.0.0.1:443');
    };
    const { deps } = makeDeps({ 'example.com': PUBLIC_V4 }, [], { request });
    const attempt = createSafeFetch(deps)('https://example.com/');
    await expect(attempt).rejects.toMatchObject({ code: 'network' });
    try {
      await createSafeFetch(deps)('https://example.com/');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SafeFetchError);
      expect((err as Error).message).not.toContain('ECONNREFUSED');
    }
  });

  it('зависший DNS-резолв → timeout: timeoutMs накрывает первый резолв', async () => {
    const request = vi.fn<NonNullable<SafeFetchDeps['request']>>(async () => raw(200));
    const resolve: SafeFetchDeps['resolve'] = () => new Promise<LookupAddress[]>(() => undefined);
    const attempt = createSafeFetch({ resolve, request })('https://example.com/', {
      timeoutMs: 30,
    });
    await expect(attempt).rejects.toBeInstanceOf(SafeFetchError);
    await expect(attempt).rejects.toMatchObject({ code: 'timeout' });
    expect(request).not.toHaveBeenCalled();
  });

  it('зависший резолв на редиректе → timeout: таймаут накрывает и второй резолв', async () => {
    const resolve = vi.fn<NonNullable<SafeFetchDeps['resolve']>>(async (hostname) => {
      if (hostname === 'a.example') {
        return [{ address: '93.184.216.34', family: 4, ttl: 60 }];
      }
      return new Promise<LookupAddress[]>(() => undefined);
    });
    const { deps, calls } = makeDeps({}, [raw(302, { location: 'http://b.example/next' })], {
      resolve,
    });
    const attempt = createSafeFetch(deps)('http://a.example/', {
      maxRedirects: 2,
      timeoutMs: 30,
    });
    await expect(attempt).rejects.toMatchObject({ code: 'timeout' });
    expect(calls).toHaveLength(1);
  });

  it('ошибка транспорта после истечения сигнала → timeout, а не network', async () => {
    const request: NonNullable<SafeFetchDeps['request']> = (_url, opts) =>
      new Promise<RawResponse>((_resolve, reject) => {
        opts.signal.addEventListener(
          'abort',
          () => reject(new Error('socket hang up — underlying socket closed')),
          { once: true },
        );
      });
    const { deps } = makeDeps({ 'example.com': PUBLIC_V4 }, [], { request });
    const attempt = createSafeFetch(deps)('https://example.com/', { timeoutMs: 20 });
    await expect(attempt).rejects.toMatchObject({ code: 'timeout' });
  });

  it('SafeResponse: ok, headers.get регистронезависимо, text/json из тела', async () => {
    const { deps } = makeDeps({ 'example.com': PUBLIC_V4 }, [
      raw(200, { 'Content-Type': 'application/json' }, '{"a":1}'),
    ]);
    const res = await createSafeFetch(deps)('http://example.com/');
    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toBe('application/json');
    await expect(res.text()).resolves.toBe('{"a":1}');
    await expect(res.json()).resolves.toEqual({ a: 1 });
  });
});

describe('safeFetch (дефолтный клиент)', () => {
  it('http://127.0.0.1:1/ → blocked до сети', async () => {
    const attempt = safeFetch('http://127.0.0.1:1/');
    await expect(attempt).rejects.toMatchObject({ code: 'blocked' });
  });
});
