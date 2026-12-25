/**
 * Тесты middleware: редирект гостя из кабинета (как было) плюс CSRF-отказ на
 * `/api` (пункт П13).
 *
 * Живой сервер не поднимаем: дёргаем `middleware()` напрямую на `NextRequest`
 * и читаем ответ. Окружение подменяем (`vi.mock('@seoart/shared')`), чтобы
 * разрешённый origin был известен заранее и тест не зависел от `.env`.
 */

import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@seoart/auth';

vi.mock('@seoart/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seoart/shared')>();
  // CSRF-правилу нужны только APP_URL и PUBLIC_URL: в тесте они фиксированные.
  const getEnv = () => ({ APP_URL: 'http://localhost:3000', PUBLIC_URL: undefined });
  return { ...actual, getEnv };
});

const { config, middleware } = await import('./middleware');

const HOST = 'http://localhost:3000';
const OURS = HOST;
const EVIL = 'https://evil.example';

type RequestOptions = {
  method?: string;
  /** `undefined` — заголовка нет; `null` — тоже нет (удобно в таблицах тестов). */
  origin?: string | null;
  referer?: string | null;
  /** Есть ли cookie с сессией. */
  session?: boolean;
};

function request(pathWithQuery: string, options: RequestOptions = {}): NextRequest {
  const { method = 'GET', origin, referer, session = false } = options;
  const headers = new Headers();
  if (origin != null) {
    headers.set('origin', origin);
  }
  if (referer != null) {
    headers.set('referer', referer);
  }
  if (session) {
    headers.set('cookie', `${SESSION_COOKIE_NAME}=tok-abc`);
  }
  return new NextRequest(`${HOST}${pathWithQuery}`, { method, headers });
}

/** Пропустил ли middleware запрос дальше (ответ `next()`). */
function passedThrough(response: Response): boolean {
  return response.headers.get('x-middleware-next') === '1';
}

describe('config.matcher', () => {
  it('охватывает /api наряду с /app и /admin', () => {
    expect(config.matcher).toEqual(['/app/:path*', '/admin/:path*', '/api/:path*']);
  });
});

describe('CSRF-проверка на /api', () => {
  it('POST с сессией с чужого Origin — 403 forbidden_origin, до ручки не дошло', async () => {
    const response = middleware(request('/api/projects', { method: 'POST', origin: EVIL, session: true }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'forbidden_origin' });
  });

  it('PUT с сессией без Origin и без Referer — тот же 403', async () => {
    const response = middleware(request('/api/projects/1/profile', { method: 'PUT', session: true }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'forbidden_origin' });
  });

  it('POST со своего Origin — пропускаем', () => {
    const response = middleware(request('/api/projects', { method: 'POST', origin: OURS, session: true }));

    expect(passedThrough(response)).toBe(true);
  });

  it('POST без cookie сессии (форма входа) с чужим Origin — не 403', () => {
    const response = middleware(request('/api/auth/login', { method: 'POST', origin: EVIL }));

    expect(passedThrough(response)).toBe(true);
  });

  it('DELETE без cookie сессии — тоже не 403', () => {
    const response = middleware(request('/api/keys/1', { method: 'DELETE' }));

    expect(passedThrough(response)).toBe(true);
  });

  it('cookie сессии есть, но пустая — гость, Origin не сверяем', () => {
    const headers = new Headers({
      origin: EVIL,
      cookie: `${SESSION_COOKIE_NAME}=; other=1`,
    });
    const response = middleware(new NextRequest(`${HOST}/api/projects`, { method: 'POST', headers }));

    expect(passedThrough(response)).toBe(true);
  });

  it('POST /api/billing/webhook — всегда пропускаем (подпись Stripe)', () => {
    const response = middleware(
      request('/api/billing/webhook', { method: 'POST', origin: 'https://hooks.stripe.com', session: true }),
    );

    expect(passedThrough(response)).toBe(true);
  });

  it('изменяющие запросы к /api/v1 — всегда пропускаем (ключ в Authorization)', () => {
    const cases = [
      ['POST', '/api/v1/articles'],
      ['DELETE', '/api/v1/articles/my-slug'],
    ] as const;
    for (const [method, path] of cases) {
      expect(passedThrough(middleware(request(path, { method, origin: EVIL, session: true })))).toBe(true);
    }
  });

  it('GET к /api — не проверяем ни с чужим Origin, ни без него', () => {
    for (const origin of [EVIL, null]) {
      expect(passedThrough(middleware(request('/api/usage', { origin, session: true })))).toBe(true);
    }
  });

  it('Origin не пришёл — спасаемся нашим Referer', () => {
    const response = middleware(
      request('/api/projects/1/generate', { method: 'POST', referer: `${OURS}/app/projects/1`, session: true }),
    );

    expect(passedThrough(response)).toBe(true);
  });

  it('Referer чужой — 403', async () => {
    const response = middleware(
      request('/api/projects/1/generate', { method: 'POST', referer: `${EVIL}/page`, session: true }),
    );

    expect(response.status).toBe(403);
  });
});

describe('прежняя защита /app и /admin', () => {
  it('гость на странице кабинета — редирект на /login', () => {
    const response = middleware(request('/app/projects'));

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location') ?? '').pathname).toBe('/login');
  });

  it('гость на /admin — редирект на /login, строка запроса сброшена', () => {
    const response = middleware(request('/admin/transactions?tab=pending'));
    const location = new URL(response.headers.get('location') ?? '');

    expect(response.status).toBe(307);
    expect(location.pathname).toBe('/login');
    expect(location.search).toBe('');
  });

  it('со сессией пропускаем и /app, и /admin', () => {
    for (const path of ['/app/projects', '/admin/overview']) {
      expect(passedThrough(middleware(request(path, { session: true })))).toBe(true);
    }
  });

  it('страницы не под CSRF-проверкой: POST с чужим Origin гостя редиректит, а не отвечает 403', async () => {
    const response = middleware(request('/app/projects', { method: 'POST', origin: EVIL }));

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location') ?? '').pathname).toBe('/login');
  });
});
