/**
 * Тесты `broken-links.ts` без сети: `fetchImpl` подменяется стабом.
 */

import { describe, expect, it } from 'vitest';

import { checkBrokenLinks } from './broken-links';
import { SafeFetchError, type SafeFetch } from './safe-fetch';

function fakeResponse(status: number): {
  status: number;
  ok: boolean;
  headers: { get: () => null };
  text: () => Promise<string>;
  json: () => Promise<null>;
} {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    text: () => Promise.resolve(''),
    json: () => Promise.resolve(null),
  };
}

describe('checkBrokenLinks', () => {
  it('HEAD 200 → ok', async () => {
    const fetchImpl: SafeFetch = async () => fakeResponse(200);
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([{ url: 'https://example.com/a', status: 200, ok: true }]);
  });

  it('HEAD 405 → повтор GET', async () => {
    const methods: string[] = [];
    const fetchImpl: SafeFetch = async (_url, init) => {
      methods.push(init?.method ?? 'GET');
      return fakeResponse(init?.method === 'GET' ? 200 : 405);
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(methods).toEqual(['HEAD', 'GET']);
    expect(results).toEqual([{ url: 'https://example.com/a', status: 200, ok: true }]);
  });

  it('3xx при исчерпании редиректов: ok true (status 302)', async () => {
    const fetchImpl: SafeFetch = async () => fakeResponse(302);
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([{ url: 'https://example.com/a', status: 302, ok: true }]);
  });

  it("SafeFetchError('timeout') → status -1, error 'timeout'", async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new SafeFetchError('timeout');
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([
      { url: 'https://example.com/a', status: -1, ok: false, error: 'timeout' },
    ]);
  });

  it("SafeFetchError('network') → error 'network'", async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new SafeFetchError('network');
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([
      { url: 'https://example.com/a', status: -1, ok: false, error: 'network' },
    ]);
  });

  it("SafeFetchError('blocked') → error 'blocked'", async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new SafeFetchError('blocked');
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([
      { url: 'https://example.com/a', status: -1, ok: false, error: 'blocked' },
    ]);
  });

  it('HEAD 403 → повтор GET', async () => {
    const methods: string[] = [];
    const fetchImpl: SafeFetch = async (_url, init) => {
      methods.push(init?.method ?? 'GET');
      return fakeResponse(init?.method === 'GET' ? 200 : 403);
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(methods).toEqual(['HEAD', 'GET']);
    expect(results).toEqual([{ url: 'https://example.com/a', status: 200, ok: true }]);
  });

  it('статус 500 → ok false без поля error', async () => {
    const fetchImpl: SafeFetch = async () => fakeResponse(500);
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([{ url: 'https://example.com/a', status: 500, ok: false }]);
  });

  it("SafeFetchError('invalid_url') → error 'blocked'", async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new SafeFetchError('invalid_url');
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([
      { url: 'https://example.com/a', status: -1, ok: false, error: 'blocked' },
    ]);
  });

  it('обычная Error → error network без утечки текста', async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new Error('секретный текст');
    };
    const results = await checkBrokenLinks(['https://example.com/a'], { fetchImpl });
    expect(results).toEqual([
      { url: 'https://example.com/a', status: -1, ok: false, error: 'network' },
    ]);
    expect(JSON.stringify(results)).not.toContain('секретный текст');
  });

  it('пустой список → []', async () => {
    expect(await checkBrokenLinks([])).toEqual([]);
  });
});
