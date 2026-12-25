/**
 * Тесты GET /api/v1/articles: разбор пагинации (чистая функция, была и раньше)
 * плюс лимит по ключу и верхняя граница `page` — пункт 6.3.
 *
 * Postgres не поднимаем: `getDb` подменён так, чтобы любой запрос вернул пустой
 * список, — форма ответа от этого не меняется, а 429/400 видны без базы.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@seoart/db', () => ({
  getDb: () => ({
    // postgres.js зовут как tagged template, а mock не смотрит на строку:
    // и список, и COUNT() отдают пустой массив.
    $client: async () => [],
  }),
}));

const ACCOUNT_ID = 'account-test';
const VALID_KEY = 'test-key-0001';
const OTHER_ACCOUNT_KEY = 'test-key-0002';

/** Ключи, которые «знает» наша мок-база: остальное — 401. */
const KNOWN_KEYS: Record<string, string> = {
  [VALID_KEY]: ACCOUNT_ID,
  [OTHER_ACCOUNT_KEY]: 'account-other',
};

vi.mock('../../../../lib/api-key', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/api-key')>();
  return {
    ...actual,
    resolveApiKey: async (_db: unknown, key: string) => KNOWN_KEYS[key] ?? null,
  };
});

const { GET } = await import('./route');
const { sharedRateLimiter } = await import('../../../../lib/rate-limit');
const { MAX_PAGE, parsePagination } = await import('../../../../lib/article-dto');

/** Лимит роута — 60 запросов в минуту на ключ (см. ARTICLES_RATE_LIMIT). */
const ROUTE_LIMIT = 60;

function listRequest(query = 'page=0&limit=10', apiKey = VALID_KEY): NextRequest {
  const headers = new Headers();
  if (apiKey !== '') {
    headers.set('x-api-key', apiKey);
  }
  return new NextRequest(`http://localhost:3000/api/v1/articles?${query}`, { headers });
}

describe('parsePagination', () => {
  it('без параметров — page 0, limit 10', () => {
    expect(parsePagination(undefined, undefined)).toEqual({
      ok: true,
      page: 0,
      limit: 10,
    });
  });

  it('корректные page/limit разбираются в числа', () => {
    expect(parsePagination('2', '25')).toEqual({ ok: true, page: 2, limit: 25 });
  });

  it('limit за пределами 1..50 — ошибка с диапазоном', () => {
    expect(parsePagination('0', '0').ok).toBe(false);
    expect(parsePagination('0', '51').ok).toBe(false);
  });

  it('не-числа — ошибка', () => {
    expect(parsePagination('x', '10').ok).toBe(false);
    expect(parsePagination('0', '1.5').ok).toBe(false);
  });

  it('отрицательные числа — ошибка', () => {
    expect(parsePagination('-1', '10').ok).toBe(false);
  });

  it('page в пределах MAX_PAGE проходит, больше — ошибка с границей', () => {
    expect(parsePagination(String(MAX_PAGE), '10')).toEqual({ ok: true, page: MAX_PAGE, limit: 10 });

    const verdict = parsePagination(String(MAX_PAGE + 1), '10');
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.error).toContain(String(MAX_PAGE));
    }
  });
});

describe('GET /api/v1/articles', () => {
  beforeEach(() => {
    // Счётчик один на процесс — обнуляем, чтобы тесты не отъедали бюджет друг у друга.
    sharedRateLimiter.reset();
  });

  it('обычный запрос работает как раньше: 200 и форма ответа без изменений', async () => {
    const response = await GET(listRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ articles: [], total: 0, page: 0, limit: 10 });
  });

  it('page больше MAX_PAGE — 400 с текстом про границу', async () => {
    const response = await GET(listRequest(`page=${MAX_PAGE + 1}&limit=10`));

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(String(body.error)).toContain(String(MAX_PAGE));
    expect(response.headers.get('retry-after')).toBeNull();
  });

  it('после 60 запросов одним ключом — 429 с Retry-After', async () => {
    for (let i = 0; i < ROUTE_LIMIT; i += 1) {
      expect((await GET(listRequest())).status).toBe(200);
    }

    const blocked = await GET(listRequest());

    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'too_many_requests' });
    const retryAfter = Number(blocked.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it('ключ другого аккаунта не тратит чужой бюджет', async () => {
    for (let i = 0; i < ROUTE_LIMIT; i += 1) {
      await GET(listRequest());
    }
    expect((await GET(listRequest())).status).toBe(429);

    expect((await GET(listRequest('page=0&limit=10', OTHER_ACCOUNT_KEY))).status).toBe(200);
  });

  it('без x-api-key — 401, бюджет лимитера не тратится', async () => {
    for (let i = 0; i < 70; i += 1) {
      expect((await GET(listRequest('page=0&limit=10', ''))).status).toBe(401);
    }

    expect((await GET(listRequest())).status).toBe(200);
  });

  it('в запросах без ключа и с нерезолвнутым ключом бюджет не тратится', async () => {
    for (let i = 0; i < 70; i += 1) {
      expect((await GET(listRequest('page=0&limit=10', 'unknown-key-0002'))).status).toBe(401);
    }

    expect((await GET(listRequest())).status).toBe(200);
  });
});
