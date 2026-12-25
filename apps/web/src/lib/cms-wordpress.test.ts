/**
 * Тесты `cms-wordpress.ts`. Без сети: fetch подменяется.
 *
 * Покрытия:
 *   1.  authorizationHeader — Bearer по умолчанию
 *   2.  authorizationHeader — Basic прокидывается как есть
 *   3.  buildPayload — фиксированный набор полей
 *   4.  validateSiteUrl — валидный https
 *   5.  validateSiteUrl — валидный http
 *   6.  validateSiteUrl — ftp:// отклонён
 *   7.  validateSiteUrl — localhost отклонён
 *   8.  validateSiteUrl — 127.0.0.1 отклонён
 *   9.  validateSiteUrl — пустая строка
 *  10.  publishToWordPress — успех 200, id + link
 *  11.  publishToWordPress — 401 → wp_auth
 *  12.  publishToWordPress — 500 → wp_http_500
 *  13.  publishToWordPress — таймаут (TimeoutError)
 *  14.  publishToWordPress — сеть (TypeError)
 *  15.  publishToWordPress — SSRF-отказ (siteUrl локальный)
 *  16.  publishToWordPress — Basic token в заголовке
 *  17.  publishToWordPress — slug/meta в payload
 *  18.  publishToWordPress — токен не в ответе
 */

import { describe, expect, it } from 'vitest';

import {
  authorizationHeader,
  buildPayload,
  publishToWordPress,
  validateSiteUrl,
  type ArticleData,
} from './cms-wordpress';

const ARTICLE: ArticleData = {
  slug: 'test-slug',
  title: 'Test Title',
  html: '<p>Hello</p>',
  metaDescription: 'A description',
};

// ── authorizationHeader ──────────────────────────────────────────────────────

describe('authorizationHeader', () => {
  it('Bearer по умолчанию', () => {
    expect(authorizationHeader('my-token')).toBe('Bearer my-token');
  });

  it('Basic прокидывается как есть', () => {
    expect(authorizationHeader('Basic dXNlcjpwYXNz')).toBe('Basic dXNlcjpwYXNz');
  });

  it('trim пробелы', () => {
    expect(authorizationHeader('  my-token  ')).toBe('Bearer my-token');
  });
});

// ── buildPayload ─────────────────────────────────────────────────────────────

describe('buildPayload', () => {
  it('фиксированный набор полей', () => {
    expect(buildPayload(ARTICLE)).toEqual({
      slug: 'test-slug',
      title: 'Test Title',
      content: '<p>Hello</p>',
      excerpt: 'A description',
      status: 'publish',
    });
  });
});

// ── validateSiteUrl ──────────────────────────────────────────────────────────

describe('validateSiteUrl', () => {
  it('валидный https', () => {
    expect(validateSiteUrl('https://example.com')).toBeNull();
  });

  it('валидный http', () => {
    expect(validateSiteUrl('http://example.com')).toBeNull();
  });

  it('ftp:// отклонён', () => {
    expect(validateSiteUrl('ftp://example.com')).toBe('url_scheme');
  });

  it('localhost отклонён', () => {
    expect(validateSiteUrl('https://localhost')).toBe('url_private_host');
  });

  it('127.0.0.1 отклонён', () => {
    expect(validateSiteUrl('http://127.0.0.1:8080')).toBe('url_private_host');
  });

  it('пустая строка', () => {
    expect(validateSiteUrl('')).toBe('url_length');
  });

  it('10.0.0.1 отклонён', () => {
    expect(validateSiteUrl('http://10.0.0.1')).toBe('url_private_host');
  });
});

// ── publishToWordPress ───────────────────────────────────────────────────────

describe('publishToWordPress', () => {
  it('успех 200 → remoteId + link', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ id: 42, link: 'https://wp.com/?p=42' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.remoteId).toBe(42);
      expect(result.link).toBe('https://wp.com/?p=42');
    }
  });

  it('401 → wp_auth', async () => {
    const mockFetch = (async () =>
      new Response('bad credentials', { status: 401 })) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('wp_auth');
    }
  });

  it('500 → wp_http_500', async () => {
    const mockFetch = (async () =>
      new Response('server error', { status: 500 })) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('wp_http_500');
    }
  });

  it('таймаут (TimeoutError)', async () => {
    const mockFetch = (async () => {
      throw new DOMException('timed out', 'TimeoutError');
    }) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('timeout');
    }
  });

  it('сеть (TypeError)', async () => {
    const mockFetch = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('network');
    }
  });

  it('SSRF-отказ (siteUrl локальный)', async () => {
    // fetch не должен быть вызван
    const mockFetch = (async () => {
      throw new Error('fetch should not be called');
    }) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://localhost', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('url_private_host');
    }
  });

  it('Basic token в заголовке', async () => {
    let capturedAuth = '';
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get('authorization') ?? '';
      return new Response(JSON.stringify({ id: 1, link: 'https://wp.com/?p=1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'Basic dXNlcjpwYXNz', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(capturedAuth).toBe('Basic dXNlcjpwYXNz');
  });

  it('slug/meta в payload', async () => {
    let capturedBody = '';
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      capturedBody = (init?.body as string) ?? '';
      return new Response(JSON.stringify({ id: 1, link: 'https://wp.com/?p=1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    const body = JSON.parse(capturedBody);
    expect(body.slug).toBe('test-slug');
    expect(body.title).toBe('Test Title');
    expect(body.content).toBe('<p>Hello</p>');
    expect(body.excerpt).toBe('A description');
    expect(body.status).toBe('publish');
  });

  it('редирект 302 — не следует: wp_http_302, один вызов fetchImpl', async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      return new Response('', { status: 302, headers: { location: 'https://other.example/x' } });
    }) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'tok', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    expect(calls).toBe(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('wp_http_302');
    }
  });

  it('токен не в ответе', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ id: 1, link: 'https://wp.com/?p=1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const result = await publishToWordPress(
      { siteUrl: 'https://myblog.com', token: 'SECRET-TOKEN-12345', article: ARTICLE },
      { fetchImpl: mockFetch },
    );

    const resultStr = JSON.stringify(result);
    expect(resultStr).not.toContain('SECRET-TOKEN-12345');
  });
});
