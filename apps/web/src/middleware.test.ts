/**
 * Тесты middleware: редирект гостя из кабинета (как было) плюс CSRF-отказ на
 * `/api` (пункт П13).
 *
 * Живой сервер не поднимаем: дёргаем `middleware()` напрямую на `NextRequest`
 * и читаем ответ. Окружение подменяем (`vi.mock('@seoart/shared')`), чтобы
 * разрешённый origin был известен заранее и тест не зависел от `.env`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@seoart/auth';

vi.mock('@seoart/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seoart/shared')>();
  // CSRF-правилу нужны только APP_URL и PUBLIC_URL: в тесте они фиксированные.
  const getEnv = () => ({ APP_URL: 'http://localhost:3000', PUBLIC_URL: undefined });
  return { ...actual, getEnv };
});

const { config, middleware } = await import('./middleware');
const { sharedRateLimiter } = await import('./lib/rate-limit');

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
  /** Значение `x-forwarded-for` целиком (может быть списком через запятую). */
  xff?: string;
  /** Значение `x-real-ip`. */
  realIp?: string;
};

function request(pathWithQuery: string, options: RequestOptions = {}): NextRequest {
  const { method = 'GET', origin, referer, session = false, xff, realIp } = options;
  const headers = new Headers();
  if (origin != null) {
    headers.set('origin', origin);
  }
  if (referer != null) {
    headers.set('referer', referer);
  }
  if (xff != null) {
    headers.set('x-forwarded-for', xff);
  }
  if (realIp != null) {
    headers.set('x-real-ip', realIp);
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

/**
 * Счётчики лимитера — общие на процесс, а тесты в файле идут подряд. Обнуляем
 * перед каждым тестом, чтобы «10 попыток» в одном тесте не съели бюджет другого.
 */
beforeEach(() => {
  sharedRateLimiter.reset();
});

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

describe('лимиты на POST ручек авторизации (пункт 6.3)', () => {
  /** Адрес из TEST-NET-3: «клиент» теста. */
  const IP = '203.0.113.7';

  function post(path: string, ip = IP): NextRequest {
    return request(path, { method: 'POST', xff: ip });
  }

  /** POST, где адрес пришёл в `x-real-ip` (другой прокси), а не в `x-forwarded-for`. */
  function postViaRealIp(path: string, realIp: string): NextRequest {
    return request(path, { method: 'POST', realIp });
  }

  /**
   * Первые `limit` запросов проходят, `limit + 1`-й — 429 с `Retry-After`,
   * который не больше окна правила.
   */
  async function expectBlockedAfter(path: string, limit: number, maxRetryAfter: number, ip = IP): Promise<void> {
    for (let i = 0; i < limit; i += 1) {
      expect(passedThrough(middleware(post(path, ip)))).toBe(true);
    }

    const blocked = middleware(post(path, ip));

    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'too_many_requests' });
    const retryAfter = Number(blocked.headers.get('retry-after'));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(maxRetryAfter);
  }

  it('login: 10 попыток / 5 минут', async () => {
    await expectBlockedAfter('/api/auth/login', 10, 300);
  });

  it('register: 5 попыток / 10 минут', async () => {
    await expectBlockedAfter('/api/auth/register', 5, 600);
  });

  it('reset-request: 5 попыток / 15 минут', async () => {
    await expectBlockedAfter('/api/auth/reset-request', 5, 900);
  });

  it('reset-confirm: 10 попыток / 15 минут', async () => {
    await expectBlockedAfter('/api/auth/reset-confirm', 10, 900);
  });

  it('другой IP не видит чужого лимита', () => {
    for (let i = 0; i < 10; i += 1) {
      middleware(post('/api/auth/login', IP));
    }
    expect(middleware(post('/api/auth/login', IP)).status).toBe(429);

    expect(passedThrough(middleware(post('/api/auth/login', '203.0.113.8')))).toBe(true);
  });

  it('ручки не делят бюджет между собой', () => {
    for (let i = 0; i < 10; i += 1) {
      middleware(post('/api/auth/login'));
    }
    expect(middleware(post('/api/auth/login')).status).toBe(429);

    expect(passedThrough(middleware(post('/api/auth/reset-request')))).toBe(true);
  });

  it('GET к тем же путям не лимитируется', () => {
    for (let i = 0; i < 30; i += 1) {
      expect(passedThrough(middleware(request('/api/auth/login', { xff: IP })))).toBe(true);
    }
  });

  it('POST постороннего пути под лимит не попадает', () => {
    for (let i = 0; i < 20; i += 1) {
      expect(passedThrough(middleware(post('/api/projects')))).toBe(true);
    }
  });

  it('лимит считается по первому адресу x-forwarded-for (его ставит Caddy)', () => {
    for (let i = 0; i < 10; i += 1) {
      middleware(post('/api/auth/login', `${IP}, 198.51.100.${i}`));
    }

    // Тот же первый адрес — та же корзина, даже если справа что-то дописали.
    expect(middleware(post('/api/auth/login', `${IP}, 198.51.100.99`)).status).toBe(429);
    expect(middleware(post('/api/auth/login', IP)).status).toBe(429);
    // Другой первый адрес — своя корзина.
    expect(passedThrough(middleware(post('/api/auth/login', '203.0.113.99, 198.51.100.1')))).toBe(true);
  });

  it('без x-forwarded-for берём x-real-ip; вообще без заголовков — отдельный общий бакет', () => {
    for (let i = 0; i < 10; i += 1) {
      expect(passedThrough(middleware(postViaRealIp('/api/auth/login', '203.0.113.30')))).toBe(true);
    }
    expect(middleware(postViaRealIp('/api/auth/login', '203.0.113.30')).status).toBe(429);

    // Ни одного заголовка про IP (запрос напрямую в контейнер): такие клиенты
    // делят бакет 'unknown' — отсутствие адреса не должно быть обходом лимита.
    for (let i = 0; i < 10; i += 1) {
      expect(passedThrough(middleware(request('/api/auth/login', { method: 'POST' })))).toBe(true);
    }
    expect(middleware(request('/api/auth/login', { method: 'POST' })).status).toBe(429);
  });

  it('окно прошло — лимит снимается', () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 10; i += 1) {
        middleware(post('/api/auth/login'));
      }
      expect(middleware(post('/api/auth/login')).status).toBe(429);

      vi.advanceTimersByTime(5 * 60_000);

      expect(passedThrough(middleware(post('/api/auth/login')))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
